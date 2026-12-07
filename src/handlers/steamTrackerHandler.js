/*
    Player trackers driven by the Steam Web API, used when no BattleMetrics API key is set but a
    Steam API key is.

    Steam cannot tell which server a player is on. A tracked player counts as "playing Rust" when
    Steam shows Rust (app 252490) as their current game; that needs their Steam profile to be
    public. The tracker shows who is in Rust, who is online on Steam and who is offline, and
    posts "started / stopped playing Rust" to the activity channel (and in game, if enabled).

    Each player keeps player.steam = { presence, since } in the instance file, so the times survive
    restarts. Every tracked player of every guild is looked up in one call per 100 players a
    minute (cached in steamApi.js).
*/

const Constants = require('../util/constants.js');
const SteamApi = require('../util/steamApi.js');

/* Re-send the tracker messages this often (runs of a minute) even without changes, so a deleted
   message comes back. Times are Discord timestamps and need no refresh. */
const REFRESH_EVERY_RUNS = 30;

/* Which service drives trackers: BattleMetrics when its key is set, else Steam, else none. */
function trackerSource() {
    const Battlemetrics = require('../structures/Battlemetrics.js');
    if (Battlemetrics.isApiKeyConfigured) return 'battlemetrics';
    if (SteamApi.isApiKeyConfigured()) return 'steam';
    return null;
}

function trackedSteamIds(client) {
    const ids = new Set();
    for (const guildId of Object.keys(client.instances || {})) {
        const instance = client.getInstance(guildId);
        for (const tracker of Object.values(instance.trackers || {})) {
            for (const player of tracker.players || []) {
                if (player.steamId && SteamApi.isSteamId64(player.steamId)) ids.add(`${player.steamId}`);
            }
        }
    }
    return [...ids];
}

async function notify(client, guildId, tracker, text, color) {
    const DiscordMessages = require('../discordTools/discordMessages.js');
    await DiscordMessages.sendActivityNotificationMessage(
        guildId, tracker.serverId, color, text, null, tracker.title, tracker.everyone);
    const rustplus = client.rustplusInstances ? client.rustplusInstances[guildId] : null;
    if (rustplus && rustplus.serverId === tracker.serverId && tracker.inGame) rustplus.sendInGameMessage(text);
}

/*
    One pass. deps (for tests): getPlayerSummaries, now, notify(client, guildId, tracker, text, color),
    sendTrackerMessage(guildId, trackerId). Never throws.
*/
async function handler(client, firstTime = false, deps = {}) {
    if (trackerSource() !== 'steam') return;
    const ids = trackedSteamIds(client);
    if (ids.length === 0) return;

    const getSummaries = deps.getPlayerSummaries || SteamApi.getPlayerSummaries;
    const send = deps.notify || notify;
    const sendTrackerMessage = deps.sendTrackerMessage ||
        ((guildId, trackerId) => require('../discordTools/discordMessages.js').sendTrackerMessage(guildId, trackerId));
    const now = deps.now ? deps.now() : Date.now();

    let summaries;
    try {
        summaries = await getSummaries(ids);
        if (client.steamTrackerError) {
            client.log(client.intlGet(null, 'infoCap'), 'Steam tracker: Steam API works again.');
        }
        client.steamTrackerError = null;
    }
    catch (e) {
        /* Log a failure once until it changes, not every minute. */
        if (client.steamTrackerError !== e.message) {
            client.log(client.intlGet(null, 'warningCap'), `Steam tracker: ${e.message}`, 'warn');
        }
        client.steamTrackerError = e.message;
        return;
    }

    client.steamTrackerRuns = ((client.steamTrackerRuns || 0) + 1) % REFRESH_EVERY_RUNS;
    const refresh = firstTime || client.steamTrackerRuns === 0;

    for (const guildId of Object.keys(client.instances || {})) {
        const instance = client.getInstance(guildId);
        const changedTrackers = [];

        for (const [trackerId, tracker] of Object.entries(instance.trackers || {})) {
            let changed = false;
            for (const player of tracker.players || []) {
                if (!player.steamId) continue;
                const summary = summaries.get(`${player.steamId}`);
                const presence = summary ? SteamApi.presenceOf(summary) : 'unknown';

                if (summary && summary.name) {
                    const name = (tracker.clanTag ? `${tracker.clanTag} ` : '') + summary.name;
                    if (player.name !== name) {
                        player.name = name;
                        changed = true;
                    }
                }

                const previous = player.steam || null;
                if (previous && previous.presence === presence) continue;

                const known = previous && previous.presence !== 'unknown' && presence !== 'unknown';
                const wasInRust = previous && previous.presence === 'rust';
                const isInRust = presence === 'rust';
                if (!firstTime && known && wasInRust !== isInRust) {
                    const text = client.intlGet(guildId, isInRust ? 'playerStartedRustTracker' : 'playerStoppedRustTracker', {
                        name: player.name,
                        tracker: tracker.name
                    });
                    try {
                        await send(client, guildId, tracker, text, isInRust ? Constants.COLOR_ACTIVE : Constants.COLOR_INACTIVE);
                        if (isInRust) {
                            await require('../discordTools/personalAlertSender.js').dispatch(client, guildId,
                                { type: 'player', steamId: `${player.steamId}`, name: player.name }, `🟢 ${text}`);
                        }
                    }
                    catch (e) {
                        client.log(client.intlGet(null, 'warningCap'), `Steam tracker: could not post: ${e.message}`, 'warn');
                    }
                }
                /* First sight of an offline player: Steam's last log-off time is a better "since". */
                const lastLogoff = summary && summary.lastLogoff ? summary.lastLogoff * 1000 : null;
                const since = !previous && presence === 'offline' && lastLogoff && lastLogoff <= now ? lastLogoff : now;
                player.steam = { presence: presence, since: since };
                changed = true;
            }
            if (changed || refresh) changedTrackers.push(trackerId);
        }

        if (changedTrackers.length === 0) continue;
        client.setInstance(guildId, instance);
        for (const trackerId of changedTrackers) {
            try {
                await sendTrackerMessage(guildId, trackerId);
            }
            catch (e) {
                client.log(client.intlGet(null, 'warningCap'), `Steam tracker: could not update tracker: ${e.message}`, 'warn');
            }
        }
    }
}

module.exports = { trackerSource, trackedSteamIds, handler };
