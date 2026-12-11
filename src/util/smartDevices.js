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

/*
    Smart Switches, Smart Alarms and Storage Monitors: adding, editing and removing them.

    In-game pairing (FcmListener) and the WebUI both go through here, so a device added either
    way gets the same stored entry, Discord message and Home Assistant entity.

    Rust+ has no "pair by id" request: the pairing notification is what hands the bot an entity id.
    Adding by id from the WebUI therefore asks the connected server about the entity first, and only
    stores it when the server answers with the expected device type.
*/

const Constants = require('./constants.js');
const Keywords = require('./keywords.js');
const StorageView = require('./storageView.js');
const UpkeepView = require('./upkeepView.js');
const { switchOffsets } = require('./dayNight.js');
/* map.js and the Discord helpers load index.js, so they are required where they are used. */

/* Storage key in serverList[serverId] -> Rust+ AppEntityType (rustplus.proto). */
const KINDS = {
    switches: { type: 1, typeName: 'Switch', label: 'Smart Switch', haType: 'switch' },
    alarms: { type: 2, typeName: 'Alarm', label: 'Smart Alarm', haType: 'binary_sensor' },
    storageMonitors: { type: 3, typeName: 'StorageMonitor', label: 'Storage Monitor', haType: 'sensor' }
};

class DeviceError extends Error {
    constructor(status, code, message) {
        super(message);
        this.status = status;
        this.code = code;
    }
}

function isKind(kind) {
    return kindKey(kind) !== null;
}

/* The storage key as a literal, so a key from a request never indexes an object directly. */
function kindKey(kind) {
    switch (kind) {
        case 'switches': return 'switches';
        case 'alarms': return 'alarms';
        case 'storageMonitors': return 'storageMonitors';
        default: return null;
    }
}

/* Entity id from a request: canonical digits only, never a prototype key. */
function safeEntityId(value) {
    const entityId = parseEntityId(value);
    if (entityId === null || entityId === '__proto__' || entityId === 'constructor' || entityId === 'prototype') {
        return null;
    }
    return entityId;
}

/* Entity ids are unsigned 32-bit integers. Returns the canonical string or null. */
function parseEntityId(value) {
    const text = typeof value === 'number' ? String(value) : (typeof value === 'string' ? value.trim() : '');
    if (!/^\d{1,10}$/.test(text)) return null;
    const number = Number(text);
    if (number < 1 || number > 0xFFFFFFFF) return null;
    return String(number);
}

/* The decoded type is a number, or the enum name when decoded with enums as strings. */
function entityTypeMatches(entityInfo, kind) {
    if (!entityInfo || !isKind(kind)) return false;
    const type = entityInfo.type;
    return type === KINDS[kind].type || type === KINDS[kind].typeName;
}

function kindOfType(type) {
    for (const [kind, meta] of Object.entries(KINDS)) {
        if (type === meta.type || type === meta.typeName) return kind;
    }
    return null;
}

async function addSwitch(client, guildId, serverId, entityId, serverName, locationSteamId = null) {
    const Client = require('../../index.js');
    const DiscordMessages = require('../discordTools/discordMessages.js');
    const instance = client.getInstance(guildId);
    if (!instance.serverList.hasOwnProperty(serverId)) return false;
    const switches = instance.serverList[serverId].switches;

    const entityExist = instance.serverList[serverId].switches.hasOwnProperty(entityId);
    instance.serverList[serverId].switches[entityId] = {
        active: entityExist ? switches[entityId].active : false,
        reachable: entityExist ? switches[entityId].reachable : true,
        name: entityExist ? switches[entityId].name : client.intlGet(guildId, 'smartSwitch'),
        command: entityExist ? switches[entityId].command : entityId,
        image: entityExist ? switches[entityId].image : 'smart_switch.png',
        autoDayNightOnOff: entityExist ? switches[entityId].autoDayNightOnOff : 0,
        dayNightOnOffset: entityExist ? switchOffsets(switches[entityId]).on : 0,
        dayNightOffOffset: entityExist ? switchOffsets(switches[entityId]).off : 0,
        location: entityExist ? switches[entityId].location : null,
        x: entityExist ? switches[entityId].x : null,
        y: entityExist ? switches[entityId].y : null,
        server: entityExist ? switches[entityId].server : serverName,
        proximity: entityExist ? switches[entityId].proximity : Constants.PROXIMITY_SETTING_DEFAULT_METERS,
        messageId: entityExist ? switches[entityId].messageId : null
    };
    client.setInstance(guildId, instance);

    const rustplus = client.rustplusInstances[guildId];
    if (rustplus && serverId === rustplus.serverId) {
        const info = await rustplus.getEntityInfoAsync(entityId);
        if (!(await rustplus.isResponseValid(info))) {
            instance.serverList[serverId].switches[entityId].reachable = false;
        }

        const teamInfo = await rustplus.getTeamInfoAsync();
        if (await rustplus.isResponseValid(teamInfo)) {
            const player = teamInfo.teamInfo.members.find(e => e.steamId.toString() === (locationSteamId || rustplus.playerId));
            if (player) {
                const location = require('./map.js').getPos(player.x, player.y, rustplus.info.correctedMapSize, rustplus);
                instance.serverList[serverId].switches[entityId].location = location.location;
                instance.serverList[serverId].switches[entityId].x = location.x;
                instance.serverList[serverId].switches[entityId].y = location.y;
            }
        }

        if (instance.serverList[serverId].switches[entityId].reachable) {
            instance.serverList[serverId].switches[entityId].active = info.entityInfo.payload.value;
        }
        client.setInstance(guildId, instance);

        await DiscordMessages.sendSmartSwitchMessage(guildId, serverId, entityId);
    }

    if (Client.ha) {
        const entity = instance.serverList[serverId].switches[entityId];
        Client.ha.publishSwitchDiscovery(serverId, entityId, entity.name, guildId);
        Client.ha.publishState(serverId, entityId, entity.active ? 'ON' : 'OFF');
    }
    return true;
}

async function addAlarm(client, guildId, serverId, entityId, serverName, locationSteamId = null) {
    const Client = require('../../index.js');
    const DiscordMessages = require('../discordTools/discordMessages.js');
    const instance = client.getInstance(guildId);
    if (!instance.serverList.hasOwnProperty(serverId)) return false;
    const alarms = instance.serverList[serverId].alarms;

    const entityExist = instance.serverList[serverId].alarms.hasOwnProperty(entityId);
    instance.serverList[serverId].alarms[entityId] = {
        active: entityExist ? alarms[entityId].active : false,
        reachable: entityExist ? alarms[entityId].reachable : true,
        everyone: entityExist ? alarms[entityId].everyone : false,
        name: entityExist ? alarms[entityId].name : client.intlGet(guildId, 'smartAlarm'),
        message: entityExist ? alarms[entityId].message : client.intlGet(guildId, 'baseIsUnderAttack'),
        lastTrigger: entityExist ? alarms[entityId].lastTrigger : null,
        command: entityExist ? alarms[entityId].command : entityId,
        id: entityExist ? alarms[entityId].id : entityId,
        image: entityExist ? alarms[entityId].image : 'smart_alarm.png',
        location: entityExist ? alarms[entityId].location : null,
        server: entityExist ? alarms[entityId].server : serverName,
        messageId: entityExist ? alarms[entityId].messageId : null,
        mode: entityExist ? alarms[entityId].mode || 'alarm' : 'alarm',
        snoozedUntil: entityExist ? alarms[entityId].snoozedUntil || null : null,
        rig: entityExist ? alarms[entityId].rig || null : null
    };
    client.setInstance(guildId, instance);

    const rustplus = client.rustplusInstances[guildId];
    if (rustplus && serverId === rustplus.serverId) {
        const info = await rustplus.getEntityInfoAsync(entityId);
        if (!(await rustplus.isResponseValid(info))) {
            instance.serverList[serverId].alarms[entityId].reachable = false;
        }

        const teamInfo = await rustplus.getTeamInfoAsync();
        if (await rustplus.isResponseValid(teamInfo)) {
            const player = teamInfo.teamInfo.members.find(e => e.steamId.toString() === (locationSteamId || rustplus.playerId));
            if (player) {
                const location = require('./map.js').getPos(player.x, player.y, rustplus.info.correctedMapSize, rustplus);
                instance.serverList[serverId].alarms[entityId].location = location.location;
            }
        }

        if (instance.serverList[serverId].alarms[entityId].reachable) {
            instance.serverList[serverId].alarms[entityId].active = info.entityInfo.payload.value;
        }
        client.setInstance(guildId, instance);
    }

    await DiscordMessages.sendSmartAlarmMessage(guildId, serverId, entityId);

    if (Client.ha) {
        const entity = instance.serverList[serverId].alarms[entityId];
        Client.ha.publishAlarmDiscovery(serverId, entityId, entity.name, guildId,
            require('./alarmModes.js').haDeviceClass(entity));
        Client.ha.publishState(serverId, entityId, entity.active ? 'ON' : 'OFF');
    }
    return true;
}

async function addStorageMonitor(client, guildId, serverId, entityId, serverName, locationSteamId = null) {
    const Client = require('../../index.js');
    const DiscordMessages = require('../discordTools/discordMessages.js');
    const instance = client.getInstance(guildId);
    if (!instance.serverList.hasOwnProperty(serverId)) return false;
    const storageMonitors = instance.serverList[serverId].storageMonitors;

    const entityExist = instance.serverList[serverId].storageMonitors.hasOwnProperty(entityId);
    instance.serverList[serverId].storageMonitors[entityId] = {
        name: entityExist ? storageMonitors[entityId].name : client.intlGet(guildId, 'storageMonitor'),
        reachable: entityExist ? storageMonitors[entityId].reachable : true,
        id: entityExist ? storageMonitors[entityId].id : entityId,
        type: entityExist ? storageMonitors[entityId].type : null,
        decaying: entityExist ? storageMonitors[entityId].decaying : false,
        upkeep: entityExist ? storageMonitors[entityId].upkeep : null,
        everyone: entityExist ? storageMonitors[entityId].everyone : false,
        inGame: entityExist ? storageMonitors[entityId].inGame : true,
        image: entityExist ? storageMonitors[entityId].image : 'storage_monitor.png',
        location: entityExist ? storageMonitors[entityId].location : null,
        server: entityExist ? storageMonitors[entityId].server : serverName,
        messageId: entityExist ? storageMonitors[entityId].messageId : null
    };
    client.setInstance(guildId, instance);

    const rustplus = client.rustplusInstances[guildId];
    if (rustplus && serverId === rustplus.serverId) {
        const info = await rustplus.getEntityInfoAsync(entityId);
        if (!(await rustplus.isResponseValid(info))) {
            instance.serverList[serverId].storageMonitors[entityId].reachable = false;
        }

        const teamInfo = await rustplus.getTeamInfoAsync();
        if (await rustplus.isResponseValid(teamInfo)) {
            const player = teamInfo.teamInfo.members.find(e => e.steamId.toString() === (locationSteamId || rustplus.playerId));
            if (player) {
                const location = require('./map.js').getPos(player.x, player.y, rustplus.info.correctedMapSize, rustplus);
                instance.serverList[serverId].storageMonitors[entityId].location = location.location;
            }
        }

        if (instance.serverList[serverId].storageMonitors[entityId].reachable) {
            if (info.entityInfo.payload.capacity === Constants.STORAGE_MONITOR_TOOL_CUPBOARD_CAPACITY) {
                instance.serverList[serverId].storageMonitors[entityId].type = 'toolCupboard';
                instance.serverList[serverId].storageMonitors[entityId].image = 'tool_cupboard.png';
                if (info.entityInfo.payload.protectionExpiry === 0) {
                    instance.serverList[serverId].storageMonitors[entityId].decaying = true;
                }
            }
            else if (info.entityInfo.payload.capacity === Constants.STORAGE_MONITOR_VENDING_MACHINE_CAPACITY) {
                instance.serverList[serverId].storageMonitors[entityId].type = 'vendingMachine';
                instance.serverList[serverId].storageMonitors[entityId].image = 'vending_machine.png';
            }
            else if (info.entityInfo.payload.capacity === Constants.STORAGE_MONITOR_LARGE_WOOD_BOX_CAPACITY) {
                instance.serverList[serverId].storageMonitors[entityId].type = 'largeWoodBox';
                instance.serverList[serverId].storageMonitors[entityId].image = 'large_wood_box.png';
            }

            rustplus.storageMonitors[entityId] = {
                items: info.entityInfo.payload.items,
                expiry: info.entityInfo.payload.protectionExpiry,
                capacity: info.entityInfo.payload.capacity,
                hasProtection: info.entityInfo.payload.hasProtection
            }
        }
        client.setInstance(guildId, instance);

        await DiscordMessages.sendStorageMonitorMessage(guildId, serverId, entityId);
    }

    if (Client.ha) {
        const entity = instance.serverList[serverId].storageMonitors[entityId];
        Client.ha.publishStorageMonitorDiscovery(serverId, entityId, entity.name, guildId);

        if (rustplus && rustplus.serverId === serverId && rustplus.storageMonitors?.[entityId]) {
            Client.ha.publishState(serverId, entityId,
                require('./haLive.js').storageState(rustplus.storageMonitors[entityId]));
        }
    }
    return true;
}
/* addSwitch/addAlarm/addStorageMonitor store a device (or refresh a known one) and send its Discord
   message. The location is where the pairing player stands (locationSteamId), else the bot's player. */
const ADDERS = new Map([['switches', addSwitch], ['alarms', addAlarm], ['storageMonitors', addStorageMonitor]]);

/*
    Add a device by entity id on the server the bot is connected to. Throws a DeviceError with an
    HTTP status and a code the WebUI turns into a message.
*/
async function addDeviceById(client, guildId, rawKind, rawEntityId) {
    const kind = kindKey(rawKind);
    if (kind === null) throw new DeviceError(400, 'invalidKind', 'Unknown device type.');
    const entityId = safeEntityId(rawEntityId);
    if (entityId === null) throw new DeviceError(400, 'invalidId', 'The entity id must be a whole number.');

    const rustplus = client.rustplusInstances[guildId];
    if (!rustplus || !rustplus.isOperational) {
        throw new DeviceError(409, 'notConnected', 'The bot is not connected to a Rust server.');
    }
    const serverId = rustplus.serverId;
    const instance = client.getInstance(guildId);
    const server = instance && instance.serverList[serverId];
    if (!server) throw new DeviceError(404, 'noServer', 'The connected server is not in the server list.');
    if (!server[kind]) server[kind] = {};
    if (Object.prototype.hasOwnProperty.call(server[kind], entityId)) {
        throw new DeviceError(409, 'exists', 'This device is already added.');
    }

    const info = await rustplus.getEntityInfoAsync(Number(entityId));
    if (!(await rustplus.isResponseValid(info)) || !info.entityInfo) {
        throw new DeviceError(404, 'notFound',
            'The server did not answer for this entity id. Check the id, or pair the device in-game.');
    }
    if (!entityTypeMatches(info.entityInfo, kind)) {
        const actual = kindOfType(info.entityInfo.type);
        throw new DeviceError(422, 'wrongType', actual ?
            `This entity id belongs to a ${KINDS[actual].label}, not a ${KINDS[kind].label}.` :
            'This entity id is not a Smart Switch, Smart Alarm or Storage Monitor.');
    }

    await ADDERS.get(kind)(client, guildId, serverId, entityId, server.title);
    const after = client.getInstance(guildId).serverList[serverId][kind][entityId];
    client.log(client.intlGet(null, 'infoCap'), `WebUI: added ${KINDS[kind].label} ${entityId} on ${serverId}`);
    return { serverId, entityId, device: after };
}

function cleanText(value, max) {
    if (typeof value !== 'string') return null;
    const text = value.replace(/[\r\n\t]+/g, ' ').trim();
    if (text.length === 0) return null;
    return text.slice(0, max);
}

/* Change a device's name (and for alarms its message, command and @everyone setting). */
async function editDevice(client, guildId, serverId, rawKind, rawEntityId, changes) {
    const kind = kindKey(rawKind);
    if (kind === null) throw new DeviceError(400, 'invalidKind', 'Unknown device type.');
    const entityId = safeEntityId(rawEntityId);
    if (entityId === null) throw new DeviceError(404, 'notFound', 'Device not found.');
    const instance = client.getInstance(guildId);
    const server = instance && instance.serverList[serverId];
    if (!server || !server[kind] || !Object.prototype.hasOwnProperty.call(server[kind], entityId)) {
        throw new DeviceError(404, 'notFound', 'Device not found.');
    }
    const device = server[kind][entityId];
    changes = changes || {};

    const name = cleanText(changes.name, 100);
    if (name) device.name = name;

    if (kind === 'alarms') {
        const message = cleanText(changes.message, 1000);
        if (message) device.message = message;
        if (typeof changes.everyone === 'boolean') device.everyone = changes.everyone;
    }
    if (kind === 'storageMonitors' && typeof changes.everyone === 'boolean') {
        device.everyone = changes.everyone;
    }
    if (kind === 'switches' || kind === 'alarms') {
        const command = cleanText(changes.command, 50);
        if (command && command !== device.command &&
            !Keywords.getListOfUsedKeywords(client, guildId, serverId).includes(command)) {
            device.command = command;
        }
    }
    client.setInstance(guildId, instance);

    const Client = require('../../index.js');
    const DiscordMessages = require('../discordTools/discordMessages.js');
    if (kind === 'switches') {
        if (Client.ha) Client.ha.publishSwitchDiscovery(serverId, entityId, device.name, guildId);
        await DiscordMessages.sendSmartSwitchMessage(guildId, serverId, entityId);
    }
    else if (kind === 'alarms') {
        if (Client.ha) {
            Client.ha.publishAlarmDiscovery(serverId, entityId, device.name, guildId,
                require('./alarmModes.js').haDeviceClass(device));
        }
        await DiscordMessages.sendSmartAlarmMessage(guildId, serverId, entityId);
    }
    else {
        if (Client.ha) Client.ha.publishStorageMonitorDiscovery(serverId, entityId, device.name, guildId);
        await DiscordMessages.sendStorageMonitorMessage(guildId, serverId, entityId);
    }
    return device;
}

/* Remove a device, its Discord message and its Home Assistant entity. */
async function removeDevice(client, guildId, serverId, rawKind, rawEntityId) {
    const kind = kindKey(rawKind);
    if (kind === null) throw new DeviceError(400, 'invalidKind', 'Unknown device type.');
    const entityId = safeEntityId(rawEntityId);
    if (entityId === null) throw new DeviceError(404, 'notFound', 'Device not found.');
    const instance = client.getInstance(guildId);
    const server = instance && instance.serverList[serverId];
    if (!server || !server[kind] || !Object.prototype.hasOwnProperty.call(server[kind], entityId)) {
        throw new DeviceError(404, 'notFound', 'Device not found.');
    }
    const Client = require('../../index.js');
    const DiscordTools = require('../discordTools/discordTools.js');
    const DiscordMessages = require('../discordTools/discordMessages.js');
    const channelId = instance.channelId[kind];
    const messageId = server[kind][entityId].messageId;
    if (messageId && channelId) await DiscordTools.deleteMessageById(guildId, channelId, messageId);

    delete server[kind][entityId];
    if (Client.ha) Client.ha.removeDiscovery(serverId, entityId, KINDS[kind].haType);

    const rustplus = client.rustplusInstances[guildId];
    if (kind === 'switches') {
        if (rustplus && rustplus.currentSwitchTimeouts && rustplus.currentSwitchTimeouts[entityId]) {
            clearTimeout(rustplus.currentSwitchTimeouts[entityId]);
            delete rustplus.currentSwitchTimeouts[entityId];
        }
        const changedGroups = [];
        for (const [groupId, group] of Object.entries(server.switchGroups || {})) {
            if (Array.isArray(group.switches) && group.switches.includes(String(entityId))) {
                group.switches = group.switches.filter(e => e !== String(entityId));
                changedGroups.push(groupId);
            }
        }
        client.setInstance(guildId, instance);
        DiscordMessages.refreshDevicePanels(guildId, serverId, 'switches');
        for (const groupId of changedGroups) {
            await DiscordMessages.sendSmartSwitchGroupMessage(guildId, serverId, groupId);
        }
    }
    else {
        if (kind === 'storageMonitors' && rustplus && rustplus.storageMonitors) {
            delete rustplus.storageMonitors[entityId];
        }
        client.setInstance(guildId, instance);
    }
    return true;
}

/* The devices of one server as plain lists for the WebUI. */
function listDevices(client, guildId, serverId) {
    const instance = client.getInstance(guildId);
    const server = instance && instance.serverList[serverId];
    const rustplus = client.rustplusInstances[guildId];
    const live = rustplus && rustplus.serverId === serverId ? rustplus.storageMonitors || {} : {};
    const pick = (kind, map) => Object.entries((server && server[kind]) || {}).map(([entityId, d]) => map(entityId, d))
        .sort((a, b) => String(a.name).localeCompare(String(b.name)));
    return {
        switches: pick('switches', (entityId, d) => ({
            entityId, name: d.name, command: d.command, location: d.location || null,
            active: Boolean(d.active), reachable: d.reachable !== false, image: d.image
        })),
        alarms: pick('alarms', (entityId, d) => ({
            entityId, name: d.name, message: d.message, command: d.command, everyone: Boolean(d.everyone),
            location: d.location || null, active: Boolean(d.active), reachable: d.reachable !== false,
            lastTrigger: d.lastTrigger || null, image: d.image
        })),
        storageMonitors: pick('storageMonitors', (entityId, d) => ({
            entityId, name: d.name, type: d.type || null, everyone: Boolean(d.everyone),
            location: d.location || null, reachable: d.reachable !== false, image: d.image,
            itemCount: live[entityId] && Array.isArray(live[entityId].items) ? live[entityId].items.length : null,
            capacity: live[entityId] ? live[entityId].capacity || null : null,
            upkeep: d.type === 'toolCupboard' ? UpkeepView.cardData(d, live[entityId] || null) : null,
            storage: d.type !== 'toolCupboard' && live[entityId] ? StorageView.cardData(live[entityId],
                (itemId) => client.items && client.items.items[itemId],
                StorageView.recordChange(StorageView.boxKey(guildId, serverId, entityId), live[entityId].items)) : null
        }))
    };
}

module.exports = {
    KINDS,
    DeviceError,
    isKind,
    kindKey,
    safeEntityId,
    parseEntityId,
    entityTypeMatches,
    kindOfType,
    addSwitch,
    addAlarm,
    addStorageMonitor,
    addDeviceById,
    editDevice,
    removeDevice,
    listDevices
};
