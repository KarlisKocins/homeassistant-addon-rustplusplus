/*
    Copyright (C) 2026 Alexander Emanuelsson (alexemanuelol)

    WebUI authentication for the RustPlusPlus Home Assistant add-on.

    - Stateless HMAC-signed session cookies (no session store, no new deps).
    - Requests arriving through Home Assistant ingress (source 172.30.32.2)
      are pre-authenticated by HA and bypass the password check.
    - A per-install session secret is generated once and persisted so
      sessions survive add-on restarts.
*/

const Crypto = require('crypto');
const Fs = require('fs');
const Path = require('path');

const Config = require('../../config');

const SESSION_COOKIE = 'rpp_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;      /* 7 days */
const STATS_TTL_MS = 12 * 60 * 60 * 1000;            /* 12 hours */
const HA_INGRESS_ADDRESSES = ['172.30.32.2', '::ffff:172.30.32.2'];

/* Outside Home Assistant (standalone Docker, see docs/docker.md) there is no ingress proxy,
   so no source address is trusted: a Docker network could reuse 172.30.32.2. */
function isTrustedIngressAddress(address) {
    if (process.env.RPP_STANDALONE === 'true') return false;
    return HA_INGRESS_ADDRESSES.includes(address);
}
/* Failed password logins allowed from all addresses together per window. The per-address limit
   does not help behind a reverse proxy (every client has the proxy's address) or against many
   addresses. Reaching it blocks direct logins for the window; ingress is not affected. */
const FAILED_LOGIN_LIMIT = 30;
const FAILED_LOGIN_WINDOW_MS = 15 * 60 * 1000;
const SHORT_PASSWORD = 12;

class Auth {
    constructor(client) {
        this.client = client;
        this.secret = this.loadOrCreateSecret();
        this.password = this.resolvePassword();
        /* Session cookies are signed with a key bound to the configured password, so changing
           webui_password ends every session signed before. (A generated token is not bound: it
           changes on each restart, which would log everyone out.) */
        const configured = typeof Config.webui.password === 'string' ? Config.webui.password : '';
        this.signingKey = Crypto.scryptSync(`webui-session:${configured}`, this.secret, 32);
        this.failedLogins = [];
    }

    /* Persist a random secret under /data so cookies stay valid across restarts */
    loadOrCreateSecret() {
        const dir = Path.join(__dirname, '..', '..', 'instances');
        const file = Path.join(dir, 'webui_secret.json');

        const read = () => {
            try {
                const parsed = JSON.parse(Fs.readFileSync(file, 'utf8'));
                if (typeof parsed.secret === 'string' && parsed.secret.length >= 32) return parsed.secret;
            }
            catch (error) {
                /* Missing, corrupt or still being written */
            }
            return null;
        };

        const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
        /* A file that exists but does not parse may be one another process is still writing. */
        const readWithRetry = () => {
            for (let attempt = 0; attempt < 50; attempt++) {
                const value = read();
                if (value) return value;
                if (!Fs.existsSync(file)) return null;
                pause();
            }
            return null;
        };

        const existing = readWithRetry();
        if (existing) return existing;

        const secret = Crypto.randomBytes(32).toString('hex');
        try {
            if (!Fs.existsSync(dir)) Fs.mkdirSync(dir, { recursive: true });
            if (Fs.existsSync(file)) Fs.unlinkSync(file);   /* corrupt: replace it */
            /* Exclusive create: when another process created the file first, use its secret, so all
               processes that start together sign with the same key. */
            Fs.writeFileSync(file, JSON.stringify({ secret: secret }), { mode: 0o600, flag: 'wx' });
        }
        catch (error) {
            if (error.code === 'EEXIST') {
                const theirs = readWithRetry();
                if (theirs) return theirs;
            }
            this.client.log('WARNING', `WebUI auth: could not persist session secret: ${error.message}`);
        }
        return secret;
    }

    /* Configured password, or an auto-generated token logged at startup */
    resolvePassword() {
        const configured = Config.webui.password;
        if (typeof configured === 'string' && configured.length > 0) {
            if (configured.length < SHORT_PASSWORD) {
                this.client.log('WARNING', `WebUI: webui_password is shorter than ${SHORT_PASSWORD} characters. ` +
                    'If the WebUI can be reached from the internet, use a long random password.');
            }
            return configured;
        }

        const generated = Crypto.randomBytes(18).toString('base64url');
        this.client.log('WARNING', '='.repeat(72));
        this.client.log('WARNING', 'WebUI: no webui_password configured.');
        this.client.log('WARNING', `WebUI: generated access token: ${generated}`);
        this.client.log('WARNING', 'WebUI: use this token to log in, or set webui_password in the add-on');
        this.client.log('WARNING', 'WebUI: configuration. A new token is generated on every restart.');
        this.client.log('WARNING', '='.repeat(72));
        return generated;
    }

    hmac(payload) {
        return Crypto.createHmac('sha256', this.signingKey).update(payload).digest('hex');
    }

    signToken(scope, expiresAt) {
        return `${expiresAt}.${this.hmac(`${scope}:${expiresAt}`)}`;
    }

    verifyToken(scope, token) {
        if (typeof token !== 'string') return false;
        const dot = token.indexOf('.');
        if (dot <= 0) return false;

        const expiresAt = parseInt(token.slice(0, dot), 10);
        if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return false;

        const expected = this.hmac(`${scope}:${expiresAt}`);
        const actual = token.slice(dot + 1);
        if (expected.length !== actual.length) return false;
        return Crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(actual));
    }

    checkPassword(candidate) {
        if (typeof candidate !== 'string' || candidate.length === 0) return false;
        const a = Buffer.from(candidate);
        const b = Buffer.from(this.password);
        if (a.length !== b.length) {
            /* Compare against self to keep timing uniform, then fail */
            Crypto.timingSafeEqual(a, a);
            return false;
        }
        return Crypto.timingSafeEqual(a, b);
    }

    /* Whether password logins are paused because of too many failures from all addresses. */
    loginsBlocked(now = Date.now()) {
        this.failedLogins = this.failedLogins.filter(at => at > now - FAILED_LOGIN_WINDOW_MS);
        return this.failedLogins.length >= FAILED_LOGIN_LIMIT;
    }

    recordFailedLogin(now = Date.now()) {
        this.failedLogins.push(now);
        if (this.failedLogins.length === FAILED_LOGIN_LIMIT) {
            this.client.log('WARNING', `WebUI: ${FAILED_LOGIN_LIMIT} failed logins in ` +
                `${FAILED_LOGIN_WINDOW_MS / 60000} minutes; password logins are paused. Someone may be guessing the password.`);
        }
    }

    parseCookies(cookieHeader) {
        const cookies = {};
        if (typeof cookieHeader !== 'string') return cookies;
        for (const part of cookieHeader.split(';')) {
            const eq = part.indexOf('=');
            if (eq <= 0) continue;
            cookies[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
        }
        return cookies;
    }

    /* HA ingress requests are pre-authenticated by Home Assistant */
    isIngressRequest(req) {
        const address = req.socket?.remoteAddress;
        return isTrustedIngressAddress(address);
    }

    isAuthenticated(req) {
        if (this.isIngressRequest(req)) return true;
        const cookies = this.parseCookies(req.headers?.cookie);
        return this.verifyToken('session', cookies[SESSION_COOKIE]);
    }

    sessionCookieValue(req) {
        const expiresAt = Date.now() + SESSION_TTL_MS;
        const token = this.signToken('session', expiresAt);
        const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
        return `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; ` +
            `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${secure}`;
    }

    clearSessionCookieValue() {
        return `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
    }

    statsCookieName(guildId) {
        return `rpp_stats_${guildId}`;
    }

    statsCookieValue(req, guildId) {
        const expiresAt = Date.now() + STATS_TTL_MS;
        const token = this.signToken(`stats:${guildId}`, expiresAt);
        const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
        return `${this.statsCookieName(guildId)}=${token}; HttpOnly; SameSite=Lax; Path=/; ` +
            `Max-Age=${Math.floor(STATS_TTL_MS / 1000)}${secure}`;
    }

    hasStatsAccess(req, guildId) {
        const cookies = this.parseCookies(req.headers?.cookie);
        return this.verifyToken(`stats:${guildId}`, cookies[this.statsCookieName(guildId)]);
    }

    /* Cheap CSRF check: mutating requests must not come from a foreign origin */
    isSameOrigin(req) {
        const origin = req.headers.origin;
        if (!origin) return true; /* same-origin fetches and curl omit Origin */
        try {
            return new URL(origin).host === req.headers.host;
        }
        catch (error) {
            return false;
        }
    }

    /* Express middleware protecting everything except the allowlist */
    requireAuth() {
        const publicPaths = new Set([
            '/login.html',
            '/style.css',
            '/img/favicon.png',
            '/img/apple-touch-icon.png',
            '/img/login_bg.jpg',
            '/api/auth/login',
            '/api/auth/status',
            '/api/health'
        ]);

        return (req, res, next) => {
            if (publicPaths.has(req.path)) return next();

            if (!this.isAuthenticated(req)) {
                if (req.path.startsWith('/api/') || req.path.startsWith('/socket.io')) {
                    return res.status(401).json({ success: false, error: 'Authentication required' });
                }
                return res.redirect('login.html');
            }

            if (req.method !== 'GET' && req.method !== 'HEAD' && !this.isSameOrigin(req)) {
                return res.status(403).json({ success: false, error: 'Cross-origin request rejected' });
            }

            next();
        };
    }

    /* socket.io middleware (io.use) applying the same rules to websockets */
    socketAuth() {
        return (socket, next) => {
            const address = socket.request?.socket?.remoteAddress;
            if (isTrustedIngressAddress(address)) return next();

            const cookies = this.parseCookies(socket.handshake?.headers?.cookie);
            if (this.verifyToken('session', cookies[SESSION_COOKIE])) return next();

            next(new Error('Authentication required'));
        };
    }
}

module.exports = Auth;
