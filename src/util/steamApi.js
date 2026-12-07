/*
    Steam Web API client (optional steam_api_key option).

    Used for player lookups (/steam) and, when no BattleMetrics API key is set, for player
    trackers: Steam tells whether a player is in Rust right now (any server), not on which server.

    The key is sent to Steam as the `key` query parameter, as the Steam Web API requires. It is
    never logged: errors are rebuilt from the HTTP status only, because Axios errors carry the
    request URL (and with it the key).

    Endpoints (https://api.steampowered.com):
    - ISteamUser/GetPlayerSummaries/v2  name, avatar, profile visibility, persona state, current game
    - ISteamUser/GetPlayerBans/v1       VAC, game, community and trade bans
    - IPlayerService/GetOwnedGames/v1   Rust playtime (only when the player's game details are public)
    - ISteamUser/ResolveVanityURL/v1    steamcommunity.com/id/<name> to a SteamID
*/

const Axios = require('axios');

const API_ORIGIN = 'https://api.steampowered.com';
const RUST_APP_ID = '252490';
const MAX_IDS_PER_CALL = 100;
const SUMMARY_CACHE_MS = 50 * 1000;
const LOOKUP_CACHE_MS = 10 * 60 * 1000;
const TIMEOUT_MS = 10 * 1000;

/* personastate as documented by Valve: 0 offline (or private), 1 online, 2 busy, 3 away,
   4 snooze, 5 looking to trade, 6 looking to play. */
const PERSONA_OFFLINE = 0;

const summaryCache = new Map();
const lookupCache = new Map();

function getApiKey() {
    const key = `${process.env.RPP_STEAM_API_KEY || ''}`.trim();
    return /^[0-9A-Fa-f]{32}$/.test(key) ? key : null;
}

function isApiKeyConfigured() {
    return getApiKey() !== null;
}

function isSteamId64(value) {
    return /^7656119\d{10}$/.test(`${value}`);
}

/*
    What the user typed for a player: a SteamID64, a profile link
    (steamcommunity.com/profiles/<id> or /id/<name>) or a bare custom URL name.
    Returns { steamId } or { vanity }, or null when it is neither.
*/
function parsePlayerInput(text) {
    const value = `${text || ''}`.trim();
    if (value.length === 0 || value.length > 200) return null;
    if (isSteamId64(value)) return { steamId: value };

    const link = value.match(/^(?:https?:\/\/)?(?:www\.)?steamcommunity\.com\/(profiles|id)\/([^/?#\s]+)\/?(?:[?#].*)?$/i);
    if (link) {
        if (link[1].toLowerCase() === 'profiles') return isSteamId64(link[2]) ? { steamId: link[2] } : null;
        return /^[A-Za-z0-9_-]{2,32}$/.test(link[2]) ? { vanity: link[2] } : null;
    }
    return /^[A-Za-z0-9_-]{2,32}$/.test(value) && !/^\d+$/.test(value) ? { vanity: value } : null;
}

class SteamApiError extends Error {
    constructor(message, status = null) {
        super(message);
        this.name = 'SteamApiError';
        this.status = status;
    }
}

/* One GET to the Steam Web API. Never lets the request URL (with the key) escape in an error. */
async function call(path, params, deps = {}) {
    const key = getApiKey();
    if (!key) throw new SteamApiError('No Steam API key is configured.');
    const http = deps.http || Axios;
    let response;
    try {
        response = await http.get(`${API_ORIGIN}${path}`, {
            params: { ...params, key: key, format: 'json' },
            timeout: TIMEOUT_MS,
            validateStatus: () => true
        });
    }
    catch (e) {
        throw new SteamApiError(`Steam API could not be reached (${e && e.code ? e.code : 'network error'}).`);
    }
    if (response.status === 401 || response.status === 403) {
        throw new SteamApiError('Steam refused the API key (check steam_api_key).', response.status);
    }
    if (response.status === 429) throw new SteamApiError('Steam API rate limit reached.', 429);
    if (response.status < 200 || response.status >= 300 || !response.data || typeof response.data !== 'object') {
        throw new SteamApiError(`Steam API answered ${response.status}.`, response.status);
    }
    return response.data;
}

function chunks(list, size) {
    const result = [];
    for (let i = 0; i < list.length; i += size) result.push(list.slice(i, i + size));
    return result;
}

function toSummary(player) {
    const state = Number.isInteger(player.personastate) ? player.personastate : PERSONA_OFFLINE;
    const gameId = player.gameid ? `${player.gameid}` : null;
    return {
        steamId: `${player.steamid}`,
        name: typeof player.personaname === 'string' ? player.personaname : null,
        avatar: typeof player.avatarfull === 'string' ? player.avatarfull : null,
        profileUrl: typeof player.profileurl === 'string' ? player.profileurl : null,
        /* communityvisibilitystate 3 = public; anything else hides most of the profile. */
        isPublic: player.communityvisibilitystate === 3,
        personaState: state,
        gameId: gameId,
        inRust: gameId === RUST_APP_ID,
        createdAt: Number.isFinite(player.timecreated) ? player.timecreated : null,
        lastLogoff: Number.isFinite(player.lastlogoff) ? player.lastlogoff : null
    };
}

/*
    Summaries for many players, as a Map of steamId to summary. Players Steam does not return
    (deleted accounts, wrong ids) are missing from the map. Cached for under a minute.
*/
async function getPlayerSummaries(steamIds, deps = {}) {
    const now = deps.now ? deps.now() : Date.now();
    const result = new Map();
    const wanted = [];
    for (const id of new Set(steamIds.map(e => `${e}`).filter(isSteamId64))) {
        const cached = summaryCache.get(id);
        if (cached && cached.at > now - SUMMARY_CACHE_MS) result.set(id, cached.summary);
        else wanted.push(id);
    }
    for (const batch of chunks(wanted, MAX_IDS_PER_CALL)) {
        const data = await call('/ISteamUser/GetPlayerSummaries/v2/', { steamids: batch.join(',') }, deps);
        const players = data.response && Array.isArray(data.response.players) ? data.response.players : [];
        for (const player of players) {
            if (!player || !isSteamId64(player.steamid)) continue;
            const summary = toSummary(player);
            summaryCache.set(summary.steamId, { at: now, summary: summary });
            result.set(summary.steamId, summary);
        }
    }
    return result;
}

async function getPlayerBans(steamId, deps = {}) {
    const data = await call('/ISteamUser/GetPlayerBans/v1/', { steamids: `${steamId}` }, deps);
    const player = Array.isArray(data.players) ? data.players.find(e => `${e.SteamId}` === `${steamId}`) : null;
    if (!player) return null;
    return {
        vacBanned: player.VACBanned === true,
        vacBans: Number.isFinite(player.NumberOfVACBans) ? player.NumberOfVACBans : 0,
        gameBans: Number.isFinite(player.NumberOfGameBans) ? player.NumberOfGameBans : 0,
        daysSinceLastBan: Number.isFinite(player.DaysSinceLastBan) ? player.DaysSinceLastBan : null,
        communityBanned: player.CommunityBanned === true,
        tradeBanned: typeof player.EconomyBan === 'string' && player.EconomyBan !== 'none'
    };
}

/* Rust playtime in minutes ({ total, twoWeeks }), or null when the game details are private. */
async function getRustPlaytime(steamId, deps = {}) {
    const data = await call('/IPlayerService/GetOwnedGames/v1/', {
        steamid: `${steamId}`,
        include_played_free_games: 1,
        'appids_filter[0]': RUST_APP_ID
    }, deps);
    const games = data.response && Array.isArray(data.response.games) ? data.response.games : null;
    if (!games) return null;
    const rust = games.find(e => `${e.appid}` === RUST_APP_ID);
    if (!rust) return { total: 0, twoWeeks: 0, owned: false };
    return {
        total: Number.isFinite(rust.playtime_forever) ? rust.playtime_forever : 0,
        twoWeeks: Number.isFinite(rust.playtime_2weeks) ? rust.playtime_2weeks : 0,
        owned: true
    };
}

async function resolveVanity(vanity, deps = {}) {
    const data = await call('/ISteamUser/ResolveVanityURL/v1/', { vanityurl: vanity, url_type: 1 }, deps);
    const response = data.response || {};
    return response.success === 1 && isSteamId64(response.steamid) ? `${response.steamid}` : null;
}

/* SteamID64 for what the user typed (id, profile link or custom URL name), or null. */
async function resolvePlayer(text, deps = {}) {
    const parsed = parsePlayerInput(text);
    if (!parsed) return null;
    if (parsed.steamId) return parsed.steamId;
    return resolveVanity(parsed.vanity, deps);
}

/* Everything /steam shows about one player. Parts the profile hides come back as null. */
async function lookupPlayer(steamId, deps = {}) {
    const now = deps.now ? deps.now() : Date.now();
    const cached = lookupCache.get(steamId);
    if (cached && cached.at > now - LOOKUP_CACHE_MS) {
        const fresh = (await getPlayerSummaries([steamId], deps)).get(steamId) || cached.result.summary;
        return { ...cached.result, summary: fresh };
    }
    const summary = (await getPlayerSummaries([steamId], deps)).get(steamId);
    if (!summary) return null;
    const [bans, playtime] = await Promise.all([
        getPlayerBans(steamId, deps).catch(() => null),
        getRustPlaytime(steamId, deps).catch(() => null)
    ]);
    const result = { summary: summary, bans: bans, playtime: playtime };
    lookupCache.set(steamId, { at: now, result: result });
    return result;
}

/* 'rust' | 'online' | 'offline' for a summary (a private profile reads as offline to Steam). */
function presenceOf(summary) {
    if (!summary) return 'unknown';
    if (summary.inRust) return 'rust';
    return summary.personaState !== PERSONA_OFFLINE ? 'online' : 'offline';
}

function clearCache() {
    summaryCache.clear();
    lookupCache.clear();
}

module.exports = {
    RUST_APP_ID,
    SteamApiError,
    isApiKeyConfigured,
    isSteamId64,
    parsePlayerInput,
    getPlayerSummaries,
    getPlayerBans,
    getRustPlaytime,
    resolveVanity,
    resolvePlayer,
    lookupPlayer,
    presenceOf,
    clearCache
};
