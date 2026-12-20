/*
    Read-only companion mode (on by default since 3.26.0).

    Since 14 Dec 2026 Facepunch locks Rust+ for Steam IDs that use third-party tools heavily.
    RustPlusDesktop v13 answered with a "read-only" app: it shows the map, team, server and
    devices, but the player makes every change by hand, it sends no automatic in-game chat, it
    polls about as often as Facepunch's own web app and it never retries a connection that
    Facepunch refuses. This module holds the same rules for this bot, in one place:

      - Writes to the game (switches, in-game chat, leader, camera control, alarm subscription)
        only run when a person asked for them: a Discord button, command or message, a WebUI
        click, a Home Assistant switch. Everything else is "automatic" and refused.
      - The one exception is the day/night switch mode (modes 1 and 2), and only when the add-on
        option companion_night_switch is on. That option is off by default.
      - Polls ask for map markers every poll, team info and server info every 30 s and the
        clock every 70 s.
      - A connection that Facepunch opens but does not answer, or refuses (401/403/423/429), is
        not retried automatically. A person presses Retry (Discord /retry-connection or WebUI).

    Who asked is carried with AsyncLocalStorage, so it follows every await inside a Discord
    interaction or WebUI request without passing it through each function.

    Nothing here hides that the bot is a third-party tool, changes how it identifies itself or
    spreads requests to look human. It only sends fewer of them.
*/

const { AsyncLocalStorage } = require('node:async_hooks');

const ORIGIN_USER = 'user';
const ORIGIN_NIGHT = 'night';
const ORIGIN_AUTO = 'auto';
const ORIGIN_COMMAND = 'command';    /* an in-game chat command: answered in Discord */

/* Seconds between the reads of one kind, as Facepunch's own web app asks for them. */
const READ_GAP_MS = {
    getInfo: 30 * 1000,
    getTeamInfo: 30 * 1000,
    getTime: 70 * 1000
};

const BLOCKED = 'companionModeBlocked';

const storage = new AsyncLocalStorage();

function envFlag(name, fallback) {
    const raw = process.env[name];
    if (raw === undefined || raw === '' || raw === 'null') return fallback;
    return `${raw}`.toLowerCase() === 'true';
}

let override = null;

/* For tests: { enabled, nightSwitch } or null for the environment. */
function setOverride(value) {
    override = value;
}

function enabled() {
    if (override && typeof override.enabled === 'boolean') return override.enabled;
    return envFlag('RPP_COMPANION_MODE', true);
}

function nightSwitchAllowed() {
    if (override && typeof override.nightSwitch === 'boolean') return override.nightSwitch;
    return envFlag('RPP_COMPANION_NIGHT_SWITCH', false);
}

function runAs(origin, fn) {
    return storage.run({ origin: origin }, fn);
}

function runAsUser(fn) {
    return runAs(ORIGIN_USER, fn);
}

function currentOrigin() {
    const store = storage.getStore();
    return store && store.origin ? store.origin : ORIGIN_AUTO;
}

function isUserAction() {
    return currentOrigin() === ORIGIN_USER;
}

/* kind: 'switch', 'teamMessage', 'leader', 'camera', 'subscription'. */
function mayWrite(kind) {
    if (!enabled()) return true;
    const origin = currentOrigin();
    if (origin === ORIGIN_USER) return true;
    if (origin === ORIGIN_NIGHT && kind === 'switch') return nightSwitchAllowed();
    return false;
}

function blockedResponse(kind) {
    return { error: BLOCKED, kind: kind };
}

function isBlockedResponse(response) {
    return !!(response && typeof response === 'object' && response.error === BLOCKED);
}

/* Which reads this poll should send. state remembers when each kind was last asked for, so the
   caller keeps one object per connection. Without companion mode every poll asks for all four. */
function readsDue(state, now = Date.now()) {
    const due = { getMapMarkers: true, getInfo: true, getTeamInfo: true, getTime: true };
    if (!enabled() || !state) return due;
    for (const kind of Object.keys(READ_GAP_MS)) {
        const last = state[kind] || 0;
        due[kind] = !last || now - last >= READ_GAP_MS[kind];
    }
    return due;
}

function markRead(state, kind, now = Date.now()) {
    if (state) state[kind] = now;
}

/* Player markers (type 1) carry each teammate's position; copy them into a cached team answer
   so the map and proximity features stay current between team polls. */
function moveTeamToMarkers(teamInfo, mapMarkers) {
    if (!teamInfo || !Array.isArray(teamInfo.members) || !mapMarkers || !Array.isArray(mapMarkers.markers)) return;
    const bySteamId = new Map();
    for (const marker of mapMarkers.markers) {
        if (marker && marker.type === 1 && marker.steamId !== undefined) bySteamId.set(`${marker.steamId}`, marker);
    }
    for (const member of teamInfo.members) {
        const marker = bySteamId.get(`${member.steamId}`);
        if (!marker) continue;
        member.x = marker.x;
        member.y = marker.y;
    }
}

/* Whether a failed connect may be tried again without a person pressing Retry.
   reason: 'refused' (401/403/423/429 on opening), 'silent' (opened but no answer),
   'serverDown' (the relay says the game server is down or the socket did not open). */
function mayAutoRetry(reason) {
    if (!enabled()) return true;
    return reason === 'serverDown';
}

/* Growing waits for the retries that are still allowed: 15 s, 30 s, 1, 2, 5, then 10 min. */
const RETRY_STEPS_MS = [15e3, 30e3, 60e3, 120e3, 300e3, 600e3];
function retryDelayMs(attempt) {
    const i = Math.max(0, Math.min(RETRY_STEPS_MS.length - 1, (attempt || 1) - 1));
    return RETRY_STEPS_MS[i];
}

/* Token renewal (and the push sign-up after it) runs only when a person signs in, never on a timer. */
function mayAutoRenewToken() {
    return !enabled();
}

/* Automatic camera scanning (camera alerts) sends a request every few seconds. */
function mayWatchCameras() {
    return !enabled();
}

module.exports = {
    ORIGIN_USER,
    ORIGIN_NIGHT,
    ORIGIN_AUTO,
    ORIGIN_COMMAND,
    READ_GAP_MS,
    BLOCKED,
    setOverride,
    enabled,
    nightSwitchAllowed,
    runAs,
    runAsUser,
    currentOrigin,
    isUserAction,
    mayWrite,
    blockedResponse,
    isBlockedResponse,
    readsDue,
    markRead,
    moveTeamToMarkers,
    mayAutoRetry,
    retryDelayMs,
    mayAutoRenewToken,
    mayWatchCameras
};
