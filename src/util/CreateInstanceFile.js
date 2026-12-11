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

const Fs = require('fs');
const Path = require('path');

const InstanceUtils = require('../util/instanceUtils.js');

module.exports = (client, guild) => {
    let instance = null;
    if (!Fs.existsSync(Path.join(__dirname, '..', '..', 'instances', `${guild.id}.json`))) {
        instance = {
            firstTime: true,
            role: null,
            generalSettings: client.readGeneralSettingsTemplate(),
            channelId: {
                category: null,
                categoryFeeds: null,
                categoryAdmin: null,
                information: null,
                servers: null,
                settings: null,
                commands: null,
                teamchat: null,
                switches: null,
                switchGroups: null,
                alarms: null,
                storageMonitors: null,
                activity: null,
                cameraAlerts: null,
                trackers: null,
                debugMapMarkers: null,
                debugFcm: null,
                debugWebsocket: null
            },
            informationMessageId: {
                map: null,
                hq: null,
                server: null,
                team: null,
                battlemetricsPlayers: null
            },
            activeServer: null,
            serverList: {},
            serverListLite: {},
            trackers: {},
            teamChatColors: {},
            blacklist: {
                discordIds: [],
                steamIds: []
            },
            aliases: [],
            notifySubscriptions: [],
            notifyLinks: {}
        };
    }
    else {
        instance = InstanceUtils.readInstanceFile(guild.id);

        if (!instance.hasOwnProperty('firstTime')) {
            instance.firstTime = true;
        }

        if (!instance.hasOwnProperty('role')) {
            instance.role = null;
        }

        if (!instance.hasOwnProperty('generalSettings')) {
            instance.generalSettings = client.readGeneralSettingsTemplate();
        }
        else {
            const generalSettings = client.readGeneralSettingsTemplate();

            for (const [key, value] of Object.entries(generalSettings)) {
                if (!instance.generalSettings.hasOwnProperty(key)) {
                    instance.generalSettings[key] = value;
                }
            }
        }

        /* Facepunch stopped sending event and vending machine markers to Rust+ (Power Trip, 6 August
           2026). Their notification settings and market subscriptions are gone: drop them, and have
           the settings channel rebuilt once without their buttons. */
        if (instance.hasOwnProperty('notificationSettings') ||
            instance.generalSettings.hasOwnProperty('itemAvailableInVendingMachineNotifyInGame')) {
            delete instance.notificationSettings;
            delete instance.generalSettings.itemAvailableInVendingMachineNotifyInGame;
            instance.rebuildSettingsMenu = true;
        }
        delete instance.marketSubscriptionList;

        /* 3.9.0: #settings became three panels; rebuild it once. */
        if (!Array.isArray(instance.settingsPanelMessageIds)) {
            instance.settingsPanelMessageIds = [];
            if (!instance.firstTime) instance.rebuildSettingsMenu = true;
        }

        if (!instance.hasOwnProperty('channelId')) {
            instance.channelId = {
                category: null,
                categoryFeeds: null,
                categoryAdmin: null,
                information: null,
                servers: null,
                settings: null,
                commands: null,
                teamchat: null,
                switches: null,
                switchGroups: null,
                alarms: null,
                storageMonitors: null,
                activity: null,
                cameraAlerts: null,
                trackers: null,
                debugMapMarkers: null,
                debugFcm: null,
                debugWebsocket: null
            }
        }
        else {
            if (!instance.channelId.hasOwnProperty('category')) instance.channelId.category = null;
            if (!instance.channelId.hasOwnProperty('categoryFeeds')) instance.channelId.categoryFeeds = null;
            if (!instance.channelId.hasOwnProperty('categoryAdmin')) instance.channelId.categoryAdmin = null;
            if (!instance.channelId.hasOwnProperty('information')) instance.channelId.information = null;
            if (!instance.channelId.hasOwnProperty('servers')) instance.channelId.servers = null;
            if (!instance.channelId.hasOwnProperty('settings')) instance.channelId.settings = null;
            if (!instance.channelId.hasOwnProperty('commands')) instance.channelId.commands = null;
            if (!instance.channelId.hasOwnProperty('teamchat')) instance.channelId.teamchat = null;
            if (!instance.channelId.hasOwnProperty('switches')) instance.channelId.switches = null;
            if (!instance.channelId.hasOwnProperty('switchGroups')) instance.channelId.switchGroups = null;
            if (!instance.channelId.hasOwnProperty('alarms')) instance.channelId.alarms = null;
            if (!instance.channelId.hasOwnProperty('storageMonitors')) instance.channelId.storageMonitors = null;
            if (!instance.channelId.hasOwnProperty('activity')) instance.channelId.activity = null;
            if (!instance.channelId.hasOwnProperty('trackers')) instance.channelId.trackers = null;
            if (!instance.channelId.hasOwnProperty('cameraAlerts')) instance.channelId.cameraAlerts = null;
            if (!instance.channelId.hasOwnProperty('debugMapMarkers')) instance.channelId.debugMapMarkers = null;
            if (!instance.channelId.hasOwnProperty('debugFcm')) instance.channelId.debugFcm = null;
            if (!instance.channelId.hasOwnProperty('debugWebsocket')) instance.channelId.debugWebsocket = null;
        }

        if (!instance.hasOwnProperty('informationMessageId')) {
            instance.informationMessageId = {
                map: null,
                hq: null,
                server: null,
                team: null,
                battlemetricsPlayers: null
            }
        }
        else {
            if (!instance.informationMessageId.hasOwnProperty('map')) instance.informationMessageId.map = null;
            if (!instance.informationMessageId.hasOwnProperty('server')) instance.informationMessageId.server = null;
            if (!instance.informationMessageId.hasOwnProperty('team')) instance.informationMessageId.team = null;
            if (!instance.informationMessageId.hasOwnProperty('hq')) instance.informationMessageId.hq = null;
            if (!instance.informationMessageId.hasOwnProperty('battlemetricsPlayers'))
                instance.informationMessageId.battlemetricsPlayers = null;
        }

        if (!instance.hasOwnProperty('activeServer')) instance.activeServer = null;
        if (!instance.hasOwnProperty('serverList')) instance.serverList = {};
        if (!instance.hasOwnProperty('serverListLite')) instance.serverListLite = {};
        if (!instance.hasOwnProperty('trackers')) instance.trackers = {};
        if (!instance.hasOwnProperty('teamChatColors')) instance.teamChatColors = {};
        if (!instance.hasOwnProperty('blacklist')) instance.blacklist = {
            discordIds: [],
            steamIds: []
        }
        if (!instance.blacklist.hasOwnProperty('discordIds')) instance.blacklist['discordIds'] = [];
        if (!instance.blacklist.hasOwnProperty('steamIds')) instance.blacklist['steamIds'] = [];
        if (!instance.hasOwnProperty('aliases')) instance.aliases = [];
        if (!Array.isArray(instance.notifySubscriptions)) instance.notifySubscriptions = [];
        if (!instance.notifyLinks || typeof instance.notifyLinks !== 'object') instance.notifyLinks = {};

        for (const serverId of Object.keys(instance.serverList)) {
            if (!Object.keys(instance.serverListLite).includes(serverId)) {
                instance.serverListLite[serverId] = new Object();
            }

            instance.serverListLite[serverId][instance.serverList[serverId].steamId] = {
                serverIp: instance.serverList[serverId].serverIp,
                appPort: instance.serverList[serverId].appPort,
                steamId: instance.serverList[serverId].steamId,
                playerToken: instance.serverList[serverId].playerToken
            };
        }
    }

    /* Check every serverList for missing keys */
    for (const [serverId, content] of Object.entries(instance.serverList)) {
        if (!content.hasOwnProperty('customCameraGroups')) content.customCameraGroups = {};
        /* Raid incidents (see util/raidIncident.js) */
        if (!content.hasOwnProperty('incident')) content.incident = null;
        if (!Array.isArray(content.incidentHistory)) content.incidentHistory = [];
        for (const alarm of Object.values(content.alarms || {})) {
            if (!alarm.hasOwnProperty('mode')) alarm.mode = 'alarm';
        }
        /* Timers of the removed Cargo Ship and Oil Rig crate notifications */
        delete content.cargoShipEgressTimeMs;
        delete content.oilRigLockedCrateUnlockTimeMs;
    }

    client.setInstance(guild.id, instance);
};
