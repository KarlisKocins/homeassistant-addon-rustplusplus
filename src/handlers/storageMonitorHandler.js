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

const Constants = require('../util/constants.js');
const DiscordMessages = require('../discordTools/discordMessages.js');
const StepTimeout = require('../util/stepTimeout.js');
const Upkeep = require('../util/upkeep.js');

/* Longest the poll waits for one storage monitor's Discord work before it moves on. */
const SIDE_WORK_MS = 30 * 1000;

module.exports = {
    /*
        Records an upkeep snapshot for a Tool Cupboard and posts a "low upkeep" alert when the
        runway first drops to 24 or 6 hours. Never throws.
    */
    updateUpkeep: async function (rustplus, client, entityId, now = Math.floor(Date.now() / 1000)) {
        try {
            const guildId = rustplus.guildId;
            const serverId = rustplus.serverId;
            const state = rustplus.storageMonitors[entityId];
            const instance = client.getInstance(guildId);
            const entity = instance.serverList[serverId].storageMonitors[entityId];
            if (!state || !entity || state.capacity === 0) return;

            entity.upkeepHistory = Upkeep.addSnapshot(entity.upkeepHistory, now, state.expiry, state.items);

            /* Personal alerts: "DM me when a Tool Cupboard drops below N hours". */
            const hoursLeft = Upkeep.runwaySeconds(state.expiry, now) / 3600;
            const previousHoursLeft = Number.isFinite(entity.lastRunwayHours) ? entity.lastRunwayHours : Infinity;
            entity.lastRunwayHours = hoursLeft;
            if (hoursLeft < previousHoursLeft) {
                const PersonalAlertSender = require('../discordTools/personalAlertSender.js');
                await PersonalAlertSender.dispatch(client, guildId, {
                    type: 'upkeep', serverId: serverId, entityId: `${entityId}`,
                    hoursLeft: hoursLeft, previousHoursLeft: previousHoursLeft
                }, `🪵 ${client.intlGet(guildId, 'notifyUpkeepText', {
                    name: entity.name,
                    time: state.expiry ? `<t:${state.expiry}:R>` : client.intlGet(guildId, 'decayingCap')
                })}`).catch(() => { });
            }
            const result = Upkeep.alertLevel(Upkeep.runwaySeconds(state.expiry, now), state.expiry,
                entity.upkeepAlert === undefined ? null : entity.upkeepAlert);
            entity.upkeepAlert = result.level;
            client.setInstance(guildId, instance);

            if (result.alert === null) return;
            await DiscordMessages.sendUpkeepAlertMessage(guildId, serverId, entityId, result.alert);
            if (entity.inGame) {
                rustplus.sendInGameMessage(client.intlGet(guildId, 'upkeepLow', {
                    device: entity.name,
                    hours: result.alert
                }));
            }
        }
        catch (e) {
            client.log(client.intlGet(null, 'warningCap'), `Upkeep: ${e.message}`, 'warn');
        }
    },

    SIDE_WORK_MS,

    /*
        Discord messages and pictures for one storage monitor, waited for at most SIDE_WORK_MS so a
        Discord request that never answers can't freeze the update loop. Until that work finishes,
        later rounds skip it for this monitor.
    */
    sideWork: async function (rustplus, client, entityId, what, task) {
        const key = `${rustplus.guildId}:${rustplus.serverId}:${entityId}:${what}`;
        rustplus.pollStep = `storageMonitors: ${what}`;
        let result;
        try {
            result = await StepTimeout.run(key, module.exports.SIDE_WORK_MS, task);
        }
        catch (e) {
            client.log(client.intlGet(null, 'warningCap'),
                `Storage monitor ${entityId}: ${what} failed: ${e.message}`, 'warn');
            return;
        }
        if (result.done) return;
        const ranFor = Math.round((Date.now() - result.since) / 1000);
        rustplus.log('POLL', result.skipped ?
            `Storage monitor ${entityId}: skipped ${what}, earlier work still running for ${ranFor} s ` +
            `in "${result.step}".` :
            `Storage monitor ${entityId}: ${what} still running after ${ranFor} s in "${result.step}"; ` +
            `moving on.`, 'warn');
        if (!result.skipped && String(result.step).startsWith('Discord')) {
            const trace = require('../util/restTrace.js').recent(15);
            rustplus.log('POLL', `Discord REST trace (last ${trace.length} lines): ` +
                (trace.length ? trace.join(' || ') : 'none'), 'warn');
        }
    },

    handler: async function (rustplus, client) {
        let instance = client.getInstance(rustplus.guildId);
        const guildId = rustplus.guildId;
        const serverId = rustplus.serverId;

        if (!instance.serverList.hasOwnProperty(serverId)) return;

        if (rustplus.storageMonitorIntervalCounter === 29) {
            rustplus.storageMonitorIntervalCounter = 0;
        }
        else {
            rustplus.storageMonitorIntervalCounter += 1;
        }

        if (rustplus.storageMonitorIntervalCounter === 0) {
            let instance = client.getInstance(guildId);
            for (const entityId in instance.serverList[serverId].storageMonitors) {
                instance = client.getInstance(guildId);

                rustplus.pollStep = 'storageMonitors: entity info';
                const info = await rustplus.getEntityInfoAsync(entityId);
                if (!(await rustplus.isResponseValid(info))) {
                    if (instance.serverList[serverId].storageMonitors[entityId].reachable) {
                        await module.exports.sideWork(rustplus, client, entityId, 'not found message', async () => {
                            await DiscordMessages.sendStorageMonitorNotFoundMessage(guildId, serverId, entityId);
                            await require('./alarmTriggerHandler.js').onStorageLost(rustplus, client, entityId);
                        });
                    }
                    instance.serverList[serverId].storageMonitors[entityId].reachable = false;
                }
                else {
                    instance.serverList[serverId].storageMonitors[entityId].reachable = true;
                }
                client.setInstance(guildId, instance);

                if (instance.serverList[serverId].storageMonitors[entityId].reachable) {
                    if (rustplus.storageMonitors.hasOwnProperty(entityId) &&
                        (rustplus.storageMonitors[entityId].capacity !== 0 &&
                            info.entityInfo.payload.capacity === 0)) {
                        await module.exports.sideWork(rustplus, client, entityId, 'disconnect message',
                            () => DiscordMessages.sendStorageMonitorDisconnectNotificationMessage(
                                guildId, serverId, entityId));
                    }

                    rustplus.storageMonitors[entityId] = {
                        items: info.entityInfo.payload.items,
                        expiry: info.entityInfo.payload.protectionExpiry,
                        capacity: info.entityInfo.payload.capacity,
                        hasProtection: info.entityInfo.payload.hasProtection
                    }

                    if (info.entityInfo.payload.capacity !== 0) {
                        if (info.entityInfo.payload.capacity === Constants.STORAGE_MONITOR_TOOL_CUPBOARD_CAPACITY) {
                            instance.serverList[serverId].storageMonitors[entityId].type = 'toolCupboard';
                            if (info.entityInfo.payload.protectionExpiry === 0 &&
                                instance.serverList[serverId].storageMonitors[entityId].decaying === false) {
                                instance.serverList[serverId].storageMonitors[entityId].decaying = true;

                                await module.exports.sideWork(rustplus, client, entityId, 'decaying message',
                                    () => DiscordMessages.sendDecayingNotificationMessage(
                                        guildId, serverId, entityId));

                                if (instance.serverList[serverId].storageMonitors[entityId].inGame) {
                                    rustplus.sendInGameMessage(client.intlGet(rustplus.guildId, 'isDecaying', {
                                        device: instance.serverList[serverId].storageMonitors[entityId].name
                                    }));
                                }
                            }
                            else if (info.entityInfo.payload.protectionExpiry !== 0) {
                                instance.serverList[serverId].storageMonitors[entityId].decaying = false;
                            }
                            client.setInstance(guildId, instance);
                            await module.exports.sideWork(rustplus, client, entityId, 'upkeep alerts',
                                () => module.exports.updateUpkeep(rustplus, client, entityId));
                            instance = client.getInstance(guildId);
                        }
                        else if (info.entityInfo.payload.capacity ===
                            Constants.STORAGE_MONITOR_VENDING_MACHINE_CAPACITY) {
                            instance.serverList[serverId].storageMonitors[entityId].type = 'vendingMachine';
                        }
                        else if (info.entityInfo.payload.capacity ===
                            Constants.STORAGE_MONITOR_LARGE_WOOD_BOX_CAPACITY) {
                            instance.serverList[serverId].storageMonitors[entityId].type = 'largeWoodBox';
                        }
                        client.setInstance(guildId, instance);
                    }
                }

                await module.exports.sideWork(rustplus, client, entityId, 'storage message',
                    (trace) => DiscordMessages.sendStorageMonitorMessage(guildId, serverId, entityId, null, trace));
            }
        }
    },
}