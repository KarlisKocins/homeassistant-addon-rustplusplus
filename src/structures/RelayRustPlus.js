/*
    Transport layer shared by RustPlus and RustPlusLite.

    Extends the rustplus.js client and overrides connect() only: it picks the Facepunch relay or
    the legacy direct connection (see util/rustRelay.js) and otherwise behaves exactly like the
    library, with the same events ('connecting', 'connected', 'message', 'disconnected', 'error')
    and the same request/response sequence handling.

    This class does not depend on the bot. Subclasses provide the data it needs through
    getRelayContext() and may override relayLog().
*/

const Path = require('path');

const RustPlusLib = require('@liamcottle/rustplus.js');
const BrowserRelay = require('../util/browserRelay.js');
const RustRelay = require('../util/rustRelay.js');
const SafeAppMessage = require('../util/safeAppMessage.js');

/* Resolve ws/protobufjs from the library's own location so the versions always match it. */
const LIB_DIR = Path.dirname(require.resolve('@liamcottle/rustplus.js'));
const WebSocket = require(require.resolve('ws', { paths: [LIB_DIR] }));
const protobuf = require(require.resolve('protobufjs', { paths: [LIB_DIR] }));
const PROTO_PATH = Path.join(LIB_DIR, 'rustplus.proto');

class RelayRustPlus extends RustPlusLib {
    constructor(server, port, playerId, playerToken, useFacepunchProxy) {
        super(server, port, playerId, playerToken, useFacepunchProxy);

        this.relayBaseUrl = RustRelay.RELAY_BASE_URL;
        /* Set to a BrowserRelay to open the relay websocket in the official Rust+ web app in a
           headless browser instead of here (add-on option rustplus_browser). */
        this.browserRelay = null;
        this.connectionMode = null;     /* 'relay' | 'direct' | 'blocked' | 'unavailable' */

        /* A frame that does not decode must not throw out of the websocket handler: that stalls
           the socket and every later request times out. */
        this.decodeFailures = 0;
        SafeAppMessage.install(this, (error, data, recovered) => this.onDecodeFailure(error, data, recovered));
    }

    onDecodeFailure(error, data, recovered) {
        this.decodeFailures += 1;
        /* Log the first few in full, then every 100th, so a bad stream cannot flood the log. */
        if (this.decodeFailures > 5 && this.decodeFailures % 100 !== 0) return;
        const size = data && data.length !== undefined ? data.length : 0;
        const what = recovered ? 'kept it without camera entities' : 'skipped it';
        this.relayLog('warn', `Could not decode a Rust+ message (${size} bytes, ${error.message}); ` +
            `${what}. Failures so far: ${this.decodeFailures}.`);
    }

    /* Override: { guildId, instance, credentials } for the server this client connects to, or
       null when unknown (the client then connects directly). */
    getRelayContext() {
        return null;
    }

    relayLog(level, text) {
        if (typeof this.log === 'function') this.log('Relay', text, level);
    }

    getStateKey() {
        const context = this.getRelayContext();
        const guildId = context && context.guildId !== undefined ? context.guildId : '';
        return RustRelay.stateKey(guildId, `${this.server}-${this.port}`, this.playerId);
    }

    /* True when the relay rejected this player's token, or it is expired: retrying with the same
       token cannot succeed, so reconnect loops should stop until a new token is stored. */
    isRelayBlocked() {
        const state = RustRelay.getState(this.getStateKey());
        return state.authBlocked;
    }

    /* How long to wait before reconnecting: grows with consecutive failures, resets on success. */
    getReconnectDelayMs(baseMs) {
        return RustRelay.reconnectDelayMs(baseMs, RustRelay.getState(this.getStateKey()).failures);
    }

    connect() {
        let context = null;
        try {
            context = this.getRelayContext();
        }
        catch (e) {
            this.relayLog('warn', `Could not read relay data (${e.message}), connecting directly.`);
        }

        const key = this.getStateKey();
        const state = RustRelay.getState(key);
        const relay = context ?
            RustRelay.resolveConnection(
                context.instance, context.credentials, this.server, this.port, this.playerId) : null;
        const choice = RustRelay.chooseTransport({ relay, serverIp: this.server, state });

        this.connectionMode = choice.mode;

        switch (choice.mode) {
            case 'relay': {
                const how = this.getBrowserRelay() ? ' through the official Rust+ web app (headless Chromium)' : '';
                this.relayLog('info', `Connecting via Rust+ relay${how} (server id ${relay.relayServerId}).`);
                this.connectRelay(relay, key);
            } break;

            case 'direct': {
                const hint = choice.reason === 'no relay server id' ?
                    ' Pair the server again in game to add it.' : '';
                this.relayLog('info', `Connecting directly (${choice.reason}).${hint}`);
                this.trackDirect(key);
                super.connect();
            } break;

            default: {
                /* blocked or unavailable: nothing to connect with, and trying again will not help
                   until a token is stored. Reported as an error; no websocket exists so no
                   'disconnected' event follows and no reconnect loop starts. */
                const error = new Error(choice.mode === 'blocked' ?
                    `Rust+ auth token ${choice.reason}. Add a fresh token to reconnect.` :
                    `Cannot connect: ${choice.reason}.`);
                error.code = choice.mode === 'blocked' ? 'RELAY_AUTH' : 'RELAY_UNAVAILABLE';
                error.relayAuth = choice.mode === 'blocked' || choice.reason === 'no auth token';
                error.relayReason = choice.reason;
                if (choice.mode === 'blocked') RustRelay.markAuthBlocked(key, choice.reason);
                setImmediate(() => this.emit('error', error));
            } break;
        }
    }

    getBrowserRelay() {
        if (this.browserRelay) return this.browserRelay;
        if (!BrowserRelay.isEnabled()) return null;
        return BrowserRelay.getShared((level, text) => this.relayLog(level, text));
    }

    /* The socket address: the web app's (api.facepunch.com, ?v=<web app build>) when connecting
       through it, otherwise companion-rust.facepunch.com. relayBaseUrl set to anything else (tests)
       is used as it is. */
    relayAddress(relayServerId, browserRelay = this.getBrowserRelay()) {
        if (!browserRelay) return RustRelay.buildRelayUrl(this.relayBaseUrl, relayServerId);
        const base = this.relayBaseUrl === RustRelay.RELAY_BASE_URL ?
            BrowserRelay.WEB_APP_RELAY_BASE_URL : this.relayBaseUrl;
        return RustRelay.buildRelayUrl(base, relayServerId, browserRelay.relayVersion());
    }

    openRelaySocket(address, protocols) {
        const browserRelay = this.getBrowserRelay();
        if (browserRelay) return browserRelay.createSocket(address, protocols);
        return new WebSocket(address, protocols, { origin: RustRelay.RELAY_ORIGIN });
    }

    trackDirect(key) {
        if (this.directTracked) return;
        this.directTracked = true;

        let connected = false;
        this.once('connected', () => {
            connected = true;
            RustRelay.markWorked(key, 'direct');
        });
        this.once('disconnected', () => {
            if (!connected) RustRelay.markFailure(key, 'direct');
        });
    }

    connectRelay(relay, key) {
        /* With the web app, wait for its page first: the socket address carries its build time. */
        const browserRelay = this.getBrowserRelay();
        const pageReady = browserRelay ? browserRelay.getPage().catch(() => null) : Promise.resolve(null);
        Promise.all([protobuf.load(PROTO_PATH), pageReady]).then(([root]) => {
            /* make sure an existing connection is disconnected before connecting again */
            if (this.websocket) this.disconnect();

            this.AppRequest = root.lookupType('rustplus.AppRequest');
            this.AppMessage = root.lookupType('rustplus.AppMessage');

            this.emit('connecting');

            const address = this.relayAddress(relay.relayServerId, browserRelay);
            const websocket = this.openRelaySocket(address, RustRelay.relaySubprotocols(relay.authToken));
            this.websocket = websocket;

            /* An upgrade the relay accepts and then drops is not a working connection: it only counts
               as one after the first protobuf frame has arrived. */
            let opened = false;
            let confirmed = false;
            let failureCounted = false;
            const countFailure = () => {
                if (confirmed || failureCounted) return;
                failureCounted = true;
                RustRelay.markFailure(key, 'relay');
            };

            websocket.on('open', () => {
                opened = true;
                this.emit('connected');
            });

            websocket.on('error', (e) => {
                /* A token issued minutes ago that the relay refuses is not the token's fault (seen on
                   2026-12-15: fresh tokens got 403 for hours). Retry later like any other failure. */
                if (!opened && RustRelay.classifyFailure(e, relay) === 'auth' && !RustRelay.isFreshToken(relay)) {
                    e.relayAuth = true;
                    e.relayReason = 'rejected';
                    RustRelay.markAuthBlocked(key, 'rejected');
                }
                else {
                    countFailure();
                }
                this.emit('error', e);
            });

            websocket.on('message', (data, isBinary) => {
                /* The relay may send text frames; only binary frames are protobuf AppMessages. */
                if (!isBinary) return;

                const message = this.AppMessage.decode(data);

                if (!confirmed) {
                    confirmed = true;
                    RustRelay.markWorked(key, 'relay');
                }

                if (message.response && message.response.seq && this.seqCallbacks[message.response.seq]) {
                    const callback = this.seqCallbacks[message.response.seq];
                    const result = callback(message);
                    delete this.seqCallbacks[message.response.seq];
                    if (result) return;
                }

                this.messagesIn = (this.messagesIn || 0) + 1;
                this.bytesIn = (this.bytesIn || 0) + data.length;
                this.emit('message', message);
            });

            websocket.on('close', () => {
                countFailure();
                this.emit('disconnected');
            });
        }).catch((e) => {
            this.emit('error', e);
        });
    }
}

module.exports = RelayRustPlus;
