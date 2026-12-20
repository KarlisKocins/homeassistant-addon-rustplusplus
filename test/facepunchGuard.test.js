/*
    Fewer calls to Facepunch (node --test): the lock after a 423, the gaps between token renewals
    and push sign-ups, and the longer wait before a second restart for a stall.
*/

const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert');

/* The stall restart tests run without read-only companion mode, which pauses instead. */
require('../src/util/companionMode.js').setOverride({ enabled: false });
const Fs = require('node:fs');
const Os = require('node:os');
const Path = require('node:path');

const STEAM_ID = '76561198000000001';
const GUILD = '123456789012345678';
const MEMBER = '222222222222222222';
const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 16, 12);

const dir = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'fpguard-'));
let fileCount = 0;
let files;

function stub(modulePath, exports) {
    const resolved = require.resolve(modulePath);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}

const fakeClient = {
    instances: { [GUILD]: {} },
    rustplusInstances: {},
    logs: [],
    sent: [],
    instance: { activeServer: null, serverList: {}, serverListLite: {}, channelId: { activity: 'chan' } },
    getInstance() { return this.instance; },
    intlGet: (guildId, id) => id,
    log(title, text) { this.logs.push(text); },
    users: { fetch: async (id) => ({ send: async (text) => fakeClient.sent.push({ id, text }) }) }
};

stub(Path.join(__dirname, '..', 'index.js'), { client: fakeClient, ha: { publishAccountHealth: () => {} } });
stub(Path.join(__dirname, '..', 'src', 'util', 'instanceUtils.js'), {
    readCredentialsFile: (guildId) => JSON.parse(files[guildId]),
    writeCredentialsFile: (guildId, credentials) => { files[guildId] = JSON.stringify(credentials); }
});

const Guard = require('../src/util/facepunchGuard.js');
const RustAccount = require('../src/util/rustAccount.js');
const TokenRenewal = require('../src/util/tokenRenewal.js');
const Watchdog = require('../src/util/reconnectWatchdog.js');

function freshGuard() {
    fileCount += 1;
    Guard.setFile(Path.join(dir, `guard-${fileCount}.json`));
    Guard.reset();
}

function rustToken(expiresInMs, now = Date.now()) {
    const payload = { steamId: STEAM_ID, version: 0, iss: 1700000000, exp: Math.floor((now + expiresInMs) / 1000) };
    return `${Buffer.from(JSON.stringify(payload)).toString('base64')}.c2ln`;
}

function refreshToken() {
    const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    return `${part({ typ: 'JWT' })}.${part({ iss: 'steam', sub: STEAM_ID, aud: ['web', 'renew'], exp: NOW / 1000 + 200 * 86400 })}.c2ln`;
}

function pushDeps(status) {
    const posts = [];
    return {
        posts,
        guard: Guard,
        fcmRegister: async () => ({ gcm: { androidId: '1', securityToken: '2' }, fcm: { token: 'T' } }),
        http: {
            post: async (url) => {
                posts.push(url);
                if (url.includes('exp.host')) return { data: { data: { expoPushToken: 'ExponentPushToken[x]' } } };
                if (status !== 200) {
                    const error = new Error(`Request failed with status code ${status}`);
                    error.response = { status };
                    throw error;
                }
                return { data: {} };
            }
        },
        startListeners: () => {}
    };
}

beforeEach(() => {
    freshGuard();
    files = { [GUILD]: JSON.stringify({ hoster: null }) };
    fakeClient.logs = [];
    fakeClient.sent = [];
});

after(() => {
    Guard.setFile(null);
    Fs.rmSync(dir, { recursive: true, force: true });
});

test('a 423 locks the account for a day, and the lock survives a restart', () => {
    assert.strictEqual(Guard.lockedUntil(STEAM_ID, NOW), 0);
    const until = Guard.markLocked(STEAM_ID, NOW);
    assert.strictEqual(until, NOW + Guard.LOCK_MS);
    Guard.reset(); /* as after a restart: only the file is left */
    assert.strictEqual(Guard.lockedUntil(STEAM_ID, NOW + HOUR), until);
    assert.strictEqual(Guard.lockedUntil(STEAM_ID, until), 0);
    assert.deepStrictEqual(Guard.mayRenewToken(STEAM_ID, NOW + HOUR), { ok: false, reason: 'locked', until });
    assert.strictEqual(Guard.mayRegisterPush(STEAM_ID, NOW + HOUR).reason, 'locked');
    assert.strictEqual(Guard.isLockError({ response: { status: 423 } }), true);
    assert.strictEqual(Guard.isLockError({ response: { status: 403 } }), false);
});

test('token renewals and push sign-ups keep their gaps', () => {
    Guard.markTokenRequest(STEAM_ID, NOW);
    assert.strictEqual(Guard.mayRenewToken(STEAM_ID, NOW + Guard.TOKEN_GAP_MS - 1).reason, 'recent');
    assert.strictEqual(Guard.mayRenewToken(STEAM_ID, NOW + Guard.TOKEN_GAP_MS).ok, true);
    Guard.markPushRequest(STEAM_ID, NOW);
    assert.strictEqual(Guard.mayRegisterPush(STEAM_ID, NOW + Guard.PUSH_GAP_MS - 1).reason, 'recent');
    assert.strictEqual(Guard.mayRegisterPush(STEAM_ID, NOW + Guard.PUSH_GAP_MS).ok, true);
});

test('automatic renewal asks Facepunch at most once per gap, and not while locked', async () => {
    files[GUILD] = JSON.stringify({ [STEAM_ID]: {
        discord_user_id: MEMBER, rustplus_auth_token: rustToken(-HOUR, NOW), steam_refresh_token: refreshToken()
    } });
    let calls = 0;
    const deps = {
        guard: Guard,
        now: () => NOW,
        renew: async () => { calls += 1; throw new Error('Facepunch did not answer'); }
    };
    assert.strictEqual(await TokenRenewal.renewAccount(fakeClient, GUILD, STEAM_ID, deps), 'failed');
    assert.strictEqual(calls, 1);

    /* The 6-hour retry passed, but the 12-hour gap has not. */
    deps.now = () => NOW + TokenRenewal.RETRY_AFTER_MS + 1;
    assert.strictEqual(await TokenRenewal.renewAccount(fakeClient, GUILD, STEAM_ID, deps), 'skipped');
    assert.strictEqual(calls, 1);

    deps.now = () => NOW + Guard.TOKEN_GAP_MS;
    assert.strictEqual(await TokenRenewal.renewAccount(fakeClient, GUILD, STEAM_ID, deps), 'failed');
    assert.strictEqual(calls, 2);

    Guard.markLocked(STEAM_ID, NOW + Guard.TOKEN_GAP_MS);
    deps.now = () => NOW + 2 * Guard.TOKEN_GAP_MS;
    assert.strictEqual(await TokenRenewal.renewAccount(fakeClient, GUILD, STEAM_ID, deps), 'skipped');
    assert.strictEqual(calls, 2);
    assert.ok(fakeClient.logs.some(l => l.includes('locked Rust+')));
});

test('a 423 on a new login says the account is locked and records the lock', async () => {
    const deps = pushDeps(423);
    const result = await RustAccount.addOrRefreshAccount(fakeClient, GUILD, { token: rustToken(14 * 24 * HOUR), steamId: STEAM_ID },
        MEMBER, deps);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.locked, true);
    assert.match(result.error, /locked Rust\+ for Steam account 76561198000000001 \(HTTP 423\)/);
    assert.ok(Guard.lockedUntil(STEAM_ID) > Date.now());
});

test('push sign-up again: once a day, skipped while locked, and a 423 sets the lock', async () => {
    files[GUILD] = JSON.stringify({ hoster: STEAM_ID, [STEAM_ID]: {
        gcm: { android_id: 'old' }, discord_user_id: MEMBER, rustplus_auth_token: rustToken(14 * 24 * HOUR)
    } });
    const ok = pushDeps(200);
    assert.strictEqual(await RustAccount.refreshPushRegistration(fakeClient, GUILD, STEAM_ID, ok), true);
    assert.strictEqual(await RustAccount.refreshPushRegistration(fakeClient, GUILD, STEAM_ID, ok), false);
    assert.strictEqual(ok.posts.length, 2, 'only the first sign-up reached Expo and Facepunch');

    freshGuard();
    const locked = pushDeps(423);
    assert.strictEqual(await RustAccount.refreshPushRegistration(fakeClient, GUILD, STEAM_ID, locked), false);
    assert.ok(Guard.lockedUntil(STEAM_ID) > Date.now());
    assert.ok(fakeClient.logs.some(l => l.includes('HTTP 423')));
});

test('a second stall restart within 3 hours waits an hour instead of 10 minutes', () => {
    const client = {
        activeRustplusInstances: { g: true },
        lastPollOkAt: { g: NOW },
        watchdogStartedAt: NOW,
        getInstance: () => ({ activeServer: 's', serverList: { s: { serverIp: '1.2.3.4', appPort: 1, steamId: '7656' } } }),
        log: () => {},
        intlGet: () => 'x'
    };
    const noExit = () => {};
    assert.strictEqual(Watchdog.stallCheck(client, NOW + Watchdog.STALL_MS, noExit, Guard), true);
    assert.strictEqual(Guard.lastStallRestartAt(), NOW + Watchdog.STALL_MS);

    /* After the restart: a fresh process, polls stalled again. */
    const later = NOW + Watchdog.STALL_MS;
    client.watchdogStartedAt = later;
    client.lastPollOkAt = { g: later };
    assert.strictEqual(Watchdog.stallCheck(client, later + Watchdog.STALL_MS, noExit, Guard), false);
    assert.strictEqual(Watchdog.stallCheck(client, later + Watchdog.STALL_AGAIN_MS, noExit, Guard), true);
});
