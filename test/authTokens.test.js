/*
    saveAuthToken / getAccountHealth / notifyOwner (node --test). The bot entry point and the
    credentials file are replaced by in-memory stand-ins so nothing boots and nothing is written.
*/

const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const Path = require('node:path');

const STEAM_ID = '76561198000000001';
const GUILD = '123456789012345678';

let files;
let published;
let reconnects;

function stub(modulePath, exports) {
    const resolved = require.resolve(modulePath);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}

const fakeClient = {
    instances: { [GUILD]: {} },
    rustplusInstances: {},
    activeRustplusInstances: {},
    rustplusReconnectTimers: {},
    logs: [],
    sent: [],
    instance: { activeServer: null, serverList: {}, serverListLite: {}, channelId: { activity: 'chan' } },
    getInstance() { return this.instance; },
    intlGet: (guildId, id, vars) => `${id} ${JSON.stringify(vars || {})}`,
    log(title, text) { this.logs.push(text); },
    users: {
        fetch: async (id) => ({
            send: async (text) => {
                if (fakeClient.dmFails) throw new Error('Cannot send messages to this user');
                fakeClient.sent.push({ id, text });
            }
        })
    }
};

stub(Path.join(__dirname, '..', 'index.js'), {
    client: fakeClient,
    ha: { publishAccountHealth: (steamId, health) => published.push({ steamId, health }) }
});
stub(Path.join(__dirname, '..', 'src', 'util', 'instanceUtils.js'), {
    readCredentialsFile: (guildId) => JSON.parse(files[guildId]),
    writeCredentialsFile: (guildId, credentials) => { files[guildId] = JSON.stringify(credentials); }
});

const AuthTokens = require('../src/util/authTokens.js');
const RustRelay = require('../src/util/rustRelay.js');

function makeToken(expiresInMs, steamId = STEAM_ID) {
    const payload = { steamId, version: 0, iss: 1, exp: Math.floor((Date.now() + expiresInMs) / 1000) };
    return `${Buffer.from(JSON.stringify(payload)).toString('base64')}.c2ln`;
}

function stored() {
    return JSON.parse(files[GUILD]);
}

beforeEach(() => {
    RustRelay.resetConnectionState();
    published = [];
    reconnects = [];
    fakeClient.sent = [];
    fakeClient.logs = [];
    fakeClient.dmFails = false;
    fakeClient.instance = { activeServer: null, serverList: {}, serverListLite: {}, channelId: { activity: 'chan' } };
    fakeClient.rustplusInstances = {};
    files = {
        [GUILD]: JSON.stringify({
            hoster: STEAM_ID,
            [STEAM_ID]: { gcm: {}, discord_user_id: 'user-1' }
        })
    };
});

test('saveAuthToken stores a valid token, clears blocks and publishes health', () => {
    RustRelay.markAuthBlocked(RustRelay.stateKey(GUILD, 'srv', STEAM_ID), 'rejected');
    const token = makeToken(10 * 86400_000);

    const result = AuthTokens.saveAuthToken(fakeClient, GUILD, STEAM_ID, encodeURIComponent(token));
    assert.strictEqual(result.ok, true);
    assert.strictEqual(stored()[STEAM_ID].rustplus_auth_token, token);
    assert.strictEqual(RustRelay.isAuthRejected(GUILD, STEAM_ID), false);
    assert.strictEqual(published.at(-1).health.status, 'ok');
    assert.strictEqual(published.at(-1).health.problem, false);
});

test('saveAuthToken rejects garbage, another account, expired tokens and unknown accounts', () => {
    const before = files[GUILD];
    assert.match(AuthTokens.saveAuthToken(fakeClient, GUILD, STEAM_ID, 'nope').error, /Invalid/);
    assert.match(AuthTokens.saveAuthToken(fakeClient, GUILD, STEAM_ID, makeToken(1e6, '76561198000000009')).error, /belongs to/);
    assert.match(AuthTokens.saveAuthToken(fakeClient, GUILD, STEAM_ID, makeToken(-1e6)).error, /expired/);
    assert.match(AuthTokens.saveAuthToken(fakeClient, GUILD, '76561198000000002', makeToken(1e6, '76561198000000002')).error, /No FCM/);
    assert.match(AuthTokens.saveAuthToken(fakeClient, GUILD, 'hoster', makeToken(1e6)).error, /17-digit/);
    assert.strictEqual(files[GUILD], before, 'nothing may be written on failure');
});

test('getAccountHealth reports missing, expiring, expired and rejected', () => {
    assert.strictEqual(AuthTokens.getAccountHealth(GUILD, STEAM_ID).status, 'missing');
    assert.strictEqual(AuthTokens.getAccountHealth(GUILD, STEAM_ID).problem, true);

    const credentials = stored();
    credentials[STEAM_ID].rustplus_auth_token = makeToken(86400_000);
    files[GUILD] = JSON.stringify(credentials);
    assert.deepStrictEqual(
        [AuthTokens.getAccountHealth(GUILD, STEAM_ID).status, AuthTokens.getAccountHealth(GUILD, STEAM_ID).problem],
        ['expiring', false]);

    credentials[STEAM_ID].rustplus_auth_token = makeToken(-1000);
    files[GUILD] = JSON.stringify(credentials);
    assert.strictEqual(AuthTokens.getAccountHealth(GUILD, STEAM_ID).status, 'expired');

    credentials[STEAM_ID].rustplus_auth_token = makeToken(10 * 86400_000);
    files[GUILD] = JSON.stringify(credentials);
    RustRelay.markAuthBlocked(RustRelay.stateKey(GUILD, 'srv', STEAM_ID), 'rejected');
    const health = AuthTokens.getAccountHealth(GUILD, STEAM_ID);
    assert.deepStrictEqual([health.rejected, health.problem], [true, true]);
});

test('listAccounts skips the hoster key and never exposes the token', () => {
    AuthTokens.saveAuthToken(fakeClient, GUILD, STEAM_ID, makeToken(10 * 86400_000));
    const accounts = AuthTokens.listAccounts(GUILD);
    assert.strictEqual(accounts.length, 1);
    assert.strictEqual(accounts[0].steamId, STEAM_ID);
    assert.strictEqual(accounts[0].hoster, true);
    assert.ok(!JSON.stringify(accounts).includes('rustplus_auth_token'));
    assert.ok(!JSON.stringify(accounts).includes(stored()[STEAM_ID].rustplus_auth_token));
});

test('notifyOwner messages once per token and severity, and a new token re-arms it', async () => {
    AuthTokens.saveAuthToken(fakeClient, GUILD, STEAM_ID, makeToken(86400_000));

    assert.strictEqual(await AuthTokens.notifyOwner(fakeClient, GUILD, STEAM_ID, 'expiring'), true);
    assert.strictEqual(await AuthTokens.notifyOwner(fakeClient, GUILD, STEAM_ID, 'expiring'), false);
    assert.strictEqual(fakeClient.sent.length, 1);
    assert.strictEqual(fakeClient.sent[0].id, 'user-1');

    assert.strictEqual(await AuthTokens.notifyOwner(fakeClient, GUILD, STEAM_ID, 'rejected'), true);
    assert.strictEqual(await AuthTokens.notifyOwner(fakeClient, GUILD, STEAM_ID, 'expiring'), false);

    AuthTokens.saveAuthToken(fakeClient, GUILD, STEAM_ID, makeToken(2 * 86400_000));
    assert.strictEqual(await AuthTokens.notifyOwner(fakeClient, GUILD, STEAM_ID, 'expiring'), true);
    assert.ok(!fakeClient.sent.some(m => m.text.includes('c2ln')), 'the token is never put in a message');
});

test('checkAllTokens warns about expiring tokens only', async () => {
    AuthTokens.saveAuthToken(fakeClient, GUILD, STEAM_ID, makeToken(10 * 86400_000));
    await AuthTokens.checkAllTokens(fakeClient);
    assert.strictEqual(fakeClient.sent.length, 0);

    AuthTokens.saveAuthToken(fakeClient, GUILD, STEAM_ID, makeToken(86400_000));
    await AuthTokens.checkAllTokens(fakeClient);
    await AuthTokens.checkAllTokens(fakeClient);
    assert.strictEqual(fakeClient.sent.length, 1);
});

test('reconnectAfterTokenChange restarts a connection that was waiting for the token', () => {
    const rustplus = {
        playerId: STEAM_ID,
        websocket: null,
        team: { leaderSteamId: 'someone-else' },
        connect() { reconnects.push('connect'); }
    };
    fakeClient.rustplusInstances[GUILD] = rustplus;
    AuthTokens.saveAuthToken(fakeClient, GUILD, STEAM_ID, makeToken(10 * 86400_000));
    assert.deepStrictEqual(reconnects, ['connect']);

    rustplus.websocket = {};
    AuthTokens.saveAuthToken(fakeClient, GUILD, STEAM_ID, makeToken(11 * 86400_000));
    assert.deepStrictEqual(reconnects, ['connect'], 'a live connection is left alone');
});

test('a failed DM falls back to the activity channel, and a total failure is retried next time', async () => {
    const channelPosts = [];
    stub(Path.join(__dirname, '..', 'src', 'discordTools', 'discordMessages.js'), {
        sendMessage: async (guildId, content, interaction, channelId) => {
            if (fakeClient.channelFails) throw new Error('Missing Access');
            channelPosts.push({ content, channelId });
        }
    });
    AuthTokens.saveAuthToken(fakeClient, GUILD, STEAM_ID, makeToken(86400_000));

    fakeClient.dmFails = true;
    fakeClient.channelFails = true;
    assert.strictEqual(await AuthTokens.notifyOwner(fakeClient, GUILD, STEAM_ID, 'expiring'), false);
    assert.strictEqual(stored()[STEAM_ID].rustplus_auth_token_notified, undefined, 'not marked as sent');

    fakeClient.channelFails = false;
    assert.strictEqual(await AuthTokens.notifyOwner(fakeClient, GUILD, STEAM_ID, 'expiring'), true);
    assert.match(channelPosts[0].content.content, /^<@user-1> /);
    assert.strictEqual(channelPosts[0].channelId, 'chan');
    assert.strictEqual(await AuthTokens.notifyOwner(fakeClient, GUILD, STEAM_ID, 'expiring'), false);
});

test('checkAllTokens sends the missing notice once, only for accounts with a paired server', async () => {
    await AuthTokens.checkAllTokens(fakeClient);
    assert.strictEqual(fakeClient.sent.length, 0, 'nothing paired yet, nothing blocked');

    fakeClient.instance.serverList['10.0.0.1-28082'] = { steamId: STEAM_ID };
    await AuthTokens.checkAllTokens(fakeClient);
    await AuthTokens.checkAllTokens(fakeClient);
    assert.strictEqual(fakeClient.sent.length, 1);
    assert.match(fakeClient.sent[0].text, /tokenMissing/);
});

test('validateAuthToken checks without writing anything', () => {
    const before = files[GUILD];
    assert.strictEqual(AuthTokens.validateAuthToken(STEAM_ID, makeToken(1e6)).ok, true);
    assert.match(AuthTokens.validateAuthToken(STEAM_ID, makeToken(-1e6)).error, /expired/);
    assert.strictEqual(files[GUILD], before);
});

test('request-supplied account ids cannot reach Object.prototype', () => {
    for (const evil of ['__proto__', 'constructor', 'prototype', 'toString']) {
        assert.strictEqual(AuthTokens.saveAuthToken(fakeClient, GUILD, evil, makeToken(1e9)).ok, false);
    }
    assert.strictEqual(AuthTokens.getAccountHealth(GUILD, '__proto__').status, 'missing');
    assert.strictEqual(({}).rustplus_auth_token, undefined);
});

test('a refused token is renewed at once when automatic renewal is on', async () => {
    const AuthTokens = require('../src/util/authTokens.js');
    const calls = [];
    const client = { log: () => { }, intlGet: () => 'x', getInstance: () => ({}) };
    await AuthTokens.onRelayBlocked(client, 'g', '7656', { relayReason: 'rejected' },
        { renewAccount: async (...args) => { calls.push(args.slice(1)); return 'renewed'; } });
    assert.deepStrictEqual(calls, [['g', '7656']]);
});

test('a refused token is renewed at most once per 6 hours', async () => {
    const AuthTokens = require('../src/util/authTokens.js');
    let renewals = 0;
    let t = 1000000000;
    const client = { log: () => { }, intlGet: () => 'x', getInstance: () => ({}) };
    const deps = { now: () => t, renewAccount: async () => { renewals++; return 'renewed'; } };
    await AuthTokens.onRelayBlocked(client, 'g2', '7657', { relayReason: 'rejected' }, deps);
    t += 5000;
    await AuthTokens.onRelayBlocked(client, 'g2', '7657', { relayReason: 'rejected' }, { ...deps, renewAccount: async () => { renewals++; return 'renewed'; } }).catch(() => { });
    assert.strictEqual(renewals, 1);
    t += 5 * 60 * 60 * 1000;
    await AuthTokens.onRelayBlocked(client, 'g2', '7657', { relayReason: 'rejected' }, deps).catch(() => { });
    assert.strictEqual(renewals, 1);
    t += 61 * 60 * 1000;
    await AuthTokens.onRelayBlocked(client, 'g2', '7657', { relayReason: 'rejected' }, deps);
    assert.strictEqual(renewals, 2);
});
