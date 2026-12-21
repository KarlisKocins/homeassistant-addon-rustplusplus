/*
    Pairing, alarms and other Rust+ notifications through the official Rust+ web app
    (option rustplus_browser).

    The web app cannot receive push notifications in a headless browser. Facepunch also keeps
    every notification of an account in its notification history, which the web app itself reads:
        POST https://api.facepunch.com/companion/api/history/read   { AuthToken }
        -> [ { notificationId, date, serverId, title, body, data, channel } ]
    data is the same JSON text a push notification carries as its body (for a pairing: type,
    ip, port, id, name, playerId, playerToken, entityId, entityName, entityType). channel:
        1001 pairing   1002 team login   1003 player death   1004 alarm
    (1001 as Rust+ Desktop reads it; 1002-1004 as the web app's notification settings name them.)

    Every account's history is read every POLL_MS from inside the web app page (so the request is
    the web app's own), and each entry not seen before is handed to the same code the push
    listeners used (FcmListener / FcmListenerLite), shaped like a push notification.

    The newest entry handled per account is kept in instances/webapp-notifications.json, so a
    restart neither replays old entries nor loses ones that arrived while the bot was down. An
    account seen for the first time starts from "now": older history is not replayed.
*/

const Fs = require('fs');
const Path = require('path');

const BrowserRelay = require('./browserRelay.js');

const API_BASE = 'https://api.facepunch.com/companion';
const POLL_MS = 15 * 1000;
const MAX_BACKOFF_MS = 10 * 60 * 1000;
const LOCKED_PAUSE_MS = 60 * 60 * 1000;
/* Entries of a first poll that are this new are still handled (paired just before the start). */
const FIRST_POLL_GRACE_MS = 2 * 60 * 1000;
const MAX_SEEN = 500;

const CHANNELS = { 1001: 'pairing', 1002: 'team', 1003: 'player', 1004: 'alarm' };

const watchers = new Map();
let stateCache = null;

function statePath() {
    return process.env.RPP_WEBAPP_NOTIFICATION_STATE ||
        Path.join(__dirname, '..', '..', 'instances', 'webapp-notifications.json');
}

function readState() {
    if (stateCache) return stateCache;
    try {
        stateCache = JSON.parse(Fs.readFileSync(statePath(), 'utf8')) || {};
    }
    catch (e) {
        stateCache = {};
    }
    return stateCache;
}

function writeState() {
    try {
        Fs.writeFileSync(statePath(), JSON.stringify(stateCache || {}, null, 2));
    }
    catch (e) { /* kept in memory; a restart starts from now */ }
}

function keyOf(guildId, steamId) {
    return `${guildId}:${steamId}`;
}

function entryTime(entry) {
    const ms = Date.parse(entry && entry.date);
    return Number.isFinite(ms) ? ms : 0;
}

function entryId(entry) {
    if (entry && entry.notificationId !== undefined && entry.notificationId !== null) return `${entry.notificationId}`;
    return `${entry && entry.date}|${entry && entry.channel}|${entry && entry.serverId}|${entry && entry.data}`;
}

/* A history entry as the push listeners receive a notification: { appData: [{ key, value }] }.
   null when the channel is not one the bot handles. */
function toPushData(entry) {
    const channelId = CHANNELS[entry && entry.channel];
    if (!channelId) return null;
    let body = typeof entry.data === 'string' && entry.data.length > 0 ? entry.data : '{}';
    try {
        JSON.parse(body);
    }
    catch (e) {
        body = '{}';
    }
    return {
        appData: [
            { key: 'title', value: entry.title || '' },
            { key: 'message', value: entry.body || '' },
            { key: 'channelId', value: channelId },
            { key: 'body', value: body }
        ]
    };
}

/*
    Which entries of a history answer are new for an account. state: { lastTime, seen: [ids] }
    (changed in place). Returns them oldest first.
*/
function pickNew(entries, state, now = Date.now()) {
    if (!Array.isArray(entries)) return [];
    const first = !state.lastTime;
    const since = first ? now - FIRST_POLL_GRACE_MS : state.lastTime;
    const seen = new Set(state.seen || []);

    const fresh = entries
        .filter(entry => entry && typeof entry === 'object')
        .filter(entry => entryTime(entry) >= since && !seen.has(entryId(entry)))
        .sort((a, b) => entryTime(a) - entryTime(b));

    for (const entry of fresh) seen.add(entryId(entry));
    const newest = Math.max(state.lastTime || 0, ...entries.map(entryTime).filter(t => t <= now + 60000), first ? now : 0);
    state.lastTime = newest;
    /* Keep only ids at or after lastTime minus a minute: older ones can no longer pass the filter. */
    const keep = entries.filter(entry => entryTime(entry) >= newest - 60000).map(entryId);
    state.seen = [...new Set([...keep, ...fresh.map(entryId)])].slice(-MAX_SEEN);
    return fresh;
}

/* Read the history from inside the web app page. Resolves { status, entries }. */
async function readHistoryInWebApp(authToken, deps = {}) {
    const relay = deps.browserRelay || BrowserRelay.getShared();
    const page = await relay.getPage();
    return page.evaluate(async ({ url, token }) => {
        const response = await fetch(url, {
            method: 'POST',
            headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify({ AuthToken: token })
        });
        let entries = null;
        if (response.ok) {
            try { entries = await response.json(); } catch (e) { entries = null; }
        }
        return { status: response.status, entries };
    }, { url: `${deps.apiBase || API_BASE}/api/history/read`, token: authToken });
}

function defaultReadToken(guildId, steamId) {
    const credentials = require('./instanceUtils.js').readCredentialsFile(guildId);
    /* undefined: the account is gone; null: it has no token right now. */
    if (!credentials || !Object.hasOwn(credentials, steamId)) return undefined;
    return credentials[steamId].rustplus_auth_token || null;
}

/*
    Start (or retarget) reading the history of one account. onData(pushData) is the push
    listener's handler. deps (tests): read(token), readToken(guildId, steamId), now(), schedule.
*/
function watch(client, guildId, steamId, onData, deps = {}) {
    const key = keyOf(guildId, steamId);
    const existing = watchers.get(key);
    if (existing) {
        existing.onData = onData;
        return existing;
    }

    const watcher = { key, guildId, steamId, onData, timer: null, failures: 0, stopped: false, lastError: null };
    watchers.set(key, watcher);
    const log = (text, level = 'info') => client.log('Rust+ web app', `GuildID: ${guildId}, SteamID: ${steamId}, ${text}`, level);
    const read = deps.read || ((token) => readHistoryInWebApp(token, deps));
    const readToken = deps.readToken || defaultReadToken;
    const now = deps.now || Date.now;
    const schedule = deps.schedule || ((fn, ms) => setTimeout(fn, ms));

    log('reading pairing, alarms and notifications from the Rust+ notification history.');

    const poll = async () => {
        if (watcher.stopped) return;
        let delay = POLL_MS;
        try {
            const token = readToken(guildId, steamId);
            if (!token) {
                /* The account was removed or has no token yet. */
                if (token === undefined) {
                    stop(guildId, steamId);
                    return;
                }
                throw new Error('no Rust+ token');
            }
            const result = await read(token);
            if (result.status === 423) {
                delay = LOCKED_PAUSE_MS;
                throw new Error('Facepunch has locked Rust+ for this account (HTTP 423); pausing for an hour');
            }
            if (result.status !== 200 || !Array.isArray(result.entries)) {
                throw new Error(`notification history answered HTTP ${result.status}`);
            }

            const state = readState();
            state[watcher.key] = state[watcher.key] || {};
            const fresh = pickNew(result.entries, state[watcher.key], now());
            writeState();

            for (const entry of fresh) {
                const data = toPushData(entry);
                if (!data) {
                    log(`notification on channel ${entry.channel} not handled.`);
                    continue;
                }
                try {
                    await watcher.onData(data);
                }
                catch (e) {
                    log(`handling a notification failed: ${e.message}`, 'error');
                }
            }
            if (watcher.failures > 0) log('notification history readable again.');
            watcher.failures = 0;
            watcher.lastError = null;
        }
        catch (e) {
            watcher.failures += 1;
            if (delay === POLL_MS) delay = Math.min(MAX_BACKOFF_MS, POLL_MS * Math.pow(2, Math.min(watcher.failures, 6)));
            /* Say it when it starts or changes, not on every retry. */
            if (e.message !== watcher.lastError) log(`could not read the notification history: ${e.message}`, 'warn');
            watcher.lastError = e.message;
        }
        if (!watcher.stopped) watcher.timer = schedule(poll, delay);
    };

    watcher.timer = schedule(poll, deps.firstDelayMs !== undefined ? deps.firstDelayMs : 2000);
    return watcher;
}

function stop(guildId, steamId) {
    const watcher = watchers.get(keyOf(guildId, steamId));
    if (!watcher) return false;
    watcher.stopped = true;
    if (watcher.timer) clearTimeout(watcher.timer);
    watchers.delete(watcher.key);
    return true;
}

function stopAll() {
    for (const watcher of [...watchers.values()]) stop(watcher.guildId, watcher.steamId);
}

module.exports = {
    API_BASE,
    POLL_MS,
    CHANNELS,
    watch,
    stop,
    stopAll,
    pickNew,
    toPushData,
    readHistoryInWebApp,
    _resetState: () => { stateCache = null; },
    _watchers: watchers
};
