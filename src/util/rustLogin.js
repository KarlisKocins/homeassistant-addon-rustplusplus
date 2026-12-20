/*
    Get a Rust+ auth token without the phone app or a browser extension.

    The Facepunch login (https://companion-rust.facepunch.com/login) sends the browser to Steam's
    OpenID page and Steam sends it back to /signin-steam. Since Facepunch's October 2026 rework the
    token only leaves through the Rust+ app's return address: /login?returnUrl=/app?returnUrl=
    rust-plus://rust-auth-session, and /app then redirects to
    rust-plus://rust-auth-session/?token=...&steamId=... A normal browser cannot open rust-plus://,
    and without that returnUrl the login ends on rust.facepunch.com/companion with no token.

    Here the add-on runs that whole login itself:
      1. It opens the Facepunch login and keeps the correlation cookie that ties the sign-in to it.
      2. It starts a Steam QR login (steam-session). The user scans the QR code with the Steam
         mobile app and approves it, so no password ever reaches the add-on.
      3. With the resulting Steam web cookies it opens Steam's OpenID page and submits its
         "Sign in" form, which sends it back to Facepunch's /signin-steam. The form is
         multipart/form-data: Steam answers a URL-encoded post with "Invalid Params".
      4. It follows that with its Facepunch cookies to /app and reads the token from the
         rust-plus:// redirect, which it never follows.

    Facepunch's /app answers with a page instead of the redirect to a Windows User-Agent, so the
    add-on identifies as Chrome on Linux.

    The Steam session is only kept in memory for the length of one login and is then dropped. Only
    steamcommunity.com and companion-rust.facepunch.com are requested. Tokens are never logged.
*/

const Axios = require('axios');
const Crypto = require('node:crypto');

const RustRelay = require('./rustRelay.js');

const ORIGIN = 'https://companion-rust.facepunch.com';
const STEAM_ORIGIN = 'https://steamcommunity.com';
const LOGIN_PATH = '/login';
const CALLBACK_PATH = '/signin-steam';
/* The Rust+ app's return address: /app hands the token to rust-plus://rust-auth-session. */
const APP_RETURN_URL = '/app?returnUrl=rust-plus://rust-auth-session';
const QR_TIMEOUT_MS = 5 * 60 * 1000;
const SESSION_TTL_MS = 14 * 60 * 1000; /* Facepunch's correlation cookie lasts 15 minutes. */
const MAX_SESSIONS = 20;
const MAX_HOPS = 6;
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
    'Chrome/131.0 Safari/537.36';

const sessions = new Map();

/* ---------- cookie jar ---------- */

function storeCookies(jar, setCookieHeaders) {
    for (const header of [].concat(setCookieHeaders || [])) {
        const pair = `${header}`.split(';')[0];
        const index = pair.indexOf('=');
        if (index <= 0) continue;
        const name = pair.slice(0, index).trim();
        const value = pair.slice(index + 1).trim();
        if (value === '' || /expires=Thu, 01 Jan 1970/i.test(header)) jar.delete(name);
        else jar.set(name, value);
    }
}

function cookieHeader(jar) {
    return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
}

/* Steam cookies from steam-session that apply to steamcommunity.com. */
function steamCommunityJar(cookieStrings) {
    const jar = new Map();
    for (const cookie of cookieStrings || []) {
        const domain = `${cookie}`.match(/;\s*Domain=([^;]+)/i);
        if (domain && !/(^|\.)steamcommunity\.com$/i.test(domain[1].trim().replace(/^\./, ''))) continue;
        storeCookies(jar, [cookie]);
    }
    return jar;
}

/* ---------- parsing ---------- */

function isOnHost(value, origin) {
    try {
        const url = new URL(value);
        return url.protocol === 'https:' && url.host === new URL(origin).host;
    }
    catch (e) {
        return false;
    }
}

function decodeEntities(text) {
    return `${text}`.replace(/&quot;/g, '"').replace(/&#x2B;/gi, '+').replace(/&#43;/g, '+')
        .replace(/&#x2F;/gi, '/').replace(/&#x3D;/gi, '=').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#0?39;/g, "'")
        .replace(/&amp;/g, '&');
}

function attribute(tag, name) {
    const match = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i'));
    return match ? decodeEntities(match[1] !== undefined ? match[1] : match[2]) : null;
}

function extractVerificationToken(html) {
    for (const match of `${html}`.matchAll(/<input\b[^>]*>/gi)) {
        if (attribute(match[0], 'name') === '__RequestVerificationToken') return attribute(match[0], 'value');
    }
    return null;
}

/*
    Find Steam's OpenID "Sign in" form: the form posting to /openid/login, with its hidden fields.
    Returns { action, fields } or null.
*/
function extractOpenIdForm(html) {
    const candidates = [];
    for (const form of `${html}`.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
        const tag = `<form ${form[1]}>`;
        const action = attribute(tag, 'action');
        if (!action || !/\/openid\/login\b/.test(action)) continue;
        const absolute = new URL(action, STEAM_ORIGIN).toString();
        if (!isOnHost(absolute, STEAM_ORIGIN)) continue;

        const fields = new URLSearchParams();
        for (const input of form[2].matchAll(/<input\b[^>]*>/gi)) {
            const type = (attribute(input[0], 'type') || '').toLowerCase();
            const name = attribute(input[0], 'name');
            if (type === 'hidden' && name) fields.append(name, attribute(input[0], 'value') || '');
        }
        if ([...fields.keys()].length === 0) continue;
        /* The sign-in form is the one with action=steam_openid_login (id="openidForm"). */
        const score = (fields.get('action') === 'steam_openid_login' ? 2 : 0) + (attribute(tag, 'id') === 'openidForm' ? 1 : 0);
        const multipart = /multipart\/form-data/i.test(attribute(tag, 'enctype') || '');
        candidates.push({ action: absolute, fields: fields, multipart: multipart, score: score });
    }
    if (candidates.length === 0) return null;
    const best = candidates.reduce((x, y) => (y.score > x.score ? y : x));
    return { action: best.action, fields: best.fields, multipart: best.multipart };
}

/*
    Find a form that posts to origin (Steam's OpenID answer when the return address is too long for a
    redirect: an auto-submitting form with the openid.* fields). Returns { action, fields } or null.
*/
function extractFormTo(html, origin) {
    for (const form of `${html}`.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
        const action = attribute(`<form ${form[1]}>`, 'action');
        if (!action) continue;
        let absolute;
        try {
            absolute = new URL(action, STEAM_ORIGIN).toString();
        }
        catch (e) {
            continue;
        }
        if (!isOnHost(absolute, origin)) continue;
        const fields = new URLSearchParams();
        for (const input of form[2].matchAll(/<input\b[^>]*>/gi)) {
            const name = attribute(input[0], 'name');
            if (name) fields.append(name, attribute(input[0], 'value') || '');
        }
        return { action: absolute, fields: fields };
    }
    return null;
}

/* A meta refresh or script redirect to origin, as an absolute address, or null. */
function extractRedirectTo(html, origin) {
    const text = `${html}`;
    const candidates = [];
    const meta = text.match(/<meta[^>]+http-equiv\s*=\s*["']?refresh["']?[^>]*>/i);
    if (meta) {
        const content = attribute(meta[0], 'content') || '';
        const url = content.match(/url\s*=\s*['"]?([^'"]+)/i);
        if (url) candidates.push(url[1]);
    }
    for (const match of text.matchAll(/(?:window\.)?location(?:\.href)?\s*=\s*["']([^"']+)["']/g)) candidates.push(match[1]);
    for (const match of text.matchAll(/location\.(?:replace|assign)\(\s*["']([^"']+)["']/g)) candidates.push(match[1]);
    for (const candidate of candidates) {
        try {
            const absolute = new URL(decodeEntities(candidate.replace(/\\\//g, '/')), STEAM_ORIGIN).toString();
            if (isOnHost(absolute, origin)) return absolute;
        }
        catch (e) { /* not an address */ }
    }
    return null;
}

/*
    Short description of an unexpected page for error messages: its title, where it redirects and
    where its forms post (host and path only, never field values or other page content).
*/
function describePage(response) {
    const parts = [];
    const location = response.headers && response.headers.location;
    if (location) {
        try {
            const url = new URL(location, STEAM_ORIGIN);
            parts.push(`to ${url.host}${url.pathname}`);
        }
        catch (e) { /* not an address */ }
    }
    if (response.status === 200) {
        const title = pageTitle(response.data);
        if (title) parts.push(`page "${title}"`);
        const message = steamErrorText(response.data);
        if (message) parts.push(`Steam says "${message}"`);
        const actions = [];
        for (const form of `${response.data}`.matchAll(/<form\b([^>]*)>/gi)) {
            const action = attribute(`<form ${form[1]}>`, 'action');
            try {
                const url = new URL(action || '', STEAM_ORIGIN);
                actions.push(`${url.host}${url.pathname}`);
            }
            catch (e) { /* not an address */ }
        }
        if (actions.length > 0) parts.push(`forms to ${[...new Set(actions)].slice(0, 3).join(', ')}`);
    }
    return parts.length > 0 ? `, ${parts.join(', ')}` : '';
}

/* The message of a Steam Community error page (its generic error text, not other page content). */
function steamErrorText(html) {
    const text = `${html}`;
    const block = text.match(/<div[^>]+id\s*=\s*["']message["'][^>]*>([\s\S]*?)<\/div>/i) ||
        text.match(/<div[^>]+class\s*=\s*["'][^"']*error_ctn[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
    if (!block) return '';
    return decodeEntities(block[1].replace(/<script\b[\s\S]*?<\/script[^>]*>/gi, ' ').replace(/<[^>]+>/g, ' '))
        .replace(/\s+/g, ' ').trim().slice(0, 200);
}

/* Title of a page, for error messages (no page content beyond it). */
function pageTitle(html) {
    const match = `${html}`.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    return match ? decodeEntities(match[1]).replace(/\s+/g, ' ').trim().slice(0, 80) : '';
}

/*
    Find a Rust+ auth token in a page or address. Tokens look like <base64 JSON>.<signature> with a
    steamId in the JSON. Returns { token, steamId } or null.
*/
function extractAuthToken(text) {
    if (typeof text !== 'string' || text.length === 0) return null;

    const candidates = [];
    const query = text.match(/[?&]token=([^&#"'\s]+)/i);
    if (query) candidates.push(query[1]);
    for (const match of text.matchAll(/\\?"(?:Token|token|AuthToken|authToken)\\?"\s*:\s*\\?"([^"\\]+)/g)) {
        candidates.push(match[1]);
    }
    for (const match of text.matchAll(/[A-Za-z0-9+/_-]{20,}={0,2}\.[A-Za-z0-9+/_=-]{10,}/g)) {
        candidates.push(match[0]);
    }

    for (const candidate of candidates) {
        const value = RustRelay.normaliseAuthToken(decodeEntities(candidate.replace(/\\\//g, '/')));
        const parsed = value ? RustRelay.parseAuthToken(value) : null;
        if (parsed && parsed.steamId && /^\d{17}$/.test(parsed.steamId)) {
            return { token: value, steamId: parsed.steamId };
        }
    }
    return null;
}

/* ---------- http ---------- */

/* A multipart/form-data body, as a browser sends a form with that enctype. */
function multipartBody(fields) {
    const boundary = `----WebKitFormBoundary${Crypto.randomBytes(12).toString('hex')}`;
    let body = '';
    for (const [name, value] of fields) {
        body += `--${boundary}\r\nContent-Disposition: form-data; name="${name.replace(/"/g, '%22')}"\r\n\r\n${value}\r\n`;
    }
    body += `--${boundary}--\r\n`;
    return { body: body, contentType: `multipart/form-data; boundary=${boundary}` };
}

async function request(http, jar, method, url, form, referer, multipart = false) {
    const encoded = form && multipart ? multipartBody(form) : null;
    const response = await http.request({
        method: method,
        url: url,
        data: form ? (encoded ? encoded.body : form.toString()) : undefined,
        maxRedirects: 0,
        validateStatus: () => true,
        responseType: 'text',
        transformResponse: [(body) => body],
        timeout: 20000,
        headers: {
            'User-Agent': USER_AGENT,
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            ...(jar.size > 0 ? { 'Cookie': cookieHeader(jar) } : {}),
            ...(form ? {
                'Content-Type': encoded ? encoded.contentType : 'application/x-www-form-urlencoded',
                'Origin': new URL(referer || url).origin
            } : {}),
            ...(referer ? { 'Referer': referer } : {})
        }
    });
    storeCookies(jar, response.headers['set-cookie']);
    return response;
}

class LoginError extends Error { }

/* Facepunch: open the login form and submit it. Returns the Steam OpenID address to continue at. */
async function beginFacepunchLogin(http, jar) {
    const loginUrl = `${ORIGIN}${LOGIN_PATH}?returnUrl=${encodeURIComponent(APP_RETURN_URL)}`;
    const page = await request(http, jar, 'GET', loginUrl);
    if (page.status !== 200) throw new LoginError(`The Facepunch login page answered ${page.status}.`);

    const verification = extractVerificationToken(page.data);
    if (!verification) throw new LoginError('The Facepunch login page has changed: no login form found.');

    const form = new URLSearchParams({ returnUrl: APP_RETURN_URL, __RequestVerificationToken: verification });
    const post = await request(http, jar, 'POST', loginUrl, form, loginUrl);
    const location = post.headers.location;
    if (post.status < 300 || post.status >= 400 || !location || !isOnHost(location, STEAM_ORIGIN)) {
        throw new LoginError(`Facepunch did not send the login on to Steam (answered ${post.status}).`);
    }
    return location;
}

/*
    Steam: with a logged-in jar, sign in to Facepunch. Returns how to continue at Facepunch's
    /signin-steam: { method: 'GET', url } (redirect) or { method: 'POST', url, fields } (form).
*/
async function approveOnSteam(http, steamJar, openIdUrl) {
    let url = openIdUrl;
    let page = null;
    for (let hop = 0; hop < MAX_HOPS; hop++) {
        page = await request(http, steamJar, 'GET', url);
        const location = page.headers.location;
        if (page.status >= 300 && page.status < 400 && location) {
            const next = new URL(location, url).toString();
            if (isOnHost(next, ORIGIN)) return next; /* Already approved before: straight back. */
            if (!isOnHost(next, STEAM_ORIGIN)) throw new LoginError('Steam redirected somewhere unexpected.');
            if (/\/openid\/loginform\b|\/login\/home\b/.test(new URL(next).pathname)) {
                throw new LoginError('Steam did not accept the login session. Try again.');
            }
            url = next;
            continue;
        }
        break;
    }

    const form = page && page.status === 200 ? extractOpenIdForm(page.data) : null;
    if (!form) throw new LoginError(`Steam's sign-in page has changed or did not load (answered ${page ? page.status : '-'}).`);

    const post = await request(http, steamJar, 'POST', form.action, form.fields, url, form.multipart);
    const location = post.headers.location;
    if (location && /\/openid\/loginform\b|\/login\/home\b/.test(new URL(location, form.action).pathname)) {
        throw new LoginError('Steam did not accept the login session. Try again.');
    }
    if (location && isOnHost(new URL(location, form.action).toString(), ORIGIN)) {
        return { method: 'GET', url: new URL(location, form.action).toString() };
    }
    if (post.status === 200) {
        /* Long return address: Steam answers with a form that the browser posts to Facepunch. */
        const back = extractFormTo(post.data, ORIGIN);
        if (back) return { method: 'POST', url: back.action, fields: back.fields };
        const redirect = extractRedirectTo(post.data, ORIGIN);
        if (redirect) return { method: 'GET', url: redirect };
    }
    throw new LoginError(`Steam did not send the sign-in back to Facepunch (answered ${post.status}` +
        `${describePage(post)}; sent ${[...new Set(form.fields.keys())].join(', ')}).`);
}

/* Facepunch: finish the sign-in with the correlation cookie and read the token. */
async function collectToken(http, jar, callback) {
    const step = typeof callback === 'string' ? { method: 'GET', url: callback } : callback;
    const seen = [];
    let url = step.url;
    for (let hop = 0; hop < MAX_HOPS; hop++) {
        const response = hop === 0 && step.method === 'POST'
            ? await request(http, jar, 'POST', url, step.fields, `${STEAM_ORIGIN}/`)
            : await request(http, jar, 'GET', url);
        const location = response.headers.location;

        const found = extractAuthToken(location || '') || extractAuthToken(response.data || '');
        if (found) return found;

        seen.push(response.status);
        if (location && /^rust-plus:/i.test(location)) {
            const error = new URL(location).searchParams.get('error');
            throw new LoginError(`Facepunch did not give a token${error ? ` (${error})` : ''}. Try again.`);
        }
        if (response.status >= 300 && response.status < 400 && location) {
            const next = new URL(location, url).toString();
            if (/\/login-failed\b/.test(next)) {
                const reason = new URL(next).searchParams.get('reason');
                throw new LoginError(`Facepunch rejected the sign-in${reason ? ` (${reason})` : ''}. Try again.`);
            }
            if (!isOnHost(next, ORIGIN)) break;
            url = next;
            continue;
        }
        break;
    }
    throw new LoginError(`Facepunch did not return a token (answers: ${seen.join(', ') || 'none'}).`);
}

/* ---------- sessions ---------- */

function pruneSessions(now = Date.now()) {
    for (const [id, session] of sessions) {
        if (session.expiresAt <= now) {
            cancelSteam(session);
            sessions.delete(id);
        }
    }
    while (sessions.size >= MAX_SESSIONS) {
        const [id, session] = sessions.entries().next().value;
        cancelSteam(session);
        sessions.delete(id);
    }
}

function cancelSteam(session) {
    if (session.steam) {
        try { session.steam.cancelLoginAttempt(); } catch (e) { /* already finished */ }
        session.steam.removeAllListeners();
        session.steam = null;
    }
}

function fail(session, error) {
    session.state = 'error';
    session.error = error instanceof LoginError ? error.message : `Login failed: ${error && error.message ? error.message : error}`;
    cancelSteam(session);
}

function defaultSteamSession() {
    const { LoginSession, EAuthTokenPlatformType } = require('steam-session');
    return new LoginSession(EAuthTokenPlatformType.WebBrowser);
}

function defaultQr(text) {
    return require('qrcode').toDataURL(text, { margin: 2, width: 280 });
}

/* Guard types from steam-session's EAuthSessionGuardType. */
const GUARD = { EmailCode: 2, DeviceCode: 3, DeviceConfirmation: 4, EmailConfirmation: 5 };

function steamError(prefix, e) {
    const reason = e && e.message ? e.message : `${e}`;
    if (/InvalidPassword/i.test(reason)) return new LoginError('Wrong Steam account name or password.');
    if (/RateLimitExceeded/i.test(reason)) return new LoginError('Steam is rate limiting logins. Wait a while and try again.');
    if (/TwoFactorCodeMismatch|InvalidLoginAuthCode/i.test(reason)) return new LoginError('Wrong Steam Guard code.');
    if (/Expired/i.test(reason)) return new LoginError('The Steam Guard code has expired. Use a new one.');
    return new LoginError(`${prefix}: ${reason}`);
}

/*
    Start a login. owner ties it to the account it was started for (e.g. "<guildId>:<steamId>").
    onToken({ token, steamId }) is called once with the token and returns { ok, error?, expiresAt? }:
    it decides whether the token is accepted (e.g. belongs to the right account) and stores it.

    deps.keepRefreshToken: also pass the Steam refresh token of the login to onToken as its second
    argument ({ steamRefreshToken }), for automatic renewal (tokenRenewal.js). Off by default.

    deps.credentials = { accountName, password, steamGuardCode? } logs in with the Steam account
    name and password instead of a QR code. The password is passed to Steam only; it is never
    stored or logged. Steam may then ask for a Steam Guard code (submitCode) or an approval in the
    Steam app or by email, which the login waits for.

    Returns { ok: true, loginId, qrImage, qrUrl } (QR) or { ok: true, loginId, state, guard }
    (credentials), or { ok: false, error }.
*/
async function startLogin(owner, onToken, deps = {}) {
    const http = deps.http || Axios;
    const createSteamSession = deps.createSteamSession || defaultSteamSession;
    const toQr = deps.toQr || defaultQr;
    const credentials = deps.credentials || null;

    pruneSessions();
    const jar = new Map();
    let openIdUrl;
    try {
        openIdUrl = await beginFacepunchLogin(http, jar);
    }
    catch (e) {
        return { ok: false, error: e instanceof LoginError ? e.message : `Could not reach Facepunch: ${e.message}` };
    }

    const steam = createSteamSession();
    steam.loginTimeout = QR_TIMEOUT_MS;
    const loginId = Crypto.randomBytes(16).toString('hex');
    const session = {
        owner: owner, state: 'waiting', error: null, steamId: null, expiresAt: Date.now() + SESSION_TTL_MS,
        tokenExpiresAt: null, steam: steam, guard: null
    };

    steam.on('remoteInteraction', () => { if (session.state === 'waiting') session.state = 'scanned'; });
    steam.on('timeout', () => fail(session, new LoginError(credentials
        ? 'The login was not approved in time. Start again.'
        : 'The QR code was not approved in time. Start again.')));
    steam.on('error', (error) => fail(session, steamError('Steam login failed', error)));
    steam.on('authenticated', async () => {
        session.state = 'signing-in';
        session.guard = null;
        try {
            const cookies = await steam.getWebCookies();
            const steamRefreshToken = deps.keepRefreshToken ? steam.refreshToken : undefined;
            cancelSteam(session);
            const callback = await approveOnSteam(http, steamCommunityJar(cookies), openIdUrl);
            const found = await collectToken(http, jar, callback);
            session.steamId = found.steamId;

            const saved = await (deps.keepRefreshToken ? onToken(found, { steamRefreshToken }) : onToken(found));
            if (!saved || !saved.ok) throw new LoginError((saved && saved.error) || 'The token was not accepted.');
            session.tokenExpiresAt = saved.expiresAt || null;
            session.created = saved.created === true;
            session.autoRenewUntil = saved.autoRenewUntil || null;
            session.state = 'done';
        }
        catch (e) {
            fail(session, e);
        }
    });

    if (credentials) {
        let started;
        try {
            started = await steam.startWithCredentials({
                accountName: credentials.accountName,
                password: credentials.password,
                steamGuardCode: credentials.steamGuardCode ? `${credentials.steamGuardCode}`.trim().toUpperCase() : undefined
            });
        }
        catch (e) {
            cancelSteam(session);
            return { ok: false, error: steamError('Could not log in to Steam', e).message };
        }
        sessions.set(loginId, session);
        if (started && started.actionRequired) {
            const types = (started.validActions || []).map(a => a.type);
            const email = (started.validActions || []).find(a => a.type === GUARD.EmailCode || a.type === GUARD.EmailConfirmation);
            session.guard = {
                code: types.includes(GUARD.DeviceCode) ? 'app' : types.includes(GUARD.EmailCode) ? 'email' : null,
                confirm: types.includes(GUARD.DeviceConfirmation) ? 'app' : types.includes(GUARD.EmailConfirmation) ? 'email' : null,
                emailDomain: email && email.detail ? `${email.detail}` : null
            };
            session.state = 'guard';
        }
        /* Otherwise Steam needed no Steam Guard step and 'authenticated' follows by itself. */
        return { ok: true, loginId: loginId, state: session.state, guard: session.guard };
    }

    let qrUrl;
    try {
        qrUrl = (await steam.startWithQR()).qrChallengeUrl;
    }
    catch (e) {
        cancelSteam(session);
        return { ok: false, error: `Could not start the Steam QR login: ${e.message}` };
    }
    sessions.set(loginId, session);

    let qrImage = null;
    try {
        qrImage = await toQr(qrUrl);
    }
    catch (e) {
        /* The page can still show the link. */
    }
    return { ok: true, loginId: loginId, qrImage: qrImage, qrUrl: qrUrl, expiresInSeconds: QR_TIMEOUT_MS / 1000 };
}

/*
    Automatic renewal: sign in to Facepunch again with a Steam refresh token kept from an earlier
    login, without the owner. Resolves { token, steamId } or rejects with the reason.
    deps (for tests): http, createSteamSession.
*/
async function renewWithRefreshToken(refreshToken, deps = {}) {
    const http = deps.http || Axios;
    const steam = (deps.createSteamSession || defaultSteamSession)();
    steam.refreshToken = refreshToken;
    const cookies = await steam.getWebCookies();

    const jar = new Map();
    const openIdUrl = await beginFacepunchLogin(http, jar);
    const callback = await approveOnSteam(http, steamCommunityJar(cookies), openIdUrl);
    return collectToken(http, jar, callback);
}

/* Send the Steam Guard code a credentials login is waiting for. Returns { ok } or { ok: false, error }. */
async function submitCode(loginId, owner, code) {
    const session = typeof loginId === 'string' ? sessions.get(loginId) : undefined;
    if (!session || session.owner !== owner) return { ok: false, error: 'This login has expired. Start again.' };
    if (session.state !== 'guard' || !session.steam || !session.guard || !session.guard.code) {
        return { ok: false, error: 'This login is not waiting for a Steam Guard code.' };
    }
    const clean = `${code || ''}`.trim().toUpperCase();
    if (!/^[A-Z0-9]{5}$/.test(clean)) return { ok: false, error: 'A Steam Guard code has 5 letters or digits.' };
    try {
        await session.steam.submitSteamGuardCode(clean);
    }
    catch (e) {
        /* A wrong code can be retried; the session stays open. */
        return { ok: false, error: steamError('Steam did not accept the code', e).message };
    }
    if (session.state === 'guard') session.state = 'signing-in';
    return { ok: true };
}

/* State of a login: waiting | scanned | signing-in | done | error. Never includes the token. */
function getLoginStatus(loginId, owner) {
    const session = typeof loginId === 'string' ? sessions.get(loginId) : undefined;
    if (!session || session.owner !== owner) return { state: 'error', error: 'This login has expired. Start again.' };
    return {
        state: session.state,
        error: session.error,
        steamId: session.steamId,
        expiresAt: session.tokenExpiresAt,
        created: session.created === true,
        autoRenewUntil: session.autoRenewUntil || null,
        guard: session.guard || null
    };
}

function cancelLogin(loginId, owner) {
    const session = typeof loginId === 'string' ? sessions.get(loginId) : undefined;
    if (!session || session.owner !== owner) return false;
    cancelSteam(session);
    sessions.delete(loginId);
    return true;
}

/* With the option rustplus_browser every login runs in the official Rust+ web app instead
   (webAppLogin.js), with the same interface. */
const webApp = () => require('./browserRelay.js').isEnabled();
const viaWebApp = (own, name) => (...args) => (webApp() ? require('./webAppLogin.js')[name](...args) : own(...args));

module.exports = {
    ORIGIN,
    startLogin: viaWebApp(startLogin, 'startLogin'),
    renewWithRefreshToken,
    getLoginStatus: viaWebApp(getLoginStatus, 'getLoginStatus'),
    cancelLogin: viaWebApp(cancelLogin, 'cancelLogin'),
    submitCode: viaWebApp(submitCode, 'submitCode'),
    extractAuthToken,
    extractOpenIdForm,
    extractFormTo,
    extractRedirectTo,
    extractVerificationToken,
    steamCommunityJar,
    storeCookies,
    cookieHeader,
    /* For scripts/live-login-check.js, which runs these steps against the real sites. */
    _live: { request, beginFacepunchLogin, LoginError, STEAM_ORIGIN, APP_RETURN_URL, USER_AGENT },
    _sessions: sessions
};
