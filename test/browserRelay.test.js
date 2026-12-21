/*
    The relay connection made from inside a headless browser (add-on option rustplus_browser).

    A local server stands in for both the Rust+ web app (an HTML page) and the Facepunch relay (a
    websocket on the same address), so the browser connects from the "web app" origin. Needs a
    Chromium: RPP_CHROMIUM_PATH, a system chromium, or the Playwright one at /opt/pw-browsers.
    Skipped when none is found.
*/

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert');
const Fs = require('node:fs');
const Http = require('node:http');
const Path = require('node:path');

const LIB_DIR = Path.dirname(require.resolve('@liamcottle/rustplus.js'));
const { WebSocketServer } = require(require.resolve('ws', { paths: [LIB_DIR] }));
const protobuf = require(require.resolve('protobufjs', { paths: [LIB_DIR] }));

const BrowserRelay = require('../src/util/browserRelay.js');
const RelayRustPlus = require('../src/structures/RelayRustPlus.js');
const RustRelay = require('../src/util/rustRelay.js');

const STEAM_ID = '76561198000000001';
const GUILD = 'guild-1';
const SERVER_IP = '10.9.8.7';
const APP_PORT = '28082';
const RELAY_ID = 'relay-server-id';

const CHROMIUM = BrowserRelay.findChromium() ||
    ['/opt/pw-browsers/chromium'].find(path => Fs.existsSync(path)) || null;

function makeToken(expiresInMs) {
    const payload = { steamId: STEAM_ID, version: 0, iss: 1, exp: Math.floor((Date.now() + expiresInMs) / 1000) };
    return `${Buffer.from(JSON.stringify(payload)).toString('base64')}.c2ln`;
}

test('handshake errors from Chromium read like the ws library ones', () => {
    assert.strictEqual(BrowserRelay.handshakeErrorMessage('HTTP Authentication failed; no valid credentials available'),
        'Unexpected server response: 401');
    assert.strictEqual(BrowserRelay.handshakeErrorMessage('Error during WebSocket handshake: Unexpected response code: 403'),
        'Unexpected server response: 403');
    assert.match(BrowserRelay.handshakeErrorMessage('net::ERR_CONNECTION_REFUSED'), /ERR_CONNECTION_REFUSED/);
    assert.strictEqual(RustRelay.classifyFailure(
        new Error(BrowserRelay.handshakeErrorMessage('Unexpected response code: 403')), null), 'auth');
    assert.strictEqual(RustRelay.classifyFailure(
        new Error(BrowserRelay.handshakeErrorMessage('Unexpected response code: 502')), null), 'transient');
});

test('the option and the Chromium lookup', () => {
    assert.strictEqual(BrowserRelay.isEnabled({ RPP_RUSTPLUS_BROWSER: 'true' }), true);
    assert.strictEqual(BrowserRelay.isEnabled({ RPP_RUSTPLUS_BROWSER: 'false' }), false);
    assert.strictEqual(BrowserRelay.isEnabled({}), false);
    assert.strictEqual(BrowserRelay.findChromium({ RPP_CHROMIUM_PATH: '/x/chrome' }), '/x/chrome');
    assert.strictEqual(BrowserRelay.findChromium({}, p => p === '/usr/bin/chromium-browser'), '/usr/bin/chromium-browser');
    assert.strictEqual(BrowserRelay.findChromium({}, () => false), null);
});

let AppRequest;
let AppMessage;
let site;
let browserRelay;

/* One server: GET / is the "web app", /socket/<id> is the relay. mode decides the relay's answer. */
async function startSite() {
    const root = await protobuf.load(Path.join(LIB_DIR, 'rustplus.proto'));
    AppRequest = root.lookupType('rustplus.AppRequest');
    AppMessage = root.lookupType('rustplus.AppMessage');

    const state = { mode: 'ok', token: null, seen: [], pageLoads: 0, historyBodies: [] };
    const server = Http.createServer((req, res) => {
        if (req.url === '/companion/api/history/read' && req.method === 'POST') {
            let body = '';
            req.on('data', chunk => { body += chunk; });
            req.on('end', () => {
                state.historyBodies.push(JSON.parse(body));
                res.setHeader('content-type', 'application/json');
                res.end(JSON.stringify([{ notificationId: 7, date: '2026-12-21T12:00:00Z', channel: 1004, data: '{}' }]));
            });
            return;
        }
        state.pageLoads += 1;
        res.setHeader('content-type', 'text/html');
        /* The real web app may try to go elsewhere (e.g. to log in): that must not close sockets. */
        res.end('<!DOCTYPE html><title>Rust+</title><script>setTimeout(() => location.href = "/login", 200)</script>');
    });
    const wss = new WebSocketServer({
        server,
        handleProtocols: (protocols) => (protocols.has('rustplus.auth.v1') ? 'rustplus.auth.v1' : false),
        verifyClient: (info, done) => {
            const protocols = (info.req.headers['sec-websocket-protocol'] || '').split(',').map(p => p.trim());
            state.seen.push({ url: info.req.url, origin: info.origin, protocols, ua: info.req.headers['user-agent'] });
            if (state.mode === 'reject') return done(false, 401, 'Unauthorized');
            if (state.mode === 'forbid') return done(false, 403, 'Forbidden');
            if (state.mode === 'error') return done(false, 502, 'Bad Gateway');
            return done(protocols[1] === Buffer.from(state.token).toString('base64url'), 401, 'Unauthorized');
        }
    });
    wss.on('connection', (socket) => {
        socket.send('relay hello (text frame, must be ignored)');
        socket.on('message', (data, isBinary) => {
            if (!isBinary) return;
            const request = AppRequest.decode(data);
            /* A large answer, to check frames bigger than one base64 chunk. */
            const name = request.getInfo ? 'Fake Server' : 'x'.repeat(200000);
            socket.send(AppMessage.encode(AppMessage.create({
                response: { seq: request.seq, info: { name, mapSize: 3500 } }
            })).finish());
        });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    return {
        state,
        origin,
        relayUrl: `ws://127.0.0.1:${server.address().port}`,
        dropAll: () => wss.clients.forEach(c => c.terminate()),
        close: () => new Promise(resolve => { wss.clients.forEach(c => c.terminate()); wss.close(); server.close(resolve); })
    };
}

class TestRustPlus extends RelayRustPlus {
    constructor(token) {
        super(SERVER_IP, APP_PORT, STEAM_ID, '12345');
        this.logs = [];
        this.relayBaseUrl = site.relayUrl;
        this.browserRelay = browserRelay;
        this.context = {
            guildId: GUILD,
            instance: {
                serverList: {
                    [`${SERVER_IP}-${APP_PORT}`]: {
                        serverIp: SERVER_IP, appPort: APP_PORT, steamId: STEAM_ID, playerToken: '12345', relayServerId: RELAY_ID
                    }
                },
                serverListLite: {}
            },
            credentials: { [STEAM_ID]: { rustplus_auth_token: token } }
        };
    }

    getRelayContext() { return this.context; }
    log(title, text, level) { this.logs.push({ title, text, level }); }
}

function once(emitter, event) {
    return new Promise(resolve => emitter.once(event, (...args) => resolve(args)));
}

const skip = CHROMIUM ? false : 'no Chromium found';

before(async () => {
    if (skip) return;
    site = await startSite();
    browserRelay = new BrowserRelay.BrowserRelay({
        executablePath: CHROMIUM,
        webAppUrl: `${site.origin}/`,
        /* A proxy in the environment must not take the loopback test server. */
        launchArgs: ['--no-proxy-server'],
        log: (level, text) => { if (process.env.DEBUG_BROWSER_RELAY) console.log(level, text); }
    });
});

after(async () => {
    if (browserRelay) await browserRelay.stop();
    if (site) await site.close();
});

beforeEach(() => {
    RustRelay.resetConnectionState();
    if (site) site.state.mode = 'ok';
});

test('connects from the web app page in the browser and round-trips requests', { skip, timeout: 60000 }, async () => {
    const token = makeToken(5 * 86400_000);
    site.state.token = token;
    const rustplus = new TestRustPlus(token);

    try {
        const connected = once(rustplus, 'connected');
        rustplus.connect();
        await connected;

        assert.ok(rustplus.logs.some(l => /official Rust\+ web app/.test(l.text)));
        const seen = site.state.seen.at(-1);
        assert.strictEqual(seen.origin, site.origin, 'the connection comes from the web app page');
        assert.match(seen.ua, /Chrome\//);
        assert.match(seen.url, new RegExp(`^/socket/${RELAY_ID}\\?v=\\d+$`));
        assert.deepStrictEqual(seen.protocols, ['rustplus.auth.v1', Buffer.from(token).toString('base64url')]);
        assert.strictEqual(rustplus.isConnected(), true);

        const response = await rustplus.sendRequestAsync({ getInfo: {} }, 10000);
        assert.strictEqual(response.info.name, 'Fake Server');

        const big = await rustplus.sendRequestAsync({ getTime: {} }, 10000);
        assert.strictEqual(big.info.name.length, 200000);

        /* The page tried to navigate to /login; it was kept on the web app. */
        await new Promise(resolve => setTimeout(resolve, 400));
        const again = await rustplus.sendRequestAsync({ getInfo: {} }, 10000);
        assert.strictEqual(again.info.name, 'Fake Server');
        assert.strictEqual(RustRelay.getState(rustplus.getStateKey()).lastWorked, 'relay');
        assert.ok(!rustplus.logs.some(l => `${l.text}`.includes(token)), 'token must never be logged');
    }
    finally {
        rustplus.disconnect();
    }
});

test('the relay closing the socket reaches the bot as a disconnect', { skip, timeout: 60000 }, async () => {
    const token = makeToken(5 * 86400_000);
    site.state.token = token;
    const rustplus = new TestRustPlus(token);
    try {
        const connected = once(rustplus, 'connected');
        rustplus.connect();
        await connected;
        const disconnected = once(rustplus, 'disconnected');
        site.dropAll();
        await disconnected;
        assert.strictEqual(rustplus.isConnected(), false);
    }
    finally {
        rustplus.disconnect();
    }
});

for (const [mode, status] of [['reject', 401], ['forbid', 403]]) {
    test(`a ${status} from the relay is still recognised as a refused token`, { skip, timeout: 60000 }, async () => {
        const token = makeToken(5 * 86400_000);
        site.state.mode = mode;
        const rustplus = new TestRustPlus(token);
        try {
            const failed = once(rustplus, 'error');
            rustplus.connect();
            const [error] = await failed;
            assert.strictEqual(error.relayAuth, true, error.message);
            assert.strictEqual(rustplus.isRelayBlocked(), true);
        }
        finally {
            rustplus.disconnect();
            RustRelay.clearAuthBlocks(GUILD, STEAM_ID);
        }
    });
}

test('a 502 stays a transient failure', { skip, timeout: 60000 }, async () => {
    const token = makeToken(5 * 86400_000);
    site.state.mode = 'error';
    const rustplus = new TestRustPlus(token);
    try {
        const failed = once(rustplus, 'error');
        const closed = once(rustplus, 'disconnected');
        rustplus.connect();
        const [error] = await failed;
        await closed;
        assert.notStrictEqual(error.relayAuth, true);
        assert.strictEqual(rustplus.isRelayBlocked(), false);
    }
    finally {
        rustplus.disconnect();
    }
});

test('the browser starts again after it stopped', { skip, timeout: 60000 }, async () => {
    const token = makeToken(5 * 86400_000);
    site.state.token = token;
    const rustplus = new TestRustPlus(token);
    try {
        let connected = once(rustplus, 'connected');
        rustplus.connect();
        await connected;

        const disconnected = once(rustplus, 'disconnected');
        await browserRelay.browser.close();
        await disconnected;

        connected = once(rustplus, 'connected');
        rustplus.connect();
        await connected;
        const response = await rustplus.sendRequestAsync({ getInfo: {} }, 10000);
        assert.strictEqual(response.info.name, 'Fake Server');
    }
    finally {
        rustplus.disconnect();
    }
});

test('the web app build time is read from its configuration', () => {
    assert.strictEqual(BrowserRelay.parseAppVersion('x={"tk":"master","H9":"2026-12-19T21:44:32.626Z"}'),
        Date.parse('2026-12-19T21:44:32.626Z'));
    assert.strictEqual(BrowserRelay.parseAppVersion('nothing'), null);
    assert.strictEqual(BrowserRelay.parseAppVersion(null), null);
});

test('through the web app the socket goes to api.facepunch.com with the build time as ?v=', () => {
    const fakeRelay = { relayVersion: () => 1766180672626 };
    const rustplus = new RelayRustPlus(SERVER_IP, APP_PORT, STEAM_ID, '12345');
    assert.strictEqual(rustplus.relayAddress('abc', fakeRelay), 'wss://api.facepunch.com/companion/socket/abc?v=1766180672626');
    assert.match(rustplus.relayAddress('abc', null), /^wss:\/\/companion-rust\.facepunch\.com\/socket\/abc\?v=\d+$/);
    rustplus.relayBaseUrl = 'ws://127.0.0.1:1';
    assert.strictEqual(rustplus.relayAddress('abc', fakeRelay), 'ws://127.0.0.1:1/socket/abc?v=1766180672626');
});

test('the notification history is read from inside the web app page', { skip, timeout: 60000 }, async () => {
    const WebAppNotifications = require('../src/util/webAppNotifications.js');
    const result = await WebAppNotifications.readHistoryInWebApp('TOKEN-X',
        { browserRelay, apiBase: `${site.origin}/companion` });
    assert.strictEqual(result.status, 200);
    assert.strictEqual(result.entries[0].notificationId, 7);
    assert.deepStrictEqual(site.state.historyBodies.at(-1), { AuthToken: 'TOKEN-X' });
});
