/*
    Automatic token renewal (node --test). The bot entry point and the credentials file are
    replaced by in-memory stand-ins; Steam and Facepunch by the renew stand-in.
*/

const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const Path = require('node:path');

const STEAM_ID = '76561198000000001';
const OTHER_ID = '76561198000000002';
const GUILD = '123456789012345678';
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 7);

let files = {};

function stub(modulePath, exports) {
    const resolved = require.resolve(modulePath);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}

const fakeClient = {
    instances: { [GUILD]: {} },
    sent: [],
    logs: [],
    intlGet: (guildId, id, vars) => `${id} ${JSON.stringify(vars || {})}`,
    log(title, text) { this.logs.push(text); },
    getInstance: () => ({ channelId: { activity: 'chan' } }),
    users: { fetch: async (id) => ({ send: async (text) => fakeClient.sent.push({ id, text }) }) }
};

stub(Path.join(__dirname, '..', 'index.js'), { client: fakeClient, ha: { publishAccountHealth: () => {} } });
stub(Path.join(__dirname, '..', 'src', 'util', 'instanceUtils.js'), {
    readCredentialsFile: (guildId) => JSON.parse(files[guildId]),
    writeCredentialsFile: (guildId, credentials) => { files[guildId] = JSON.stringify(credentials); }
});

const TokenRenewal = require('../src/util/tokenRenewal.js');
const RustRelay = require('../src/util/rustRelay.js');

function jwt(payload) {
    const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    return `${part({ typ: 'JWT', alg: 'EdDSA' })}.${part(payload)}.c2ln`;
}

function refreshToken({ sub = STEAM_ID, aud = ['web', 'renew', 'derive'], exp = (NOW + 200 * DAY) / 1000 } = {}) {
    return jwt({ iss: 'steam', sub, aud, exp });
}

function rustToken(expiresInMs) {
    const payload = { steamId: STEAM_ID, version: 0, iss: 1, exp: Math.floor((NOW + expiresInMs) / 1000) };
    return `${Buffer.from(JSON.stringify(payload)).toString('base64')}.c2ln`;
}

function stored() {
    return JSON.parse(files[GUILD])[STEAM_ID];
}

function setAccount(fields) {
    files[GUILD] = JSON.stringify({
        hoster: STEAM_ID,
        [STEAM_ID]: { discord_user_id: '42', rustplus_auth_token: rustToken(2 * DAY), ...fields }
    });
}

beforeEach(() => {
    fakeClient.sent = [];
    fakeClient.logs = [];
    RustRelay.resetConnectionState();
    setAccount({});
});

test('parseSteamRefreshToken reads sub, exp and audience; rejects junk', () => {
    const parsed = TokenRenewal.parseSteamRefreshToken(refreshToken());
    assert.deepStrictEqual(parsed, { steamId: STEAM_ID, expiresAt: (NOW + 200 * DAY) / 1000, web: true, renew: true });
    assert.strictEqual(TokenRenewal.parseSteamRefreshToken('nope'), null);
    assert.strictEqual(TokenRenewal.parseSteamRefreshToken('a.!!!.c'), null);
    assert.strictEqual(TokenRenewal.parseSteamRefreshToken(null), null);
});

test('enable stores a valid refresh token; status never returns it', () => {
    const token = refreshToken();
    const result = TokenRenewal.enable(GUILD, STEAM_ID, token, NOW);
    assert.deepStrictEqual(result, { ok: true, until: (NOW + 200 * DAY) / 1000 });
    assert.strictEqual(stored().steam_refresh_token, token);

    const state = TokenRenewal.status(stored());
    assert.deepStrictEqual(state, { enabled: true, webApp: false, until: (NOW + 200 * DAY) / 1000, lastError: null });
    assert.ok(!JSON.stringify(state).includes(token));
});

test('enable refuses access tokens, other accounts, expired tokens and unknown accounts', () => {
    assert.strictEqual(TokenRenewal.enable(GUILD, STEAM_ID, refreshToken({ aud: ['web'] }), NOW).ok, false);
    assert.strictEqual(TokenRenewal.enable(GUILD, STEAM_ID, refreshToken({ sub: OTHER_ID }), NOW).ok, false);
    assert.strictEqual(TokenRenewal.enable(GUILD, STEAM_ID, refreshToken({ exp: (NOW - DAY) / 1000 }), NOW).ok, false);
    assert.strictEqual(TokenRenewal.enable(GUILD, OTHER_ID, refreshToken({ sub: OTHER_ID }), NOW).ok, false);
    assert.strictEqual(stored().steam_refresh_token, undefined);
});

test('disable deletes the token and its markers', () => {
    setAccount({ steam_refresh_token: refreshToken(), steam_refresh_token_error: 'x', steam_refresh_token_retry_at: 1 });
    assert.strictEqual(TokenRenewal.disable(GUILD, STEAM_ID), true);
    const account = stored();
    assert.strictEqual(account.steam_refresh_token, undefined);
    assert.strictEqual(account.steam_refresh_token_error, undefined);
    assert.strictEqual(account.steam_refresh_token_retry_at, undefined);
    assert.strictEqual(TokenRenewal.disable(GUILD, STEAM_ID), false);
    assert.deepStrictEqual(TokenRenewal.status(account), { enabled: false, webApp: false, until: null, lastError: null });
});

test('renewAccount skips accounts that did not opt in, and tokens with time left', async () => {
    const renew = async () => { throw new Error('must not be called'); };
    assert.strictEqual(await TokenRenewal.renewAccount(fakeClient, GUILD, STEAM_ID, { renew, now: () => NOW }), 'skipped');

    setAccount({ steam_refresh_token: refreshToken(), rustplus_auth_token: rustToken(10 * DAY) });
    assert.strictEqual(await TokenRenewal.renewAccount(fakeClient, GUILD, STEAM_ID, { renew, now: () => NOW }), 'skipped');
});

test('renewAccount renews a token close to expiry and clears old errors', async () => {
    setAccount({ steam_refresh_token: refreshToken(), steam_refresh_token_error: 'old', steam_refresh_token_retry_at: NOW - 1 });
    const saves = [];
    const result = await TokenRenewal.renewAccount(fakeClient, GUILD, STEAM_ID, {
        now: () => NOW,
        renew: async (token) => { assert.strictEqual(token, stored().steam_refresh_token); return { token: 'NEW', steamId: STEAM_ID }; },
        saveAuthToken: (client, guildId, steamId, token) => { saves.push({ guildId, steamId, token }); return { ok: true }; }
    });
    assert.strictEqual(result, 'renewed');
    assert.deepStrictEqual(saves, [{ guildId: GUILD, steamId: STEAM_ID, token: 'NEW' }]);
    assert.strictEqual(stored().steam_refresh_token_error, undefined);
    assert.strictEqual(stored().steam_refresh_token_retry_at, undefined);
    assert.ok(stored().steam_refresh_token, 'the refresh token is kept');
});

test('renewAccount renews an expired or missing token', async () => {
    for (const fields of [{ rustplus_auth_token: rustToken(-DAY) }, { rustplus_auth_token: null }]) {
        setAccount({ steam_refresh_token: refreshToken(), ...fields });
        const result = await TokenRenewal.renewAccount(fakeClient, GUILD, STEAM_ID, {
            now: () => NOW,
            renew: async () => ({ token: 'NEW', steamId: STEAM_ID }),
            saveAuthToken: () => ({ ok: true })
        });
        assert.strictEqual(result, 'renewed');
    }
});

test('a temporary failure is stored with a retry time, told once, and not retried early', async () => {
    setAccount({ steam_refresh_token: refreshToken() });
    let calls = 0;
    const deps = {
        now: () => NOW,
        renew: async () => { calls++; throw new Error('Facepunch did not answer'); },
        saveAuthToken: () => ({ ok: true })
    };
    assert.strictEqual(await TokenRenewal.renewAccount(fakeClient, GUILD, STEAM_ID, deps), 'failed');
    assert.strictEqual(stored().steam_refresh_token_error, 'Facepunch did not answer');
    assert.ok(stored().steam_refresh_token_retry_at > NOW);
    assert.ok(stored().steam_refresh_token, 'kept for the next attempt');
    assert.strictEqual(fakeClient.sent.length, 1);
    assert.match(fakeClient.sent[0].text, /^tokenRenewalFailed/);

    assert.strictEqual(await TokenRenewal.renewAccount(fakeClient, GUILD, STEAM_ID, deps), 'skipped');
    assert.strictEqual(calls, 1);

    /* After the wait it tries again; the same error is not told twice. */
    deps.now = () => NOW + 7 * 60 * 60 * 1000;
    assert.strictEqual(await TokenRenewal.renewAccount(fakeClient, GUILD, STEAM_ID, deps), 'failed');
    assert.strictEqual(calls, 2);
    assert.strictEqual(fakeClient.sent.length, 1);
});

test('a refused refresh token is deleted and the owner told that renewal stopped', async () => {
    setAccount({ steam_refresh_token: refreshToken() });
    const result = await TokenRenewal.renewAccount(fakeClient, GUILD, STEAM_ID, {
        now: () => NOW,
        renew: async () => { throw new Error('Steam refused: AccessDenied'); },
        saveAuthToken: () => ({ ok: true })
    });
    assert.strictEqual(result, 'failed');
    assert.strictEqual(stored().steam_refresh_token, undefined);
    assert.match(fakeClient.sent[0].text, /^tokenRenewalStopped/);
    assert.deepStrictEqual(TokenRenewal.status(stored()).enabled, false);
    assert.match(TokenRenewal.status(stored()).lastError, /AccessDenied/);
});

test('a token of another account is not saved', async () => {
    setAccount({ steam_refresh_token: refreshToken() });
    let saved = false;
    const result = await TokenRenewal.renewAccount(fakeClient, GUILD, STEAM_ID, {
        now: () => NOW,
        renew: async () => ({ token: 'NEW', steamId: OTHER_ID }),
        saveAuthToken: () => { saved = true; return { ok: true }; }
    });
    assert.strictEqual(result, 'failed');
    assert.strictEqual(saved, false);
    assert.strictEqual(stored().steam_refresh_token, undefined, 'belongs to another account is permanent');
});

test('renewDueTokens goes over opted-in accounts only and never throws', async () => {
    files[GUILD] = JSON.stringify({
        hoster: STEAM_ID,
        [STEAM_ID]: { discord_user_id: '42', rustplus_auth_token: rustToken(DAY), steam_refresh_token: refreshToken() },
        [OTHER_ID]: { discord_user_id: '43', rustplus_auth_token: rustToken(DAY) }
    });
    const renewed = [];
    await TokenRenewal.renewDueTokens(fakeClient, {
        now: () => NOW,
        renew: async () => ({ token: 'NEW', steamId: STEAM_ID }),
        saveAuthToken: (client, guildId, steamId) => { renewed.push(steamId); return { ok: true }; }
    });
    assert.deepStrictEqual(renewed, [STEAM_ID]);
});

test('redact removes the refresh token and JWT-shaped text', () => {
    const token = refreshToken();
    assert.strictEqual(TokenRenewal.redact(`bad ${token} here`, token), 'bad [redacted] here');
    assert.strictEqual(TokenRenewal.redact(`other ${jwt({ a: 1 })}`, token), 'other [redacted]');
    assert.strictEqual(TokenRenewal.redact('AccessDenied', token), 'AccessDenied');
});

test('a failure whose message carries the token never stores, logs or sends it', async () => {
    const token = refreshToken();
    setAccount({ steam_refresh_token: token });
    await TokenRenewal.renewAccount(fakeClient, GUILD, STEAM_ID, {
        now: () => NOW,
        renew: async (t) => { throw new Error(`request failed: refresh_token=${t}`); },
        saveAuthToken: () => ({ ok: true })
    });
    assert.strictEqual(stored().steam_refresh_token_error, 'request failed: refresh_token=[redacted]');
    assert.ok(!JSON.stringify(fakeClient.sent).includes(token));
    assert.ok(!JSON.stringify(fakeClient.logs).includes(token));
});

test('web app renewal (rustplus_browser): kept profile instead of a Steam secret', async () => {
    assert.deepStrictEqual(TokenRenewal.enableFromLogin(GUILD, STEAM_ID, { webAppProfile: true }), { ok: true, until: null });
    assert.strictEqual(stored().webapp_renew, true);
    assert.strictEqual(stored().steam_refresh_token, undefined);
    assert.deepStrictEqual(TokenRenewal.status(stored()), { enabled: true, webApp: true, until: null, lastError: null });
    assert.strictEqual(TokenRenewal.enableFromLogin(GUILD, STEAM_ID, {}), null);

    /* Without the option, a web app account is not renewed (no browser). */
    const renew = async () => ({ token: 'NEW', steamId: STEAM_ID });
    const saveAuthToken = () => ({ ok: true });
    assert.strictEqual(await TokenRenewal.renewAccount(fakeClient, GUILD, STEAM_ID,
        { renew, saveAuthToken, now: () => NOW, webApp: false }), 'skipped');
    assert.strictEqual(await TokenRenewal.renewAccount(fakeClient, GUILD, STEAM_ID,
        { renew, saveAuthToken, now: () => NOW, webApp: true }), 'renewed');
});

test('with the web app, an account with only a Steam refresh token is not renewed the old way', async () => {
    setAccount({ steam_refresh_token: refreshToken() });
    const renew = async () => { throw new Error('must not be called'); };
    assert.strictEqual(await TokenRenewal.renewAccount(fakeClient, GUILD, STEAM_ID,
        { renew, now: () => NOW, webApp: true }), 'skipped');
});

test('a web app renewal that needs a QR login again stops renewal and tells the owner', async () => {
    setAccount({ webapp_renew: true });
    const result = await TokenRenewal.renewAccount(fakeClient, GUILD, STEAM_ID, {
        now: () => NOW, webApp: true,
        renew: async () => { throw new Error('Steam asks for a new login (QR code). Log in again.'); }
    });
    assert.strictEqual(result, 'failed');
    assert.strictEqual(stored().webapp_renew, undefined);
    assert.ok(fakeClient.sent.some(m => /tokenRenewalStopped/.test(m.text)));
});
