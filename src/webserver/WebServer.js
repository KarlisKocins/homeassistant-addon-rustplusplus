/*
    Copyright (C) 2026 Alexander Emanuelsson (alexemanuelol)

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

    This program is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.

    You should have received a copy of the GNU General Public License
    along with this program.  If not, see <https://www.gnu.org/licenses/>.

    https://github.com/alexemanuelol/rustplusplus

*/

const Express = require('express');
const Http = require('http');
const Path = require('path');
const Compression = require('compression');
const { Server } = require('socket.io');
const StatisticsTracker = require('../statistics/StatisticsTracker');
const setupStatisticsRoutes = require('./StatisticsRoutes');
const Auth = require('./Auth');
const AuthTokens = require('../util/authTokens');
const RustLogin = require('../util/rustLogin');
const RustAccount = require('../util/rustAccount');
const TokenRenewal = require('../util/tokenRenewal');
const { createRateLimitMiddleware } = require('./rateLimit');
const UpkeepReport = require('../util/upkeepReport');
const ItemIcons = require('../util/itemIcons.js');
const UpkeepView = require('../util/upkeepView');
const SmartDevices = require('../util/smartDevices');
const BasePower = require('../util/basePower.js');
const BasePowerHandler = require('../handlers/basePowerHandler.js');
const HaDashboard = require('../util/haDashboard');
const CameraAlerts = require('../util/cameraAlerts.js');
const CameraList = require('../util/cameraList');
const LevelWorld = require('../util/levelWorld');

// Cache node-fetch import to avoid dynamic import on every request
let _fetch = null;
async function getFetch() {
    if (!_fetch) {
        _fetch = (await import('node-fetch')).default;
    }
    return _fetch;
}

function normalizeTrackerPlayerId(id, steamIdLength) {
    if (typeof id !== 'string') return null;
    if (!/^\d+$/.test(id)) return null;

    const isSteamId64 = id.length === steamIdLength;
    if (!isSteamId64 && (id.length < 1 || id.length > 32)) {
        return null;
    }

    return id;
}

function isSafeObjectKey(key) {
    return typeof key === 'string' &&
        key !== '__proto__' &&
        key !== 'constructor' &&
        key !== 'prototype';
}

function hasOwn(object, key) {
    return Object.prototype.hasOwnProperty.call(object, key);
}

class WebServer {
    constructor(client, port = 3000) {
        this.client = client;
        this.port = port;
        this.app = Express();
        this.server = Http.createServer(this.app);
        /* Same-origin only (socket.io default); websocket auth applied via io.use below */
        this.io = new Server(this.server);
        this.auth = new Auth(client);
        this.io.use(this.auth.socketAuth());

        // Cache server data to avoid rebuilding it multiple times
        this.cachedServerData = {};
        this.lastCacheUpdate = {};

        // Initialize statistics tracker (shared with client)
        if (!this.client.statisticsTracker) {
            this.client.statisticsTracker = new StatisticsTracker(client);
        }
        this.statisticsTracker = this.client.statisticsTracker;

        this.setupMiddleware();
        this.setupAuthRoutes();
        this.setupRoutes();
        this.setupCredentialRoutes();
        this.setupErrorHandler();
        this.setupWebSocket();
        this.startUpdateInterval();

        this.client.log(this.client.intlGet(null, 'infoCap'), `WebUI: Initializing on port ${this.port}`);
    }

    setupMiddleware() {
        /* Generous app-wide cap in front of everything (static files, auth status, API). It only
           stops floods: behind Home Assistant ingress every user shares one address, and a WebUI
           page load is well under a hundred requests. Stricter per-route limits come on top. */
        this.app.use(createRateLimitMiddleware(
            1000, 60 * 1000, 'Too many requests. Please try again later.'));
        this.app.use(Compression());
        this.app.use(Express.json());
        /* Authentication in front of every route and all static assets
           (allowlist: login page, stylesheet, auth endpoints, health check) */
        this.app.use(this.auth.requireAuth());
        /* The WebUI is ES modules imported by main.js. Without no-cache a browser keeps running the
           old modules after an add-on update; no-cache still lets it revalidate with the ETag. */
        this.app.use(Express.static(Path.join(__dirname, '..', '..', 'public'), {
            setHeaders: (res, filePath) => {
                if (/\.(?:html|js|css)$/i.test(filePath)) res.set('Cache-Control', 'no-cache');
            }
        }));
        /* Item icons: the bundled ones, else downloaded once and cached (util/itemIcons.js). */
        this.app.get('/images/items/:file', async (req, res, next) => {
            const match = /^(.+)\.png$/.exec(req.params.file);
            if (!match || !ItemIcons.isValidShortname(match[1])) return next();
            const file = await ItemIcons.iconPath(match[1]);
            if (!file) return res.status(404).end();
            res.set('Cache-Control', 'public, max-age=604800');
            res.sendFile(file);
        });
        this.app.use('/images', Express.static(Path.join(__dirname, '..', 'resources', 'images')));
        /* three.js for the Genetics Lab's 3D planter, loaded on demand: the core module, the glTF and
           Draco loaders (with the two helpers GLTFLoader imports) and the Draco decoder. Nothing else. */
        const threeRoot = Path.join(Path.dirname(require.resolve('three')), '..');
        const threeFiles = {
            'three.module.js': 'build/three.module.js',
            'three.core.js': 'build/three.core.js',
            'addons/loaders/GLTFLoader.js': 'examples/jsm/loaders/GLTFLoader.js',
            'addons/loaders/DRACOLoader.js': 'examples/jsm/loaders/DRACOLoader.js',
            'addons/utils/BufferGeometryUtils.js': 'examples/jsm/utils/BufferGeometryUtils.js',
            'addons/utils/SkeletonUtils.js': 'examples/jsm/utils/SkeletonUtils.js',
            'draco/draco_decoder.js': 'examples/jsm/libs/draco/gltf/draco_decoder.js',
            'draco/draco_decoder.wasm': 'examples/jsm/libs/draco/gltf/draco_decoder.wasm',
            'draco/draco_wasm_wrapper.js': 'examples/jsm/libs/draco/gltf/draco_wasm_wrapper.js'
        };
        this.app.get('/vendor/three/*file', (req, res, next) => {
            const file = Object.hasOwn(threeFiles, req.params.file.join('/')) ? threeFiles[req.params.file.join('/')] : null;
            if (!file) return next();
            res.set('Cache-Control', 'public, max-age=86400');
            res.sendFile(Path.join(threeRoot, file));
        });
    }

    setupAuthRoutes() {
        const loginRateLimit = createRateLimitMiddleware(
            10, 5 * 60 * 1000, 'Too many login attempts. Please try again later.');

        this.app.post('/api/auth/login', loginRateLimit, (req, res) => {
            if (this.auth.loginsBlocked()) {
                return res.status(429).json({ success: false, error: 'Too many failed logins. Please try again later.' });
            }
            const password = req.body?.password;
            if (!this.auth.checkPassword(password)) {
                this.auth.recordFailedLogin();
                return res.status(401).json({ success: false, error: 'Invalid password' });
            }
            res.set('Set-Cookie', this.auth.sessionCookieValue(req));
            res.json({ success: true });
        });

        this.app.post('/api/auth/logout', (req, res) => {
            res.set('Set-Cookie', this.auth.clearSessionCookieValue());
            res.json({ success: true });
        });

        this.app.get('/api/auth/status', (req, res) => {
            res.json({
                authenticated: this.auth.isAuthenticated(req),
                mode: this.auth.isIngressRequest(req) ? 'ingress' : 'direct'
            });
        });

        /* Unauthenticated health endpoint for the Supervisor watchdog */
        this.app.get('/api/health', (req, res) => {
            res.json({ status: 'ok' });
        });
    }

    /* Rust+ relay auth tokens. The token is write-only: these routes report whether one is stored,
       when it expires and whether the relay rejected it, and never return the token itself. */
    setupCredentialRoutes() {
        const tokenRateLimit = createRateLimitMiddleware(
            20, 5 * 60 * 1000, 'Too many token updates. Please try again later.');
        const listRateLimit = createRateLimitMiddleware(
            120, 5 * 60 * 1000, 'Too many requests. Please try again later.');

        this.app.get('/api/credentials', listRateLimit, (req, res) => {
            const guilds = [];
            for (const guildId of Object.keys(this.client.instances || {})) {
                const accounts = AuthTokens.listAccounts(guildId);

                const guild = this.client.guilds.cache.get(guildId);
                guilds.push({ guildId: guildId, guildName: guild ? guild.name : guildId, accounts: accounts });
            }
            res.json({ guilds: guilds });
        });

        /* Get a token through the add-on: Steam QR login (approved in the Steam mobile app), then
           the Facepunch sign-in, all server-side. The token is saved directly and never returned. */
        const loginPollRateLimit = createRateLimitMiddleware(
            400, 5 * 60 * 1000, 'Too many requests. Please try again later.');
        const loginAccount = (req, res) => {
            const { guildId, steamId } = req.params;
            if (!/^\d{1,32}$/.test(guildId) || !hasOwn(this.client.instances, guildId)) {
                res.status(404).json({ error: 'Guild instance not found' });
                return null;
            }
            if (!/^\d{17}$/.test(steamId) || !AuthTokens.listAccounts(guildId).some(a => a.steamId === steamId)) {
                res.status(404).json({ error: 'No credentials registered for that account' });
                return null;
            }
            return { guildId, steamId, owner: `${guildId}:${steamId}` };
        };

        /* Body of a steam-login start: nothing for a QR login, or the Steam account name and
           password (and optionally a Steam Guard code) for a password login. The password goes to
           Steam only and is never stored or logged. */
        const loginCredentials = (req, res) => {
            const body = req.body || {};
            if (body.method !== 'password') return { credentials: null };
            const accountName = typeof body.accountName === 'string' ? body.accountName.trim() : '';
            const password = typeof body.password === 'string' ? body.password : '';
            const steamGuardCode = typeof body.steamGuardCode === 'string' ? body.steamGuardCode.trim() : '';
            if (!accountName || accountName.length > 64 || !password || password.length > 256 || steamGuardCode.length > 16) {
                res.status(400).json({ error: 'Enter the Steam account name and password.' });
                return null;
            }
            return { credentials: { accountName, password, steamGuardCode } };
        };
        /* Opt-in automatic renewal: with autoRenew: true in the body the login also keeps the Steam
           refresh token (see tokenRenewal.js). Wraps the onToken of a login so the refresh token is
           only stored once the Rust+ token itself was accepted. */
        const loginDeps = (req, login) => ({
            credentials: login.credentials,
            keepRefreshToken: !!(req.body && req.body.autoRenew === true)
        });
        const withRenewal = (guildId, save) => async (found, extra) => {
            const saved = await save(found);
            if (saved && saved.ok && extra && extra.steamRefreshToken) {
                const renewal = TokenRenewal.enable(guildId, found.steamId, extra.steamRefreshToken);
                if (renewal.ok) saved.autoRenewUntil = renewal.until;
                else {
                    this.client.log(this.client.intlGet(null, 'warningCap'),
                        `Automatic renewal not turned on for ${found.steamId}: ${renewal.error}`, 'warn');
                }
            }
            return saved;
        };
        const loginStarted = (result) => ({
            loginId: result.loginId,
            qrImage: result.qrImage,
            qrUrl: result.qrUrl,
            state: result.state,
            guard: result.guard,
            expiresInSeconds: result.expiresInSeconds
        });

        this.app.post('/api/credentials/:guildId/:steamId/steam-login', tokenRateLimit, async (req, res) => {
            const account = loginAccount(req, res);
            if (!account) return;
            const login = loginCredentials(req, res);
            if (!login) return;

            const result = await RustLogin.startLogin(account.owner, withRenewal(account.guildId, (found) =>
                AuthTokens.saveAuthToken(this.client, account.guildId, account.steamId, found.token)),
            loginDeps(req, login));
            if (!result.ok) return res.status(502).json({ error: result.error });
            res.json(loginStarted(result));
        });

        /* Turn automatic renewal off: deletes the stored Steam refresh token. */
        this.app.delete('/api/credentials/:guildId/:steamId/auto-renew', tokenRateLimit, (req, res) => {
            const account = loginAccount(req, res);
            if (!account) return;
            res.json({ success: true, removed: TokenRenewal.disable(account.guildId, account.steamId) });
        });

        this.app.post('/api/credentials/:guildId/:steamId/steam-login/:loginId/code', tokenRateLimit, async (req, res) => {
            const account = loginAccount(req, res);
            if (!account) return;
            const result = await RustLogin.submitCode(req.params.loginId, account.owner, req.body ? req.body.code : '');
            if (!result.ok) return res.status(400).json({ error: result.error });
            res.json({ success: true });
        });

        this.app.get('/api/credentials/:guildId/:steamId/steam-login/:loginId', loginPollRateLimit, (req, res) => {
            const account = loginAccount(req, res);
            if (!account) return;
            res.json(RustLogin.getLoginStatus(req.params.loginId, account.owner));
        });

        this.app.delete('/api/credentials/:guildId/:steamId/steam-login/:loginId', loginPollRateLimit, (req, res) => {
            const account = loginAccount(req, res);
            if (!account) return;
            res.json({ cancelled: RustLogin.cancelLogin(req.params.loginId, account.owner) });
        });

        /* Add an account from the WebUI: the same Steam QR login, then the add-on registers the
           push device the credential application would and stores the credentials. A Steam account
           that is already registered just gets its new token. */
        const guildFor = (req, res) => {
            const { guildId } = req.params;
            const guild = /^\d{1,32}$/.test(guildId) && hasOwn(this.client.instances, guildId)
                ? this.client.guilds.cache.get(guildId) : null;
            if (!guild) {
                res.status(404).json({ error: 'Guild instance not found' });
                return null;
            }
            return guild;
        };

        this.app.get('/api/accounts/:guildId/members', listRateLimit, async (req, res) => {
            const guild = guildFor(req, res);
            if (!guild) return;
            try {
                const members = await guild.members.fetch();
                const list = [...members.values()]
                    .filter(m => !m.user.bot)
                    .map(m => ({ id: m.id, name: m.displayName || m.user.username, owner: m.id === guild.ownerId }))
                    .sort((a, b) => (b.owner - a.owner) || a.name.localeCompare(b.name));
                res.json({ members: list });
            }
            catch (e) {
                res.status(502).json({ error: `Could not load Discord members: ${e.message}` });
            }
        });

        this.app.post('/api/accounts/:guildId/steam-login', tokenRateLimit, async (req, res) => {
            const guild = guildFor(req, res);
            if (!guild) return;

            const discordUserId = req.body ? `${req.body.discordUserId || ''}` : '';
            if (!/^\d{1,32}$/.test(discordUserId)) {
                return res.status(400).json({ error: 'Choose the Discord member this Steam account belongs to.' });
            }
            let member = null;
            try {
                member = await guild.members.fetch(discordUserId);
            }
            catch (e) {
                /* handled below */
            }
            if (!member || member.user.bot) return res.status(400).json({ error: 'That Discord member is not in this server.' });
            const login = loginCredentials(req, res);
            if (!login) return;

            const result = await RustLogin.startLogin(`${guild.id}:add`, withRenewal(guild.id, (found) =>
                RustAccount.addOrRefreshAccount(this.client, guild.id, found, discordUserId)),
            loginDeps(req, login));
            if (!result.ok) return res.status(502).json({ error: result.error });
            res.json(loginStarted(result));
        });

        this.app.post('/api/accounts/:guildId/steam-login/:loginId/code', tokenRateLimit, async (req, res) => {
            const guild = guildFor(req, res);
            if (!guild) return;
            const result = await RustLogin.submitCode(req.params.loginId, `${guild.id}:add`, req.body ? req.body.code : '');
            if (!result.ok) return res.status(400).json({ error: result.error });
            res.json({ success: true });
        });

        this.app.get('/api/accounts/:guildId/steam-login/:loginId', loginPollRateLimit, (req, res) => {
            const guild = guildFor(req, res);
            if (!guild) return;
            res.json(RustLogin.getLoginStatus(req.params.loginId, `${guild.id}:add`));
        });

        this.app.delete('/api/accounts/:guildId/steam-login/:loginId', loginPollRateLimit, (req, res) => {
            const guild = guildFor(req, res);
            if (!guild) return;
            res.json({ cancelled: RustLogin.cancelLogin(req.params.loginId, `${guild.id}:add`) });
        });

        this.app.post('/api/credentials/:guildId/:steamId/token', tokenRateLimit, (req, res) => {
            const { guildId, steamId } = req.params;
            if (!/^\d{1,32}$/.test(guildId) || !hasOwn(this.client.instances, guildId)) {
                return res.status(404).json({ error: 'Guild instance not found' });
            }

            const token = req.body ? req.body.token : undefined;
            if (typeof token !== 'string' || token.length === 0 || token.length > 4096) {
                return res.status(400).json({ error: 'A Rust+ auth token is required' });
            }

            const result = AuthTokens.saveAuthToken(this.client, guildId, steamId, token);
            if (!result.ok) return res.status(400).json({ error: result.error });

            res.json({ success: true, expiresAt: result.expiresAt });
        });
    }

    setupRoutes() {
        /* Get list of all guilds and their active servers */
        this.app.get('/api/guilds', (req, res) => {
            const guilds = [];

            for (const [guildId, rustplus] of Object.entries(this.client.rustplusInstances)) {
                if (!rustplus || !rustplus.isOperational) continue;

                const instance = this.client.getInstance(guildId);
                if (!instance) continue;

                const guildInfo = this.client.guilds.cache.get(guildId);

                guilds.push({
                    guildId: guildId,
                    guildName: guildInfo ? guildInfo.name : 'Unknown',
                    serverId: rustplus.serverId,
                    serverName: instance.serverList[rustplus.serverId]?.title || 'Unknown Server',
                    isOperational: rustplus.isOperational
                });
            }

            res.json(guilds);
        });

        /* Get server data for a specific guild */
        this.app.get('/api/server/:guildId', (req, res) => {
            const { guildId } = req.params;
            const data = this.getServerData(guildId);

            if (!data) {
                return res.status(404).json({ error: 'Server not found or not operational' });
            }

            res.json(data);
        });

        /* Get player avatar (proxied from Steam) */
        this.app.get('/api/avatar/:steamId', async (req, res) => {
            const { steamId } = req.params;
            if (!/^\d{17}$/.test(steamId)) {
                return res.status(400).json({ error: 'Invalid steamId' });
            }

            try {
                // Fetch avatar from Rust Companion API and proxy it
                const companionUrl = `https://companion-rust.facepunch.com/api/avatar/${steamId}`;
                const fetch = await getFetch();
                const response = await fetch(companionUrl);

                if (!response.ok) {
                    throw new Error('Avatar not found');
                }

                // Set proper headers
                res.set('Content-Type', 'image/jpeg');
                res.set('Cache-Control', 'public, max-age=86400'); // Cache for 24 hours

                // Pipe the image data
                const buffer = Buffer.from(await response.arrayBuffer());
                res.send(buffer);
            } catch (error) {
                // Return a 1x1 transparent pixel as fallback
                const transparentPixel = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
                res.set('Content-Type', 'image/gif');
                res.send(transparentPixel);
            }
        });

        /* Get map image for a specific guild */
        this.app.get('/api/map/:guildId', (req, res) => {
            const { guildId } = req.params;
            const rustplus = this.client.rustplusInstances[guildId];

            if (!rustplus || !rustplus.isOperational) {
                return res.status(404).json({ error: 'Server not found' });
            }

            const mapImage = this.client.rustplusMaps[guildId];
            if (!mapImage) {
                return res.status(404).json({ error: 'Map not available' });
            }

            const buffer = Buffer.from(mapImage, 'base64');
            res.set('Content-Type', 'image/jpeg');
            res.send(buffer);
        });

        /* Get switches for a specific guild */
        this.app.get('/api/switches/:guildId', (req, res) => {
            const { guildId } = req.params;
            const rustplus = this.client.rustplusInstances[guildId];

            if (!rustplus || !rustplus.isOperational) {
                return res.status(404).json({ error: 'Server not found' });
            }

            const instance = this.client.getInstance(guildId);
            const switches = instance.serverList[rustplus.serverId]?.switches || {};

            res.json(switches);
        });

        this.app.post('/api/switch/:guildId/:entityId', async (req, res) => {
            const { guildId, entityId } = req.params;
            const { active } = req.body; // Expect boolean or 'toggle' or undefined (if simple toggle supported?)
            const rustplus = this.client.rustplusInstances[guildId];

            if (!rustplus || !rustplus.isOperational) {
                return res.status(404).json({ error: 'Server not found' });
            }

            try {
                // If active is provided, use it. Otherwise assume toggle or handle error?
                // RustPlus.js seems to expect (entityId, on) where on is boolean.
                // If we don't pass 'on', what happens?
                // Depending on implementation, it might error or default. 
                // We should enforce providing state for clarity or support simple toggle if we read state first.

                let targetState = active;
                if (targetState === undefined) {
                    // If body doesn't specify, maybe we should error? 
                    // Or read current state and flip it?
                    // WebServer doesn't track state perfectly unless we look at instance.serverList
                    const instance = this.client.getInstance(guildId);
                    const switches = instance.serverList[rustplus.serverId]?.switches;
                    const current = switches?.hasOwnProperty(entityId) ? switches[entityId].active : undefined;
                    targetState = !current;
                }

                const response = await rustplus.turnSmartSwitchAsync(entityId, targetState);

                // Update local state immediately for UI responsiveness (though polling/socket will confirm)
                const instance = this.client.getInstance(guildId);
                const server = instance.serverList[rustplus.serverId];
                if (server && server.switches.hasOwnProperty(entityId)) {
                    server.switches[entityId].active = targetState;
                    this.client.setInstance(guildId, instance);

                    // Also notify Discord? buttonHandler does it.
                    const DiscordMessages = require('../discordTools/discordMessages.js');
                    await DiscordMessages.sendSmartSwitchMessage(guildId, rustplus.serverId, entityId);

                    // Broadcast update to WebUI immediately
                    this.broadcastServerUpdate(guildId);
                }

                res.json({ success: true, response, active: targetState });
            } catch (error) {
                res.status(500).json({ error: error.message });
            }
        });


        /* Edit a switch */
        this.app.post('/api/switch/:guildId/:entityId/edit', async (req, res) => {
            try {
                // Dynamic import to avoid circular dependencies
                const DiscordMessages = require('../discordTools/discordMessages.js');
                const Keywords = require('../util/keywords.js');
                const { setSwitchOffsets } = require('../util/dayNight.js');

                const { guildId, entityId } = req.params;
                const { name, command, proximity, autoDayNightOnOff, dayNightOffset } = req.body;
                let { dayNightOnOffset, dayNightOffOffset } = req.body;
                /* Older WebUI pages send one offset for both. */
                if (dayNightOnOffset === undefined && dayNightOffOffset === undefined && dayNightOffset !== undefined) {
                    dayNightOnOffset = dayNightOffset;
                    dayNightOffOffset = dayNightOffset;
                }

                const instance = this.client.getInstance(guildId);
                const rustplus = this.client.rustplusInstances[guildId];

                if (!rustplus || !rustplus.isOperational) {
                    return res.status(404).json({ error: 'Server not found' });
                }

                const server = instance.serverList[rustplus.serverId];

                if (!server || !server.switches.hasOwnProperty(entityId)) {
                    return res.status(404).json({ error: 'Switch not found' });
                }

                if (name) server.switches[entityId].name = name;

                if (command && command !== server.switches[entityId].command &&
                    !Keywords.getListOfUsedKeywords(this.client, guildId, rustplus.serverId).includes(command)) {
                    server.switches[entityId].command = command;
                }

                if (proximity !== undefined && proximity !== null && proximity >= 0) {
                    server.switches[entityId].proximity = proximity;
                }

                if (autoDayNightOnOff !== undefined && autoDayNightOnOff !== null) {
                    server.switches[entityId].autoDayNightOnOff = parseInt(autoDayNightOnOff);
                }

                if (dayNightOnOffset !== undefined || dayNightOffOffset !== undefined) {
                    setSwitchOffsets(server.switches[entityId], dayNightOnOffset, dayNightOffOffset);
                }

                this.client.setInstance(guildId, instance);

                const Client = require('../../index.js');
                if (Client.ha) {
                    Client.ha.publishSwitchDiscovery(
                        rustplus.serverId,
                        entityId,
                        server.switches[entityId].name,
                        guildId
                    );
                }

                await DiscordMessages.sendSmartSwitchMessage(guildId, rustplus.serverId, entityId);

                // Broadcast update to WebUI immediately
                this.broadcastServerUpdate(guildId);

                res.json({ success: true, switch: server.switches[entityId] });
            } catch (error) {
                res.status(500).json({ error: error.message });
            }
        });

        /* Delete a switch */
        this.app.post('/api/switch/:guildId/:entityId/delete', async (req, res) => {
            const { guildId, entityId } = req.params;
            const serverId = this.deviceServerId(guildId);
            if (!serverId) return res.status(404).json({ error: 'No active server' });
            try {
                await SmartDevices.removeDevice(this.client, guildId, serverId, 'switches', entityId);
                this.broadcastServerUpdate(guildId);
                res.json({ success: true });
            } catch (error) {
                if (error instanceof SmartDevices.DeviceError) {
                    return res.status(error.status).json({ error: error.message, code: error.code });
                }
                res.status(500).json({ error: error.message });
            }
        });

        this.setupDeviceRoutes();
        this.setupHomeAssistantRoutes();
        this.setupCameraRoutes();
        this.setupWorld3dRoutes();

        /* BattleMetrics Proxy to get full player list */
        this.app.get('/api/battlemetrics/players', async (req, res) => {
            const { q } = req.query;
            if (!q) return res.status(400).json({ error: 'Query required' });

            try {
                const fetch = await getFetch();

                // 1. Search for server
                // We use a loose search. 
                const searchUrl = `https://api.battlemetrics.com/servers?filter[search]=${encodeURIComponent(q)}&page[size]=1&include=player`;
                const searchRes = await fetch(searchUrl);
                const searchData = await searchRes.json();

                if (!searchData.data || searchData.data.length === 0) {
                    return res.status(404).json({ error: 'Server not found on BattleMetrics' });
                }

                // The search result with "include=player" often contains the included players in the 'included' array
                const server = searchData.data[0];
                const included = searchData.included || [];

                // Map the included players
                const players = included
                    .filter(item => item.type === 'player')
                    .map(p => ({
                        name: p.attributes.name,
                        id: p.id
                    }));

                // If 'included' is empty, we might need to fetch the server details explicitly if the search didn't return them?
                // Usually search+include works. If not, we fallback to just server details.

                res.json({
                    serverId: server.id,
                    serverName: server.attributes.name,
                    battleMetricsUrl: `https://www.battlemetrics.com/servers/rust/${server.id}`,
                    players: players, // List of { name, id }
                    playerCount: server.attributes.players
                });

            } catch (error) {
                console.error('BattleMetrics Proxy Error:', error);
                res.status(500).json({ error: 'Failed to fetch from BattleMetrics' });
            }
        });

        /* BattleMetrics internal data access (synced with Discord Bot) */
        this.app.get('/api/battlemetrics/players/:guildId', async (req, res) => {
            const { guildId } = req.params;

            try {
                // Access the main DiscordBot client
                const client = this.client;
                if (!client.rustplusInstances[guildId]) {
                    return res.status(404).json({ error: 'Rust+ instance not found for guild' });
                }

                const rustplus = client.rustplusInstances[guildId];
                const instance = client.getInstance(guildId);

                // Get server configuration
                const server = instance.serverList[rustplus.serverId];
                if (!server || !server.battlemetricsId) {
                    return res.status(404).json({ error: 'BattleMetrics ID not configured for this server' });
                }

                const bmId = server.battlemetricsId;
                const bmInstance = client.battlemetricsInstances[bmId];

                if (!bmInstance) {
                    return res.status(503).json({ error: 'BattleMetrics data not yet loaded (Bot starting up?)' });
                }

                // Use the exact same logic as the Discord bot command (players.js)
                // getOnlinePlayerIdsOrderedByTime returns IDs sorted by online time
                const onlineIds = bmInstance.getOnlinePlayerIdsOrderedByTime();

                const players = onlineIds.map(id => {
                    const p = bmInstance.players[id];
                    const time = bmInstance.getOnlineTime(id);
                    return {
                        id: id,
                        name: p.name,
                        time: time ? time[1] : '00:00', // Formatted time
                        rawTime: time ? time[0] : 0,    // Seconds
                        url: p.url
                    };
                });

                res.json({
                    serverId: bmId,
                    serverName: bmInstance.server_name,
                    battleMetricsUrl: `https://www.battlemetrics.com/servers/rust/${bmId}`,
                    players: players,
                    playerCount: players.length
                });

            } catch (error) {
                console.error('BattleMetrics Internal Error:', error);
                res.status(500).json({ error: 'Internal failure accessing BattleMetrics data' });
            }
        });

        /* Setup statistics routes */
        setupStatisticsRoutes(this.app, this.statisticsTracker, this.auth);

        /* --- Raid incidents (Smart Alarms in incident mode) --- */

        this.app.get('/api/incidents/:guildId', (req, res) => {
            const { guildId } = req.params;
            const instance = this.client.getInstance(guildId);
            if (!instance) return res.status(404).json({ error: 'Instance not found' });
            const rustplus = this.client.rustplusInstances[guildId];
            const serverId = rustplus && rustplus.serverId ? rustplus.serverId : instance.activeServer;
            if (!isSafeObjectKey(serverId) || !hasOwn(instance.serverList, serverId)) {
                return res.json({ serverId: null, active: null, history: [], itemNames: {} });
            }
            res.json(require('./incidentTimeline.js').build(this.client, instance.serverList[serverId], serverId));
        });

        /* --- Tracker API Endpoints --- */

        /* Get trackers for a specific guild */
        this.app.get('/api/trackers/:guildId', (req, res) => {
            const { guildId } = req.params;
            const instance = this.client.getInstance(guildId);
            if (!instance) return res.status(404).json({ error: 'Instance not found' });
            res.json(instance.trackers || {});
        });

        /* Create a tracker */
        this.app.post('/api/tracker/:guildId/create', async (req, res) => {
            try {
                const { guildId } = req.params;
                const { serverId } = req.body;
                const instance = this.client.getInstance(guildId);
                if (!instance) return res.status(404).json({ error: 'Instance not found' });
                if (!isSafeObjectKey(serverId) || !hasOwn(instance.serverList, serverId)) {
                    return res.status(400).json({ error: 'Invalid server id' });
                }
                const server = instance.serverList[serverId];

                if (!server) return res.status(404).json({ error: 'Server not found' });

                const DiscordTools = require('../discordTools/discordTools.js');
                const DiscordMessages = require('../discordTools/discordMessages.js');

                const trackerId = this.client.findAvailableTrackerId(guildId);
                const trackerChannelName = `tracker-${trackerId}`;
                const newChannel = await DiscordTools.addTextChannel(guildId, trackerChannelName);

                if (newChannel) {
                    const category = DiscordTools.getCategoryById(guildId,
                        instance.channelId.categoryFeeds ?? instance.channelId.category);
                    if (category) {
                        try {
                            await newChannel.setParent(category.id);
                            await newChannel.lockPermissions();
                        } catch (e) {
                            console.error('Error setting parent for tracker channel:', e);
                        }
                    }

                    instance.trackers[trackerId] = {
                        name: 'Tracker',
                        serverId: serverId,
                        battlemetricsId: server.battlemetricsId,
                        title: server.title,
                        img: server.img,
                        clanTag: '',
                        everyone: false,
                        inGame: true,
                        players: [],
                        messageId: null,
                        channelId: newChannel.id
                    };

                    this.client.setInstance(guildId, instance);
                    await DiscordMessages.sendTrackerMessage(guildId, trackerId);
                    this.broadcastServerUpdate(guildId);

                    res.json({ success: true, trackerId, tracker: instance.trackers[trackerId] });
                } else {
                    res.status(500).json({ error: 'Could not create Discord channel' });
                }
            } catch (error) {
                res.status(500).json({ error: error.message });
            }
        });

        /* Edit a tracker */
        this.app.post('/api/tracker/:guildId/:trackerId/edit', async (req, res) => {
            try {
                const { guildId, trackerId } = req.params;
                const { name, battlemetricsId, clanTag, everyone, inGame, channelName } = req.body;
                const instance = this.client.getInstance(guildId);
                if (!instance) return res.status(404).json({ error: 'Instance not found' });
                if (!isSafeObjectKey(trackerId) || !hasOwn(instance.trackers, trackerId)) {
                    return res.status(404).json({ error: 'Tracker not found' });
                }
                const tracker = instance.trackers[trackerId];

                if (!tracker) return res.status(404).json({ error: 'Tracker not found' });

                if (name !== undefined && (typeof name !== 'string' || name.length > 100)) {
                    return res.status(400).json({ error: 'Invalid name' });
                }
                if (clanTag !== undefined && (typeof clanTag !== 'string' || clanTag.length > 50)) {
                    return res.status(400).json({ error: 'Invalid clanTag' });
                }
                if (channelName !== undefined && (typeof channelName !== 'string' || channelName.length > 100)) {
                    return res.status(400).json({ error: 'Invalid channelName' });
                }
                if (battlemetricsId && !/^\d{1,12}$/.test(String(battlemetricsId))) {
                    return res.status(400).json({ error: 'Invalid battlemetricsId' });
                }
                if ((everyone !== undefined && typeof everyone !== 'boolean') ||
                    (inGame !== undefined && typeof inGame !== 'boolean')) {
                    return res.status(400).json({ error: 'Invalid toggle value' });
                }

                const DiscordTools = require('../discordTools/discordTools.js');
                const DiscordMessages = require('../discordTools/discordMessages.js');
                const Battlemetrics = require('../structures/Battlemetrics');
                const Constants = require('../util/constants.js');

                if (name) tracker.name = name;
                if (clanTag !== undefined) {
                    tracker.clanTag = clanTag;
                    this.client.battlemetricsIntervalCounter = 0;
                }
                if (everyone !== undefined) tracker.everyone = everyone;
                if (inGame !== undefined) tracker.inGame = inGame;

                if (channelName && tracker.channelId) {
                    const channel = DiscordTools.getTextChannelById(guildId, tracker.channelId);
                    if (channel) {
                        try {
                            await channel.setName(channelName);
                        } catch (e) {
                            console.error('Error renaming channel:', e);
                        }
                    }
                }

                if (battlemetricsId && battlemetricsId !== tracker.battlemetricsId) {
                    if (this.client.battlemetricsInstances.hasOwnProperty(battlemetricsId)) {
                        const bmInstance = this.client.battlemetricsInstances[battlemetricsId];
                        tracker.battlemetricsId = battlemetricsId;
                        tracker.serverId = `${bmInstance.server_ip}-${bmInstance.server_port}`;
                        tracker.img = Constants.DEFAULT_SERVER_IMG;
                        tracker.title = bmInstance.server_name;
                    } else {
                        const bmInstance = new Battlemetrics(battlemetricsId);
                        await bmInstance.setup();
                        if (bmInstance.lastUpdateSuccessful) {
                            this.client.battlemetricsInstances[battlemetricsId] = bmInstance;
                            tracker.battlemetricsId = battlemetricsId;
                            tracker.serverId = `${bmInstance.server_ip}-${bmInstance.server_port}`;
                            tracker.img = Constants.DEFAULT_SERVER_IMG;
                            tracker.title = bmInstance.server_name;
                        }
                    }
                }

                this.client.setInstance(guildId, instance);
                await DiscordMessages.sendTrackerMessage(guildId, trackerId);
                this.broadcastServerUpdate(guildId);

                res.json({ success: true, tracker });
            } catch (error) {
                res.status(500).json({ error: error.message });
            }
        });

        /* Delete a tracker */
        this.app.post('/api/tracker/:guildId/:trackerId/delete', async (req, res) => {
            try {
                const { guildId, trackerId } = req.params;
                const instance = this.client.getInstance(guildId);
                if (!instance) return res.status(404).json({ error: 'Instance not found' });
                if (!isSafeObjectKey(trackerId) || !hasOwn(instance.trackers, trackerId)) {
                    return res.status(404).json({ error: 'Tracker not found' });
                }
                const tracker = instance.trackers[trackerId];

                if (!tracker) return res.status(404).json({ error: 'Tracker not found' });

                const DiscordTools = require('../discordTools/discordTools.js');

                if (tracker.channelId) {
                    try {
                        await DiscordTools.removeTextChannel(guildId, tracker.channelId);
                    } catch (e) {
                        console.error('Error deleting channel:', e);
                    }
                }

                delete instance.trackers[trackerId];
                this.client.setInstance(guildId, instance);
                this.broadcastServerUpdate(guildId);

                res.json({ success: true });
            } catch (error) {
                res.status(500).json({ error: error.message });
            }
        });

        /* Add player to tracker */
        this.app.post('/api/tracker/:guildId/:trackerId/players/add', async (req, res) => {
            try {
                const { guildId, trackerId } = req.params;
                const id = req.body?.id;
                const instance = this.client.getInstance(guildId);
                if (!instance) return res.status(404).json({ error: 'Instance not found' });
                if (!isSafeObjectKey(trackerId) || !hasOwn(instance.trackers, trackerId)) {
                    return res.status(404).json({ error: 'Tracker not found' });
                }
                const tracker = instance.trackers[trackerId];

                if (!tracker) return res.status(404).json({ error: 'Tracker not found' });

                const DiscordMessages = require('../discordTools/discordMessages.js');
                const Scrape = require('../util/scrape.js');
                const Constants = require('../util/constants.js');

                if (require('../handlers/steamTrackerHandler.js').trackerSource() === 'steam') {
                    /* Steam drives the trackers: a SteamID, profile link or custom URL name. */
                    const SteamApi = require('../util/steamApi.js');
                    if (!SteamApi.parsePlayerInput(id)) {
                        return res.status(400).json({ error: 'Enter a SteamID64 or a Steam profile link.' });
                    }
                    let steamId;
                    let summary;
                    try {
                        steamId = await SteamApi.resolvePlayer(id);
                        summary = steamId ? (await SteamApi.getPlayerSummaries([steamId])).get(steamId) : null;
                    }
                    catch (e) {
                        return res.status(502).json({ error: e.message });
                    }
                    if (!summary) return res.status(404).json({ error: 'Steam does not know that player.' });
                    if (tracker.players.some(e => e.steamId === steamId)) {
                        return res.status(400).json({ error: 'Player already added' });
                    }
                    tracker.players.push({
                        name: (tracker.clanTag ? `${tracker.clanTag} ` : '') + (summary.name || steamId),
                        steamId: steamId,
                        playerId: null
                    });
                    this.client.setInstance(guildId, instance);
                    await require('../handlers/steamTrackerHandler.js').handler(this.client, false).catch(() => { });
                    await DiscordMessages.sendTrackerMessage(guildId, trackerId);
                    this.broadcastServerUpdate(guildId);
                    return res.json({ success: true, players: instance.trackers[trackerId].players });
                }

                const normalizedId = normalizeTrackerPlayerId(id, Constants.STEAMID64_LENGTH);
                if (!normalizedId) {
                    return res.status(400).json({ error: 'Invalid player id format' });
                }

                const isSteamId64 = normalizedId.length === Constants.STEAMID64_LENGTH;
                const bmInstance = this.client.battlemetricsInstances[tracker.battlemetricsId];

                if ((isSteamId64 && tracker.players.some(e => e.steamId === normalizedId)) ||
                    (!isSteamId64 && tracker.players.some(e => e.playerId === normalizedId && e.steamId === null))) {
                    return res.status(400).json({ error: 'Player already added' });
                }

                let name = null;
                let steamId = null;
                let playerId = null;

                if (isSteamId64) {
                    steamId = normalizedId;
                    name = await Scrape.scrapeSteamProfileName(this.client, normalizedId);
                    if (name && bmInstance) {
                        playerId = Object.keys(bmInstance.players).find(e => bmInstance.players[e]['name'] === name);
                    }
                } else {
                    playerId = normalizedId;
                    name = (bmInstance && bmInstance.players[normalizedId]) ? bmInstance.players[normalizedId]['name'] : '-';
                }

                tracker.players.push({ name: name || '-', steamId, playerId: playerId || null });
                this.client.setInstance(guildId, instance);
                await DiscordMessages.sendTrackerMessage(guildId, trackerId);
                this.broadcastServerUpdate(guildId);

                res.json({ success: true, players: tracker.players });
            } catch (error) {
                res.status(500).json({ error: error.message });
            }
        });

        /* Remove player from tracker */
        this.app.post('/api/tracker/:guildId/:trackerId/players/remove', async (req, res) => {
            try {
                const { guildId, trackerId } = req.params;
                const id = req.body?.id;
                const instance = this.client.getInstance(guildId);
                if (!instance) return res.status(404).json({ error: 'Instance not found' });
                if (!isSafeObjectKey(trackerId) || !hasOwn(instance.trackers, trackerId)) {
                    return res.status(404).json({ error: 'Tracker not found' });
                }
                const tracker = instance.trackers[trackerId];

                if (!tracker) return res.status(404).json({ error: 'Tracker not found' });

                const DiscordMessages = require('../discordTools/discordMessages.js');
                const Constants = require('../util/constants.js');

                const normalizedId = normalizeTrackerPlayerId(id, Constants.STEAMID64_LENGTH);
                if (!normalizedId) {
                    return res.status(400).json({ error: 'Invalid player id format' });
                }

                const isSteamId64 = normalizedId.length === Constants.STEAMID64_LENGTH;

                if (isSteamId64) {
                    tracker.players = tracker.players.filter(e => e.steamId !== normalizedId);
                } else {
                    tracker.players = tracker.players.filter(e => e.playerId !== normalizedId);
                }

                this.client.setInstance(guildId, instance);
                await DiscordMessages.sendTrackerMessage(guildId, trackerId);
                this.broadcastServerUpdate(guildId);

                res.json({ success: true, players: tracker.players });
            } catch (error) {
                res.status(500).json({ error: error.message });
            }
        });
    }

    /* Terminal error handler: Express 5 forwards async rejections here.
       Return clean JSON instead of an HTML stack trace. */
    setupErrorHandler() {
        this.app.use((err, req, res, next) => {
            this.client.log('ERROR', `WebUI: unhandled route error: ${err.message}`);
            if (res.headersSent) return next(err);
            res.status(500).json({ success: false, error: 'Internal server error' });
        });
    }

    setupWebSocket() {
        this.io.on('connection', (socket) => {
            this.client.log(this.client.intlGet(null, 'infoCap'), `WebUI: client connected: ${socket.id}`);

            socket.on('subscribe', (guildId) => {
                socket.join(`guild-${guildId}`);
                this.client.log(this.client.intlGet(null, 'infoCap'), `WebUI: client ${socket.id} subscribed to guild ${guildId}`);

                /* Send initial data */
                const data = this.getServerData(guildId);
                if (data) {
                    socket.emit('serverUpdate', data);
                }
            });

            socket.on('unsubscribe', (guildId) => {
                socket.leave(`guild-${guildId}`);
                this.client.log(this.client.intlGet(null, 'infoCap'), `WebUI: client ${socket.id} unsubscribed from guild ${guildId}`);
            });

            socket.on('disconnect', () => {
                this.client.log(this.client.intlGet(null, 'infoCap'), `WebUI: client disconnected: ${socket.id}`);
            });

            this.setupCameraSocket(socket);
        });
    }

    getServerData(guildId, useCache = true) {
        /* The broadcast interval rebuilds this every polling tick; per-request
           reads can safely reuse anything younger than one tick. */
        const now = Date.now();
        const ttl = parseInt(this.client.pollingIntervalMs) || 10000;
        if (useCache && this.cachedServerData[guildId] &&
            this.lastCacheUpdate[guildId] &&
            (now - this.lastCacheUpdate[guildId]) < ttl) {
            return this.cachedServerData[guildId];
        }

        const rustplus = this.client.rustplusInstances[guildId];

        if (!rustplus || !rustplus.isOperational) {
            return null;
        }

        const instance = this.client.getInstance(guildId);
        const serverInfo = instance.serverList[rustplus.serverId];

        const data = {
            guildId: guildId,
            serverId: rustplus.serverId,
            serverName: serverInfo?.title || 'Unknown',
            info: rustplus.info ? {
                name: rustplus.info.name,
                map: rustplus.info.map,
                mapSize: rustplus.info.mapSize,
                players: rustplus.info.players,
                maxPlayers: rustplus.info.maxPlayers,
                queuedPlayers: rustplus.info.queuedPlayers,
                seed: rustplus.info.seed,
                wipeTime: rustplus.info.wipeTime
            } : null,
            time: rustplus.time ? {
                dayLengthMinutes: rustplus.time.dayLengthMinutes,
                time: rustplus.time.time,
                sunrise: rustplus.time.sunrise,
                sunset: rustplus.time.sunset,
                isDay: rustplus.time.isDay()
            } : null,
            map: rustplus.map ? {
                width: rustplus.map.width,
                height: rustplus.map.height,
                oceanMargin: rustplus.map.oceanMargin,
                monuments: rustplus.map.monuments
            } : null,
            team: rustplus.team ? {
                leaderSteamId: rustplus.team.leaderSteamId,
                players: rustplus.team.players.map(p => ({
                    steamId: p.steamId,
                    name: p.name,
                    x: p.x,
                    y: p.y,
                    isOnline: p.isOnline,
                    isAlive: p.isAlive,
                    spawnTime: p.spawnTime,
                    deathTime: p.deathTime
                }))
            } : null,
            mapMarkers: rustplus.mapMarkers ? {
                players: rustplus.mapMarkers.players
            } : null,
            markers: rustplus.markers || {},
            switches: serverInfo?.switches || {},
            switchGroups: serverInfo?.switchGroups || {},
            trackers: this.enrichTrackersWithPlayerData(guildId, instance.trackers || {}),
            base: this.getBaseSummary(rustplus, serverInfo)
        };

        // Cache the data
        this.cachedServerData[guildId] = data;
        this.lastCacheUpdate[guildId] = now;

        return data;
    }

    /* [{ shortname, name, color, perDay, first }] of a TC once its upkeep cost is known, else null. */
    upkeepPerDay(rustplus, serverInfo, entityId) {
        const data = UpkeepView.cardData(serverInfo?.storageMonitors?.[entityId],
            rustplus.storageMonitors ? rustplus.storageMonitors[entityId] : null);
        if (!data || !data.ratesKnown) return null;
        return data.items.filter(item => item.perDay > 0).map(item => ({
            shortname: item.shortname, name: item.name, color: item.color, perDay: item.perDay,
            first: item.shortname === data.limiting
        }));
    }

    /* Tool Cupboard runways and Smart Alarms, slimmed for the wall display. */
    getBaseSummary(rustplus, serverInfo) {
        let toolCupboards = [];
        try {
            toolCupboards = UpkeepReport.toolCupboards(this.client, rustplus).map(tc => ({
                name: tc.name,
                location: tc.location,
                reachable: tc.reachable,
                expiry: tc.expiry,
                runway: tc.runway,
                decaying: tc.decaying,
                perDay: this.upkeepPerDay(rustplus, serverInfo, tc.entityId)
            }));
        }
        catch (e) {
            toolCupboards = [];
        }
        const alarms = Object.entries(serverInfo?.alarms || {}).map(([entityId, alarm]) => ({
            entityId: entityId,
            name: alarm.name,
            location: alarm.location || null,
            active: Boolean(alarm.active),
            reachable: alarm.reachable !== false,
            lastTrigger: alarm.lastTrigger || null
        }));
        return { toolCupboards: toolCupboards, alarms: alarms };
    }

    enrichTrackersWithPlayerData(guildId, trackers) {
        /* Shallow per-tracker rebuild; players arrays are mapped to new objects
           below, so no deep clone is needed */
        const enriched = {};
        for (const [trackerId, sourceTracker] of Object.entries(trackers)) {
            enriched[trackerId] = {
                ...sourceTracker,
                players: Array.isArray(sourceTracker.players)
                    ? sourceTracker.players.map(p => ({ ...p }))
                    : sourceTracker.players
            };
        }
        for (const tracker of Object.values(enriched)) {
            if (!tracker.players) continue;

            const bmInstance = this.client.battlemetricsInstances[tracker.battlemetricsId];
            if (!bmInstance) continue;

            tracker.players = tracker.players.map(player => {
                const bmPlayer = bmInstance.players[player.playerId] ||
                    Object.values(bmInstance.players).find(p => p.steamId === player.steamId);

                if (bmPlayer) {
                    return {
                        ...player,
                        isOnline: bmPlayer.status === true,
                        battlemetricsId: bmPlayer.id,
                        steamId: player.steamId || bmPlayer.steamId, // Ensure we have steamId for avatars
                        updatedAt: bmPlayer.updatedAt,
                        logoutDate: bmPlayer.logoutDate
                    };
                }
                return { ...player, isOnline: false };
            });
        }
        return enriched;
    }

    startUpdateInterval() {
        /* Update cache and broadcast to all connected clients
         * Uses same interval as polling to stay synchronized
         * This does NOT make additional Rust+ API calls - it only broadcasts
         * the data that was already fetched by the polling handler */
        const updateInterval = this.client.pollingIntervalMs || 10000;

        this.client.log(this.client.intlGet(null, 'infoCap'),
            `WebUI: broadcasting updates every ${updateInterval}ms (synced with polling)`);

        this.updateIntervalId = setInterval(() => {
            for (const [guildId, rustplus] of Object.entries(this.client.rustplusInstances)) {
                if (!rustplus || !rustplus.isOperational) continue;
                // Force refresh cache and get new data (from memory, not Rust+ API)
                const data = this.getServerData(guildId, false);
                if (data) {
                    // Broadcast to all clients subscribed to this guild
                    this.io.to(`guild-${guildId}`).emit('serverUpdate', data);
                }
            }
        }, updateInterval);
    }

    start() {
        this.server.on('error', (error) => {
            this.client.log(this.client.intlGet(null, 'errorCap'), `WebUI: Failed to start server: ${error.message}`, 'error');
            if (error.code === 'EADDRINUSE') {
                this.client.log(this.client.intlGet(null, 'errorCap'), `WebUI: Port ${this.port} is already in use!`, 'error');
            }
        });

        this.server.listen(this.port, () => {
            this.client.log(this.client.intlGet(null, 'infoCap'), `WebUI: server running on http://0.0.0.0:${this.port}`);
        });
    }

    /* The server whose devices the WebUI manages: the connected one, else the guild's active one. */
    deviceServerId(guildId) {
        if (!isSafeObjectKey(guildId)) return null;
        const rustplus = this.client.rustplusInstances[guildId];
        if (rustplus && rustplus.isOperational && rustplus.serverId) return rustplus.serverId;
        const instance = this.client.instances && hasOwn(this.client.instances, guildId) ?
            this.client.getInstance(guildId) : null;
        return instance && instance.activeServer && instance.serverList[instance.activeServer] ?
            instance.activeServer : null;
    }

    /* Smart Switches, Smart Alarms and Storage Monitors: list, add by entity id, edit, remove.
       Every change goes through src/util/smartDevices.js, the same code in-game pairing uses, so
       Discord messages and Home Assistant entities follow. */
    setupDeviceRoutes() {
        const deviceAddRateLimit = createRateLimitMiddleware(
            30, 5 * 60 * 1000, 'Too many devices added. Please try again later.');

        const sendError = (res, error) => {
            if (error instanceof SmartDevices.DeviceError) {
                return res.status(error.status).json({ error: error.message, code: error.code });
            }
            this.client.log(this.client.intlGet(null, 'errorCap'), `WebUI devices: ${error.message}`, 'error');
            return res.status(500).json({ error: 'Something went wrong.' });
        };

        this.app.get('/api/devices/:guildId', (req, res) => {
            const { guildId } = req.params;
            const serverId = this.deviceServerId(guildId);
            if (!serverId) return res.status(404).json({ error: 'No active server', code: 'noServer' });
            const instance = this.client.getInstance(guildId);
            const rustplus = this.client.rustplusInstances[guildId];
            res.json({
                serverId: serverId,
                serverName: instance.serverList[serverId]?.title || serverId,
                connected: Boolean(rustplus && rustplus.isOperational && rustplus.serverId === serverId),
                ...SmartDevices.listDevices(this.client, guildId, serverId),
                basePower: BasePower.view(instance.serverList[serverId],
                    rustplus && rustplus.serverId === serverId ? rustplus.basePowerSignals || {} : {})
            });
        });

        /* Base power sensor settings: { enabled, everyone, devices: ['storageMonitors:123', ...] }. */
        this.app.post('/api/base-power/:guildId', (req, res) => {
            const { guildId } = req.params;
            const serverId = this.deviceServerId(guildId);
            if (!serverId) return res.status(404).json({ error: 'No active server', code: 'noServer' });
            const instance = this.client.getInstance(guildId);
            const server = instance.serverList[serverId];
            const next = BasePower.sanitizeSettings(server, req.body || {});
            const previous = BasePower.settings(server);
            /* Turning it off forgets the status, so turning it on again starts fresh. */
            server.basePower = { ...next, status: next.enabled && previous.enabled ? previous.status : null };
            this.client.setInstance(guildId, instance);
            /* deviceServerId already rejects __proto__ and friends; checked again here where it is used. */
            const rustplus = isSafeObjectKey(guildId) && hasOwn(this.client.rustplusInstances, guildId) ?
                this.client.rustplusInstances[guildId] : null;
            if (rustplus && rustplus.serverId === serverId) BasePowerHandler.reset(rustplus);
            if (!next.enabled) {
                const Client = require('../../index.js');
                if (Client.ha) Client.ha.publishBasePower(serverId, server.title, null);
            }
            this.broadcastServerUpdate(guildId);
            res.json({ success: true, basePower: BasePower.view(server, {}) });
        });

        this.app.post('/api/devices/:guildId/:kind', deviceAddRateLimit, async (req, res) => {
            const { guildId, kind } = req.params;
            if (!this.deviceServerId(guildId)) return res.status(404).json({ error: 'No active server', code: 'noServer' });
            try {
                const result = await SmartDevices.addDeviceById(this.client, guildId, kind, req.body?.entityId);
                this.broadcastServerUpdate(guildId);
                res.json({ success: true, entityId: result.entityId, kind: kind });
            } catch (error) {
                sendError(res, error);
            }
        });

        this.app.post('/api/devices/:guildId/:kind/:entityId/edit', async (req, res) => {
            const { guildId, kind, entityId } = req.params;
            const serverId = this.deviceServerId(guildId);
            if (!serverId) return res.status(404).json({ error: 'No active server', code: 'noServer' });
            try {
                await SmartDevices.editDevice(this.client, guildId, serverId, kind, entityId, req.body || {});
                this.broadcastServerUpdate(guildId);
                res.json({ success: true });
            } catch (error) {
                sendError(res, error);
            }
        });

        this.app.post('/api/devices/:guildId/:kind/:entityId/delete', async (req, res) => {
            const { guildId, kind, entityId } = req.params;
            const serverId = this.deviceServerId(guildId);
            if (!serverId) return res.status(404).json({ error: 'No active server', code: 'noServer' });
            try {
                await SmartDevices.removeDevice(this.client, guildId, serverId, kind, entityId);
                this.broadcastServerUpdate(guildId);
                res.json({ success: true });
            } catch (error) {
                sendError(res, error);
            }
        });
    }

    /* Cameras: the saved camera list and Discord-style HD snapshots. The live view runs over the
       websocket (setupWebSocket, camera* events). */
    setupCameraRoutes() {
        const snapshotRateLimit = createRateLimitMiddleware(
            20, 5 * 60 * 1000, 'Too many camera snapshots. Please try again later.');

        this.app.get('/api/cameras/:guildId', (req, res) => {
            const { guildId } = req.params;
            const serverId = this.deviceServerId(guildId);
            if (!serverId) return res.status(404).json({ error: 'No active server', code: 'noServer' });
            const instance = this.client.getInstance(guildId);
            const rustplus = this.client.rustplusInstances[guildId];
            const connected = Boolean(rustplus && rustplus.isOperational && rustplus.serverId === serverId);
            res.json({
                serverId: serverId,
                connected: connected,
                live: connected && rustplus.cameraFeed ? rustplus.cameraFeed.describe() : null,
                cameras: CameraList.list(instance, serverId),
                premium: CameraList.premium(instance, serverId),
                alerts: {
                    ...CameraAlerts.get(instance, serverId),
                    ...(connected && rustplus.cameraWatcher ? rustplus.cameraWatcher.describe() : { state: 'not_connected' })
                },
                monuments: CameraList.monumentCodes(this.client.cctv ? this.client.cctv.cctvs : null)
            });
        });

        this.app.post('/api/cameras/:guildId', (req, res) => {
            const { guildId } = req.params;
            const serverId = this.deviceServerId(guildId);
            if (!serverId) return res.status(404).json({ error: 'No active server', code: 'noServer' });
            const instance = this.client.getInstance(guildId);
            if (!CameraList.save(instance, serverId, req.body?.cameraId, { name: req.body?.name ?? '' })) {
                return res.status(400).json({ error: 'Enter a camera ID as set in game (letters and digits).' });
            }
            this.client.setInstance(guildId, instance);
            res.json({ success: true });
        });

        /* Ask for the Rust+ Premium entity view (only works when the paired account has Premium). */
        this.app.post('/api/cameras/:guildId/premium', (req, res) => {
            const { guildId } = req.params;
            const serverId = this.deviceServerId(guildId);
            if (!serverId) return res.status(404).json({ error: 'No active server', code: 'noServer' });
            const instance = this.client.getInstance(guildId);
            CameraList.setPremium(instance, serverId, req.body?.enabled === true);
            this.client.setInstance(guildId, instance);
            res.json({ success: true, premium: CameraList.premium(instance, serverId) });
        });

        /* Camera player alerts (util/cameraAlerts.js): on/off, where they go, which cameras, cooldown. */
        this.app.post('/api/cameras/:guildId/alerts', (req, res) => {
            const { guildId } = req.params;
            const serverId = this.deviceServerId(guildId);
            if (!serverId) return res.status(404).json({ error: 'No active server', code: 'noServer' });
            const body = req.body && typeof req.body === 'object' ? req.body : {};
            const changes = {};
            for (const key of ['enabled', 'channel']) {
                if (typeof body[key] === 'boolean') changes[key] = body[key];
            }
            for (const key of ['cameras', 'dmUserIds']) {
                if (Array.isArray(body[key])) changes[key] = body[key].map(v => `${v}`);
            }
            if (body.cooldownMinutes !== undefined) changes.cooldownMinutes = Number(body.cooldownMinutes);
            const instance = this.client.getInstance(guildId);
            const settings = CameraAlerts.set(instance, serverId, changes);
            if (!settings) return res.status(404).json({ error: 'No active server', code: 'noServer' });
            this.client.setInstance(guildId, instance);
            const rustplus = this.client.rustplusInstances[guildId];
            if (rustplus && rustplus.cameraWatcher) rustplus.cameraWatcher.poke();
            require('../handlers/cameraAlertPanelHandler.js').refresh(this.client, guildId);
            res.json({ success: true, alerts: settings });
        });

        this.app.post('/api/cameras/:guildId/:cameraId/delete', (req, res) => {
            const { guildId, cameraId } = req.params;
            const serverId = this.deviceServerId(guildId);
            if (!serverId) return res.status(404).json({ error: 'No active server', code: 'noServer' });
            const instance = this.client.getInstance(guildId);
            if (!CameraList.remove(instance, serverId, cameraId)) return res.status(404).json({ error: 'Camera not found' });
            this.client.setInstance(guildId, instance);
            res.json({ success: true });
        });

        this.app.get('/api/cameras/:guildId/:cameraId/snapshot.png', snapshotRateLimit, async (req, res) => {
            const { guildId, cameraId } = req.params;
            const rustplus = isSafeObjectKey(guildId) ? this.client.rustplusInstances[guildId] : null;
            if (!rustplus || !rustplus.isOperational || !rustplus.cameraFeed) {
                return res.status(404).json({ error: 'Not connected to the Rust server.' });
            }
            try {
                const shot = await rustplus.cameraFeed.snapshot(cameraId, {
                    premium: CameraList.premium(this.client.getInstance(guildId), rustplus.serverId)
                });
                res.set('Content-Type', 'image/png');
                res.set('Cache-Control', 'no-store');
                res.send(shot.png);
            } catch (error) {
                res.status(409).json({ error: error.message });
            }
        });
    }

    /*
        The server's map file as a 3D world (util/levelWorld.js): status, terrain around a point
        and the prefabs and paths near it. Coordinates are Rust world metres (map centre origin).
    */
    setupWorld3dRoutes() {
        const worldRateLimit = createRateLimitMiddleware(
            120, 5 * 60 * 1000, 'Too many 3D world requests. Please try again later.');
        const levelUrl = (guildId) => {
            const rustplus = isSafeObjectKey(guildId) ? this.client.rustplusInstances[guildId] : null;
            return rustplus && rustplus.info ? rustplus.info.levelUrl : null;
        };
        const number = (v, fallback) => {
            const n = Number(v);
            return Number.isFinite(n) ? n : fallback;
        };
        const withWorld = async (req, res, fn) => {
            const url = levelUrl(req.params.guildId);
            if (!url) return res.status(404).json({ error: 'The Rust server does not offer its map file.' });
            try {
                fn(await LevelWorld.load(url));
            } catch (error) {
                res.status(503).json({ error: error.message });
            }
        };

        this.app.get('/api/world3d/:guildId/status', (req, res) => {
            const url = levelUrl(req.params.guildId);
            const status = LevelWorld.status(url);
            if (url && status.state === 'idle') LevelWorld.load(url).catch(() => { });
            res.json(status);
        });

        this.app.get('/api/world3d/:guildId/terrain', worldRateLimit, (req, res) => withWorld(req, res, (world) => {
            const t = LevelWorld.terrainWindow(world, number(req.query.x, 0), number(req.query.z, 0),
                number(req.query.r, 300), number(req.query.step, 4));
            const b64 = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64');
            res.set('Cache-Control', 'no-store');
            res.json({
                size: world.size, originX: t.originX, originZ: t.originZ, step: t.step, n: t.n,
                heights: b64(t.heights), water: b64(t.water), colours: t.colours.toString('base64'),
                grass: b64(t.grass), forest: b64(t.forest)
            });
        }));

        this.app.get('/api/world3d/:guildId/objects', worldRateLimit, (req, res) => withWorld(req, res, (world) => {
            res.set('Cache-Control', 'no-store');
            res.json(LevelWorld.objectsNear(world, number(req.query.x, 0), number(req.query.z, 0), number(req.query.r, 300)));
        }));
    }

    /* Live camera for one socket: frames go only to the socket that opened it. */
    setupCameraSocket(socket) {
        let session = null;
        let inputs = 0;
        let inputWindow = Date.now();

        const close = () => {
            if (!session) return;
            const { feed, listener } = session;
            session = null;
            feed.stop(listener);
        };

        socket.on('cameraStart', async (payload, ack) => {
            const reply = typeof ack === 'function' ? ack : () => { };
            const guildId = payload && payload.guildId;
            const rustplus = isSafeObjectKey(guildId) ? this.client.rustplusInstances[guildId] : null;
            if (!rustplus || !rustplus.isOperational || !rustplus.cameraFeed) {
                return reply({ error: 'Not connected to the Rust server.' });
            }
            close();
            const feed = rustplus.cameraFeed;
            const listener = (event) => {
                if (event.type === 'frame') {
                    const f = event.frame;
                    socket.volatile.emit('cameraFrame', {
                        rayData: f.rayData,
                        sampleOffset: f.sampleOffset,
                        sampleCount: f.sampleCount,
                        verticalFov: f.verticalFov,
                        timeOfDay: f.timeOfDay,
                        cameraPosition: f.cameraPosition ? { x: f.cameraPosition.x, y: f.cameraPosition.y, z: f.cameraPosition.z } : null,
                        cameraRotation: f.cameraRotation ? { x: f.cameraRotation.x, y: f.cameraRotation.y, z: f.cameraRotation.z } : null,
                        entities: (f.entities || []).filter(e => e.type === 2 || e.name).slice(0, 64).map(e => ({
                            name: e.name || '',
                            position: e.position ? { x: e.position.x, y: e.position.y, z: e.position.z } : null
                        }))
                    });
                }
                else if (event.type === 'view') {
                    const v = event.view;
                    socket.volatile.emit('cameraView', {
                        pose: v.pose,
                        entities: v.entities.slice(0, 600).map(e => ({
                            prefabId: e.prefabId,
                            position: e.position,
                            rotation: e.rotation,
                            grade: e.grade,
                            name: e.name || '',
                            player: e.player || null
                        }))
                    });
                }
                else if (event.type === 'info') socket.emit('cameraInfo', event.info);
                else if (event.type === 'closed' || event.type === 'error') {
                    if (session && session.listener === listener) session = null;
                    socket.emit('cameraClosed', { message: event.message || null });
                }
            };
            try {
                const info = await feed.start(payload.cameraId, listener, {
                    force: Boolean(payload.force),
                    premium: CameraList.premium(this.client.getInstance(rustplus.guildId), rustplus.serverId)
                });
                session = { feed, listener };
                const instance = this.client.getInstance(rustplus.guildId);
                if (CameraList.save(instance, rustplus.serverId, info.cameraId, { kind: info.kind, used: true })) {
                    this.client.setInstance(rustplus.guildId, instance);
                }
                reply({ info: info });
            } catch (error) {
                reply({ error: error.message, busy: /being watched/.test(error.message) });
            }
        });

        socket.on('cameraInput', async (payload) => {
            if (!session || !payload) return;
            /* At most 20 inputs a second per viewer; the Rust+ budget is shared with the bot. */
            const now = Date.now();
            if (now - inputWindow > 1000) { inputWindow = now; inputs = 0; }
            if (++inputs > 20) return;
            try {
                await session.feed.input(payload.buttons, Number(payload.dx), Number(payload.dy));
            } catch (e) { }
        });

        socket.on('cameraStop', close);
        socket.on('disconnect', close);
    }

    /* Home Assistant: MQTT status and the ready-made "Rust++" dashboard (util/haDashboard.js). */
    setupHomeAssistantRoutes() {
        const dashboardRateLimit = createRateLimitMiddleware(
            10, 5 * 60 * 1000, 'Too many dashboard requests. Please try again later.');

        const haError = (res, error) => {
            if (error.code === 'noApi') return res.status(503).json({ error: error.message, code: 'noApi' });
            this.client.log(this.client.intlGet(null, 'errorCap'), `WebUI HA dashboard: ${error.message}`, 'error');
            return res.status(502).json({ error: error.message });
        };

        this.app.get('/api/ha/status', (req, res) => {
            const Client = require('../../index.js');
            res.json({
                mqtt: Boolean(Client.ha && Client.ha.connected),
                discovery: Boolean(Client.ha && Client.ha.mqttDiscovery),
                api: Boolean(process.env.SUPERVISOR_TOKEN),
                urlPath: HaDashboard.DASHBOARD_URL_PATH
            });
        });

        /* The dashboard as YAML for HA's raw configuration editor, without saving anything. */
        this.app.get('/api/ha/dashboard', dashboardRateLimit, async (req, res) => {
            try {
                const servers = await HaDashboard.fetchServers();
                const config = HaDashboard.buildDashboard(servers);
                res.json({ servers: servers.length, yaml: HaDashboard.toYaml(config) });
            } catch (error) {
                haError(res, error);
            }
        });

        this.app.post('/api/ha/dashboard', dashboardRateLimit, async (req, res) => {
            try {
                const result = await HaDashboard.install();
                res.json({ success: true, created: result.created, urlPath: result.urlPath, servers: result.servers });
            } catch (error) {
                haError(res, error);
            }
        });
    }

    broadcastServerUpdate(guildId) {
        const data = this.getServerData(guildId, false);
        if (data) {
            this.io.to(`guild-${guildId}`).emit('serverUpdate', data);
        }
    }

    broadcastTeamDeath(guildId, steamId, playerName, x, y) {
        this.io.to(`guild-${guildId}`).emit('teamDeath', {
            steam_id: steamId,
            player_name: playerName,
            x: x,
            y: y
        });
    }

    broadcastChatMessage(guildId, message) {
        this.client.log(this.client.intlGet(null, 'infoCap'), `WebUI: broadcasting chat message to guild ${guildId} from ${message.player_name}`);
        this.io.to(`guild-${guildId}`).emit('chatMessage', message);
    }

    stop() {
        if (this.updateIntervalId) {
            clearInterval(this.updateIntervalId);
            this.updateIntervalId = null;
        }
        if (this.statisticsTracker) {
            this.statisticsTracker.shutdown();
        }
        this.server.close();
    }
}

module.exports = WebServer;
