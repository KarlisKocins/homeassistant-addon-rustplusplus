/*
    Rust+ relay through a headless browser on the official Rust+ web app.

    The official Rust+ web app (https://app.playrust.com, also what Rust+ Desktop shows in its
    internal browser) talks to the Facepunch relay over one websocket:
        wss://companion-rust.facepunch.com/socket/<relayServerId>
    With the add-on option `rustplus_browser` on, the bot does not open that websocket itself.
    It starts a headless Chromium, opens the official web app in it, and has the page open the
    relay websocket. The connection then comes from a real browser on app.playrust.com: Chrome's
    own network stack, headers, TLS and origin. Requests and answers are the same protobuf frames
    as before, passed between the page and the bot, so every bot feature works unchanged.

    createSocket() returns an object with the parts of the `ws` WebSocket interface that
    RelayRustPlus and rustplus.js use: on('open'|'message'|'error'|'close'), send(), close(),
    terminate(), readyState and bufferedAmount.

    One browser and one page serve every connection. The browser is started on the first
    connection and started again when it goes away.
*/

/* The page* functions below run in the browser. */
/* global window, document */

const EventEmitter = require('events');
const Fs = require('fs');

const WEB_APP_URL = 'https://app.playrust.com/';
/* Where the web app's relay socket goes: wss://api.facepunch.com/companion/socket/<id>?v=<build>. */
const WEB_APP_RELAY_BASE_URL = 'wss://api.facepunch.com/companion';
const PAGE_LOAD_TIMEOUT_MS = 45 * 1000;
const OPEN_TIMEOUT_MS = 30 * 1000;
/* How long a failed socket waits for Chromium's reason (the HTTP status) before reporting. */
const ERROR_REASON_WAIT_MS = 300;

const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

const CHROMIUM_CANDIDATES = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/lib/chromium/chromium'];

function isEnabled(env = process.env) {
    return `${env.RPP_RUSTPLUS_BROWSER || ''}`.toLowerCase() === 'true';
}

/* Chromium arguments for running inside the add-on container (as root, small /dev/shm, no GPU). */
function chromiumArgs(extra = []) {
    return ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--mute-audio', ...(extra || [])];
}

/* The web app's build time from its configuration ("H9":"<ISO date>"): the web app sends it as the
   relay socket's ?v=. null when not found. */
function parseAppVersion(scriptText) {
    const match = `${scriptText || ''}`.match(/"H9":"(\d{4}-\d{2}-\d{2}T[^"]+)"/);
    if (!match) return null;
    const ms = Date.parse(match[1]);
    return Number.isFinite(ms) ? ms : null;
}

function findChromium(env = process.env, exists = Fs.existsSync) {
    if (env.RPP_CHROMIUM_PATH) return env.RPP_CHROMIUM_PATH;
    return CHROMIUM_CANDIDATES.find(path => exists(path)) || null;
}

/* Chromium's text for a failed websocket handshake -> the `ws` library's wording, which
   RustRelay.classifyFailure() reads to tell a refused token from a network problem. */
function handshakeErrorMessage(reason) {
    const text = `${reason || ''}`;
    const code = text.match(/Unexpected response code: (\d{3})/);
    if (code) return `Unexpected server response: ${code[1]}`;
    if (/HTTP Authentication failed/i.test(text)) return 'Unexpected server response: 401';
    return text ? `Browser relay connection failed: ${text}` : 'Browser relay connection failed';
}

/* Runs in the page. Keeps the sockets in window.__rpp and reports to the bot through the
   __rppEvent binding; binary frames go across as base64. */
function pageOpenSocket({ id, url, protocols }) {
    const report = (type, data) => window.__rppEvent({ id, type, data });
    window.__rpp = window.__rpp || {};
    let ws;
    try {
        ws = new WebSocket(url, protocols);
    }
    catch (e) {
        report('error', `${e && e.message ? e.message : e}`);
        report('close', { code: 1006, reason: '' });
        return;
    }
    ws.binaryType = 'arraybuffer';
    window.__rpp[id] = ws;
    ws.onopen = () => report('open', ws.protocol);
    ws.onerror = () => report('error', '');
    ws.onclose = (e) => {
        delete window.__rpp[id];
        report('close', { code: e.code, reason: e.reason });
    };
    ws.onmessage = (e) => {
        if (typeof e.data === 'string') {
            report('text', e.data);
            return;
        }
        const bytes = new Uint8Array(e.data);
        let binary = '';
        for (let i = 0; i < bytes.length; i += 0x8000) {
            binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        }
        report('binary', btoa(binary));
    };
}

function pageSend({ id, data }) {
    const ws = window.__rpp && window.__rpp[id];
    if (!ws || ws.readyState !== 1) return false;
    const binary = atob(data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    ws.send(bytes);
    return true;
}

function pageClose({ id }) {
    const ws = window.__rpp && window.__rpp[id];
    if (ws) ws.close(1000);
}

class BrowserSocket extends EventEmitter {
    constructor(relay, id, url, protocols) {
        super();
        this.relay = relay;
        this.id = id;
        this.url = url;
        this.protocols = protocols;
        this.readyState = CONNECTING;
        this.bufferedAmount = 0;
        this.protocol = '';
        this.failureReason = null;
        this.errorTimer = null;
        this.openTimer = setTimeout(() => {
            if (this.readyState !== CONNECTING) return;
            this.fail('Browser relay connection timed out');
        }, OPEN_TIMEOUT_MS);
        if (this.openTimer.unref) this.openTimer.unref();
    }

    /* Events from the page (see pageOpenSocket). */
    handle(type, data) {
        if (this.readyState === CLOSED) return;
        switch (type) {
            case 'open': {
                clearTimeout(this.openTimer);
                this.readyState = OPEN;
                this.protocol = data || '';
                this.emit('open');
            } break;

            case 'binary': {
                this.emit('message', Buffer.from(data, 'base64'), true);
            } break;

            case 'text': {
                this.emit('message', Buffer.from(`${data}`, 'utf8'), false);
            } break;

            case 'error': {
                if (data) this.failureReason = data;
                /* The page only says "error"; Chromium gives the reason (e.g. the HTTP status)
                   through the network events a moment later. */
                if (this.readyState === CONNECTING && !this.errorTimer) {
                    this.errorTimer = setTimeout(() => {
                        this.errorTimer = null;
                        this.emitError();
                    }, ERROR_REASON_WAIT_MS);
                }
                else if (this.readyState !== CONNECTING) {
                    this.emitError();
                }
            } break;

            case 'close': {
                if (this.errorTimer) {
                    clearTimeout(this.errorTimer);
                    this.errorTimer = null;
                    /* Report the error first, as `ws` does, but give Chromium's reason the same
                       short wait. */
                    setTimeout(() => {
                        this.emitError();
                        this.finish();
                    }, ERROR_REASON_WAIT_MS);
                    return;
                }
                this.finish();
            } break;

            default: break;
        }
    }

    /* Chromium's network events: the reason a handshake failed. */
    setFailureReason(reason) {
        if (reason) this.failureReason = reason;
    }

    emitError() {
        if (this.errorEmitted) return;
        this.errorEmitted = true;
        this.emit('error', new Error(handshakeErrorMessage(this.failureReason)));
    }

    fail(reason) {
        this.failureReason = reason;
        this.emitError();
        this.relay.closeInPage(this.id);
        this.finish();
    }

    finish() {
        if (this.readyState === CLOSED) return;
        clearTimeout(this.openTimer);
        this.readyState = CLOSED;
        this.relay.forget(this.id);
        this.emit('close');
    }

    send(data) {
        if (this.readyState !== OPEN) throw new Error('WebSocket is not open');
        const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
        this.bufferedAmount += buffer.length;
        this.relay.sendInPage(this.id, buffer.toString('base64'))
            .then((sent) => {
                if (!sent && this.readyState === OPEN) this.finish();
            })
            .catch(() => {
                if (this.readyState === OPEN) this.finish();
            })
            .finally(() => {
                this.bufferedAmount = Math.max(0, this.bufferedAmount - buffer.length);
            });
    }

    close() {
        if (this.readyState === CLOSED || this.readyState === CLOSING) return;
        this.readyState = CLOSING;
        this.relay.closeInPage(this.id);
        /* The page answers with a close event; if it cannot (browser gone) close here. */
        const timer = setTimeout(() => this.finish(), 5000);
        if (timer.unref) timer.unref();
    }

    terminate() {
        if (this.readyState === CLOSED) return;
        this.relay.closeInPage(this.id);
        setImmediate(() => this.finish());
    }
}

class BrowserRelay {
    /*
        options:
            executablePath  Chromium to start (default: findChromium())
            webAppUrl       page to open (default: the official Rust+ web app)
            launchArgs      extra Chromium arguments
            log(level, text)
            chromium        playwright-core's chromium (for tests)
    */
    constructor(options = {}) {
        this.options = options;
        this.webAppUrl = options.webAppUrl || WEB_APP_URL;
        this.sockets = new Map();
        this.nextId = 1;
        this.browser = null;
        this.page = null;
        this.starting = null;
        this.appVersion = null;
    }

    log(level, text) {
        if (typeof this.options.log === 'function') this.options.log(level, text);
    }

    createSocket(url, protocols) {
        const id = `s${this.nextId++}`;
        const socket = new BrowserSocket(this, id, url, protocols);
        this.sockets.set(id, socket);

        this.getPage()
            .then(page => page.evaluate(pageOpenSocket, { id, url, protocols }))
            .catch((e) => {
                if (socket.readyState === CONNECTING) socket.fail(`browser: ${e.message}`);
            });
        return socket;
    }

    forget(id) {
        this.sockets.delete(id);
    }

    async sendInPage(id, data) {
        if (!this.page) return false;
        return this.page.evaluate(pageSend, { id, data });
    }

    closeInPage(id) {
        if (!this.page) return;
        this.page.evaluate(pageClose, { id }).catch(() => { /* page gone: nothing to close */ });
    }

    getPage() {
        if (this.page && this.browser && this.browser.isConnected()) return Promise.resolve(this.page);
        if (!this.starting) {
            this.starting = this.start().finally(() => { this.starting = null; });
        }
        return this.starting;
    }

    /* The browser is gone: end its connections, so each reconnects through a new one. */
    dropBrowser(browser) {
        if (this.browser !== browser) return;
        this.log('warn', 'Headless Chromium stopped; it starts again on the next connection.');
        this.browser = null;
        this.page = null;
        for (const socket of [...this.sockets.values()]) {
            socket.setFailureReason('browser stopped');
            if (socket.readyState === CONNECTING) socket.emitError();
            socket.finish();
        }
    }

    /* Close a browser whose page has hung. page: the page that hung; nothing happens when another
       one has replaced it already. */
    async restart(page) {
        const browser = this.browser;
        if (!browser || this.page !== page) return;
        let timer = null;
        await Promise.race([
            browser.close().catch(() => { /* already gone */ }),
            new Promise(resolve => { timer = setTimeout(resolve, this.options.closeTimeoutMs || 10000); })
        ]);
        clearTimeout(timer);
        this.dropBrowser(browser);
    }

    async start() {
        const chromium = this.options.chromium || require('playwright-core').chromium;
        const executablePath = this.options.executablePath || findChromium();

        this.log('info', `Starting headless Chromium${executablePath ? ` (${executablePath})` : ''} ` +
            `for the official Rust+ web app.`);
        const browser = await chromium.launch({
            headless: true,
            executablePath: executablePath || undefined,
            args: chromiumArgs(this.options.launchArgs)
        });

        browser.on('disconnected', () => this.dropBrowser(browser));

        try {
            const context = await browser.newContext({ bypassCSP: true });
            const page = await context.newPage();
            page.on('crash', () => {
                this.log('warn', 'The Rust+ web app page crashed; restarting headless Chromium.');
                browser.close().catch(() => { /* already gone */ });
            });

            await page.exposeBinding('__rppEvent', (source, event) => {
                const socket = event && this.sockets.get(event.id);
                if (socket) socket.handle(event.type, event.data);
            });

            /* Chromium's reason for a failed handshake (e.g. a refused token). */
            const cdp = await context.newCDPSession(page);
            await cdp.send('Network.enable');
            const urlsByRequest = new Map();
            cdp.on('Network.webSocketCreated', (e) => urlsByRequest.set(e.requestId, e.url));
            cdp.on('Network.webSocketFrameError', (e) => {
                const url = urlsByRequest.get(e.requestId);
                for (const socket of this.sockets.values()) {
                    if (socket.url === url) socket.setFailureReason(e.errorMessage);
                }
            });
            cdp.on('Network.webSocketClosed', (e) => urlsByRequest.delete(e.requestId));

            /* The web app is only the place the connection is made from: no images or media, and
               it may not navigate away (that would close every relay connection). */
            let loaded = false;
            await page.route('**/*', (route) => {
                const request = route.request();
                const type = request.resourceType();
                if (type === 'image' || type === 'media' || type === 'font') return route.abort();
                if (loaded && request.isNavigationRequest() && request.frame() === page.mainFrame()) {
                    /* 204 No Content keeps the current page; an aborted navigation would replace
                       it with Chromium's error page. */
                    if (!this.navigationLogged) {
                        this.navigationLogged = true;
                        this.log('info', `Kept the Rust+ web app page from navigating away ` +
                            `(${new URL(request.url()).pathname}); later attempts are not logged.`);
                    }
                    return route.fulfill({ status: 204, body: '' });
                }
                return route.continue();
            });

            try {
                await page.goto(this.webAppUrl, { waitUntil: 'domcontentloaded', timeout: PAGE_LOAD_TIMEOUT_MS });
                this.log('info', `Official Rust+ web app open (${new URL(page.url()).origin}).`);
            }
            catch (e) {
                /* Still connect from the web app's address if its page does not load. */
                this.log('warn', `The Rust+ web app did not load (${e.message}); using an empty page ` +
                    `at ${new URL(this.webAppUrl).origin} instead.`);
                await page.unroute('**/*');
                await page.route(this.webAppUrl, route => route.fulfill({
                    status: 200, contentType: 'text/html', body: '<!DOCTYPE html><title>Rust+</title>'
                }));
                await page.goto(this.webAppUrl, { waitUntil: 'domcontentloaded', timeout: PAGE_LOAD_TIMEOUT_MS });
            }
            loaded = true;
            this.appVersion = await this.readAppVersion(page);

            this.browser = browser;
            this.page = page;
            return page;
        }
        catch (e) {
            await browser.close().catch(() => { /* already gone */ });
            throw e;
        }
    }

    /* The web app's build time, read from its own script, for the relay socket's ?v=. */
    async readAppVersion(page) {
        try {
            const text = await page.evaluate(async () => {
                const scripts = [...document.querySelectorAll('script[src]')].map(s => s.src)
                    .filter(src => /\/static\/app\.[^/]*\.js$/.test(src));
                if (scripts.length === 0) return null;
                const response = await fetch(scripts[0]);
                return response.ok ? response.text() : null;
            });
            const version = parseAppVersion(text);
            if (version) this.log('info', `Rust+ web app build ${new Date(version).toISOString()}.`);
            return version;
        }
        catch (e) {
            return null;
        }
    }

    /* The ?v= the web app would send: its build time, or now when unknown. */
    relayVersion(now = Date.now()) {
        return this.appVersion || now;
    }

    async stop() {
        const browser = this.browser;
        this.browser = null;
        this.page = null;
        if (browser) await browser.close().catch(() => { /* already gone */ });
    }
}

let shared = null;

/* The one BrowserRelay the bot uses. */
function getShared(log) {
    if (!shared) {
        shared = new BrowserRelay({ log });
    }
    return shared;
}

module.exports = {
    WEB_APP_URL,
    WEB_APP_RELAY_BASE_URL,
    BrowserRelay,
    chromiumArgs,
    parseAppVersion,
    BrowserSocket,
    isEnabled,
    findChromium,
    handshakeErrorMessage,
    getShared,
    states: { CONNECTING, OPEN, CLOSING, CLOSED }
};
