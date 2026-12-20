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

const CompanionMode = require('../util/companionMode.js');
const Config = require('../../config');
const DiscordMessages = require('../discordTools/discordMessages.js');
const Info = require('../structures/Info');
const InformationHandler = require('../handlers/informationHandler.js');
const MapMarkers = require('../structures/MapMarkers.js');
const SmartAlarmHandler = require('../handlers/smartAlarmHandler.js');
const SmartSwitchHandler = require('../handlers/smartSwitchHandler.js');
const StorageMonitorHandler = require('../handlers/storageMonitorHandler.js');
const Team = require('../structures/Team');
const TeamHandler = require('../handlers/teamHandler.js');
const Time = require('../structures/Time');
const TimeHandler = require('../handlers/timeHandler.js');
const { USER_RESERVE } = require('../util/tokenBucket.js');

const POLL_COST = 4;    /* info, map markers, team info and time */
const POLL_STALL_MS = 90 * 1000;  /* a poll normally takes a few seconds */

module.exports = {
    POLL_STALL_MS,
    pollingHandler: async function (rustplus, client) {
        /* A connection that was closed or replaced stops its own timer instead of polling forever. */
        if (!rustplus.isCurrentInstance()) {
            clearInterval(rustplus.pollingTaskId);
            return;
        }

        /* Before the guards below, so the line also shows up while polls are blocked. */
        require('../util/memoryLog.js').maybeLog((text, level) => rustplus.log('MEMORY', text, level),
            Date.now(), process.memoryUsage(), rustplus);

        /* One poll at a time: a slow poll is not joined by the next one. A poll that hangs (an await
           that never settles) used to block every later poll for good: teammates stayed offline and
           nothing updated. After POLL_STALL_MS it is given up and the next poll runs. */
        if (rustplus.pollInFlight) {
            const ranFor = Date.now() - (rustplus.pollStartedAt || 0);
            if (ranFor < POLL_STALL_MS) return;
            rustplus.pollStalls = (rustplus.pollStalls || 0) + 1;
            rustplus.log('POLL', `Poll stuck for ${Math.round(ranFor / 1000)} s in "${rustplus.pollStep || '?'}"; ` +
                `giving up on it (${rustplus.pollStalls} so far).`, 'warn');
            rustplus.pollInFlight = false;
        }

        /* Leave the request budget to user actions (switch presses) when it runs low: skip this
           round and try again on the next interval rather than queueing. */
        if (rustplus.tokenBucket.available() < POLL_COST + USER_RESERVE) return;

        const generation = (rustplus.pollGeneration || 0) + 1;
        rustplus.pollGeneration = generation;
        rustplus.pollInFlight = true;
        rustplus.pollStartedAt = Date.now();
        rustplus.pollStep = 'start';
        try {
            /* Seen by the stall check in util/reconnectWatchdog.js. Only a poll that got every
               answer counts: on 2026-12-15 every request timed out for 35 minutes and the bot
               never restarted, because a poll that gave up early still counted as finished. */
            if (await module.exports.poll(rustplus, client) === true) {
                if (!client.lastPollOkAt) client.lastPollOkAt = {};
                client.lastPollOkAt[rustplus.guildId] = Date.now();
            }
        }
        finally {
            /* A poll that was given up must not clear the flag of the one running now. */
            if (rustplus.pollGeneration === generation) rustplus.pollInFlight = false;
        }
    },

    poll: async function (rustplus, client) {
        /* Poll information such as info, mapMarkers, teamInfo and time. In read-only companion mode
           map markers are asked for every poll, team and server info every 30 s and the clock every
           70 s (util/companionMode.js); in between the last answer is used again. */
        if (!rustplus.companionReads) rustplus.companionReads = {};
        if (!rustplus.lastReads) rustplus.lastReads = {};
        const due = CompanionMode.readsDue(rustplus.isFirstPoll ? null : rustplus.companionReads);
        const read = async (kind, ask) => {
            if (!due[kind] && rustplus.lastReads[kind]) return rustplus.lastReads[kind];
            rustplus.pollStep = kind;
            const response = await ask();
            if (!(await rustplus.isResponseValid(response))) return null;
            CompanionMode.markRead(rustplus.companionReads, kind);
            rustplus.lastReads[kind] = response;
            return response;
        };

        let info = await read('getInfo', () => rustplus.getInfoAsync());
        if (!info) return;
        let mapMarkers = await read('getMapMarkers', () => rustplus.getMapMarkersAsync());
        if (!mapMarkers) return;

        if (Config.general.logLevel === 'debug') {
            const filteredMarkers = mapMarkers;
            rustplus.log('Map markers debug', JSON.stringify(filteredMarkers), 'info');

            const instance = client.getInstance(rustplus.guildId);
            if (instance && instance.channelId.debugMapMarkers) {
                const content = `\`\`\`json\n${JSON.stringify(filteredMarkers, null, 2)}\n\`\`\``;
                if (content.length <= 2000) {
                    DiscordMessages.sendMessage(rustplus.guildId, content, null, instance.channelId.debugMapMarkers);
                } else {
                    DiscordMessages.sendMessage(rustplus.guildId, "Map marker data too long for Discord, check console.", null, instance.channelId.debugMapMarkers);
                }
            }
        }
        let teamInfo = await read('getTeamInfo', () => rustplus.getTeamInfoAsync());
        if (!teamInfo) return;
        /* Between team polls the teammates' positions come from the player markers. */
        if (!due.getTeamInfo) CompanionMode.moveTeamToMarkers(teamInfo.teamInfo, mapMarkers.mapMarkers);
        let time = await read('getTime', () => rustplus.getTimeAsync());
        if (!time) return;

        if (rustplus.isFirstPoll) {
            rustplus.info = new Info(info.info);
            rustplus.time = new Time(time.time, rustplus, client);
            rustplus.team = new Team(teamInfo.teamInfo, rustplus);
            rustplus.mapMarkers = new MapMarkers(mapMarkers.mapMarkers, rustplus, client);
        }

        await module.exports.handlers(rustplus, client, info, mapMarkers, teamInfo, time);
        rustplus.isFirstPoll = false;
        return true;
    },

    handlers: async function (rustplus, client, info, mapMarkers, teamInfo, time) {
        rustplus.pollStep = 'team';
        await TeamHandler.handler(rustplus, client, teamInfo.teamInfo);
        rustplus.team.updateTeam(teamInfo.teamInfo);

        rustplus.pollStep = 'switches';
        await SmartSwitchHandler.handler(rustplus, client, time.time);
        TimeHandler.handler(rustplus, client, time.time);

        rustplus.time.updateTime(time.time);
        rustplus.info.updateInfo(info.info);
        rustplus.mapMarkers.updateMapMarkers(mapMarkers.mapMarkers);

        const Client = require('../../index.js');
        if (Client.ha) {
            Client.ha.publishServerInfo(rustplus.serverId, info.info);
        }

        rustplus.pollStep = 'information';
        await InformationHandler.handler(rustplus);
        rustplus.pollStep = 'storageMonitors';
        await StorageMonitorHandler.handler(rustplus, client);
        rustplus.pollStep = 'alarms';
        await SmartAlarmHandler.handler(rustplus, client);
        rustplus.pollStep = 'alarmTriggers';
        await require('./alarmTriggerHandler.js').tick(rustplus, client);
        rustplus.pollStep = 'homeAssistant';

        /* Home Assistant: in-game time, teammates, Tool Cupboards (only what changed). */
        if (Client.ha && typeof Client.ha.publishLive === 'function') {
            try {
                Client.ha.publishLive(rustplus);
            }
            catch (e) {
                rustplus.log('HA', `Could not publish live entities: ${e.message}`, 'error');
            }
        }
    },
};