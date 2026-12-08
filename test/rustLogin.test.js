/*
    Unit tests for the add-on's own Rust+ token login (node --test). Facepunch, Steam and the
    Steam mobile app are replaced by stand-ins that follow the real redirects and cookies.
*/

const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const RustLogin = require('../src/util/rustLogin.js');

const STEAM_ID = '76561198000000001';
const FP = 'https://companion-rust.facepunch.com';
const OPENID = 'https://steamcommunity.com/openid/login?openid.mode=checkid_setup&openid.return_to=x';
const CALLBACK = `${FP}/signin-steam?state=abc&openid.mode=id_res&openid.sig=s`;
const LOGIN = `${FP}/login?returnUrl=${encodeURIComponent('/app?returnUrl=rust-plus://rust-auth-session')}`;
const APP = `${FP}/app?returnUrl=rust-plus%3A%2F%2Frust-auth-session`;

/* Field values of a multipart/form-data body (as Steam's sign-in form is sent). */
function multipartFields(config) {
    const type = config.headers['Content-Type'] || '';
    const boundary = (type.match(/boundary=(.+)$/) || [])[1];
    if (!/^multipart\/form-data/.test(type) || !boundary) return null;
    const fields = {};
    for (const part of config.data.split(`--${boundary}`)) {
        const match = part.match(/name="([^"]+)"\r\n\r\n([\s\S]*)\r\n$/);
        if (match) fields[match[1]] = match[2];
    }
    return fields;
}

function makeToken(steamId, expSeconds = Math.floor(Date.now() / 1000) + 14 * 86400) {
    const payload = Buffer.from(JSON.stringify({ steamId, iss: 1, exp: expSeconds })).toString('base64');
    return `${payload}.c2lnbmF0dXJlc2lnbmF0dXJl`;
}

function reply(status, data = '', headers = {}) {
    return { status, data, headers };
}

/* Fake Facepunch + Steam. Checks the cookies each step needs, like the real services. */
function fakeHttp({ tokenPage, steamForm = true, app = false } = {}) {
    const calls = [];
    return {
        calls,
        request: async (config) => {
            const cookie = config.headers.Cookie || '';
            calls.push({ method: config.method, url: config.url, cookie, data: config.data });
            const url = config.url;

            if (config.method === 'GET' && url === LOGIN) {
                return reply(200, '<form method="post"><input type="hidden" name="returnUrl" value="/app?returnUrl=rust-plus://rust-auth-session" />' +
                    '<input name="__RequestVerificationToken" type="hidden" value="VT" /></form>',
                { 'set-cookie': ['.AspNetCore.Antiforgery.x=AF; path=/'] });
            }
            if (config.method === 'POST' && url === LOGIN) {
                assert.match(config.data, /__RequestVerificationToken=VT/);
                assert.match(config.data, /returnUrl=%2Fapp%3FreturnUrl%3Drust-plus%3A%2F%2Frust-auth-session/);
                assert.match(config.headers['User-Agent'], /Linux/);
                assert.match(cookie, /Antiforgery/);
                return reply(302, '', { location: OPENID, 'set-cookie': ['.AspNetCore.Correlation.y=N; path=/signin-steam'] });
            }
            if (config.method === 'GET' && url === OPENID) {
                if (!/steamLoginSecure=SLS/.test(cookie)) {
                    return reply(302, '', { location: 'https://steamcommunity.com/openid/loginform/?goto=x' });
                }
                if (!steamForm) return reply(200, '<html>changed</html>');
                return reply(200, '<form action="#" method="POST" id="loginForm"><input type="hidden" name="emailauth" value=""></form>' +
                    '<form enctype="multipart/form-data" id="openidForm" action="https://steamcommunity.com/openid/login" method="post">' +
                    '<input type="hidden" name="action" value="steam_openid_login">' +
                    '<input type="hidden" name="openid.mode" value="checkid_setup">' +
                    '<input type="hidden" name="openidparams" value="P&amp;Q">' +
                    '<input type="hidden" name="nonce" value="N1">' +
                    '<input type="submit" value="Sign In"></form>');
            }
            if (config.method === 'POST' && url === 'https://steamcommunity.com/openid/login') {
                assert.match(cookie, /steamLoginSecure=SLS/);
                /* Like Steam: a URL-encoded post is answered with an error page. */
                const fields = multipartFields(config);
                if (!fields) return reply(200, '<title>Steam Community :: Error</title><div id="message">Invalid Params</div>');
                assert.deepStrictEqual(fields, { action: 'steam_openid_login', 'openid.mode': 'checkid_setup', openidparams: 'P&Q', nonce: 'N1' });
                return reply(302, '', { location: CALLBACK });
            }
            if (config.method === 'GET' && url === CALLBACK) {
                if (!/Correlation/.test(cookie)) {
                    return reply(302, '', { location: '/login-failed?returnUrl=&reason=correlation' });
                }
                return reply(302, '', { location: app ? '/app?returnUrl=rust-plus%3A%2F%2Frust-auth-session' : '/login-complete' });
            }
            if (config.method === 'GET' && url === APP) {
                if (!/Linux/.test(config.headers['User-Agent'])) return reply(200, '<title>Login Failed</title>');
                return reply(302, '', { location: app });
            }
            if (config.method === 'GET' && url === `${FP}/login-complete`) {
                return reply(200, tokenPage);
            }
            throw new Error(`unexpected request ${config.method} ${url}`);
        }
    };
}

/* Fake steam-session LoginSession: the test approves it like the Steam app would. */
function fakeSteam() {
    const steam = new EventEmitter();
    steam.cancelled = false;
    steam.startWithQR = async () => ({ qrChallengeUrl: 'https://s.team/q/1/123' });
    steam.getWebCookies = async () => [
        'steamLoginSecure=SLS; Path=/; Secure; HttpOnly; Domain=steamcommunity.com',
        'steamLoginSecure=OTHER; Path=/; Domain=store.steampowered.com',
        'sessionid=SID'
    ];
    steam.cancelLoginAttempt = () => { steam.cancelled = true; };
    return steam;
}

async function waitFor(loginId, owner, states = ['done', 'error']) {
    for (let i = 0; i < 100; i++) {
        const status = RustLogin.getLoginStatus(loginId, owner);
        if (states.includes(status.state)) return status;
        await new Promise((resolve) => setImmediate(resolve));
    }
    throw new Error('login did not finish');
}

beforeEach(() => RustLogin._sessions.clear());

test('full QR login: token read from the postMessage page and handed to onToken', async () => {
    const token = makeToken(STEAM_ID);
    const http = fakeHttp({ tokenPage: `<script>window.ReactNativeWebView.postMessage(JSON.stringify({"SteamId":"${STEAM_ID}","Token":"${token}"}));</script>` });
    const steam = fakeSteam();
    const saved = [];

    const start = await RustLogin.startLogin('g:s', async (found) => { saved.push(found); return { ok: true, expiresAt: 42 }; },
        { http, createSteamSession: () => steam, toQr: async (text) => `data:${text}` });
    assert.strictEqual(start.ok, true);
    assert.strictEqual(start.qrUrl, 'https://s.team/q/1/123');
    assert.strictEqual(start.qrImage, 'data:https://s.team/q/1/123');
    assert.strictEqual(RustLogin.getLoginStatus(start.loginId, 'g:s').state, 'waiting');

    steam.emit('remoteInteraction');
    assert.strictEqual(RustLogin.getLoginStatus(start.loginId, 'g:s').state, 'scanned');
    steam.emit('authenticated');

    const status = await waitFor(start.loginId, 'g:s');
    assert.deepStrictEqual(status, { state: 'done', error: null, steamId: STEAM_ID, expiresAt: 42, autoRenewUntil: null, created: false, guard: null });
    assert.deepStrictEqual(saved, [{ token, steamId: STEAM_ID }]);
    assert.ok(!JSON.stringify(status).includes(token), 'status never carries the token');

    /* Only Steam's community cookie went to steamcommunity.com, never the store one. */
    const steamPost = http.calls.find(c => c.method === 'POST' && new URL(c.url).hostname === 'steamcommunity.com');
    assert.ok(!steamPost.cookie.includes('OTHER'));
    /* Facepunch cookies never went to Steam. */
    assert.ok(http.calls.filter(c => new URL(c.url).hostname === 'steamcommunity.com').every(c => !/AspNetCore/.test(c.cookie)));
});

test('token in a redirect address is found too', async () => {
    const token = makeToken(STEAM_ID);
    const http = fakeHttp();
    const base = http.request;
    http.request = async (config) => (config.url === `${FP}/login-complete`
        ? reply(302, '', { location: `rustplus://auth?token=${encodeURIComponent(token)}` }) : base(config));
    const steam = fakeSteam();
    let got = null;
    const start = await RustLogin.startLogin('g:s', async (found) => { got = found; return { ok: true }; },
        { http, createSteamSession: () => steam, toQr: async () => null });
    steam.emit('authenticated');
    assert.strictEqual((await waitFor(start.loginId, 'g:s')).state, 'done');
    assert.strictEqual(got.token, token);
});

test('onToken refusing the token (wrong Steam account) ends in an error', async () => {
    const token = makeToken('76561198000000002');
    const http = fakeHttp({ tokenPage: `{"Token":"${token}"}` });
    const steam = fakeSteam();
    const start = await RustLogin.startLogin('g:s',
        async () => ({ ok: false, error: 'Rust+ auth token belongs to 76561198000000002, not 1.' }),
        { http, createSteamSession: () => steam, toQr: async () => null });
    steam.emit('authenticated');
    const status = await waitFor(start.loginId, 'g:s');
    assert.strictEqual(status.state, 'error');
    assert.match(status.error, /belongs to 76561198000000002/);
});

test('a changed Steam sign-in page gives a clear error', async () => {
    const steam = fakeSteam();
    const start = await RustLogin.startLogin('g:s', async () => ({ ok: true }),
        { http: fakeHttp({ steamForm: false }), createSteamSession: () => steam, toQr: async () => null });
    steam.emit('authenticated');
    const status = await waitFor(start.loginId, 'g:s');
    assert.strictEqual(status.state, 'error');
    assert.match(status.error, /sign-in page has changed/);
});

test('QR timeout and Steam errors end the login', async () => {
    const steam = fakeSteam();
    const start = await RustLogin.startLogin('g:s', async () => ({ ok: true }),
        { http: fakeHttp(), createSteamSession: () => steam, toQr: async () => null });
    steam.emit('timeout');
    const status = RustLogin.getLoginStatus(start.loginId, 'g:s');
    assert.strictEqual(status.state, 'error');
    assert.match(status.error, /not approved in time/);
    assert.strictEqual(steam.cancelled, true);
});

test('a login belongs to the account it was started for, and can be cancelled', async () => {
    const steam = fakeSteam();
    const start = await RustLogin.startLogin('g:s', async () => ({ ok: true }),
        { http: fakeHttp(), createSteamSession: () => steam, toQr: async () => null });
    assert.strictEqual(RustLogin.getLoginStatus(start.loginId, 'g:other').state, 'error');
    assert.strictEqual(RustLogin.cancelLogin(start.loginId, 'g:other'), false);
    assert.strictEqual(RustLogin.cancelLogin(start.loginId, 'g:s'), true);
    assert.strictEqual(steam.cancelled, true);
    assert.strictEqual(RustLogin.getLoginStatus(start.loginId, 'g:s').state, 'error');
});

test('Facepunch being unreachable is reported without starting Steam', async () => {
    let created = false;
    const result = await RustLogin.startLogin('g:s', async () => ({ ok: true }), {
        http: { request: async () => { throw new Error('ECONNRESET'); } },
        createSteamSession: () => { created = true; return fakeSteam(); }
    });
    assert.strictEqual(result.ok, false);
    assert.match(result.error, /Could not reach Facepunch/);
    assert.strictEqual(created, false);
});

test('extractAuthToken ignores look-alikes without a steamId', () => {
    assert.strictEqual(RustLogin.extractAuthToken('abcdefghijklmnopqrstuvwxyz.abcdefghijkl'), null);
    const token = makeToken(STEAM_ID);
    assert.deepStrictEqual(RustLogin.extractAuthToken(`x \\"Token\\":\\"${token}\\" y`), { token, steamId: STEAM_ID });
});

test('password login: Steam Guard code is asked for, then the token is collected', async () => {
    const token = makeToken(STEAM_ID);
    const http = fakeHttp({ tokenPage: `<script>window.ReactNativeWebView.postMessage(JSON.stringify({"SteamId":"${STEAM_ID}","Token":"${token}"}));</script>` });
    const steam = fakeSteam();
    let credentialsSeen = null;
    steam.startWithCredentials = async (details) => {
        credentialsSeen = details;
        return { actionRequired: true, validActions: [{ type: 3 }, { type: 4 }] };
    };
    steam.submitSteamGuardCode = async (code) => {
        if (code !== 'AB12C') throw new Error('TwoFactorCodeMismatch');
        setImmediate(() => steam.emit('authenticated'));
    };
    const saved = [];
    const start = await RustLogin.startLogin('g:s', async (found) => { saved.push(found); return { ok: true, expiresAt: 7 }; },
        { http, createSteamSession: () => steam, credentials: { accountName: 'me', password: 'pw' } });

    assert.strictEqual(start.ok, true);
    assert.strictEqual(start.qrUrl, undefined);
    assert.strictEqual(start.state, 'guard');
    assert.deepStrictEqual(start.guard, { code: 'app', confirm: 'app', emailDomain: null });
    assert.deepStrictEqual(credentialsSeen, { accountName: 'me', password: 'pw', steamGuardCode: undefined });

    const wrong = await RustLogin.submitCode(start.loginId, 'g:s', 'zzzzz');
    assert.deepStrictEqual(wrong, { ok: false, error: 'Wrong Steam Guard code.' });
    assert.strictEqual(RustLogin.getLoginStatus(start.loginId, 'g:s').state, 'guard');
    assert.strictEqual((await RustLogin.submitCode(start.loginId, 'other', 'AB12C')).ok, false, 'owner is checked');
    assert.strictEqual((await RustLogin.submitCode(start.loginId, 'g:s', 'ab12c')).ok, true);

    const status = await waitFor(start.loginId, 'g:s');
    assert.strictEqual(status.state, 'done');
    assert.deepStrictEqual(saved, [{ token, steamId: STEAM_ID }]);
    assert.ok(!JSON.stringify(status).includes('pw'));
});

test('password login: wrong password is reported and no session is kept', async () => {
    const http = fakeHttp();
    const steam = fakeSteam();
    steam.startWithCredentials = async () => { throw new Error('InvalidPassword'); };
    const start = await RustLogin.startLogin('g:s', async () => ({ ok: true }),
        { http, createSteamSession: () => steam, credentials: { accountName: 'me', password: 'bad' } });
    assert.deepStrictEqual(start, { ok: false, error: 'Wrong Steam account name or password.' });
    assert.strictEqual(RustLogin._sessions.size, 0);
});

test('password login with the Steam Guard code given up front needs no extra step', async () => {
    const token = makeToken(STEAM_ID);
    const http = fakeHttp({ tokenPage: `<script>window.ReactNativeWebView.postMessage(JSON.stringify({"SteamId":"${STEAM_ID}","Token":"${token}"}));</script>` });
    const steam = fakeSteam();
    let seen = null;
    steam.startWithCredentials = async (details) => {
        seen = details;
        setImmediate(() => steam.emit('authenticated'));
        return { actionRequired: false };
    };
    const start = await RustLogin.startLogin('g:s', async () => ({ ok: true, expiresAt: 1 }),
        { http, createSteamSession: () => steam, credentials: { accountName: 'me', password: 'pw', steamGuardCode: ' ab12c ' } });
    assert.strictEqual(start.ok, true);
    assert.strictEqual(seen.steamGuardCode, 'AB12C');
    assert.strictEqual((await waitFor(start.loginId, 'g:s')).state, 'done');
});

test('Steam answers the sign-in with a form (long return address): it is posted to Facepunch', async () => {
    const token = makeToken(STEAM_ID);
    const http = fakeHttp({ tokenPage: `<script>window.ReactNativeWebView.postMessage(JSON.stringify({"SteamId":"${STEAM_ID}","Token":"${token}"}));</script>` });
    const base = http.request;
    let signinPost = null;
    http.request = async (config) => {
        if (config.method === 'POST' && config.url === 'https://steamcommunity.com/openid/login') {
            await base(config); /* same checks on the Steam side */
            return reply(200, '<html><head><title>Steam Community</title></head><body onload="document.forms[0].submit()">' +
                `<form action="${FP}/signin-steam" method="post">` +
                '<input type="hidden" name="state" value="abc">' +
                '<input type="hidden" name="openid.mode" value="id_res">' +
                '<input type="hidden" name="openid.sig" value="s&#x2B;1">' +
                '</form></body></html>');
        }
        if (config.method === 'POST' && config.url === `${FP}/signin-steam`) {
            signinPost = config;
            if (!/Correlation/.test(config.headers.Cookie || '')) return reply(302, '', { location: '/login-failed?reason=correlation' });
            return reply(302, '', { location: '/login-complete' });
        }
        return base(config);
    };
    const steam = fakeSteam();
    const saved = [];
    const start = await RustLogin.startLogin('g:s', async (found) => { saved.push(found); return { ok: true }; },
        { http, createSteamSession: () => steam, toQr: async () => null });
    steam.emit('authenticated');
    const status = await waitFor(start.loginId, 'g:s');
    assert.strictEqual(status.state, 'done', status.error);
    assert.deepStrictEqual(saved, [{ token, steamId: STEAM_ID }]);
    assert.match(signinPost.data, /state=abc/);
    assert.match(signinPost.data, /openid.sig=s%2B1/);
    assert.strictEqual(signinPost.headers.Origin, 'https://steamcommunity.com');
    assert.ok(!/steamLoginSecure/.test(signinPost.headers.Cookie), 'Steam cookies never go to Facepunch');
});

test('an unexpected Steam answer names the page title', async () => {
    const http = fakeHttp();
    const base = http.request;
    http.request = async (config) => (config.method === 'POST' && config.url === 'https://steamcommunity.com/openid/login'
        ? reply(200, '<html><title>Sign In - Error</title><body>oops</body></html>') : base(config));
    const steam = fakeSteam();
    const start = await RustLogin.startLogin('g:s', async () => ({ ok: true }),
        { http, createSteamSession: () => steam, toQr: async () => null });
    steam.emit('authenticated');
    const status = await waitFor(start.loginId, 'g:s');
    assert.strictEqual(status.state, 'error');
    assert.match(status.error, /answered 200, page "Sign In - Error"/);
    assert.ok(!/oops/.test(status.error), "no page content beyond the title");
});

test('extractRedirectTo finds meta refresh and script redirects to Facepunch only', () => {
    assert.strictEqual(RustLogin.extractRedirectTo(`<meta http-equiv="refresh" content="0;url=${FP}/signin-steam?state=1">`, FP),
        `${FP}/signin-steam?state=1`);
    assert.strictEqual(RustLogin.extractRedirectTo(`<script>window.location.href = "${FP}/x";</script>`, FP), `${FP}/x`);
    assert.strictEqual(RustLogin.extractRedirectTo('<script>location.replace("https://evil.example/x")</script>', FP), null);
});

test('extractOpenIdForm picks the steam_openid_login form when several post to /openid/login', () => {
    const html = '<form action="https://steamcommunity.com/openid/login" method="post">' +
        '<input type="hidden" name="action" value="steam_openid_logout"><input type="hidden" name="x" value="1"></form>' +
        '<form id="openidForm" action="https://steamcommunity.com/openid/login" method="post">' +
        '<input type="hidden" name="action" value="steam_openid_login"><input type="hidden" name="nonce" value="N&#039;1"></form>';
    const form = RustLogin.extractOpenIdForm(html);
    assert.strictEqual(form.fields.get('action'), 'steam_openid_login');
    assert.strictEqual(form.fields.get('nonce'), "N'1");
});

test('a Steam error page is reported with its message and the field names sent', async () => {
    const http = fakeHttp();
    const base = http.request;
    http.request = async (config) => (config.method === 'POST' && config.url === 'https://steamcommunity.com/openid/login'
        ? reply(200, '<html><title>Steam Community :: Error</title><body><div id="message"><h3>Sorry!</h3>' +
            '<h3>An error was encountered while processing your request:</h3><h3>Invalid nonce</h3></div>' +
            '<p>secret-ish other content</p></body></html>')
        : base(config));
    const steam = fakeSteam();
    const start = await RustLogin.startLogin('g:s', async () => ({ ok: true }),
        { http, createSteamSession: () => steam, toQr: async () => null });
    steam.emit('authenticated');
    const status = await waitFor(start.loginId, 'g:s');
    assert.match(status.error, /Steam says "Sorry! An error was encountered while processing your request: Invalid nonce"/);
    assert.match(status.error, /sent action, openid.mode, openidparams, nonce/);
    assert.ok(!/secret-ish|N1|P&Q/.test(status.error), 'no other page content or field values');
});

test('current Facepunch flow: /app hands the token to rust-plus://rust-auth-session', async () => {
    const token = makeToken(STEAM_ID);
    const http = fakeHttp({ app: `rust-plus://rust-auth-session/?token=${encodeURIComponent(token)}&steamId=${STEAM_ID}` });
    const steam = fakeSteam();
    const saved = [];
    const start = await RustLogin.startLogin('g:s', async (found) => { saved.push(found); return { ok: true }; },
        { http, createSteamSession: () => steam, toQr: async () => null });
    steam.emit('authenticated');
    const status = await waitFor(start.loginId, 'g:s');
    assert.strictEqual(status.state, 'done', status.error);
    assert.deepStrictEqual(saved, [{ token, steamId: STEAM_ID }]);
    assert.ok(!http.calls.some(c => /^rust-plus:/.test(c.url)), 'the rust-plus address is never requested');
});

test('an error in the rust-plus redirect is reported', async () => {
    const http = fakeHttp({ app: 'rust-plus://rust-auth-session/?error=failed' });
    const steam = fakeSteam();
    const start = await RustLogin.startLogin('g:s', async () => ({ ok: true }),
        { http, createSteamSession: () => steam, toQr: async () => null });
    steam.emit('authenticated');
    const status = await waitFor(start.loginId, 'g:s');
    assert.strictEqual(status.error, 'Facepunch did not give a token (failed). Try again.');
});

test('keepRefreshToken: the Steam refresh token goes to onToken, and autoRenewUntil to the status', async () => {
    const token = makeToken(STEAM_ID);
    const http = fakeHttp({ tokenPage: `<script>window.ReactNativeWebView.postMessage(JSON.stringify({"SteamId":"${STEAM_ID}","Token":"${token}"}));</script>` });
    const steam = fakeSteam();
    steam.refreshToken = 'REFRESH';
    const extras = [];

    const start = await RustLogin.startLogin('g:s', async (found, extra) => { extras.push(extra); return { ok: true, expiresAt: 42, autoRenewUntil: 99 }; },
        { http, createSteamSession: () => steam, toQr: async (text) => text, keepRefreshToken: true });
    steam.emit('authenticated');
    const status = await waitFor(start.loginId, 'g:s');
    assert.strictEqual(status.state, 'done');
    assert.strictEqual(status.autoRenewUntil, 99);
    assert.deepStrictEqual(extras, [{ steamRefreshToken: 'REFRESH' }]);
    assert.ok(!JSON.stringify(status).includes('REFRESH'));
});

test('without keepRefreshToken onToken never sees the refresh token', async () => {
    const token = makeToken(STEAM_ID);
    const http = fakeHttp({ tokenPage: `<script>window.ReactNativeWebView.postMessage(JSON.stringify({"SteamId":"${STEAM_ID}","Token":"${token}"}));</script>` });
    const steam = fakeSteam();
    steam.refreshToken = 'REFRESH';
    const args = [];

    const start = await RustLogin.startLogin('g:s', async (...a) => { args.push(a); return { ok: true }; },
        { http, createSteamSession: () => steam, toQr: async (text) => text });
    steam.emit('authenticated');
    await waitFor(start.loginId, 'g:s');
    assert.strictEqual(args.length, 1);
    assert.strictEqual(args[0].length, 1);
});

test('renewWithRefreshToken: web cookies from the refresh token, then the Facepunch sign-in', async () => {
    const token = makeToken(STEAM_ID);
    const http = fakeHttp({ tokenPage: `<script>window.ReactNativeWebView.postMessage(JSON.stringify({"SteamId":"${STEAM_ID}","Token":"${token}"}));</script>` });
    const steam = fakeSteam();
    let usedToken = null;
    const getWebCookies = steam.getWebCookies;
    steam.getWebCookies = async () => { usedToken = steam.refreshToken; return getWebCookies(); };

    const found = await RustLogin.renewWithRefreshToken('REFRESH', { http, createSteamSession: () => steam });
    assert.strictEqual(usedToken, 'REFRESH');
    assert.deepStrictEqual(found, { token, steamId: STEAM_ID });
});

test('renewWithRefreshToken: a refused refresh token rejects', async () => {
    const steam = fakeSteam();
    steam.getWebCookies = async () => { throw new Error('AccessDenied'); };
    await assert.rejects(RustLogin.renewWithRefreshToken('BAD', { http: fakeHttp(), createSteamSession: () => steam }), /AccessDenied/);
});
