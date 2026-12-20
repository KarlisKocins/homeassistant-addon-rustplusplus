/*
    Reconnect watchdog.

    The bot should always be either connected to its active Rust server or waiting on a reconnect
    timer. If neither is true for a while (a reconnect timer was lost), the bot would stay offline
    until the add-on is restarted. Once a minute this check finds such guilds and reconnects them.

    Guilds whose Rust+ token was rejected or expired are left alone: reconnecting cannot work
    until a new token is added, which restarts the connection by itself.
*/

const RustRelay = require('./rustRelay.js');

const CHECK_INTERVAL_MS = 60 * 1000;
const GRACE_MS = 2 * 60 * 1000;     /* How long a guild may be without a connection or timer */

/* Pure decision for one guild. Returns { action: 'none' | 'wait' | 'reconnect', orphanSince }. */
function decide({ active, hasServer, hasInstance, hasTimer, blocked, orphanSince, now, graceMs = GRACE_MS }) {
    const orphan = active && hasServer && !hasInstance && !hasTimer && !blocked;
    if (!orphan) return { action: 'none', orphanSince: null };
    if (orphanSince === null || orphanSince === undefined) return { action: 'wait', orphanSince: now };
    if (now - orphanSince < graceMs) return { action: 'wait', orphanSince: orphanSince };
    return { action: 'reconnect', orphanSince: null };
}

function check(client, now = Date.now()) {
    if (!client.rustplusOrphanSince) client.rustplusOrphanSince = {};

    for (const guildId of Object.keys(client.activeRustplusInstances || {})) {
        let instance = null;
        try {
            instance = client.getInstance(guildId);
        }
        catch (e) {
            instance = null;
        }
        const server = instance && instance.activeServer && instance.serverList ?
            instance.serverList[instance.activeServer] : null;

        let blocked = false;
        if (server) {
            const key = RustRelay.stateKey(guildId, `${server.serverIp}-${server.appPort}`, server.steamId);
            blocked = RustRelay.getState(key).authBlocked === true;
        }

        const result = decide({
            active: client.activeRustplusInstances[guildId] === true,
            hasServer: Boolean(server),
            hasInstance: Boolean(client.rustplusInstances && client.rustplusInstances[guildId]),
            hasTimer: Boolean(client.rustplusReconnectTimers && client.rustplusReconnectTimers[guildId]),
            blocked: blocked,
            orphanSince: client.rustplusOrphanSince[guildId] ?? null,
            now: now
        });
        client.rustplusOrphanSince[guildId] = result.orphanSince;

        if (result.action === 'reconnect') {
            client.log(client.intlGet(null, 'warningCap'),
                'Rust+ connection was down with no reconnect pending. Reconnecting now.', 'warn');
            client.createRustplusInstance(guildId, server.serverIp, server.appPort, server.steamId,
                server.playerToken);
        }
    }
}

/*
    Last resort: a guild that should be connected but has not finished a single poll for
    STALL_MS. On 2026-12-12 a reconnect left the bot with no polling and no reconnect for 40
    minutes (the connect sequence waited on Discord). Nothing in the process can be trusted to
    recover that, so the process exits and the Home Assistant Supervisor starts it again.
*/
const STALL_MS = 10 * 60 * 1000;
/* After a restart for a stall, the next one waits this long: when Facepunch's side is the problem
   a restart does not help, and every restart is one more relay connection. */
const STALL_AGAIN_MS = 60 * 60 * 1000;
const STALL_AGAIN_WITHIN_MS = 3 * 60 * 60 * 1000;

/* Pure decision. Returns the guild ids that stalled. */
function stalled({ activeGuilds, lastPollOkAt, startedAt, now, stallMs = STALL_MS }) {
    const out = [];
    for (const guildId of activeGuilds) {
        const last = Math.max(lastPollOkAt[guildId] || 0, startedAt);
        if (now - last >= stallMs) out.push(guildId);
    }
    return out;
}

function stallCheck(client, now = Date.now(), exit = null, guard = undefined) {
    if (guard === undefined) guard = exit ? null : require('./facepunchGuard.js');
    if (!exit) exit = (code) => process.exit(code);
    if (!client.watchdogStartedAt) client.watchdogStartedAt = now;
    const lastRestart = guard ? guard.lastStallRestartAt() : 0;
    const stallMs = lastRestart && now - lastRestart < STALL_AGAIN_WITHIN_MS ? STALL_AGAIN_MS : STALL_MS;
    /* A rejected or expired Rust+ token can't be fixed by a restart. */
    const blocked = (guildId) => {
        try {
            const instance = client.getInstance(guildId);
            const server = instance && instance.activeServer && instance.serverList ?
                instance.serverList[instance.activeServer] : null;
            if (!server) return true;
            const key = RustRelay.stateKey(guildId, `${server.serverIp}-${server.appPort}`, server.steamId);
            return RustRelay.getState(key).authBlocked === true;
        }
        catch (e) {
            return true;
        }
    };
    const activeGuilds = [];
    for (const guildId of Object.keys(client.activeRustplusInstances || {})) {
        if (client.activeRustplusInstances[guildId] !== true) continue;
        if (blocked(guildId)) {
            /* The 10 minutes start when the token works again, not at the last poll before it was
               refused (2026-12-14: a renewed token reconnected and the bot restarted 2 s later). */
            if (!client.lastPollOkAt) client.lastPollOkAt = {};
            client.lastPollOkAt[guildId] = now;
            continue;
        }
        activeGuilds.push(guildId);
    }
    const guilds = stalled({
        activeGuilds: activeGuilds,
        lastPollOkAt: client.lastPollOkAt || {},
        startedAt: client.watchdogStartedAt,
        now: now,
        stallMs: stallMs
    });
    if (guilds.length === 0) return false;
    /* Read-only companion mode: a connection that stopped answering is stopped and waits for a
       person to press Connect; a restart would only open a new one. */
    if (require('./companionMode.js').enabled() && typeof client.getInstance === 'function') {
        const CompanionPause = require('./companionPause.js');
        for (const guildId of guilds) {
            const instance = client.getInstance(guildId);
            CompanionPause.pause(client, guildId, instance ? instance.activeServer : null, 'silent').catch(() => { });
        }
        return false;
    }
    if (guard) guard.markStallRestart(now);
    client.log(client.intlGet(null, 'errorCap'),
        `No Rust+ update finished for ${Math.round(stallMs / 60000)} minutes (guild ${guilds.join(', ')}). ` +
        'Restarting the add-on to recover.', 'error');
    setTimeout(() => exit(1), 2000);
    return true;
}

function start(client) {
    if (client.reconnectWatchdog) return;
    client.reconnectWatchdog = setInterval(() => {
        try {
            check(client);
            stallCheck(client);
        }
        catch (e) {
            client.log(client.intlGet(null, 'errorCap'), `Reconnect watchdog: ${e.message}`, 'error');
        }
    }, CHECK_INTERVAL_MS);
    if (typeof client.reconnectWatchdog.unref === 'function') client.reconnectWatchdog.unref();
}

module.exports = { decide, check, start, stalled, stallCheck, CHECK_INTERVAL_MS, GRACE_MS, STALL_MS, STALL_AGAIN_MS };
