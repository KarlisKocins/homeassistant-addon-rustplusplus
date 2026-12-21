/*
    Adding a Rust+ account from the WebUI (node --test). Google, Expo and Facepunch are replaced by
    stand-ins, and the bot entry point and credentials file by in-memory ones.
*/

const { test, beforeEach } = require('node:test');
const assert = require('node:assert');

const EXPO_URL = 'https://exp.host/--/api/v2/push/getExpoPushToken';
const PUSH_URL = 'https://companion-rust.facepunch.com/api/push/register';
const Path = require('node:path');

const STEAM_ID = '76561198000000001';
const GUILD = '123456789012345678';
const MEMBER = '222222222222222222';

let files;
let published;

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
    instance: { activeServer: null, serverList: {}, serverListLite: {}, channelId: {} },
    getInstance() { return this.instance; },
    intlGet: (guildId, id) => id,
    log(title, text) { this.logs.push(text); }
};

stub(Path.join(__dirname, '..', 'index.js'), {
    client: fakeClient,
    ha: { publishAccountHealth: (steamId) => published.push(steamId) }
});
stub(Path.join(__dirname, '..', 'src', 'util', 'instanceUtils.js'), {
    readCredentialsFile: (guildId) => JSON.parse(files[guildId]),
    writeCredentialsFile: (guildId, credentials) => { files[guildId] = JSON.stringify(credentials); }
});

const RustAccount = require('../src/util/rustAccount.js');

function makeToken(steamId = STEAM_ID, expiresInMs = 14 * 86400000) {
    const payload = { steamId, version: 0, iss: 1700000000, exp: Math.floor((Date.now() + expiresInMs) / 1000) };
    return `${Buffer.from(JSON.stringify(payload)).toString('base64')}.c2ln`;
}

function fakeDeps({ pushStatus = 200 } = {}) {
    const posts = [];
    const listeners = [];
    return {
        posts,
        listeners,
        fcmRegister: async () => ({ gcm: { androidId: '5555555555555555555', securityToken: '777' }, fcm: { token: 'FCMTOKEN' } }),
        http: {
            post: async (url, body) => {
                posts.push({ url, body });
                if (url === EXPO_URL) return { data: { data: { expoPushToken: 'ExponentPushToken[abc]' } } };
                if (url === PUSH_URL) {
                    if (pushStatus !== 200) {
                        const error = new Error(`Request failed with status code ${pushStatus}`);
                        error.response = { status: pushStatus };
                        throw error;
                    }
                    return { data: {} };
                }
                throw new Error(`unexpected POST ${url}`);
            }
        },
        startListeners: (client, guildId, steamId, isHoster, prevHoster) => listeners.push({ steamId, isHoster, prevHoster })
    };
}

beforeEach(() => {
    files = { [GUILD]: JSON.stringify({ hoster: null }) };
    published = [];
    fakeClient.logs = [];
});

test('a new account is registered like the credential application, as hoster when there is none', async () => {
    const token = makeToken();
    const deps = fakeDeps();
    const result = await RustAccount.addOrRefreshAccount(fakeClient, GUILD, { token, steamId: STEAM_ID }, MEMBER, deps);

    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.created, true);
    const credentials = JSON.parse(files[GUILD]);
    assert.strictEqual(credentials.hoster, STEAM_ID);
    assert.deepStrictEqual(credentials[STEAM_ID].gcm, { android_id: '5555555555555555555', security_token: '777' });
    assert.strictEqual(credentials[STEAM_ID].discord_user_id, MEMBER);
    assert.strictEqual(credentials[STEAM_ID].rustplus_auth_token, token);
    assert.strictEqual(credentials[STEAM_ID].issued_date, '1700000000');

    /* Facepunch was told to push to the new device with the account's token. */
    const push = deps.posts.find(p => p.url === PUSH_URL);
    assert.deepStrictEqual(push.body, { AuthToken: token, DeviceId: 'rustplusplus', PushKind: 3, PushToken: 'ExponentPushToken[abc]' });
    assert.strictEqual(deps.posts.find(p => p.url === EXPO_URL).body.deviceToken, 'FCMTOKEN');

    assert.deepStrictEqual(deps.listeners, [{ steamId: STEAM_ID, isHoster: true, prevHoster: null }]);
    assert.deepStrictEqual(published, [STEAM_ID]);
    assert.ok(fakeClient.logs.every(l => !l.includes(token) && !l.includes('777')), 'no secrets in the log');
});

test('a second account joins as a non-hoster', async () => {
    files[GUILD] = JSON.stringify({ hoster: '76561198000000009', '76561198000000009': { gcm: {}, discord_user_id: MEMBER } });
    const deps = fakeDeps();
    const result = await RustAccount.addOrRefreshAccount(fakeClient, GUILD, { token: makeToken(), steamId: STEAM_ID }, MEMBER, deps);
    assert.strictEqual(result.created, true);
    assert.strictEqual(JSON.parse(files[GUILD]).hoster, '76561198000000009');
    assert.deepStrictEqual(deps.listeners, [{ steamId: STEAM_ID, isHoster: false, prevHoster: '76561198000000009' }]);
});

test('an account that is already registered gets its new token and its push device signed up again', async () => {
    files[GUILD] = JSON.stringify({ hoster: STEAM_ID, [STEAM_ID]: { gcm: { android_id: 'old' }, discord_user_id: MEMBER } });
    const token = makeToken();
    const deps = fakeDeps();
    const result = await RustAccount.addOrRefreshAccount(fakeClient, GUILD, { token, steamId: STEAM_ID }, MEMBER, deps);
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.created, false);
    const push = deps.posts.find(p => p.url === PUSH_URL);
    assert.strictEqual(push.body.AuthToken, token);
    const credentials = JSON.parse(files[GUILD]);
    assert.deepStrictEqual(credentials[STEAM_ID].gcm, { android_id: '5555555555555555555', security_token: '777' });
    assert.strictEqual(credentials[STEAM_ID].rustplus_auth_token, token);
    assert.deepStrictEqual(deps.listeners, [{ steamId: STEAM_ID, isHoster: true, prevHoster: null }]);
});

test('a failed push sign-up keeps the old device and the new token', async () => {
    files[GUILD] = JSON.stringify({ hoster: STEAM_ID, [STEAM_ID]: { gcm: { android_id: 'old' }, discord_user_id: MEMBER } });
    const token = makeToken();
    const deps = fakeDeps({ pushStatus: 500 });
    const result = await RustAccount.addOrRefreshAccount(fakeClient, GUILD, { token, steamId: STEAM_ID }, MEMBER, deps);
    assert.strictEqual(result.ok, true);
    const credentials = JSON.parse(files[GUILD]);
    assert.strictEqual(credentials[STEAM_ID].gcm.android_id, 'old');
    assert.strictEqual(credentials[STEAM_ID].rustplus_auth_token, token);
    assert.deepStrictEqual(deps.listeners, []);
});

test('nothing is stored when Facepunch refuses the push registration', async () => {
    const result = await RustAccount.addOrRefreshAccount(fakeClient, GUILD, { token: makeToken(), steamId: STEAM_ID }, MEMBER,
        fakeDeps({ pushStatus: 401 }));
    assert.strictEqual(result.ok, false);
    assert.match(result.error, /HTTP 401/);
    assert.deepStrictEqual(JSON.parse(files[GUILD]), { hoster: null });
});

test('an expired token or a missing Discord member is refused before anything is registered', async () => {
    const deps = fakeDeps();
    const expired = await RustAccount.addOrRefreshAccount(fakeClient, GUILD,
        { token: makeToken(STEAM_ID, -1000), steamId: STEAM_ID }, MEMBER, deps);
    assert.strictEqual(expired.ok, false);
    const noMember = await RustAccount.addOrRefreshAccount(fakeClient, GUILD, { token: makeToken(), steamId: STEAM_ID }, '', deps);
    assert.strictEqual(noMember.ok, false);
    assert.match(noMember.error, /Discord member/);
    assert.strictEqual(deps.posts.length, 0);
    assert.deepStrictEqual(JSON.parse(files[GUILD]), { hoster: null });
});

test('with the official web app only (rustplus_browser), no push device is signed up; the listener still starts', async () => {
    const token = makeToken();
    const deps = { ...fakeDeps(), webAppOnly: true };
    const result = await RustAccount.addOrRefreshAccount(fakeClient, GUILD, { token, steamId: STEAM_ID }, MEMBER, deps);
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.created, true);
    assert.deepStrictEqual(deps.posts, [], 'nothing sent to Google, Expo or Facepunch');
    assert.deepStrictEqual(deps.listeners, [{ steamId: STEAM_ID, isHoster: true, prevHoster: null }],
        'it reads the notification history in this mode');
    const credentials = JSON.parse(files[GUILD]);
    assert.strictEqual(credentials[STEAM_ID].gcm, null);
    assert.strictEqual(credentials[STEAM_ID].rustplus_auth_token, token);
    assert.strictEqual(await RustAccount.refreshPushRegistration(fakeClient, GUILD, STEAM_ID, deps), false);
});
