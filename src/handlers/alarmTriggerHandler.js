/*
    What happens when a Smart Alarm on the connected server changes, by the alarm's mode
    (util/alarmModes.js), plus the per-poll tick for raid incidents and Oil Rig countdowns.

    Called from rustplusEvents/message.js (entityChanged) and the polling loop.
*/

const Constants = require('../util/constants.js');
const AlarmModes = require('../util/alarmModes.js');
const RaidIncident = require('../util/raidIncident.js');
const RigTimer = require('../util/rigTimer.js');
const UpkeepReport = require('../util/upkeepReport.js');
const PersonalAlertSender = require('../discordTools/personalAlertSender.js');
const IncidentMessages = require('../discordTools/raidIncidentMessages.js');

const HA_PULSE_MS = 10000;
const sec = (ms) => Math.floor(ms / 1000);

function deps() {
    return {
        Client: require('../../index.js'),
        DiscordMessages: require('../discordTools/discordMessages.js'),
        DiscordVoice: require('../discordTools/discordVoice.js')
    };
}

function siren(rustplus, client, instance) {
    if (!instance.generalSettings.smartAlarmVoiceSiren) return;
    try {
        deps().DiscordVoice.playAlarmSiren(rustplus.guildId);
    }
    catch (e) {
        rustplus.log(client.intlGet(null, 'errorCap'), `Alarm siren failed: ${e.message}`, 'error');
    }
}

function inGame(rustplus, instance, text) {
    if (instance.generalSettings.smartAlarmNotifyInGame) rustplus.sendInGameMessage(text);
}

async function personal(client, guildId, serverId, entityId, text) {
    try {
        await PersonalAlertSender.dispatch(client, guildId, { type: 'alarm', serverId: serverId, entityId: `${entityId}` }, text);
    }
    catch (e) {
        client.log(client.intlGet(null, 'warningCap'), `Personal alerts: ${e.message}`, 'warn');
    }
}

function alarmText(client, guildId, server, alarm) {
    const where = alarm.location ? ` (${alarm.location})` : '';
    return `🚨 **${alarm.name}**${where}: ${alarm.message} · ${server.title} · <t:${sec(Date.now())}:R>`;
}

/* ---------------------------------------------------------------- incidents */

/* A Home Assistant event on the server's Raid event entity (no-op without MQTT). */
function haRaidEvent(serverId, eventType, attrs) {
    const Client = require('../../index.js');
    if (Client.ha && typeof Client.ha.publishRaidEvent === 'function') Client.ha.publishRaidEvent(serverId, eventType, attrs);
}

async function incidentTrigger(rustplus, client, entityId, now) {
    const guildId = rustplus.guildId;
    const serverId = rustplus.serverId;
    const instance = client.getInstance(guildId);
    const server = instance.serverList[serverId];
    const alarm = server.alarms[entityId];
    const snoozed = AlarmModes.isSnoozed(alarm, now);

    if (!server.incident || server.incident.endedAt) {
        const snapshot = RaidIncident.storageSnapshot(server.storageMonitors, rustplus.storageMonitors);
        const incident = RaidIncident.open(entityId, alarm, now, snapshot);
        server.incident = incident;
        client.setInstance(guildId, instance);
        haRaidEvent(serverId, 'started', {
            alarm: alarm.name, entity_id: `${entityId}`, location: alarm.location || null, snoozed: snoozed
        });
        await IncidentMessages.postCard(client, guildId, serverId, incident, alarm.everyone && !snoozed);
        client.setInstance(guildId, instance);
        if (!snoozed) {
            siren(rustplus, client, instance);
            inGame(rustplus, instance, `${alarm.name}: ${alarm.message}`);
        }
        return;
    }

    const incident = server.incident;
    const count = RaidIncident.recordTrigger(incident, entityId, alarm, now);
    client.setInstance(guildId, instance);
    if (!snoozed && IncidentMessages.repeatLineDue(incident, entityId, now)) {
        await IncidentMessages.postLine(client, incident, `🔁 ${client.intlGet(guildId, 'incidentAgain', {
            alarm: alarm.name, count: count
        })} · <t:${sec(now)}:T>`);
    }
    await IncidentMessages.refreshCard(client, guildId, serverId, incident);
}

async function closeIncident(rustplus, client, now) {
    const guildId = rustplus.guildId;
    const serverId = rustplus.serverId;
    const instance = client.getInstance(guildId);
    const server = instance.serverList[serverId];
    const incident = server.incident;

    for (const entry of RaidIncident.takeLosses(incident, now, true)) {
        await IncidentMessages.postLine(client, incident, IncidentMessages.lossLine(client, guildId, entry));
    }
    incident.endedAt = now;
    const summary = RaidIncident.summarize(incident, now,
        RaidIncident.storageSnapshot(server.storageMonitors, rustplus.storageMonitors));
    let toolCupboards = [];
    try {
        toolCupboards = UpkeepReport.toolCupboards(client, rustplus);
    }
    catch (e) {
        toolCupboards = [];
    }
    haRaidEvent(serverId, 'ended', {
        alarms: summary.alarms.map(a => a.name),
        triggers: summary.triggers,
        duration_minutes: Math.round(summary.durationMs / 60000),
        responders: summary.responders,
        deaths: summary.deaths.length,
        storage_lost: summary.lost.map(l => l.name)
    });
    server.incidentHistory = RaidIncident.addToHistory(server.incidentHistory, RaidIncident.historyEntry(incident, summary));
    server.incident = null;
    client.setInstance(guildId, instance);

    await IncidentMessages.postSummaryAndArchive(client, guildId, incident, summary, toolCupboards);
    await IncidentMessages.refreshCard(client, guildId, serverId, incident);
}

/* ---------------------------------------------------------------- Oil Rig */

async function rigTrigger(rustplus, client, entityId, now) {
    const guildId = rustplus.guildId;
    const serverId = rustplus.serverId;
    const instance = client.getInstance(guildId);
    const alarm = instance.serverList[serverId].alarms[entityId];
    if (!RigTimer.start(alarm, now)) return false;
    client.setInstance(guildId, instance);

    const text = client.intlGet(guildId, 'rigCrateStarted', {
        name: alarm.name,
        time: `<t:${sec(alarm.rig.unlockAt)}:R>`
    });
    await deps().DiscordMessages.sendActivityNotificationMessage(guildId, serverId, Constants.COLOR_WARNING,
        `🛢️ ${text}`, null, alarm.name, false);
    rustplus.sendInGameMessage(client.intlGet(guildId, 'rigCrateInGame', {
        name: alarm.name, minutes: RigTimer.CRATE_MS / 60000
    }));
    return true;
}

async function rigTick(rustplus, client, now) {
    const guildId = rustplus.guildId;
    const serverId = rustplus.serverId;
    const instance = client.getInstance(guildId);
    const server = instance.serverList[serverId];
    for (const alarm of Object.values(server.alarms || {})) {
        if (AlarmModes.modeOf(alarm) !== 'rig' || !alarm.rig) continue;
        const due = RigTimer.due(alarm, now);
        if (due.length === 0) continue;
        client.setInstance(guildId, instance);
        const minutes = due[0];
        if (minutes === 0) {
            rustplus.sendInGameMessage(client.intlGet(guildId, 'rigCrateUnlockedInGame', { name: alarm.name }));
            await deps().DiscordMessages.sendActivityNotificationMessage(guildId, serverId, Constants.COLOR_ACTIVE,
                `🛢️ ${client.intlGet(guildId, 'rigCrateUnlocked', { name: alarm.name })}`, null, alarm.name, false);
        }
        else {
            rustplus.sendInGameMessage(client.intlGet(guildId, 'rigCrateInGame', { name: alarm.name, minutes: minutes }));
        }
    }
}

/* ---------------------------------------------------------------- entry points */

module.exports = {
    /* An entityChanged for a Smart Alarm of the connected server. */
    onAlarmChanged: async function (rustplus, client, entityId, active, now = Date.now()) {
        const { Client, DiscordMessages } = deps();
        const guildId = rustplus.guildId;
        const serverId = rustplus.serverId;
        const instance = client.getInstance(guildId);
        const server = instance.serverList[serverId];
        if (!server || !server.alarms[entityId]) return;
        const alarm = server.alarms[entityId];
        const mode = AlarmModes.modeOf(alarm);

        if (!rustplus.currentAlarmTimeouts) rustplus.currentAlarmTimeouts = {};
        if (rustplus.currentAlarmTimeouts[entityId]) {
            clearTimeout(rustplus.currentAlarmTimeouts[entityId]);
            delete rustplus.currentAlarmTimeouts[entityId];
        }

        const wasActive = Boolean(alarm.active);
        alarm.active = active;
        alarm.reachable = true;
        if (active) alarm.lastTrigger = sec(now);
        client.setInstance(guildId, instance);

        const snoozed = AlarmModes.isSnoozed(alarm, now);
        if (active) {
            if (mode === 'incident') {
                await incidentTrigger(rustplus, client, entityId, now);
                if (!snoozed) await personal(client, guildId, serverId, entityId, alarmText(client, guildId, server, alarm));
            }
            else if (mode === 'rig') {
                if (await rigTrigger(rustplus, client, entityId, now)) {
                    await personal(client, guildId, serverId, entityId, `🛢️ ${client.intlGet(guildId, 'rigCrateStarted', {
                        name: alarm.name, time: `<t:${sec(alarm.rig.unlockAt)}:R>`
                    })}`);
                }
            }
            else if (!snoozed && (mode === 'alarm' || !wasActive)) {
                /* state mode: only when it turns on, not on every repeated "on". */
                await DiscordMessages.sendSmartAlarmTriggerMessage(guildId, serverId, entityId);
                if (mode === 'alarm') siren(rustplus, client, instance);
                inGame(rustplus, instance, `${alarm.name}: ${alarm.message}`);
                await personal(client, guildId, serverId, entityId, alarmText(client, guildId, server, alarm));
            }

            /* Home Assistant sees a short pulse, except for a state sensor, which follows the power. */
            if (mode !== 'state') {
                rustplus.currentAlarmTimeouts[entityId] = setTimeout(() => {
                    if (Client.ha) Client.ha.publishState(serverId, entityId, 'OFF');
                    delete rustplus.currentAlarmTimeouts[entityId];
                }, HA_PULSE_MS);
            }
        }
        else if (mode === 'state' && wasActive && !snoozed) {
            await DiscordMessages.sendActivityNotificationMessage(guildId, serverId, Constants.COLOR_GREY,
                client.intlGet(guildId, 'alarmStateOff', { name: alarm.name }), null, alarm.name, false);
        }

        await DiscordMessages.sendSmartAlarmMessage(guildId, serverId, entityId);

        if (Client.ha) {
            Client.ha.publishState(serverId, entityId, active ? 'ON' : 'OFF');
            Client.ha.publishEvent('entity_update', {
                entityId: entityId,
                value: active,
                guildId: guildId,
                serverId: rustplus.serverId,
                serverIp: rustplus.server,
                port: rustplus.port,
                type: 'smart_alarm',
                mode: mode
            });
        }
    },

    /* Every poll (10 s): post batched loot losses, end quiet incidents, Oil Rig reminders. */
    tick: async function (rustplus, client, now = Date.now()) {
        try {
            const instance = client.getInstance(rustplus.guildId);
            const server = instance.serverList[rustplus.serverId];
            if (!server) return;
            const incident = server.incident;
            if (incident && !incident.endedAt) {
                if (RaidIncident.shouldClose(incident, now)) {
                    await closeIncident(rustplus, client, now);
                }
                else {
                    const batch = RaidIncident.takeLosses(incident, now);
                    if (batch.length > 0) {
                        client.setInstance(rustplus.guildId, instance);
                        for (const entry of batch) {
                            await IncidentMessages.postLine(client, incident, IncidentMessages.lossLine(client, rustplus.guildId, entry));
                        }
                    }
                }
            }
            await rigTick(rustplus, client, now);
        }
        catch (e) {
            client.log(client.intlGet(null, 'warningCap'), `Alarm tick: ${e.message}`, 'warn');
        }
    },

    /* A storage monitor's contents changed (or it was read): feed an open incident. */
    onStorageChanged: function (rustplus, client, entityId) {
        const instance = client.getInstance(rustplus.guildId);
        const server = instance.serverList[rustplus.serverId];
        if (!server || !server.incident || server.incident.endedAt) return;
        const live = rustplus.storageMonitors ? rustplus.storageMonitors[entityId] : null;
        const monitor = server.storageMonitors ? server.storageMonitors[entityId] : null;
        if (!live || !monitor || live.capacity === 0) return;
        RaidIncident.recordStorage(server.incident, entityId, monitor.name, live.items);
        client.setInstance(rustplus.guildId, instance);
    },

    /* A storage monitor stopped answering during an incident. */
    onStorageLost: async function (rustplus, client, entityId) {
        const instance = client.getInstance(rustplus.guildId);
        const server = instance.serverList[rustplus.serverId];
        if (!server || !server.incident || server.incident.endedAt) return;
        const monitor = server.storageMonitors[entityId];
        if (!monitor) return;
        RaidIncident.addNote(server.incident, 'lost', monitor.name, Date.now());
        client.setInstance(rustplus.guildId, instance);
        await IncidentMessages.postLine(client, server.incident,
            `💥 ${client.intlGet(rustplus.guildId, 'incidentMonitorGone', { name: monitor.name })}`);
    },

    /* A teammate died: part of an open incident. */
    onTeamDeath: async function (rustplus, client, name, location) {
        const instance = client.getInstance(rustplus.guildId);
        const server = instance.serverList[rustplus.serverId];
        if (!server || !server.incident || server.incident.endedAt) return;
        const now = Date.now();
        RaidIncident.addDeath(server.incident, name, location, now);
        client.setInstance(rustplus.guildId, instance);
        await IncidentMessages.postLine(client, server.incident,
            `💀 ${client.intlGet(rustplus.guildId, 'incidentDeathLine', { name: name, location: location || '?' })} · <t:${sec(now)}:T>`);
        await IncidentMessages.refreshCard(client, rustplus.guildId, rustplus.serverId, server.incident);
    },

    /* Buttons and the menu on the incident card. Returns a short ephemeral answer. */
    incidentAction: async function (client, guildId, serverId, action, user, value = null) {
        const instance = client.getInstance(guildId);
        const server = instance.serverList[serverId];
        if (!server || !server.incident || server.incident.endedAt) {
            return client.intlGet(guildId, 'incidentOver');
        }
        const incident = server.incident;
        const now = Date.now();
        const name = user.globalName || user.username || `${user.id}`;

        if (action === 'ack') {
            if (!RaidIncident.addResponder(incident, user.id, name, now)) return client.intlGet(guildId, 'incidentAlreadyOnIt');
            client.setInstance(guildId, instance);
            await IncidentMessages.postLine(client, incident, `🙋 ${client.intlGet(guildId, 'incidentOnItLine', { name: name })}`);
            const rustplus = client.rustplusInstances[guildId];
            if (rustplus && rustplus.serverId === serverId) {
                rustplus.sendInGameMessage(client.intlGet(guildId, 'incidentOnItLine', { name: name }));
            }
        }
        else if (action === 'snooze') {
            for (const entityId of Object.keys(incident.alarms)) {
                if (server.alarms[entityId]) server.alarms[entityId].snoozedUntil = now + AlarmModes.SNOOZE_MS;
            }
            RaidIncident.addNote(incident, 'snooze', name, now);
            client.setInstance(guildId, instance);
            await IncidentMessages.postLine(client, incident, `🔕 ${client.intlGet(guildId, 'incidentSnoozedBy', {
                name: name, time: `<t:${sec(now + AlarmModes.SNOOZE_MS)}:t>`
            })}`);
        }
        else if (action === 'group') {
            const group = server.switchGroups ? server.switchGroups[value] : null;
            const rustplus = client.rustplusInstances[guildId];
            if (!group) return client.intlGet(guildId, 'incidentOver');
            if (!rustplus || rustplus.serverId !== serverId) return client.intlGet(guildId, 'notConnectedToRustServer');
            const SmartSwitchGroupHandler = require('./smartSwitchGroupHandler.js');
            await SmartSwitchGroupHandler.TurnOnOffGroup(client, rustplus, guildId, serverId, value, true);
            RaidIncident.addNote(incident, 'group', `${name}: ${group.name}`, now);
            client.setInstance(guildId, instance);
            await IncidentMessages.postLine(client, incident, `🔌 ${client.intlGet(guildId, 'incidentGroupOnLine', {
                name: name, group: group.name
            })}`);
        }
        await IncidentMessages.refreshCard(client, guildId, serverId, incident);
        return null;
    },

    closeIncident: closeIncident
};
