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
    the web app's own). The web app itself reads it at most once every 120 seconds; reading more
    often gets HTTP 429. Each entry not seen before is handed to the same code the push
    listeners used (FcmListener / FcmListenerLite), shaped like a push notification.

    The newest entry handled per account is kept in instances/webapp-notifications.json, so a
    restart neither replays old entries nor loses ones that arrived while the bot was down. For an
    account read for the first time only what is new is handled, plus the pairings made since its
    login: the first reads after a login can fail, and pairing again in game should not be needed.
*/

const Fs = require('fs');
const Path = require('path');

const BrowserRelay = require('./browserRelay.js');

const API_BASE = 'https://api.facepunch.com/companion';
const POLL_MS = 2 * 60 * 1000;
/* In the page: one request. Outside: the page has to answer at all, else the browser is restarted. */
const REQUEST_TIMEOUT_MS = 30 * 1000;
const PAGE_ANSWER_TIMEOUT_MS = 60 * 1000;
/* Starting Chromium and loading the web app takes a while on a small machine. */
const PAGE_OPEN_TIMEOUT_MS = 3 * 60 * 1000;
const HANDLE_TIMEOUT_MS = 60 * 1000;
const MAX_BACKOFF_MS = 10 * 60 * 1000;
const LOCKED_PAUSE_MS = 60 * 60 * 1000;
/* Entries of a first poll that are this new are still handled (paired just before the start). */
const FIRST_POLL_GRACE_MS = 2 * 60 * 1000;
/* A first read goes back at most this far for pairings made since the login. */
const FIRST_POLL_PAIRING_MS = 7 * 24 * 60 * 60 * 1000;
/* The same failure is logged again after this long, so a silent log means it works. */
const REPEAT_LOG_MS = 30 * 60 * 1000;
const PAIRING_CHANNEL = 1001;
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
    (changed in place). loginTime: when the account logged in (ms, 0 unknown). Returns them oldest
    first.
*/
function pickNew(entries, state, now = Date.now(), loginTime = 0) {
    if (!Array.isArray(entries)) return [];
    const first = !state.lastTime;
    const since = first ? now - FIRST_POLL_GRACE_MS : state.lastTime;
    const pairingSince = first && loginTime > 0 ?
        Math.min(since, Math.max(loginTime, now - FIRST_POLL_PAIRING_MS)) : since;
    const seen = new Set(state.seen || []);

    const fresh = entries
        .filter(entry => entry && typeof entry === 'object')
        .filter(entry => entryTime(entry) >= (entry.channel === PAIRING_CHANNEL ? pairingSince : since) &&
            !seen.has(entryId(entry)))
        .sort((a, b) => entryTime(a) - entryTime(b));

    for (const entry of fresh) seen.add(entryId(entry));
    /* From Facepunch's own times where there are any, so a wrong clock here loses nothing. */
    const times = entries.filter(entry => entry && typeof entry === 'object').map(entryTime).filter(t => t <= now + 60000);
    const newest = Math.max(state.lastTime || 0, ...times) || since;
    state.lastTime = newest;
    /* Keep only ids at or after lastTime minus a minute: older ones can no longer pass the filter. */
    const keep = entries.filter(entry => entry && entryTime(entry) >= newest - 60000).map(entryId);
    state.seen = [...new Set([...keep, ...fresh.map(entryId)])].slice(-MAX_SEEN);
    return fresh;
}

function withTimeout(promise, ms, message) {
    let timer = null;
    const timeout = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error(message), { timedOut: true })), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/*
    Read the history from inside the web app page. Resolves { status, entries, retryAfter }
    (retryAfter: the Retry-After header or null). A page that does not answer at all has hung, and
    the browser is restarted.
*/
async function readHistoryInWebApp(authToken, deps = {}) {
    const relay = deps.browserRelay || BrowserRelay.getShared();
    const page = await withTimeout(relay.getPage(), deps.pageOpenTimeoutMs || PAGE_OPEN_TIMEOUT_MS,
        'the Rust+ web app page did not open in time');
    const answer = page.evaluate(async ({ url, token, timeoutMs }) => {
        const response = await fetch(url, {
            method: 'POST',
            signal: AbortSignal.timeout(timeoutMs),
            headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify({ AuthToken: token })
        });
        let entries = null;
        if (response.ok) {
            try { entries = await response.json(); } catch (e) { entries = null; }
        }
        return { status: response.status, entries, retryAfter: response.headers.get('Retry-After') };
    }, {
        url: `${deps.apiBase || API_BASE}/api/history/read`,
        token: authToken,
        timeoutMs: deps.requestTimeoutMs || REQUEST_TIMEOUT_MS
    });
    try {
        return await withTimeout(answer, deps.pageAnswerTimeoutMs || PAGE_ANSWER_TIMEOUT_MS,
            'the Rust+ web app page stopped answering; restarting the browser');
    }
    catch (e) {
        if (e.timedOut) {
            answer.catch(() => { /* ends when the browser does */ });
            await relay.restart(page);
        }
        throw e;
    }
}

/* Retry-After (seconds or a date) as milliseconds from now, or 0. */
function retryAfterMs(value, now = Date.now()) {
    if (value === null || value === undefined || value === '') return 0;
    const seconds = Number(value);
    const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now;
    return Number.isFinite(ms) && ms > 0 ? Math.min(ms, LOCKED_PAUSE_MS) : 0;
}

/* When the account logged in, from its token (ms, 0 unknown). */
function loginTimeOf(token) {
    const parsed = require('./rustRelay.js').parseAuthToken(token);
    return parsed && parsed.issuedAt ? parsed.issuedAt * 1000 : 0;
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

    const watcher = { key, guildId, steamId, onData, timer: null, failures: 0, stopped: false,
        lastError: null, lastErrorAt: 0, read: false };
    watchers.set(key, watcher);
    const log = (text, level = 'info') => client.log('Rust+ web app', `GuildID: ${guildId}, SteamID: ${steamId}, ${text}`, level);
    const read = deps.read || ((token) => readHistoryInWebApp(token, deps));
    const readToken = deps.readToken || defaultReadToken;
    const now = deps.now || Date.now;
    const schedule = deps.schedule || ((fn, ms) => setTimeout(fn, ms));

    log(`reading pairing, alarms and notifications from the Rust+ notification history ` +
        `every ${POLL_MS / 1000} seconds.`);

    const poll = async () => {
        if (watcher.stopped) return;
        let delay = POLL_MS;
        let pause = 0;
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
                pause = LOCKED_PAUSE_MS;
                throw new Error('Facepunch has locked Rust+ for this account (HTTP 423); pausing for an hour');
            }
            if (result.status !== 200) {
                pause = retryAfterMs(result.retryAfter, now());
                throw new Error(`notification history answered HTTP ${result.status}`);
            }
            if (!Array.isArray(result.entries)) throw new Error('notification history answered without a list');

            const state = readState();
            state[watcher.key] = state[watcher.key] || {};
            const fresh = pickNew(result.entries, state[watcher.key], now(), loginTimeOf(token));
            writeState();

            for (const entry of fresh) {
                const data = toPushData(entry);
                if (!data) {
                    log(`notification on channel ${entry.channel} not handled.`);
                    continue;
                }
                try {
                    /* One after the other: a device paired right after its server needs the server. */
                    await withTimeout(Promise.resolve(watcher.onData(data)), HANDLE_TIMEOUT_MS, 'it took too long');
                }
                catch (e) {
                    log(`handling a notification failed: ${e.message}`, 'error');
                }
            }
            if (!watcher.read) {
                log(`notification history read: ${result.entries.length} notifications, ${fresh.length} new.`);
            }
            else if (watcher.failures > 0) {
                log('notification history readable again.');
            }
            watcher.read = true;
            watcher.failures = 0;
            watcher.lastError = null;
        }
        catch (e) {
            watcher.failures += 1;
            const backoff = Math.min(MAX_BACKOFF_MS, POLL_MS * Math.pow(2, Math.min(watcher.failures - 1, 6)));
            delay = Math.max(backoff, pause);
            /* Say it when it starts or changes and every half hour, not on every retry. The first
               line only: the rest is a stack trace from the page. */
            const reason = `${e.message}`.split('\n')[0];
            if (reason !== watcher.lastError || now() - watcher.lastErrorAt >= REPEAT_LOG_MS) {
                log(`could not read the notification history: ${reason} ` +
                    `(attempt ${watcher.failures}, next in ${Math.round(delay / 1000)} seconds)`, 'warn');
                watcher.lastErrorAt = now();
            }
            watcher.lastError = reason;
        }
        if (!watcher.stopped) watcher.timer = schedule(poll, delay);
    };

    watcher.timer = schedule(poll, deps.firstDelayMs !== undefined ? deps.firstDelayMs :
        2000 + (watchers.size - 1) * 5000);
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
    retryAfterMs,
    _resetState: () => { stateCache = null; },
    _watchers: watchers
};
