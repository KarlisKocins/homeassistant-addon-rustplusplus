/*
    Automatic Rust+ token renewal (opt-in, per account).

    A Rust+ token lasts about 14 days. When the owner ticks "renew automatically" at a Steam login
    (WebUI or /credentials login), the Steam refresh token of that login is kept in the guild's
    credentials file as credentials[steamId].steam_refresh_token. Before the Rust+ token runs out
    the bot uses it to get new Steam web cookies and runs the same Facepunch sign-in as a manual
    login (rustLogin.renewWithRefreshToken), then stores the new token with saveAuthToken.

    The refresh token is a Steam login secret: whoever has it can use the Steam account on the web
    (store, community, market) until it expires, about 200 days after the login. Steam does not let
    a web refresh token be renewed, so automatic renewal ends then and the owner logs in once more.
    It is never logged and never returned by any API; turning renewal off deletes it.
*/

const InstanceUtils = require('./instanceUtils.js');
const RustRelay = require('./rustRelay.js');
const FacepunchGuard = require('./facepunchGuard.js');

/* Renew once the Rust+ token has less than this left (the expiry warning starts at 3 days). */
const RENEW_BEFORE_MS = 4 * 24 * 60 * 60 * 1000;
/* After a failure that may be temporary, wait this long before the next attempt. */
const RETRY_AFTER_MS = 6 * 60 * 60 * 1000;

function readCredentials(guildId) {
    try {
        return InstanceUtils.readCredentialsFile(guildId);
    }
    catch (e) {
        return null;
    }
}

function getAccount(credentials, steamId) {
    if (!credentials || !/^\d{17}$/.test(`${steamId}`)) return null;
    return Object.hasOwn(credentials, steamId) ? credentials[steamId] : null;
}

/* The payload of a Steam refresh token (a JWT), or null. Only read, the signature is Steam's. */
function parseSteamRefreshToken(token) {
    if (typeof token !== 'string' || token.length > 4096) return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    try {
        const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
        if (!payload || typeof payload !== 'object') return null;
        const audience = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
        return {
            steamId: typeof payload.sub === 'string' ? payload.sub : null,
            expiresAt: Number.isFinite(payload.exp) ? payload.exp : null,
            web: audience.includes('web'),
            renew: audience.includes('renew')
        };
    }
    catch (e) {
        return null;
    }
}

/*
    Keep a Steam refresh token for an account. Returns { ok: true, until } or { ok: false, error }.
    The token must be a web refresh token of the same Steam account that has not expired.
*/
function enable(guildId, steamId, refreshToken, now = Date.now()) {
    const parsed = parseSteamRefreshToken(refreshToken);
    if (!parsed || !parsed.renew) return { ok: false, error: 'Steam did not give a refresh token for this login.' };
    if (parsed.steamId !== `${steamId}`) return { ok: false, error: 'The Steam login belongs to another account.' };
    if (!parsed.expiresAt || parsed.expiresAt * 1000 <= now) return { ok: false, error: 'The Steam login has already expired.' };

    const credentials = readCredentials(guildId);
    const account = getAccount(credentials, steamId);
    if (!account) return { ok: false, error: `No credentials are registered for ${steamId}.` };

    account.steam_refresh_token = refreshToken;
    delete account.steam_refresh_token_error;
    delete account.steam_refresh_token_retry_at;
    InstanceUtils.writeCredentialsFile(guildId, credentials);
    return { ok: true, until: parsed.expiresAt };
}

/*
    rustplus_browser: renewal through the official Rust+ web app. No Steam secret is stored in the
    credentials file; the account's kept browser profile (webAppLogin.js) holds the Steam sign-in.
    Returns { ok: true, until: null }.
*/
function enableWebApp(guildId, steamId) {
    const credentials = readCredentials(guildId);
    const account = getAccount(credentials, steamId);
    if (!account) return { ok: false, error: `No credentials are registered for ${steamId}.` };
    account.webapp_renew = true;
    delete account.steam_refresh_token_error;
    delete account.steam_refresh_token_retry_at;
    InstanceUtils.writeCredentialsFile(guildId, credentials);
    return { ok: true, until: null };
}

/* What a login's extra data asks for: { steamRefreshToken } (the bot's own login) or
   { webAppProfile } (the web app login). Returns the enable result, or null when neither. */
function enableFromLogin(guildId, steamId, extra) {
    if (!extra) return null;
    if (extra.webAppProfile) return enableWebApp(guildId, steamId);
    if (extra.steamRefreshToken) return enable(guildId, steamId, extra.steamRefreshToken);
    return null;
}

function hasRenewal(credential) {
    return !!credential && (typeof credential.steam_refresh_token === 'string' || credential.webapp_renew === true);
}

/* Turn renewal off for an account: delete the refresh token. Returns whether one was stored. */
function disable(guildId, steamId) {
    const credentials = readCredentials(guildId);
    const account = getAccount(credentials, steamId);
    if (!account) return false;
    const had = hasRenewal(account);
    if (account.webapp_renew) require('./webAppLogin.js').removeProfile(steamId);
    delete account.webapp_renew;
    delete account.steam_refresh_token;
    delete account.steam_refresh_token_error;
    delete account.steam_refresh_token_retry_at;
    InstanceUtils.writeCredentialsFile(guildId, credentials);
    return had;
}

/* What the WebUI may show about renewal. Never includes the token. */
function status(credential) {
    const token = credential ? credential.steam_refresh_token : null;
    const parsed = typeof token === 'string' ? parseSteamRefreshToken(token) : null;
    return {
        enabled: !!parsed || !!(credential && credential.webapp_renew === true),
        webApp: !!(credential && credential.webapp_renew === true),
        until: parsed ? parsed.expiresAt : null,
        lastError: credential && credential.steam_refresh_token_error ? `${credential.steam_refresh_token_error}` : null
    };
}

/* A failure that will not go away by retrying with the same refresh token: Steam's EResult names
   for a refused token (case-sensitive, so Facepunch's "expired" wording is not caught), or a token
   of another account. */
/* An error text with the refresh token, and anything else shaped like a JWT, cut out. The reason is
   stored, logged, sent by DM and shown in the WebUI, so it must never carry a login secret even if
   a library puts one in its error message. */
function redact(text, refreshToken) {
    let clean = `${text}`;
    if (typeof refreshToken === 'string' && refreshToken.length > 0) clean = clean.split(refreshToken).join('[redacted]');
    return clean.replace(/eyJ[\w-]{4,}\.[\w-]{4,}\.[\w-]*/g, '[redacted]').slice(0, 300);
}

function isPermanent(error) {
    return /\b(AccessDenied|Revoked|Expired|InvalidSignature)\b|belongs to|asks for a new login|No Rust\+ web app login is kept/
        .test(error && error.message || `${error}`);
}

async function tellOwner(client, guildId, credential, text) {
    client.log(client.intlGet(null, 'warningCap'), text, 'warn');
    try {
        const user = await client.users.fetch(credential.discord_user_id);
        await user.send(text);
        return;
    }
    catch (e) {
        /* DMs closed: try the activity channel below. */
    }
    try {
        const DiscordMessages = require('../discordTools/discordMessages.js');
        const instance = client.getInstance(guildId);
        await DiscordMessages.sendMessage(guildId,
            { content: `<@${credential.discord_user_id}> ${text}` }, null, instance.channelId.activity);
    }
    catch (e) {
        client.log(client.intlGet(null, 'warningCap'), `Could not deliver the token renewal notice: ${e.message}`, 'warn');
    }
}

/*
    Renew one account now if it opted in and its token is due. deps (for tests): renew(refreshToken)
    resolving { token, steamId }, saveAuthToken, now. Returns 'renewed' | 'skipped' | 'failed'.
*/
async function renewAccount(client, guildId, steamId, deps = {}) {
    const now = deps.now ? deps.now() : Date.now();
    const credentials = readCredentials(guildId);
    const credential = getAccount(credentials, steamId);
    if (!hasRenewal(credential)) return 'skipped';
    /* With rustplus_browser only the web app login renews (never the bot's own Steam sign-in);
       without it, the web app is not used. Tests that stub renew pick with deps.webApp. */
    const webAppMode = deps.webApp !== undefined ? deps.webApp : require('./browserRelay.js').isEnabled();
    const viaWebApp = webAppMode;
    if (webAppMode ? credential.webapp_renew !== true : typeof credential.steam_refresh_token !== 'string') return 'skipped';

    const { status: tokenState, expiresAt } = RustRelay.tokenStatus(credential.rustplus_auth_token, now);
    const due = tokenState === 'missing' || tokenState === 'invalid' || tokenState === 'expired' ||
        RustRelay.isAuthRejected(guildId, steamId) || (expiresAt && expiresAt * 1000 - now < RENEW_BEFORE_MS);
    if (!due) return 'skipped';
    if (credential.steam_refresh_token_retry_at && credential.steam_refresh_token_retry_at > now) return 'skipped';

    /* Facepunch locks Rust+ for an account that asks for tokens often (Dec 2026): renew at most
       once per FacepunchGuard.TOKEN_GAP_MS, and not at all while the account is locked. Tests
       that stub renew skip the guard unless they pass one. */
    const guard = deps.guard || (deps.renew ? null : FacepunchGuard);
    if (guard) {
        const allowed = guard.mayRenewToken(steamId, now);
        if (!allowed.ok) {
            if (allowed.reason === 'locked') {
                client.log(client.intlGet(null, 'warningCap'), `Rust+ token of ${steamId} not renewed: Facepunch ` +
                    `locked Rust+ for this account, next try after ${guard.formatTime(allowed.until)}.`, 'warn');
            }
            return 'skipped';
        }
        guard.markTokenRequest(steamId, now);
    }

    const renew = deps.renew || (viaWebApp
        ? () => require('./webAppLogin.js').renewWithProfile(steamId)
        : (refreshToken) => require('./rustLogin.js').renewWithRefreshToken(refreshToken));
    const saveAuthToken = deps.saveAuthToken || require('./authTokens.js').saveAuthToken;

    try {
        const found = await renew(credential.steam_refresh_token);
        if (`${found.steamId}` !== `${steamId}`) throw new Error(`The renewed token belongs to ${found.steamId}.`);
        const saved = saveAuthToken(client, guildId, steamId, found.token);
        if (!saved.ok) throw new Error(saved.error);

        const fresh = readCredentials(guildId);
        const account = getAccount(fresh, steamId);
        if (account && (account.steam_refresh_token_error || account.steam_refresh_token_retry_at)) {
            delete account.steam_refresh_token_error;
            delete account.steam_refresh_token_retry_at;
            InstanceUtils.writeCredentialsFile(guildId, fresh);
        }
        client.log(client.intlGet(null, 'infoCap'), `Rust+ token of ${steamId} renewed automatically.`);
        /* A new sign-in can leave the old push sign-up behind: register the bot's device again. */
        if (!deps.renew && !viaWebApp) await require('./rustAccount.js').refreshPushRegistration(client, guildId, steamId);
        return 'renewed';
    }
    catch (e) {
        const reason = redact(e && e.message ? e.message : `${e}`, credential.steam_refresh_token);
        const fresh = readCredentials(guildId);
        const account = getAccount(fresh, steamId);
        if (!account) return 'failed';

        const permanent = isPermanent(reason);
        const firstTime = account.steam_refresh_token_error !== reason;
        account.steam_refresh_token_error = reason;
        account.steam_refresh_token_retry_at = now + RETRY_AFTER_MS;
        if (permanent && viaWebApp) delete account.webapp_renew;
        else if (permanent) delete account.steam_refresh_token;
        InstanceUtils.writeCredentialsFile(guildId, fresh);

        if (permanent || firstTime) {
            await tellOwner(client, guildId, account, client.intlGet(guildId,
                permanent ? 'tokenRenewalStopped' : 'tokenRenewalFailed', { steamId: steamId, reason: reason }));
        }
        return 'failed';
    }
}

/* One pass over every guild and account that opted in. Never throws. */
async function renewDueTokens(client, deps = {}) {
    for (const guildId of Object.keys(client.instances || {})) {
        const credentials = readCredentials(guildId);
        if (!credentials) continue;
        for (const steamId of Object.keys(credentials)) {
            if (steamId === 'hoster' || !hasRenewal(credentials[steamId])) continue;
            try {
                await renewAccount(client, guildId, steamId, deps);
            }
            catch (e) {
                client.log(client.intlGet(null, 'errorCap'),
                    `Token renewal of ${steamId} failed: ${redact(e && e.message, credentials[steamId].steam_refresh_token)}`, 'error');
            }
        }
    }
}

module.exports = {
    RENEW_BEFORE_MS,
    RETRY_AFTER_MS,
    parseSteamRefreshToken,
    redact,
    enable,
    enableWebApp,
    enableFromLogin,
    hasRenewal,
    disable,
    status,
    renewAccount,
    renewDueTokens
};
