/*
    Register a Rust+ account from the WebUI, without the credential application.

    What the credential application does, done by the add-on:
      1. Register a new Android push device with Google (FCM), as the Rust+ app would. This gives
         the GCM android id and security token the bot's FCM listener logs in with.
      2. Turn its FCM token into an Expo push token, which is what Facepunch sends to.
      3. With the account's Rust+ auth token (from the Steam QR login in rustLogin.js), tell
         Facepunch to send that account's pairing and alarm notifications to this device.
      4. Store it in the guild's credentials file in the same shape /credentials add writes.

    An account that is already registered only gets its new token. Secrets are never logged.
*/

const Axios = require('axios');
const Crypto = require('node:crypto');

const AuthTokens = require('./authTokens.js');
const InstanceUtils = require('./instanceUtils.js');
const RustRelay = require('./rustRelay.js');
const FacepunchGuard = require('./facepunchGuard.js');

/* Public identifiers of the Rust+ Android app, as used by rustplus.js and the credential app. */
const RUST_FCM = {
    apiKey: 'AIzaSyB5y2y-Tzqb4-I4Qnlsh_9naYv_TD8pCvY',
    projectId: 'rust-companion-app',
    gcmSenderId: '976529667804',
    gmsAppId: '1:976529667804:android:d6f1ddeb4403b338fea619',
    androidPackageName: 'com.facepunch.rust.companion',
    androidPackageCert: 'E28D05345FB78A7A1A63D70F4A302DBF426CA5AD'
};
const EXPO_PROJECT_ID = '49451aca-a822-41e6-ad59-955718d0ff9c';
const EXPO_TOKEN_URL = 'https://exp.host/--/api/v2/push/getExpoPushToken';
const RUSTPLUS_PUSH_REGISTER_URL = 'https://companion-rust.facepunch.com/api/push/register';
const DEVICE_ID = 'rustplusplus';

function defaultFcmRegister() {
    const AndroidFCM = require('@liamcottle/push-receiver/src/android/fcm');
    return AndroidFCM.register(RUST_FCM.apiKey, RUST_FCM.projectId, RUST_FCM.gcmSenderId, RUST_FCM.gmsAppId,
        RUST_FCM.androidPackageName, RUST_FCM.androidPackageCert);
}

function defaultStartListeners(client, guildId, steamId, isHoster, prevHoster) {
    const DiscordTools = require('../discordTools/discordTools.js');
    const guild = DiscordTools.getGuild(guildId);
    if (!guild) return;
    if (isHoster) {
        require('./FcmListener')(client, guild);
        if (prevHoster) require('./FcmListenerLite')(client, guild, prevHoster);
    }
    else {
        require('./FcmListenerLite')(client, guild, steamId);
        const rustplus = client.rustplusInstances ? client.rustplusInstances[guildId] : null;
        if (rustplus && rustplus.team && rustplus.team.leaderSteamId === steamId) {
            rustplus.updateLeaderRustPlusLiteInstance();
        }
    }
}

/* Register the push device and link it to the account at Facepunch. Returns the GCM credentials. */
async function registerPushDevice(authToken, deps = {}) {
    const http = deps.http || Axios;
    const fcm = await (deps.fcmRegister || defaultFcmRegister)();
    if (!fcm || !fcm.gcm || !fcm.gcm.androidId || !fcm.gcm.securityToken || !fcm.fcm || !fcm.fcm.token) {
        throw new Error('Google did not register a push device.');
    }

    const expo = await http.post(EXPO_TOKEN_URL, {
        type: 'fcm',
        deviceId: Crypto.randomUUID(),
        development: false,
        appId: RUST_FCM.androidPackageName,
        deviceToken: fcm.fcm.token,
        projectId: EXPO_PROJECT_ID
    }, { timeout: 20000 });
    const expoPushToken = expo && expo.data && expo.data.data ? expo.data.data.expoPushToken : null;
    if (!expoPushToken) throw new Error('Expo did not return a push token.');

    await http.post(RUSTPLUS_PUSH_REGISTER_URL, {
        AuthToken: authToken,
        DeviceId: DEVICE_ID,
        PushKind: 3,
        PushToken: expoPushToken
    }, { timeout: 20000 });

    return { androidId: `${fcm.gcm.androidId}`, securityToken: `${fcm.gcm.securityToken}` };
}

/*
    Add the account behind a freshly logged-in token to a guild, or refresh its token if it is
    already there. discordUserId is the guild member the account belongs to (expiry DMs go to them,
    and the bot drops accounts whose member left). Returns { ok, created, steamId, expiresAt } or
    { ok: false, error }.
*/
/* The real guard, unless a test stubs the network without passing one. */
function guardFor(deps) {
    return deps.guard || (deps.http ? null : FacepunchGuard);
}

/* What to tell the owner when Facepunch answered 423 Locked. */
function lockedText(steamId, until) {
    return `Facepunch has locked Rust+ for Steam account ${steamId} (HTTP 423). This happens after several ` +
        'Rust+ logins or token requests in a short time. Logging in again can keep the lock going, so wait ' +
        `until at least ${FacepunchGuard.formatTime(until)} and check first that the Rust+ phone app can turn ` +
        'on notifications again.';
}

/* With rustplus_browser the bot uses only the official web app: it does not sign up a push device
   of its own; its listeners read the Rust+ notification history (webAppNotifications.js). */
function webAppOnly(deps) {
    return deps.webAppOnly !== undefined ? deps.webAppOnly : require('./browserRelay.js').isEnabled();
}

async function addOrRefreshAccount(client, guildId, found, discordUserId, deps = {}) {
    const steamId = found && found.steamId;
    const validated = AuthTokens.validateAuthToken(steamId, found && found.token);
    if (!validated.ok) return validated;

    const credentials = InstanceUtils.readCredentialsFile(guildId);
    if (Object.hasOwn(credentials, steamId)) {
        const saved = AuthTokens.saveAuthToken(client, guildId, steamId, validated.token);
        if (saved.ok) await refreshPushRegistration(client, guildId, steamId, deps);
        return saved.ok ? { ok: true, created: false, steamId, expiresAt: saved.expiresAt } : saved;
    }

    if (!/^\d{1,32}$/.test(`${discordUserId}`)) {
        return { ok: false, error: 'Choose the Discord member this Steam account belongs to.' };
    }

    let gcm = null;
    try {
        if (!webAppOnly(deps)) gcm = await registerPushDevice(validated.token, deps);
    }
    catch (e) {
        const status = e && e.response ? e.response.status : null;
        if (FacepunchGuard.isLockError(e)) {
            const guard = guardFor(deps);
            const until = guard ? guard.markLocked(steamId) : Date.now() + FacepunchGuard.LOCK_MS;
            return { ok: false, locked: true, error: lockedText(steamId, until) };
        }
        return {
            ok: false,
            error: `Could not register for Rust+ notifications${status ? ` (HTTP ${status})` : ''}: ${e.message}`
        };
    }

    /* Read again: the file may have changed during the network calls. */
    const latest = InstanceUtils.readCredentialsFile(guildId);
    if (Object.hasOwn(latest, steamId)) {
        const saved = AuthTokens.saveAuthToken(client, guildId, steamId, validated.token);
        return saved.ok ? { ok: true, created: false, steamId, expiresAt: saved.expiresAt } : saved;
    }

    const parsed = RustRelay.parseAuthToken(validated.token) || {};
    const prevHoster = latest.hoster || null;
    const isHoster = !prevHoster;
    latest[steamId] = {
        gcm: gcm ? { android_id: gcm.androidId, security_token: gcm.securityToken } : null,
        issued_date: `${parsed.issuedAt || Math.floor(Date.now() / 1000)}`,
        expire_date: `${parsed.expiresAt || ''}`,
        discord_user_id: `${discordUserId}`,
        rustplus_auth_token: validated.token
    };
    if (isHoster) latest.hoster = steamId;
    InstanceUtils.writeCredentialsFile(guildId, latest);

    AuthTokens.publishAccountHealth(guildId, steamId);
    /* With rustplus_browser the listeners read the Rust+ notification history instead of push. */
    try {
        (deps.startListeners || defaultStartListeners)(client, guildId, steamId, isHoster, prevHoster);
    }
    catch (e) {
        client.log(client.intlGet(null, 'errorCap'), `Could not start the FCM listener for ${steamId}: ${e.message}`, 'error');
    }
    client.log(client.intlGet(null, 'infoCap'),
        `Rust+ account ${steamId} added from the WebUI${isHoster ? ' as hoster' : ''}.`);

    return { ok: true, created: true, steamId, expiresAt: validated.expiresAt };
}

/*
    Sign the bot's push device up with Facepunch again for an account that already exists, with its
    current token, and restart its listener on the new device. Dec 2026: Facepunch dropped every
    Rust+ sign-in of the account (the game showed "Install and sign in to the Rust+ app" and pairing
    said "Failed to send the push notification"); refreshing only the token left the bot without
    notifications. Never throws; returns true when the device was registered.
*/
async function refreshPushRegistration(client, guildId, steamId, deps = {}) {
    if (webAppOnly(deps)) return false;
    const guard = guardFor(deps);
    try {
        const credentials = InstanceUtils.readCredentialsFile(guildId);
        const account = credentials && Object.hasOwn(credentials, steamId) ? credentials[steamId] : null;
        if (!account || !account.rustplus_auth_token) return false;

        /* At most once a day, and never while Facepunch has the account locked. */
        if (guard) {
            const allowed = guard.mayRegisterPush(steamId);
            if (!allowed.ok) {
                client.log(client.intlGet(null, 'infoCap'), `Rust+ notifications of ${steamId} not registered again: ` +
                    (allowed.reason === 'locked' ? 'Facepunch locked Rust+ for this account' : 'done recently') +
                    `, next try after ${guard.formatTime(allowed.until)}.`);
                return false;
            }
            guard.markPushRequest(steamId);
        }

        const gcm = await registerPushDevice(account.rustplus_auth_token, deps);

        const latest = InstanceUtils.readCredentialsFile(guildId);
        if (!Object.hasOwn(latest, steamId)) return false;
        latest[steamId].gcm = { android_id: gcm.androidId, security_token: gcm.securityToken };
        InstanceUtils.writeCredentialsFile(guildId, latest);

        const isHoster = latest.hoster === steamId;
        (deps.startListeners || defaultStartListeners)(client, guildId, steamId, isHoster, null);
        client.log(client.intlGet(null, 'infoCap'), `Rust+ notifications of ${steamId} registered again.`);
        return true;
    }
    catch (e) {
        const status = e && e.response ? e.response.status : null;
        if (FacepunchGuard.isLockError(e)) {
            const until = guard ? guard.markLocked(steamId) : Date.now() + FacepunchGuard.LOCK_MS;
            client.log(client.intlGet(null, 'warningCap'), lockedText(steamId, until), 'warn');
            return false;
        }
        client.log(client.intlGet(null, 'warningCap'),
            `Could not register Rust+ notifications of ${steamId} again${status ? ` (HTTP ${status})` : ''}: ` +
            `${e && e.message}`, 'warn');
        return false;
    }
}

module.exports = { addOrRefreshAccount, registerPushDevice, refreshPushRegistration, RUST_FCM };
