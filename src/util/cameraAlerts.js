/*
    Copyright (C) 2026 rustplusplus contributors

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

    This program is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.

    You should have received a copy of the GNU General Public License
    along with this program.  If not, see <https://www.gnu.org/licenses/>.

    https://github.com/alexemanuelol/rustplusplus

*/

/*
    Camera player alerts (pure part). While the paired player is offline, the bot looks through the
    saved cameras one after another (structures/CameraWatcher.js) and alerts when a camera sees a
    player who is not in the team.

    Settings, per server: instance.serverList[serverId].cameraAlerts =
      { enabled, channel, dmUserIds, cameras, cooldownMinutes }
      enabled          off by default
      channel          post the alert in #activity
      dmUserIds        Discord members who also get it as a direct message
      cameras          camera IDs to watch; empty means every saved camera
      cooldownMinutes  no new alert for the same player on the same camera within this time
*/

const DEFAULT_COOLDOWN_MINUTES = 10;
const MIN_COOLDOWN_MINUTES = 1;
const MAX_COOLDOWN_MINUTES = 240;
const MAX_DM_USERS = 10;
/* One alert per camera at most this often, whoever is seen. */
const CAMERA_GAP_MS = 60 * 1000;

const DEFAULTS = Object.freeze({
    enabled: false,
    channel: true,
    dmUserIds: [],
    cameras: [],
    cooldownMinutes: DEFAULT_COOLDOWN_MINUTES
});

function serverEntry(instance, serverId) {
    const server = instance && instance.serverList ? instance.serverList[serverId] : null;
    return server && typeof server === 'object' ? server : null;
}

function cleanIds(list, pattern, max) {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const value of list) {
        const id = `${value ?? ''}`.trim();
        if (id && pattern.test(id) && !out.includes(id)) out.push(id);
        if (out.length >= max) break;
    }
    return out;
}

function normalise(raw) {
    const s = raw && typeof raw === 'object' ? raw : {};
    let cooldown = Math.round(Number(s.cooldownMinutes));
    if (!Number.isFinite(cooldown)) cooldown = DEFAULT_COOLDOWN_MINUTES;
    cooldown = Math.min(MAX_COOLDOWN_MINUTES, Math.max(MIN_COOLDOWN_MINUTES, cooldown));
    return {
        enabled: s.enabled === true,
        channel: s.channel !== false,
        dmUserIds: cleanIds(s.dmUserIds, /^\d{5,25}$/, MAX_DM_USERS),
        cameras: cleanIds(s.cameras, /^[\w\-.#]{1,32}$/, 50),
        cooldownMinutes: cooldown
    };
}

function get(instance, serverId) {
    const server = serverEntry(instance, serverId);
    return normalise(server ? server.cameraAlerts : null);
}

/* Merge changes into the stored settings. Returns the new settings, or null without that server. */
function set(instance, serverId, changes) {
    const server = serverEntry(instance, serverId);
    if (!server) return null;
    const next = normalise({ ...get(instance, serverId), ...(changes || {}) });
    server.cameraAlerts = next;
    return next;
}

/* Add or remove one member from the direct message list. Returns the new settings. */
function setDm(instance, serverId, userId, on) {
    const current = get(instance, serverId);
    const others = current.dmUserIds.filter(id => id !== `${userId}`);
    return set(instance, serverId, { dmUserIds: on ? [...others, `${userId}`] : others });
}

/* The camera IDs to look through: the chosen ones that are still saved, else every saved camera. */
function watchList(settings, savedCameras) {
    const saved = (savedCameras || []).map(c => (typeof c === 'string' ? c : c && c.id)).filter(Boolean);
    if (settings.cameras.length === 0) return saved;
    return settings.cameras.filter(id => saved.includes(id));
}

/*
    Steam IDs of individual accounts are 17 digits from 76561197960265728 up. Rust+ camera ray
    entities carry an entityId that is NOT always one: live (Dec 2026) a player came through as
    12803022388819912826, which is no Steam account. Only a real Steam ID may be used to match a
    teammate or to link a Steam profile.
*/
const STEAM_ID_MIN = 76561197960265728n;
const STEAM_ID_MAX = 76561202255233023n;

function isSteamId(value) {
    const text = `${value ?? ''}`.trim();
    if (!/^\d{17}$/.test(text)) return false;
    const n = BigInt(text);
    return n >= STEAM_ID_MIN && n <= STEAM_ID_MAX;
}

/* Players without a name or Steam ID share one cooldown per camera (their ids can change). */
const UNKNOWN_KEY = 'unknown';
/* A teammate this close (metres) to a camera explains an unknown player on it. */
const TEAMMATE_NEAR_M = 60;

/*
    Players a camera saw who are not in the team. entities: [{ entityId, name }] (ray entities of
    type player; steamId is read too, for older callers). team: [{ steamId, name }].
    options.teammatesNear: online teammates close to the camera; that many unknown players are
    taken to be them.
*/
function strangers(entities, team, options = {}) {
    const teamIds = new Set((team || []).map(p => `${p.steamId}`));
    const teamNames = new Set((team || []).map(p => `${p.name || ''}`.trim().toLowerCase()).filter(Boolean));
    const out = new Map();
    let unknown = 0;
    for (const e of entities || []) {
        if (!e) continue;
        const raw = e.entityId !== undefined && e.entityId !== null ? e.entityId : e.steamId;
        const id = raw !== undefined && raw !== null ? `${raw}` : '';
        const steamId = isSteamId(id) ? id : '';
        const name = `${e.name || ''}`.trim();
        if (steamId && teamIds.has(steamId)) continue;
        if (name && teamNames.has(name.toLowerCase())) continue;
        if (steamId || name) {
            const key = steamId || `name:${name.toLowerCase()}`;
            if (!out.has(key)) out.set(key, { key, steamId: steamId || null, name });
            continue;
        }
        const dedupe = `entity:${id || unknown}`;
        if (out.has(dedupe)) continue;
        unknown += 1;
        out.set(dedupe, { key: UNKNOWN_KEY, steamId: null, name: '' });
    }
    let excuse = Math.max(0, Math.floor(Number(options.teammatesNear) || 0));
    const result = [];
    for (const p of out.values()) {
        if (p.key === UNKNOWN_KEY && excuse > 0) {
            excuse -= 1;
            continue;
        }
        result.push(p);
    }
    return result;
}

/*
    How many online teammates (other than the paired player) stand within TEAMMATE_NEAR_M of the
    camera. cameraPosition: world coordinates from the camera rays (x, z on the ground, origin in
    the middle of the map); team positions are map coordinates (0..mapSize).
*/
function teammatesNear(cameraPosition, team, mapSize, exceptSteamId) {
    if (!cameraPosition || !Number.isFinite(Number(mapSize)) || Number(mapSize) <= 0) return 0;
    const half = Number(mapSize) / 2;
    const cx = Number(cameraPosition.x) + half;
    const cy = Number(cameraPosition.z) + half;
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) return 0;
    let count = 0;
    for (const p of team || []) {
        if (!p || !p.isOnline || `${p.steamId}` === `${exceptSteamId}`) continue;
        const x = Number(p.x);
        const y = Number(p.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        if (Math.hypot(x - cx, y - cy) <= TEAMMATE_NEAR_M) count += 1;
    }
    return count;
}

/*
    Which of the strangers on cameraId may be alerted now. sent: Map of `${cameraId}|${key}` and
    `${cameraId}` -> ms of the last alert. Returns the players to alert (empty: stay quiet).
*/
function due(cameraId, players, settings, sent, now) {
    const last = sent.get(`${cameraId}`);
    if (last !== undefined && now - last < CAMERA_GAP_MS) return [];
    const cooldown = settings.cooldownMinutes * 60 * 1000;
    return players.filter(p => {
        const at = sent.get(`${cameraId}|${p.key}`);
        return at === undefined || now - at >= cooldown;
    });
}

function markSent(cameraId, players, sent, now) {
    sent.set(`${cameraId}`, now);
    for (const p of players) sent.set(`${cameraId}|${p.key}`, now);
}

/* Readable list of names: "Bob, Alice and 1 unknown player". */
function describePlayers(players) {
    const named = players.filter(p => p.name).map(p => p.name);
    const unnamed = players.length - named.length;
    const parts = [...named];
    if (unnamed > 0 && named.length === 0) return unnamed === 1 ? 'An unknown player' : `${unnamed} unknown players`;
    if (unnamed > 0) parts.push(unnamed === 1 ? '1 unknown player' : `${unnamed} unknown players`);
    if (parts.length <= 1) return parts[0] || 'A player';
    return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

module.exports = {
    DEFAULTS, DEFAULT_COOLDOWN_MINUTES, MIN_COOLDOWN_MINUTES, MAX_COOLDOWN_MINUTES, CAMERA_GAP_MS,
    UNKNOWN_KEY, TEAMMATE_NEAR_M,
    normalise, get, set, setDm, watchList, isSteamId, strangers, teammatesNear, due, markSent, describePlayers
};
