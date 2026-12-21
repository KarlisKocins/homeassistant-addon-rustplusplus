/*
    The Rust+ login through the official web app (webAppLogin.js) against a fake web app, Facepunch
    login and Steam on one local server. It checks the steps the bot takes in the browser (press
    log in, show Steam's QR link, press Sign In, read the token from /login/exchange), renewal from
    the kept profile, and that only the structure of history/syncData is logged. Needs a Chromium;
    skipped when none is found.
*/

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const Fs = require('node:fs');
const Http = require('node:http');
const Os = require('node:os');
const Path = require('node:path');

const BrowserRelay = require('../src/util/browserRelay.js');
const WebAppLogin = require('../src/util/webAppLogin.js');

const STEAM_ID = '76561198000000001';
const TOKEN = `${Buffer.from(JSON.stringify({ steamId: STEAM_ID, iss: 1, exp: 4102444800 })).toString('base64')}.c2ln`;
const QR = 'https://s.team/q/1/1234567890123456789';
const SECRET_VALUE = 'very-secret-history-text';

const CHROMIUM = BrowserRelay.findChromium() ||
    ['/opt/pw-browsers/chromium'].find(path => Fs.existsSync(path)) || null;
const skip = CHROMIUM ? false : 'no Chromium found';

test('describeShape shows keys and types, never values', () => {
    const shape = WebAppLogin.describeShape({
        entries: [{ title: SECRET_VALUE, time: 1, read: false, data: { serverId: 'abc' } }],
        '76561198000000001': { name: 'x' }
    });
    assert.ok(!shape.includes(SECRET_VALUE));
    assert.ok(!shape.includes('76561198000000001'));
    assert.match(shape, /entries: \[1 × \{title: string\(24\), time: int, read: bool, data: \{serverId: string\(3\)\}\}\]/);
    assert.match(shape, /<id>: \{name: string\(1\)\}/);
    assert.match(WebAppLogin.shapeOfBody(JSON.stringify(JSON.stringify({ a: 1 }))), /^JSON text: \{a: int\}$/);
    assert.match(WebAppLogin.shapeOfBody('<html>'), /^not JSON/);
});

test('the Steam QR link is found inside a binary answer', () => {
    const body = Buffer.concat([Buffer.from([8, 1, 18, 40]), Buffer.from(QR), Buffer.from([24, 2])]);
    assert.strictEqual(WebAppLogin.findQrUrl(body), QR);
    assert.strictEqual(WebAppLogin.findQrUrl(Buffer.from('nothing')), null);
});

let site;
let root;

function html(res, body, headers = {}) {
    res.writeHead(200, { 'content-type': 'text/html', ...headers });
    res.end(`<!DOCTYPE html><html><body>${body}</body></html>`);
}

async function startSite() {
    const state = { approved: false, exchanges: 0, signIns: 0, qrServed: 0 };
    const server = Http.createServer((req, res) => {
        const url = new URL(req.url, 'http://x');
        const cookies = req.headers.cookie || '';
        const steamSignedIn = /steamLoginSecure=ok/.test(cookies);

        if (url.pathname === '/login' || url.pathname === '/') {
            return html(res, `<button class="login-screen-btn">Log in</button><script>
                document.querySelector('.login-screen-btn').onclick = () => {
                    location.href = '/companion/login-direct?returnUrl=' + encodeURIComponent(location.href);
                };
                const code = new URLSearchParams(location.hash.slice(1)).get('code');
                if (code) {
                    fetch('/companion/login/exchange', { method: 'POST', body: JSON.stringify({ code }) })
                        .then(r => r.json()).then(() => {
                            history.replaceState(null, '', '/');
                            fetch('/companion/api/history/read', { method: 'POST', body: '{}' });
                            fetch('/companion/api/syncData');
                        });
                }
            </script>`);
        }
        if (url.pathname === '/companion/login-direct' && state.refuseLogin) {
            res.writeHead(400, { 'content-type': 'application/json' });
            return res.end('{}');
        }
        if (url.pathname === '/companion/login-direct' && state.stuck) {
            res.writeHead(302, { location: '/stuck?secret=one-time-code' });
            return res.end();
        }
        if (url.pathname === '/stuck') return html(res, '<h1>Are you human?</h1>');
        if (url.pathname === '/companion/login-direct' && state.qrPicture) {
            res.writeHead(302, { location: '/openid/loginform/' });
            return res.end();
        }
        if (url.pathname === '/openid/loginform/') {
            return html(res, `<h1>Sign in</h1><img alt="" src="${state.qrPicture}" width="200" height="200">`);
        }
        if (url.pathname === '/companion/login-direct') {
            res.writeHead(302, { location: '/openid/login?openid.mode=checkid_setup' });
            return res.end();
        }
        if (url.pathname === '/openid/login' && req.method === 'GET') {
            if (steamSignedIn) {
                return html(res, '<form action="/openid/login" method="post"><input type="submit" id="imageLogin" value="Sign In"></form>');
            }
            return html(res, `<div id="qr">QR</div><script>
                fetch('/IAuthenticationService/BeginAuthSessionViaQR/v1', { method: 'POST' });
                setInterval(() => fetch('/IAuthenticationService/PollAuthSessionStatus/v1', { method: 'POST' })
                    .then(r => r.status === 200 && r.headers.get('x-approved') ? location.reload() : null), 300);
            </script>`);
        }
        if (url.pathname.startsWith('/IAuthenticationService/')) {
            if (url.pathname.includes('BeginAuthSessionViaQR')) {
                state.qrServed += 1;
                res.writeHead(200, { 'content-type': 'application/octet-stream' });
                return res.end(Buffer.concat([Buffer.from([8, 1, 18, 40]), Buffer.from(QR), Buffer.from([24, 2])]));
            }
            const headers = { 'content-type': 'application/octet-stream' };
            if (state.approved) {
                headers['x-approved'] = '1';
                headers['set-cookie'] = 'steamLoginSecure=ok; Path=/; Max-Age=86400';
            }
            res.writeHead(200, headers);
            return res.end(Buffer.from([8, 0]));
        }
        if (url.pathname === '/openid/login' && req.method === 'POST') {
            state.signIns += 1;
            res.writeHead(302, { location: '/login#code=one-time-code' });
            return res.end();
        }
        if (url.pathname === '/companion/login/exchange') {
            state.exchanges += 1;
            res.writeHead(200, { 'content-type': 'application/json' });
            return res.end(JSON.stringify({ steamId: Number(STEAM_ID) ? STEAM_ID : STEAM_ID, token: TOKEN }));
        }
        if (url.pathname === '/companion/api/history/read') {
            res.writeHead(200, { 'content-type': 'application/json' });
            return res.end(JSON.stringify([{ title: SECRET_VALUE, timestamp: 1700000000, channel: 1004 }]));
        }
        if (url.pathname === '/companion/api/syncData') {
            res.writeHead(200, { 'content-type': 'application/json' });
            return res.end(JSON.stringify({ data: JSON.stringify({ servers: [{ name: SECRET_VALUE }] }) }));
        }
        res.writeHead(404);
        res.end();
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return {
        state,
        url: `http://127.0.0.1:${server.address().port}/`,
        close: () => new Promise(resolve => server.close(resolve))
    };
}

function browserOptions(logs) {
    return {
        webAppUrl: site.url,
        executablePath: CHROMIUM,
        launchArgs: ['--no-proxy-server'],
        observeMs: 1500,
        log: (level, text) => logs.push({ level, text })
    };
}

before(async () => {
    if (skip) return;
    site = await startSite();
    root = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'rpp-webapp-'));
});

after(async () => {
    if (site) await site.close();
    if (root) Fs.rmSync(root, { recursive: true, force: true });
});

async function waitFor(check, ms = 30000) {
    const until = Date.now() + ms;
    while (Date.now() < until) {
        const value = check();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('timed out');
}

test('a QR login through the web app gives the token and keeps the profile', { skip, timeout: 90000 }, async () => {
    const logs = [];
    const options = browserOptions(logs);
    let stored = null;
    let extraSeen = null;

    const start = await WebAppLogin.startLogin('owner-1', async (found, extra) => {
        stored = found;
        extraSeen = extra;
        return { ok: true, created: true, expiresAt: 4102444800 };
    }, { browser: options, log: options.log, profileRoot: root, keepRefreshToken: true, toQr: async (url) => `qr:${url}` });

    assert.strictEqual(start.ok, true, start.error);
    assert.strictEqual(start.qrUrl, QR);
    assert.strictEqual(start.qrImage, `qr:${QR}`);
    assert.strictEqual(WebAppLogin.getLoginStatus(start.loginId, 'owner-1').state, 'waiting');
    assert.strictEqual(WebAppLogin.getLoginStatus(start.loginId, 'someone-else').state, 'error');

    site.state.approved = true;
    const status = await waitFor(() => {
        const s = WebAppLogin.getLoginStatus(start.loginId, 'owner-1');
        return s.state === 'done' || s.state === 'error' ? s : null;
    }, 60000);

    assert.strictEqual(status.state, 'done', status.error);
    assert.strictEqual(status.steamId, STEAM_ID);
    assert.deepStrictEqual(stored, { steamId: STEAM_ID, token: TOKEN });
    assert.deepStrictEqual(extraSeen, { webAppProfile: true });
    assert.strictEqual(site.state.signIns, 1, 'Sign In was pressed once');
    assert.ok(WebAppLogin.hasProfile(STEAM_ID, root), 'the profile is kept under the Steam id');
    assert.ok(!Fs.readdirSync(root).some(name => name.startsWith('login-')));

    const structure = logs.filter(l => /has this structure/.test(l.text)).map(l => l.text).join('\n');
    assert.match(structure, /history\/read POST .*\[1 × \{title: string\(24\), timestamp: int, channel: int\}\]/);
    assert.match(structure, /syncData GET .*\{data: string\(\d+\)\}/);
    assert.ok(!logs.some(l => l.text.includes(SECRET_VALUE) || l.text.includes(TOKEN)), 'no values or tokens in the log');
});

test('renewal uses the kept profile: no QR, Sign In pressed, new token', { skip, timeout: 90000 }, async () => {
    const logs = [];
    const before = site.state.qrServed;
    const found = await WebAppLogin.renewWithProfile(STEAM_ID, { browser: browserOptions(logs), log: () => {}, profileRoot: root });
    assert.deepStrictEqual(found, { steamId: STEAM_ID, token: TOKEN });
    assert.strictEqual(site.state.qrServed, before, 'Steam was still signed in: no QR');
    assert.strictEqual(site.state.signIns, 2);
});

test('renewal fails clearly when Steam asks for a QR login again', { skip, timeout: 90000 }, async () => {
    const otherId = '76561198000000002';
    Fs.mkdirSync(WebAppLogin.profileDirFor(otherId, root), { recursive: true });
    site.state.approved = false;
    await assert.rejects(
        WebAppLogin.renewWithProfile(otherId, { browser: browserOptions([]), log: () => {}, profileRoot: root }),
        /asks for a new login/);
    await assert.rejects(
        WebAppLogin.renewWithProfile('76561198000000003', { profileRoot: root }),
        /No Rust\+ web app login is kept/);
});

test('a password login is refused with the web app login', async () => {
    const result = await WebAppLogin.startLogin('o', async () => ({ ok: true }), { credentials: { accountName: 'a', password: 'b' } });
    assert.strictEqual(result.ok, false);
    assert.match(result.error, /QR code/);
});

test('Facepunch refusing to start the login is reported at once', { skip, timeout: 60000 }, async () => {
    site.state.refuseLogin = true;
    try {
        const started = Date.now();
        const result = await WebAppLogin.startLogin('owner-2', async () => ({ ok: true }),
            { browser: browserOptions([]), log: () => {}, profileRoot: root });
        assert.strictEqual(result.ok, false);
        assert.match(result.error, /refused to start the Rust\+ web app login \(HTTP 400\)/);
        assert.ok(Date.now() - started < 30000);
        assert.ok(!Fs.readdirSync(root).some(name => name.startsWith('login-')), 'the unused profile is removed');
    }
    finally {
        site.state.refuseLogin = false;
    }
});

test('with no Steam QR code the login shows a screenshot and logs where it stopped', { skip, timeout: 60000 }, async () => {
    site.state.stuck = true;
    const logs = [];
    const options = browserOptions(logs);
    try {
        const result = await WebAppLogin.startLogin('owner-3', async () => ({ ok: true }),
            { browser: options, log: options.log, profileRoot: root, firstQrWaitMs: 4000 });
        assert.strictEqual(result.ok, true);
        assert.strictEqual(result.qrUrl, null);
        assert.match(result.qrImage, /^data:image\/png;base64,/);
        const text = logs.map(l => l.text).join('\n');
        assert.match(text, /Facepunch answered the login address with HTTP 302/);
        assert.match(text, /Login page: 127\.0\.0\.1:\d+\/stuck\n/);
        assert.match(text, /No Steam QR code after 4 seconds; the login is on 127\.0\.0\.1:\d+\/stuck\./);
        assert.ok(!text.includes('one-time-code'), 'query strings are not logged');
        WebAppLogin.cancelLogin(result.loginId, 'owner-3');
        await waitFor(() => !Fs.readdirSync(root).some(name => name.startsWith('login-')), 20000);
    }
    finally {
        site.state.stuck = false;
    }
});

test('a QR code shown only as a picture on Steam\'s page is read from the page', { skip, timeout: 60000 }, async () => {
    site.state.qrPicture = await require('qrcode').toDataURL(QR, { margin: 2, width: 200 });
    const logs = [];
    const options = { ...browserOptions(logs), qrScanMs: 500 };
    try {
        const result = await WebAppLogin.startLogin('owner-4', async () => ({ ok: true }),
            { browser: options, log: options.log, profileRoot: root, toQr: async (url) => `qr:${url}` });
        assert.strictEqual(result.ok, true);
        assert.strictEqual(result.qrUrl, QR);
        assert.strictEqual(result.qrImage, `qr:${QR}`);
        assert.ok(logs.some(l => /Steam's QR code found \(on the page\)/.test(l.text)));
        WebAppLogin.cancelLogin(result.loginId, 'owner-4');
        await waitFor(() => !Fs.readdirSync(root).some(name => name.startsWith('login-')), 20000);
    }
    finally {
        site.state.qrPicture = null;
    }
});

test('qrUrlInPicture reads a Steam QR link and ignores other codes', async () => {
    const steam = await require('qrcode').toBuffer('https://s.team/q/1/987654321', { margin: 2, width: 200 });
    assert.strictEqual(await WebAppLogin.qrUrlInPicture(steam), 'https://s.team/q/1/987654321');
    const other = await require('qrcode').toBuffer('https://example.com/', { margin: 2, width: 200 });
    assert.strictEqual(await WebAppLogin.qrUrlInPicture(other), null);
});
