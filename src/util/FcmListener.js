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

const Discord = require('discord.js');
const Path = require('path');
const Config = require('../../config');
const DiscordMessages = require('../discordTools/discordMessages.js');
const PushReceiverClient = require('@liamcottle/push-receiver/src/client');

const Battlemetrics = require('../structures/Battlemetrics');
const Constants = require('../util/constants.js');
const DiscordButtons = require('../discordTools/discordButtons.js');
const DiscordEmbeds = require('../discordTools/discordEmbeds.js');
const DiscordTools = require('../discordTools/discordTools.js');
const InstanceUtils = require('../util/instanceUtils.js');
const RustRelay = require('../util/rustRelay.js');
const Scrape = require('../util/scrape.js');
const SmartDevices = require('../util/smartDevices.js');
const Client = require('../../index.js');

module.exports = async (client, guild) => {
    const credentials = InstanceUtils.readCredentialsFile(guild.id);
    const hoster = credentials.hoster;

    if (Object.keys(credentials).length === 1) {
        client.log(client.intlGet(null, 'warningCap'),
            client.intlGet(null, 'credentialsNotRegisteredForGuild', { id: guild.id }));
        return;
    }

    if (!hoster) {
        client.log(client.intlGet(null, 'warningCap'),
            client.intlGet(guild.id, 'credentialsHosterNotSetForGuild', { id: guild.id }));
        return;
    }

    /* SteamIDs key plain objects: never let a credentials file key reach the prototype */
    if (hoster === '__proto__' || hoster === 'constructor' || hoster === 'prototype') return;

    /* Destroy previous instance of fcm listener */
    if (client.fcmListeners[guild.id]) client.fcmListeners[guild.id].destroy();
    if (client.fcmListenersLite[guild.id][hoster]) {
        client.fcmListenersLite[guild.id][hoster].destroy();
        delete client.fcmListenersLite[guild.id][hoster];
    }

    client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'fcmListenerStartHost', {
        guildId: guild.id,
        steamId: hoster
    }));

    const discordUserId = credentials[hoster].discord_user_id;

    const onData = async (data) => {
        const appData = data.appData;

        if (!appData) {
            client.log('FCM Host', `GuildID: ${guild.id}, SteamID: ${hoster}, appData could not be found.`)
            return;
        }

        const title = appData.find(item => item.key === 'title')?.value;
        const message = appData.find(item => item.key === 'message')?.value;
        const channelId = appData.find(item => item.key === 'channelId')?.value;

        if (!channelId) {
            client.log('FCM Host', `GuildID: ${guild.id}, SteamID: ${hoster}, channelId could not be found.`)
            return;
        }

        const bodyCheck = appData.find(item => item.key === 'body');

        if (!bodyCheck) {
            client.log('FCM Host', `GuildID: ${guild.id}, SteamID: ${hoster}, body could not be found.`)
            return;
        }

        const body = JSON.parse(bodyCheck.value);

        if (!body.type && channelId !== 'alarm') {
            client.log('FCM Host', `GuildID: ${guild.id}, SteamID: ${hoster}, body type could not be found.`)
            return;
        }

        switch (channelId) {
            case 'pairing': {
                switch (body.type) {
                    case 'server': {
                        client.log('FCM Host', `GuildID: ${guild.id}, SteamID: ${hoster}, pairing: server`);
                        await pairingServer(client, guild, title, message, body);
                    } break;

                    case 'entity': {
                        switch (body.entityName) {
                            case 'Smart Switch': {
                                client.log('FCM Host',
                                    `GuildID: ${guild.id}, SteamID: ${hoster}, pairing: entity: Switch`);
                                await pairingEntitySwitch(client, guild, title, message, body);
                            } break;

                            case 'Smart Alarm': {
                                client.log('FCM Host',
                                    `GuildID: ${guild.id}, SteamID: ${hoster}, pairing: entity: Smart Alarm`);
                                await pairingEntitySmartAlarm(client, guild, title, message, body);
                            } break;

                            case 'Storage Monitor': {
                                client.log('FCM Host',
                                    `GuildID: ${guild.id}, SteamID: ${hoster}, pairing: entity: Storage Monitor`);
                                await pairingEntityStorageMonitor(client, guild, title, message, body);
                            } break;

                            default: {
                                client.log('FCM Host',
                                    `GuildID: ${guild.id}, SteamID: ${hoster}, ` +
                                    `pairing: entity: other (payload keys: ${Object.keys(data || {}).join(', ')})`);
                            } break;
                        }
                    } break;

                    default: {
                        client.log('FCM Host',
                            `GuildID: ${guild.id}, SteamID: ${hoster}, pairing: other (payload keys: ${Object.keys(data || {}).join(', ')})`);
                    } break;
                }
            } break;

            case 'alarm': {
                switch (body.type) {
                    case 'alarm': {
                        client.log('FCM Host', `GuildID: ${guild.id}, SteamID: ${hoster}, alarm: alarm`);
                        await alarmAlarm(client, guild, title, message, body);
                    } break;

                    default: {
                        if (title === 'You\'re getting raided!') {
                            /* Custom alarm from plugin: https://umod.org/plugins/raid-alarm */
                            client.log('FCM Host',
                                `GuildID: ${guild.id}, SteamID: ${hoster}, alarm: raid-alarm plugin`);
                            await alarmRaidAlarm(client, guild, title, message, body);
                            break;
                        }
                        client.log('FCM Host',
                            `GuildID: ${guild.id}, SteamID: ${hoster}, alarm: other (payload keys: ${Object.keys(data || {}).join(', ')})`);
                    } break;
                }
            } break;

            case 'player': {
                switch (body.type) {
                    case 'death': {
                        client.log('FCM Host', `GuildID: ${guild.id}, SteamID: ${hoster}, player: death`);
                        await playerDeath(client, guild, title, message, body, discordUserId);
                    } break;

                    default: {
                        client.log('FCM Host',
                            `GuildID: ${guild.id}, SteamID: ${hoster}, player: other (payload keys: ${Object.keys(data || {}).join(', ')})`);
                    } break;
                }
            } break;

            case 'team': {
                switch (body.type) {
                    case 'login': {
                        client.log('FCM Host', `GuildID: ${guild.id}, SteamID: ${hoster}, team: login`);
                        await teamLogin(client, guild, title, message, body);
                    } break;

                    default: {
                        client.log('FCM Host',
                            `GuildID: ${guild.id}, SteamID: ${hoster}, team: other (payload keys: ${Object.keys(data || {}).join(', ')})`);
                    } break;
                }
            } break;

            //case 'news': {
            //    switch (body.type) {
            //        case 'news': {
            //            client.log('FCM Host', `GuildID: ${guild.id}, SteamID: ${hoster}, news: news`);
            //            newsNews(client, guild, full, data, body);
            //        } break;

            //        default: {
            //            client.log('FCM Host',
            //                `GuildID: ${guild.id}, SteamID: ${hoster}, news: other\n${JSON.stringify(full)}`);
            //        } break;
            //    }
            //} break;


            default: {
                client.log('FCM Host', `GuildID: ${guild.id}, SteamID: ${hoster}, other (payload keys: ${Object.keys(data || {}).join(', ')})`);
            } break;
        }
    };

    /* rustplus_browser: no push client of the bot's own. The same notifications come from the
       official Rust+ notification history, read through the web app (webAppNotifications.js). */
    if (require('./browserRelay.js').isEnabled()) {
        require('./webAppNotifications.js').watch(client, guild.id, hoster, onData);
        return;
    }

    /* An account added while rustplus_browser was on has no push device of the bot's own. */
    if (!credentials[hoster].gcm) {
        client.log(client.intlGet(null, 'warningCap'), `Rust+ account ${hoster} has no notification device ` +
            '(added through the official Rust+ web app). Log in again with the option rustplus_browser off ' +
            'to get pairing and alarm notifications.', 'warn');
        return;
    }
    const androidId = credentials[hoster].gcm.android_id;
    const securityToken = credentials[hoster].gcm.security_token;
    client.fcmListeners[guild.id] = new PushReceiverClient(androidId, securityToken, [])

    client.fcmListeners[guild.id].on('ON_READY', () => {
        client.log('FCM Host', `GuildID: ${guild.id}, SteamID: ${hoster}, Connected to FCM!`);
    });

    client.fcmListeners[guild.id].on('ON_ERROR', (error) => {
        client.log('FCM Host', `GuildID: ${guild.id}, SteamID: ${hoster}, Connection error: ${error}`, 'error');
    });

    client.fcmListeners[guild.id].on('ON_DATA_RECEIVED', onData);

    client.fcmListeners[guild.id].connect();
};

function isValidUrl(url) {
    return typeof url === 'string' && url.startsWith('http');
}

async function pairingServer(client, guild, title, message, body) {
    const instance = client.getInstance(guild.id);
    const pairing = RustRelay.resolveAndStamp(instance, body);
    if (!pairing) {
        client.log(client.intlGet(null, 'warningCap'),
            'Server pairing notification without ip/port or relay server id ignored.', 'warn');
        return;
    }
    const serverId = pairing.serverId;
    const server = instance.serverList[serverId];

    let messageObj = undefined;
    if (server) messageObj = await DiscordTools.getMessageById(guild.id, instance.channelId.servers, server.messageId);

    let battlemetricsId = null;
    const bmInstance = new Battlemetrics(null, title);
    await bmInstance.setup();
    if (bmInstance.lastUpdateSuccessful) {
        battlemetricsId = bmInstance.id;
        if (!client.battlemetricsInstances.hasOwnProperty(bmInstance.id)) {
            client.battlemetricsInstances[bmInstance.id] = bmInstance;
        }
    }

    instance.serverList[serverId] = {
        title: title,
        serverIp: pairing.serverIp,
        appPort: pairing.appPort,
        relayServerId: pairing.relayServerId || (server ? server.relayServerId : undefined),
        steamId: body.playerId,
        playerToken: body.playerToken,
        description: `${body.desc || ''}`.replace(/\\n/g, '\n').replace(/\\t/g, '\t'),
        img: isValidUrl(body.img) ? body.img.replace(/ /g, '%20') : Constants.DEFAULT_SERVER_IMG,
        url: isValidUrl(body.url) ? body.url.replace(/ /g, '%20') : Constants.DEFAULT_SERVER_URL,
        notes: server ? server.notes : {},
        switches: server ? server.switches : {},
        alarms: server ? server.alarms : {},
        storageMonitors: server ? server.storageMonitors : {},
        markers: server ? server.markers : {},
        switchGroups: server ? server.switchGroups : {},
        messageId: (messageObj !== undefined) ? messageObj.id : null,
        battlemetricsId: battlemetricsId,
        connect: (!bmInstance.lastUpdateSuccessful) ? null :
            `connect ${bmInstance.server_ip}:${bmInstance.server_port}`,
        timeTillDay: server ? server.timeTillDay : null,
        timeTillNight: server ? server.timeTillNight : null
    };

    if (!instance.serverListLite.hasOwnProperty(serverId)) instance.serverListLite[serverId] = new Object();

    instance.serverListLite[serverId][body.playerId] = {
        serverIp: pairing.serverIp,
        appPort: pairing.appPort,
        relayServerId: pairing.relayServerId,
        steamId: body.playerId,
        playerToken: body.playerToken,
    };
    client.setInstance(guild.id, instance);

    if (Client.ha) {
        Client.ha.publishServerDiscovery(serverId, instance.serverList[serverId].title);

        const rustplus = client.rustplusInstances[guild.id];
        if (rustplus && rustplus.serverId === serverId && rustplus.info) {
            Client.ha.publishServerInfo(serverId, rustplus.info);
        }
    }

    await DiscordMessages.sendServerMessage(guild.id, serverId, null);
}

/* In-game pairing of a Smart Switch, Smart Alarm or Storage Monitor. The WebUI adds devices through
   the same functions (src/util/smartDevices.js). */
async function pairingEntity(client, guild, body, add) {
    const instance = client.getInstance(guild.id);
    const pairing = RustRelay.resolvePairing(instance, body);
    if (!pairing) return;
    await add(client, guild.id, pairing.serverId, body.entityId, body.name);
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

async function alarmAlarm(client, guild, title, message, body) {
    /* Unfortunately the alarm notification from the fcm listener is unreliable. The notification does not include
    which entityId that got triggered which makes it impossible to know which Smart Alarms are still being used
    actively. Also, from testing it seems that notifications don't always reach this fcm listener which makes it even
    more unreliable. The only advantage to using the fcm listener alarm notification is that it includes the title and
    description messagethat is configured on the Smart Alarm in the game. Due to missing out on this data, Smart Alarm
    title and description message needs to be re-configured via the /alarm slash command. Alarms that are used on the
    connected rust server will be handled through the message event from rustplus. Smart Alarms that are still attached
    to the credential owner and which is not part of the currently connected rust server can notify IF the general
    setting fcmAlarmNotificationEnabled is enabled. Those notifications will be handled here. */

    const instance = client.getInstance(guild.id);
    const pairing = RustRelay.resolvePairing(instance, body);
    if (!pairing) return;
    const serverId = pairing.serverId;
    const entityId = body.entityId;
    const server = instance.serverList[serverId];
    const rustplus = client.rustplusInstances[guild.id];

    if (!server || (server && !server.alarms[entityId])) return;

    if ((!rustplus || (rustplus && (rustplus.serverId !== serverId))) &&
        instance.generalSettings.fcmAlarmNotificationEnabled) {
        server.alarms[entityId].lastTrigger = Math.floor(new Date() / 1000);
        client.setInstance(guild.id, instance);
        await DiscordMessages.sendSmartAlarmTriggerMessage(guild.id, serverId, entityId);
        client.log(client.intlGet(null, 'infoCap'), `${title}: ${message}`);
    }
}

async function alarmRaidAlarm(client, guild, title, message, body) {
    const instance = client.getInstance(guild.id);
    const pairing = RustRelay.resolvePairing(instance, body);
    if (!pairing) return;
    const serverId = pairing.serverId;
    const rustplus = client.rustplusInstances[guild.id];

    if (!instance.serverList.hasOwnProperty(serverId)) return;

    const files = [];
    if (body.img === '') {
        files.push(new Discord.AttachmentBuilder(Path.join(__dirname, '..', `resources/images/rocket.png`)));
    }

    const content = {
        embeds: [DiscordEmbeds.getAlarmRaidAlarmEmbed({ title: title, message: message }, body)],
        content: '@everyone',
        files: files
    }

    if (rustplus && (serverId === rustplus.serverId)) {
        await DiscordMessages.sendMessage(guild.id, content, null, instance.channelId.activity);
        rustplus.sendInGameMessage(`${title}: ${message}`);
    }

    client.log(client.intlGet(null, 'infoCap'), `${title} ${message}`);
}

async function playerDeath(client, guild, title, message, body, discordUserId) {
    const user = await DiscordTools.getUserById(guild.id, discordUserId);

    let png = null;
    if (body.targetId !== '') png = await Scrape.scrapeSteamProfilePicture(client, body.targetId);
    if (png === null) png = isValidUrl(body.img) ? body.img : Constants.DEFAULT_SERVER_IMG;

    const content = {
        embeds: [DiscordEmbeds.getPlayerDeathEmbed({ title: title }, body, png)]
    }

    if (user) {
        await client.messageSend(user, content);
    }
}

async function teamLogin(client, guild, title, message, body) {
    const instance = client.getInstance(guild.id);

    const content = {
        embeds: [DiscordEmbeds.getTeamLoginEmbed(
            guild.id, body, await Scrape.scrapeSteamProfilePicture(client, body.targetId))]
    }

    const rustplus = client.rustplusInstances[guild.id];
    const pairing = RustRelay.resolvePairing(instance, body);
    const serverId = pairing ? pairing.serverId : null;

    if (!rustplus || (rustplus && (serverId !== rustplus.serverId))) {
        await DiscordMessages.sendMessage(guild.id, content, null, instance.channelId.activity);
        client.log(client.intlGet(null, 'infoCap'),
            client.intlGet(null, 'playerJustConnectedTo', {
                name: body.targetName,
                server: body.name
            }));
    }
}

//async function newsNews(client, guild, full, data, body) {
//    const instance = client.getInstance(guild.id);
//
//    const content = {
//        embeds: [DiscordEmbeds.getNewsEmbed(guild.id, data)],
//        components: [DiscordButtons.getNewsButton(guild.id, body, isValidUrl(body.url))]
//    }
//
//    await DiscordMessages.sendMessage(guild.id, content, null, instance.channelId.activity);
//}

