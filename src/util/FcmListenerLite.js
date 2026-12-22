/*
    Copyright (C) 2022 Alexander Emanuelsson (alexemanuelol)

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

const PushReceiverClient = require('@liamcottle/push-receiver/src/client');

const Constants = require('../util/constants.js');
const DiscordEmbeds = require('../discordTools/discordEmbeds.js');
const DiscordTools = require('../discordTools/discordTools.js');
const InstanceUtils = require('../util/instanceUtils.js');
const RustRelay = require('../util/rustRelay.js');
const Scrape = require('../util/scrape.js');
const SmartDevices = require('../util/smartDevices.js');

module.exports = async (client, guild, steamId) => {
    const credentials = InstanceUtils.readCredentialsFile(guild.id);
    const hoster = credentials.hoster;

    /* SteamIDs key plain objects: never let one reach the prototype */
    if (steamId === '__proto__' || steamId === 'constructor' || steamId === 'prototype') return;

    if (!Object.keys(credentials).includes(steamId)) {
        client.log(client.intlGet(null, 'warningCap'), client.intlGet(null, 'credentialsNotRegistered', {
            steamId: steamId
        }));
        return;
    }

    if (steamId === hoster) {
        client.log(client.intlGet(null, 'warningCap'),
            client.intlGet(null, 'credentialsCannotStartLiteAlreadyHoster', {
                steamId: steamId
            }));
        return;
    }

    if (client.fcmListenersLite[guild.id][steamId]) {
        client.fcmListenersLite[guild.id][steamId].destroy();
        delete client.fcmListenersLite[guild.id][steamId];
    }

    client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'fcmListenerStartLite', {
        guildId: guild.id,
        steamId: steamId
    }));

    const discordUserId = credentials[steamId].discord_user_id;

    const onData = async (data) => {
        const appData = data.appData;

        if (!appData) {
            client.log('FCM LITE', `GuildID: ${guild.id}, SteamID: ${hoster}, appData could not be found.`)
            return;
        }

        const title = appData.find(item => item.key === 'title')?.value;
        const message = appData.find(item => item.key === 'message')?.value;
        const channelId = appData.find(item => item.key === 'channelId')?.value;

        if (!channelId) {
            client.log('FCM LITE', `GuildID: ${guild.id}, SteamID: ${hoster}, channelId could not be found.`)
            return;
        }

        const bodyCheck = appData.find(item => item.key === 'body');

        if (!bodyCheck) {
            client.log('FCM LITE', `GuildID: ${guild.id}, SteamID: ${hoster}, body could not be found.`)
            return;
        }

        const body = JSON.parse(bodyCheck.value);

        if (!body.type && channelId !== 'alarm') {
            client.log('FCM LITE', `GuildID: ${guild.id}, SteamID: ${hoster}, body type could not be found.`)
            return;
        }

        switch (channelId) {
            case 'pairing': {
                switch (body.type) {
                    case 'server': {
                        client.log('FCM LITE', `GuildID: ${guild.id}, SteamID: ${steamId}, pairing: server`);
                        await pairingServer(client, guild, steamId, title, message, body);
                    } break;

                    case 'entity': {
                        switch (body.entityName) {
                            case 'Smart Switch': {
                                client.log('FCM LITE',
                                    `GuildID: ${guild.id}, SteamID: ${steamId}, pairing: entity: Switch`);
                                await pairingEntitySwitch(client, guild, title, message, body);
                            } break;

                            case 'Smart Alarm': {
                                client.log('FCM LITE',
                                    `GuildID: ${guild.id}, SteamID: ${steamId}, pairing: entity: Smart Alarm`);
                                await pairingEntitySmartAlarm(client, guild, title, message, body);
                            } break;

                            case 'Storage Monitor': {
                                client.log('FCM LITE',
                                    `GuildID: ${guild.id}, SteamID: ${steamId}, pairing: entity: Storage Monitor`);
                                await pairingEntityStorageMonitor(client, guild, title, message, body);
                            } break;

                            default: {
                                client.log('FCM LITE',
                                    `GuildID: ${guild.id}, SteamID: ${steamId}, ` +
                                    `pairing: entity: other (payload keys: ${Object.keys(data || {}).join(', ')})`);
                            } break;
                        }
                    } break;

                    default: {
                    } break;
                }
            } break;

            case 'player': {
                switch (body.type) {
                    case 'death': {
                        client.log('FCM LITE', `GuildID: ${guild.id}, SteamID: ${steamId}, player: death`);
                        await playerDeath(client, guild, title, message, body, discordUserId);
                    } break;

                    default: {
                    } break;
                }
            } break;

            default: {
            } break;
        }
    };

    /* rustplus_browser: no push client of the bot's own. The same notifications come from the
       official Rust+ notification history, read through the web app (webAppNotifications.js). */
    if (require('./browserRelay.js').isEnabled()) {
        require('./webAppNotifications.js').watch(client, guild.id, steamId, onData);
        return;
    }

    /* An account added while rustplus_browser was on has no push device of the bot's own. */
    if (!credentials[steamId].gcm) {
        client.log(client.intlGet(null, 'warningCap'), `Rust+ account ${steamId} has no notification device ` +
            '(added through the official Rust+ web app). Log in again with the option rustplus_browser off ' +
            'to get pairing and alarm notifications.', 'warn');
        return;
    }
    const androidId = credentials[steamId].gcm.android_id;
    const securityToken = credentials[steamId].gcm.security_token;
    client.fcmListenersLite[guild.id][steamId] = new PushReceiverClient(androidId, securityToken, [])
    client.fcmListenersLite[guild.id][steamId].on('ON_DATA_RECEIVED', onData);

    client.fcmListenersLite[guild.id][steamId].connect();
};

function isValidUrl(url) {
    return typeof url === 'string' && url.startsWith('http');
}

async function pairingServer(client, guild, steamId, title, message, body) {
    const instance = client.getInstance(guild.id);
    const pairing = RustRelay.resolveAndStamp(instance, body);
    if (!pairing) {
        client.log(client.intlGet(null, 'warningCap'),
            'Server pairing notification without ip/port or relay server id ignored.', 'warn');
        return;
    }
    const serverId = pairing.serverId;

    if (!instance.serverListLite.hasOwnProperty(serverId)) instance.serverListLite[serverId] = new Object();

    instance.serverListLite[serverId][steamId] = {
        serverIp: pairing.serverIp,
        appPort: pairing.appPort,
        relayServerId: pairing.relayServerId,
        steamId: body.playerId,
        playerToken: body.playerToken,
    };
    client.setInstance(guild.id, instance);

    const rustplus = client.rustplusInstances[guild.id];
    if (rustplus && (rustplus.serverId === serverId) && rustplus.team.leaderSteamId === steamId) {
        rustplus.updateLeaderRustPlusLiteInstance();
    }
}

/* Same as in FcmListener, with the location taken from the player who paired the device. */
async function pairingEntity(client, guild, body, add) {
    const instance = client.getInstance(guild.id);
    const pairing = RustRelay.resolvePairing(instance, body);
    if (!pairing) return;
    await add(client, guild.id, pairing.serverId, body.entityId, body.name, body.playerId);
}

async function pairingEntitySwitch(client, guild, title, message, body) {
    await pairingEntity(client, guild, body, SmartDevices.addSwitch);
}

async function pairingEntitySmartAlarm(client, guild, title, message, body) {
    await pairingEntity(client, guild, body, SmartDevices.addAlarm);
}

async function pairingEntityStorageMonitor(client, guild, title, message, body) {
    await pairingEntity(client, guild, body, SmartDevices.addStorageMonitor);
}

async function playerDeath(client, guild, title, message, body, discordUserId) {
    const user = await DiscordTools.getUserById(guild.id, discordUserId);
    if (!user) return;

    let png = null;
    if (body.targetId !== '') png = await Scrape.scrapeSteamProfilePicture(client, body.targetId);
    if (png === null) png = isValidUrl(body.img) ? body.img : Constants.DEFAULT_SERVER_IMG;

    const content = {
        embeds: [DiscordEmbeds.getPlayerDeathEmbed({ title: title }, body, png)]
    }

    await client.messageSend(user, content);
}
