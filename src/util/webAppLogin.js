/*
    Rust+ login through the official Rust+ web app in a headless browser (option rustplus_browser).

    The same steps a person takes in app.playrust.com, run in headless Chromium:
      1. Open https://app.playrust.com/login and press its "log in" button. The web app sends the
         browser to https://api.facepunch.com/companion/login-direct, which sends it to Steam.
      2. Steam's sign-in page shows a QR code. The bot reads the code's link from Steam's own answer
         (https://s.team/q/...) and shows it to the user as a QR image, the same way the bot's
         earlier login did. The user approves it in the Steam mobile app.
      3. Steam's OpenID page then asks "Sign in to api.facepunch.com?": the bot presses Sign In.
      4. Facepunch sends the browser back to app.playrust.com/login#code=..., and the web app trades
         the code for its token at /login/exchange. The bot reads that answer: { steamId, token }.

    Every request is made by the web app and Steam's pages themselves; the bot only presses the two
    buttons and reads the answers. No Steam password ever reaches the bot.

    The browser profile is kept per Steam account (credentials/webapp-profiles/<steamId>, it holds
    the Steam sign-in cookies), so automatic renewal can run steps 1, 3 and 4 again without a QR code
    while Steam keeps the sign-in.

    After a login the bot stays on the web app for a short while and logs only the structure (keys
    and value types, never values) of the web app's notification history (/api/history/read) and
    synced data (/api/syncData), to build reading pairing and alarms from them next.
*/

const Crypto = require('node:crypto');
const Fs = require('node:fs');
const Path = require('node:path');

const BrowserRelay = require('./browserRelay.js');

const WEB_APP_URL = 'https://app.playrust.com/';
const API_BASE = 'https://api.facepunch.com/companion';
const QR_TIMEOUT_MS = 5 * 60 * 1000;
const RENEW_TIMEOUT_MS = 90 * 1000;
const FIRST_QR_WAIT_MS = 90 * 1000;
const SCREENSHOT_TIMEOUT_MS = 15 * 1000;
const QR_SCAN_MS = 3 * 1000;
const SESSION_TTL_MS = 14 * 60 * 1000;
const OBSERVE_MS = 20 * 1000;
const MAX_SESSIONS = 5;

const QR_URL_PATTERN = /https:\/\/s\.team\/q\/\d+\/\d+/;
const STEAM_AUTH_PATTERN = /IAuthenticationService\/(BeginAuthSessionViaQR|PollAuthSessionStatus)/;

const sessions = new Map();

class LoginError extends Error { }

function defaultLog(level, text) {
    const time = new Date().toISOString().replace('T', ' ').slice(0, 19);
    console.log(`${time} WebAppLogin [${level}]: ${text}`);
}

function profileRoot() {
    return process.env.RPP_WEBAPP_PROFILES || Path.join(__dirname, '..', '..', 'credentials', 'webapp-profiles');
}

function profileDirFor(steamId, root = profileRoot()) {
    if (!/^\d{17}$/.test(`${steamId}`)) throw new Error('Not a Steam id.');
    return Path.join(root, `steam-${steamId}`);
}

function hasProfile(steamId, root = profileRoot()) {
    try {
        return Fs.existsSync(profileDirFor(steamId, root));
    }
    catch (e) {
        return false;
    }
}

/*
    The structure of a JSON value without any of its contents: key names and value types. Keys that
    look like ids (all digits, or long hex/uuid) are shown as <id>; objects with many keys and arrays
    show the shape of their first item only. Strings show their length, nothing else.
*/
function describeShape(value, depth = 0) {
    if (depth > 6) return '…';
    if (value === null) return 'null';
    if (Array.isArray(value)) {
        return value.length === 0 ? '[]' : `[${value.length} × ${describeShape(value[0], depth + 1)}]`;
    }
    switch (typeof value) {
        case 'string': return `string(${value.length})`;
        case 'number': return Number.isInteger(value) ? 'int' : 'number';
        case 'boolean': return 'bool';
        case 'object': {
            const keys = Object.keys(value);
            const idLike = (key) => /^\d+$/.test(key) || /^[0-9a-f-]{16,}$/i.test(key);
            if (keys.length === 0) return '{}';
            if (keys.length > 25 || keys.every(idLike)) {
                return `{${keys.length} keys like <id>: ${describeShape(value[keys[0]], depth + 1)}}`;
            }
            return `{${keys.map(key => `${idLike(key) ? '<id>' : key}: ${describeShape(value[key], depth + 1)}`).join(', ')}}`;
        }
        default: return typeof value;
    }
}

/* What a web app answer looks like, for the log. Text that is JSON inside a string is opened too. */
function shapeOfBody(text) {
    let value;
    try {
        value = JSON.parse(text);
    }
    catch (e) {
        return `not JSON (${`${text}`.length} chars)`;
    }
    if (typeof value === 'string') {
        try {
            return `JSON text: ${describeShape(JSON.parse(value))}`;
        }
        catch (e) { /* a plain string */ }
    }
    return describeShape(value);
}

/* The Steam QR link inside one of Steam's (protobuf) answers, or null. */
function findQrUrl(buffer) {
    const match = Buffer.from(buffer).toString('latin1').match(QR_URL_PATTERN);
    return match ? match[0] : null;
}

/* Where a page is, for the log: host and path only (the query and fragment can hold login codes). */
function where(url) {
    try {
        const parsed = new URL(url);
        return `${parsed.host}${parsed.pathname}`;
    }
    catch (e) {
        return 'an unknown page';
    }
}

/* The Steam QR link shown in a PNG picture of the page, or null. */
async function qrUrlInPicture(png) {
    const { Jimp } = require('jimp');
    const jsQR = require('jsqr');
    const picture = await Jimp.read(png);
    const { data, width, height } = picture.bitmap;
    const found = jsQR(new Uint8ClampedArray(data.buffer, data.byteOffset, data.length), width, height);
    return found ? findQrUrl(Buffer.from(found.data, 'latin1')) : null;
}

function defaultQr(text) {
    return require('qrcode').toDataURL(text, { margin: 2, width: 280 });
}

/*
    Run the web app's login once in the browser profile at profileDir.
    options:
        interactive   true: a QR code may be shown (onQr); false: fail when Steam asks for one
        onQr(url)     a (new) Steam QR link to show
        onState(s)    'signing-in' once Steam has approved
        timeoutMs
        isCancelled() stop early
        webAppUrl     the web app (tests)
        chromium, executablePath, launchArgs (tests)
        log(level, text)
        onReady({ screenshot, location }) once the browser is open: a PNG data URL of the page the
                      login is on, and where that page is
    Resolves { steamId, token } or rejects with a LoginError.
*/
async function runWebAppLogin(profileDir, options = {}) {
    const log = options.log || defaultLog;
    const chromium = options.chromium || require('playwright-core').chromium;
    const webAppUrl = options.webAppUrl || WEB_APP_URL;
    const loginUrl = new URL('login', webAppUrl).toString();
    const timeoutMs = options.timeoutMs || (options.interactive ? QR_TIMEOUT_MS : RENEW_TIMEOUT_MS);

    Fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 });
    const context = await chromium.launchPersistentContext(profileDir, {
        headless: true,
        executablePath: options.executablePath || BrowserRelay.findChromium() || undefined,
        args: BrowserRelay.chromiumArgs(options.launchArgs)
    });

    let finished = false;
    try {
        let page = context.pages()[0] || await context.newPage();
        /* Pictures are kept: Steam's QR code may be one, and a screenshot must show it. */

        let lastLocation = null;
        const noteLocation = (url) => {
            const here = where(url);
            if (here === lastLocation || url === 'about:blank') return;
            lastLocation = here;
            log('info', `Login page: ${here}`);
        };
        if (options.onReady) {
            options.onReady({
                location: () => lastLocation,
                screenshot: async () => {
                    const png = await page.screenshot({ type: 'png', timeout: SCREENSHOT_TIMEOUT_MS });
                    return `data:image/png;base64,${png.toString('base64')}`;
                }
            });
        }

        let timer = null;
        let timeout = null;
        let scanTimer = null;
        const result = new Promise((resolve, reject) => {
            let lastQr = null;
            let signingIn = false;
            const markSigningIn = () => {
                if (signingIn) return;
                signingIn = true;
                if (options.onState) options.onState('signing-in');
            };

            let steamSeen = false;
            let authLogged = false;
            const showQr = (qrUrl, how) => {
                if (!qrUrl || qrUrl === lastQr) return;
                if (!options.interactive) {
                    reject(new LoginError('Steam asks for a new login (QR code). Log in again with ' +
                        '/credentials login or in the WebUI.'));
                    return;
                }
                if (!lastQr) log('info', `Steam's QR code found (${how}).`);
                lastQr = qrUrl;
                if (options.onQr) options.onQr(qrUrl);
            };
            const onResponse = async (response) => {
                if (finished) return;
                const url = response.url();
                let path;
                try {
                    path = new URL(url).pathname;
                }
                catch (e) {
                    return;
                }
                if (/\/login-direct$/.test(path)) log('info', `Facepunch answered the login address with HTTP ${response.status()}.`);
                if (/\/login\/exchange$/.test(path)) log('info', `The Rust+ web app login exchange answered HTTP ${response.status()}.`);
                try {
                    if (/IAuthenticationService/.test(url) && !authLogged) {
                        authLogged = true;
                        log('info', `Steam's login service answered: ${where(url)} ` +
                            `(${response.request().method()}, HTTP ${response.status()}).`);
                    }
                    if (STEAM_AUTH_PATTERN.test(url)) {
                        const qrUrl = findQrUrl(await response.body());
                        if (!steamSeen) {
                            steamSeen = true;
                            log('info', `Steam's login answered (${qrUrl ? 'with' : 'without'} a QR code).`);
                        }
                        showQr(qrUrl, 'in Steam\'s answer');
                    }
                    else if (/\/login\/exchange$/.test(path) && response.request().method() === 'POST') {
                        if (!response.ok()) {
                            reject(new LoginError(`The Rust+ web app could not finish the login (HTTP ${response.status()}).`));
                            return;
                        }
                        const answer = await response.json();
                        if (!answer || typeof answer.token !== 'string' || !answer.steamId) {
                            reject(new LoginError('The Rust+ web app login gave no token.'));
                            return;
                        }
                        resolve({ steamId: `${answer.steamId}`, token: answer.token });
                    }
                    else if (/\/login-direct$/.test(path) && response.status() === 423) {
                        reject(new LoginError('Facepunch has locked Rust+ for this Steam account (HTTP 423). Wait at ' +
                            'least a day before logging in again.'));
                    }
                    else if (/\/login-direct$/.test(path) && response.status() >= 400) {
                        reject(new LoginError(`Facepunch refused to start the Rust+ web app login (HTTP ${response.status()}). ` +
                            'Try again later.'));
                    }
                }
                catch (e) {
                    /* A body that cannot be read (redirect, page gone): not one we need. */
                }
            };
            const follow = (target) => {
                target.on('response', onResponse);
                target.on('framenavigated', (frame) => {
                    if (frame === target.mainFrame()) noteLocation(frame.url());
                });
            };
            follow(page);
            /* The log-in button may open its own window: carry on there. */
            context.on('page', (opened) => {
                if (finished) return;
                log('info', 'The Rust+ web app opened a new window for the login.');
                page = opened;
                follow(opened);
            });

            /* Steam's OpenID page: "Sign in" once Steam knows the account. */
            const pressSignIn = async () => {
                if (finished) return;
                let url;
                try {
                    url = new URL(page.url());
                }
                catch (e) {
                    return;
                }
                if (!/\/openid\/login$/.test(url.pathname)) return;
                const button = page.locator('#imageLogin, form[action*="openid/login"] input[type="submit"]').first();
                if (await button.count() > 0 && await button.isVisible().catch(() => false)) {
                    markSigningIn();
                    await button.click({ timeout: 5000 }).catch(() => { /* page moved on */ });
                }
            };
            /* Steam's QR code as the page shows it: read it from a picture of the page, so a new
               code is picked up whatever way Steam's page gets it. */
            let scanning = false;
            let scanFailed = false;
            scanTimer = setInterval(async () => {
                if (finished || scanning || signingIn) return;
                scanning = true;
                try {
                    const png = await page.screenshot({ type: 'png', timeout: SCREENSHOT_TIMEOUT_MS });
                    showQr(await qrUrlInPicture(png), 'on the page');
                }
                catch (e) {
                    if (!scanFailed && !finished) {
                        scanFailed = true;
                        log('warn', `Could not read the login page for a QR code: ${e && e.message ? e.message : e}`);
                    }
                }
                finally {
                    scanning = false;
                }
            }, options.qrScanMs || QR_SCAN_MS);
            timer = setInterval(() => {
                if (options.isCancelled && options.isCancelled()) reject(new LoginError('The login was cancelled.'));
                pressSignIn().catch(() => { /* try again next tick */ });
            }, 1000);
            timeout = setTimeout(() => reject(new LoginError(options.interactive
                ? 'The QR code was not approved in time. Start again.'
                : 'The Rust+ web app login did not finish in time.')), timeoutMs);
            context.once('close', () => reject(new LoginError('The browser closed during the login.')));
        });
        /* A rejection before anyone awaits it must not crash the process. */
        result.catch(() => { /* awaited below */ }).finally(() => {
            clearInterval(timer);
            clearInterval(scanTimer);
            clearTimeout(timeout);
        });

        const observer = observeWebApp(page, log);

        /* Log out of the web app first (keeps the Steam sign-in), so it asks for a new login. */
        await page.goto(loginUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await page.evaluate(() => {
            try { localStorage.clear(); sessionStorage.clear(); } catch (e) { /* no storage */ }
        });
        await page.goto(loginUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });

        const button = page.locator('.login-screen-btn').first();
        try {
            await button.waitFor({ state: 'visible', timeout: 20000 });
            await button.click();
            log('info', 'Pressed "log in" in the Rust+ web app.');
        }
        catch (e) {
            /* The button changed: go where it leads (see the web app's login code). */
            const target = `${options.apiBase || API_BASE}/login-direct?returnUrl=${encodeURIComponent(loginUrl)}`;
            log('warn', 'The Rust+ web app log-in button was not found; opening its login address directly.');
            await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 45000 });
        }

        const found = await result;

        /* Let the web app load as logged in and note the shape of its history and synced data. */
        const observeMs = options.observeMs === undefined ? OBSERVE_MS : options.observeMs;
        if (observeMs > 0) await new Promise(resolve => setTimeout(resolve, observeMs));
        observer.stop();
        return found;
    }
    finally {
        finished = true;
        await context.close().catch(() => { /* already closed */ });
    }
}

/* Watch the web app's answers from now on; stop() ends it. The web app loads its history right after
   the login, so this starts before the login does. */
function observeWebApp(page, log) {
    const seen = new Set();
    const onResponse = async (response) => {
        let path;
        try {
            path = new URL(response.url()).pathname;
        }
        catch (e) {
            return;
        }
        const name = path.endsWith('/api/history/read') ? 'history/read' : path.endsWith('/api/syncData') ? 'syncData' : null;
        if (!name || response.request().method() === 'OPTIONS') return;
        const key = `${name} ${response.request().method()}`;
        if (seen.has(key)) return;
        seen.add(key);
        try {
            const text = await response.text();
            log('info', `Rust+ web app ${key} (HTTP ${response.status()}) has this structure (no values): ` +
                shapeOfBody(text));
        }
        catch (e) {
            log('info', `Rust+ web app ${key} (HTTP ${response.status()}): body not readable.`);
        }
    };
    page.on('response', onResponse);
    return {
        stop: () => {
            page.off('response', onResponse);
            if (seen.size === 0) log('info', 'The Rust+ web app did not load its history or synced data while observed.');
        }
    };
}

/* ---------- login sessions (same interface as rustLogin.js) ---------- */

function pruneSessions(now = Date.now()) {
    for (const [id, session] of sessions) {
        if (session.expiresAt <= now) {
            session.cancelled = true;
            sessions.delete(id);
        }
    }
    while (sessions.size >= MAX_SESSIONS) {
        const [id, session] = sessions.entries().next().value;
        session.cancelled = true;
        sessions.delete(id);
    }
}

function moveProfile(from, steamId, root) {
    const to = profileDirFor(steamId, root);
    Fs.rmSync(to, { recursive: true, force: true });
    Fs.renameSync(from, to);
}

/*
    Start a login. The same contract as rustLogin.startLogin: onToken({ token, steamId }, extra)
    stores the token and returns { ok, error?, expiresAt?, created?, autoRenewUntil? }. extra is
    { webAppProfile: true }: renewal can use the kept browser profile.
    Returns { ok: true, loginId, qrImage, qrUrl, expiresInSeconds } or { ok: false, error }.
*/
async function startLogin(owner, onToken, deps = {}) {
    if (deps.credentials) {
        return {
            ok: false,
            error: 'The official Rust+ web app login uses the Steam app QR code; Steam name and password are ' +
                'not available with it.'
        };
    }
    const toQr = deps.toQr || defaultQr;
    const root = deps.profileRoot || profileRoot();

    pruneSessions();
    const loginId = Crypto.randomBytes(16).toString('hex');
    const profileDir = Path.join(root, `login-${loginId}`);
    const session = {
        owner, state: 'waiting', error: null, steamId: null, expiresAt: Date.now() + SESSION_TTL_MS,
        tokenExpiresAt: null, qrUrl: null, qrImage: null, cancelled: false
    };
    sessions.set(loginId, session);

    let announce;
    const firstEvent = new Promise((resolve) => { announce = resolve; });
    let browserPage = null;

    runWebAppLogin(profileDir, {
        ...deps.browser,
        interactive: true,
        log: deps.log,
        isCancelled: () => session.cancelled,
        onReady: (ready) => { browserPage = ready; },
        onQr: async (qrUrl) => {
            let image = null;
            try {
                image = await toQr(qrUrl);
            }
            catch (e) { /* the link still works */ }
            session.qrUrl = qrUrl;
            session.qrImage = image;
            announce();
        },
        onState: (state) => {
            if (session.state === 'waiting' || session.state === 'scanned') session.state = state;
        }
    }).then(async (found) => {
        session.state = 'signing-in';
        session.steamId = found.steamId;
        try {
            moveProfile(profileDir, found.steamId, root);
        }
        catch (e) {
            /* Renewal will need a QR login again; the token is still good. */
        }
        const saved = await onToken(found, deps.keepRefreshToken ? { webAppProfile: true } : {});
        if (!saved || !saved.ok) throw new LoginError((saved && saved.error) || 'The token was not accepted.');
        session.tokenExpiresAt = saved.expiresAt || null;
        session.created = saved.created === true;
        session.autoRenewUntil = saved.autoRenewUntil || null;
        session.state = 'done';
    }).catch((e) => {
        session.state = 'error';
        session.error = e instanceof LoginError ? e.message : `Login failed: ${e && e.message ? e.message : e}`;
        Fs.rmSync(profileDir, { recursive: true, force: true });
    }).finally(announce);

    const timer = new Promise(resolve => setTimeout(resolve, deps.firstQrWaitMs || FIRST_QR_WAIT_MS));
    await Promise.race([firstEvent, timer]);

    if (session.state === 'error') {
        sessions.delete(loginId);
        return { ok: false, error: session.error };
    }
    /* No QR code seen: show the page itself. If Steam shows its QR code there, it can be scanned
       from the picture; if not, the picture shows where the login stopped. */
    if (session.state === 'waiting' && !session.qrUrl && browserPage) {
        const log = deps.log || defaultLog;
        log('warn', `No Steam QR code after ${Math.round((deps.firstQrWaitMs || FIRST_QR_WAIT_MS) / 1000)} ` +
            `seconds; the login is on ${browserPage.location() || 'no page yet'}. Showing a screenshot of it.`);
        try {
            session.qrImage = await browserPage.screenshot();
        }
        catch (e) {
            log('warn', `Could not take a screenshot of the login page: ${e && e.message ? e.message : e}`);
        }
    }
    return {
        ok: true, loginId, qrImage: session.qrImage, qrUrl: session.qrUrl,
        expiresInSeconds: QR_TIMEOUT_MS / 1000
    };
}

/*
    Automatic renewal: the web app login again in the account's kept browser profile, without a QR
    code. Resolves { token, steamId } or rejects (e.g. Steam asks for a new login).
*/
async function renewWithProfile(steamId, deps = {}) {
    const root = deps.profileRoot || profileRoot();
    const dir = profileDirFor(steamId, root);
    if (!Fs.existsSync(dir)) throw new LoginError('No Rust+ web app login is kept for this account. Log in again.');
    return runWebAppLogin(dir, { ...deps.browser, interactive: false, log: deps.log });
}

function submitCode() {
    return { ok: false, error: 'This login is not waiting for a Steam Guard code.' };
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
        guard: null,
        qrUrl: session.state === 'waiting' ? session.qrUrl : null,
        qrImage: session.state === 'waiting' ? session.qrImage : null
    };
}

function cancelLogin(loginId, owner) {
    const session = typeof loginId === 'string' ? sessions.get(loginId) : undefined;
    if (!session || session.owner !== owner) return false;
    session.cancelled = true;
    sessions.delete(loginId);
    return true;
}

function removeProfile(steamId, root = profileRoot()) {
    try {
        Fs.rmSync(profileDirFor(steamId, root), { recursive: true, force: true });
        return true;
    }
    catch (e) {
        return false;
    }
}

module.exports = {
    WEB_APP_URL,
    API_BASE,
    LoginError,
    startLogin,
    renewWithProfile,
    submitCode,
    getLoginStatus,
    cancelLogin,
    runWebAppLogin,
    describeShape,
    shapeOfBody,
    findQrUrl,
    qrUrlInPicture,
    hasProfile,
    removeProfile,
    profileDirFor,
    _sessions: sessions
};
