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

function start(client) {
    if (client.reconnectWatchdog) return;
    client.reconnectWatchdog = setInterval(() => {
        try {
            check(client);
        }
        catch (e) {
            client.log(client.intlGet(null, 'errorCap'), `Reconnect watchdog: ${e.message}`, 'error');
        }
    }, CHECK_INTERVAL_MS);
    if (typeof client.reconnectWatchdog.unref === 'function') client.reconnectWatchdog.unref();
}

module.exports = { decide, check, start, CHECK_INTERVAL_MS, GRACE_MS };
