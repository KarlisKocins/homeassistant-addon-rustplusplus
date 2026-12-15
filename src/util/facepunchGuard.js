/*
    Keep the bot's calls to Facepunch's Rust+ account services rare.

    Since 14 Dec 2026 Facepunch locks Rust+ for a Steam ID (HTTP 423 on push/register, the phone
    app stuck at "enable push notifications") after several token requests in a short time, and
    nobody knows for how long. Every automatic call that asks Facepunch for something about the
    account (a new token, a push sign-up) goes through here first:

      - After a 423 the account is "locked" for LOCK_MS. No automatic token renewal and no push
        sign-up runs until then.
      - Automatic token renewals run at most once per TOKEN_GAP_MS per account, whatever asks for
        them (hourly check, relay refusal).
      - The push device is signed up again at most once per PUSH_GAP_MS per account.

    The state is kept in instances/facepunch-guard.json, so a restart does not reset it. It holds
    times only, no tokens.
*/

const Fs = require('node:fs');
const Path = require('node:path');

const LOCK_MS = 24 * 60 * 60 * 1000;
const TOKEN_GAP_MS = 12 * 60 * 60 * 1000;
const PUSH_GAP_MS = 24 * 60 * 60 * 1000;

const DEFAULT_FILE = Path.resolve(__dirname, '..', '..', 'instances', 'facepunch-guard.json');
let filePath = DEFAULT_FILE;

/* For tests. */
function setFile(path) {
    filePath = path || DEFAULT_FILE;
}

function read() {
    try {
        const data = JSON.parse(Fs.readFileSync(filePath, 'utf8'));
        return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    }
    catch (e) {
        return {};
    }
}

function write(data) {
    try {
        Fs.mkdirSync(Path.dirname(filePath), { recursive: true });
        Fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
    }
    catch (e) {
        /* Best effort: the limits still hold until the process restarts. */
    }
}

const memory = new Map();

function entry(steamId) {
    const key = `${steamId}`;
    const stored = read()[key];
    const cached = memory.get(key) || {};
    const merged = { ...(stored && typeof stored === 'object' ? stored : {}) };
    for (const [name, value] of Object.entries(cached)) {
        if (!(merged[name] >= value)) merged[name] = value;
    }
    return merged;
}

function update(steamId, changes) {
    const key = `${steamId}`;
    const data = read();
    const next = { ...entry(key), ...changes };
    data[key] = next;
    memory.set(key, next);
    write(data);
    return next;
}

/* When the lock ends (ms), or 0 when the account is not locked. */
function lockedUntil(steamId, now = Date.now()) {
    const until = Number(entry(steamId).lockedUntil) || 0;
    return until > now ? until : 0;
}

function markLocked(steamId, now = Date.now()) {
    return update(steamId, { lockedUntil: now + LOCK_MS, lockSeenAt: now }).lockedUntil;
}

/* Whether an HTTP error from Facepunch says the account's Rust+ is locked. */
function isLockError(error) {
    const status = error && error.response ? error.response.status : (error ? error.status : null);
    return status === 423;
}

/* Whether an automatic token renewal may run now. Returns { ok } or { ok: false, reason, until }. */
function mayRenewToken(steamId, now = Date.now()) {
    const locked = lockedUntil(steamId, now);
    if (locked) return { ok: false, reason: 'locked', until: locked };
    const last = Number(entry(steamId).lastTokenAt) || 0;
    if (last && now - last < TOKEN_GAP_MS) return { ok: false, reason: 'recent', until: last + TOKEN_GAP_MS };
    return { ok: true };
}

function markTokenRequest(steamId, now = Date.now()) {
    update(steamId, { lastTokenAt: now });
}

/* Whether the push device may be signed up again now. */
function mayRegisterPush(steamId, now = Date.now()) {
    const locked = lockedUntil(steamId, now);
    if (locked) return { ok: false, reason: 'locked', until: locked };
    const last = Number(entry(steamId).lastPushAt) || 0;
    if (last && now - last < PUSH_GAP_MS) return { ok: false, reason: 'recent', until: last + PUSH_GAP_MS };
    return { ok: true };
}

function markPushRequest(steamId, now = Date.now()) {
    update(steamId, { lastPushAt: now });
}

/* The add-on restarts itself when no Rust+ update finished for a while (reconnectWatchdog). Each
   restart is a new relay connection, so a restart soon after another one waits longer. */
function lastStallRestartAt() {
    return Number(entry('_stall').restartAt) || 0;
}

function markStallRestart(now = Date.now()) {
    update('_stall', { restartAt: now });
}

function formatTime(ms) {
    return new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

function reset() {
    memory.clear();
}

module.exports = {
    LOCK_MS,
    TOKEN_GAP_MS,
    PUSH_GAP_MS,
    setFile,
    reset,
    lockedUntil,
    markLocked,
    isLockError,
    mayRenewToken,
    markTokenRequest,
    mayRegisterPush,
    markPushRequest,
    lastStallRestartAt,
    markStallRestart,
    formatTime
};
