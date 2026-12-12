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

module.exports = {
    pollingHandler: async function (rustplus, client) {
        /* A connection that was closed or replaced stops its own timer instead of polling forever. */
        if (!rustplus.isCurrentInstance()) {
            clearInterval(rustplus.pollingTaskId);
            return;
        }

        /* One poll at a time: a slow poll is not joined by the next one. */
        if (rustplus.pollInFlight) return;

        /* Leave the request budget to user actions (switch presses) when it runs low: skip this
           round and try again on the next interval rather than queueing. */
        if (rustplus.tokenBucket.available() < POLL_COST + USER_RESERVE) return;

        require('../util/memoryLog.js').maybeLog((text, level) => rustplus.log('MEMORY', text, level),
            Date.now(), process.memoryUsage(), rustplus);

        rustplus.pollInFlight = true;
        try {
            await module.exports.poll(rustplus, client);
        }
        finally {
            rustplus.pollInFlight = false;
        }
    },

    poll: async function (rustplus, client) {
        /* Poll information such as info, mapMarkers, teamInfo and time */
        let info = await rustplus.getInfoAsync();
        if (!(await rustplus.isResponseValid(info))) return;
        let mapMarkers = await rustplus.getMapMarkersAsync();
        if (!(await rustplus.isResponseValid(mapMarkers))) return;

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
        let teamInfo = await rustplus.getTeamInfoAsync();
        if (!(await rustplus.isResponseValid(teamInfo))) return;
        let time = await rustplus.getTimeAsync();
        if (!(await rustplus.isResponseValid(time))) return;

        if (rustplus.isFirstPoll) {
            rustplus.info = new Info(info.info);
            rustplus.time = new Time(time.time, rustplus, client);
            rustplus.team = new Team(teamInfo.teamInfo, rustplus);
            rustplus.mapMarkers = new MapMarkers(mapMarkers.mapMarkers, rustplus, client);
        }

        await module.exports.handlers(rustplus, client, info, mapMarkers, teamInfo, time);
        rustplus.isFirstPoll = false;
    },

    handlers: async function (rustplus, client, info, mapMarkers, teamInfo, time) {
        await TeamHandler.handler(rustplus, client, teamInfo.teamInfo);
        rustplus.team.updateTeam(teamInfo.teamInfo);

        await SmartSwitchHandler.handler(rustplus, client, time.time);
        TimeHandler.handler(rustplus, client, time.time);

        rustplus.time.updateTime(time.time);
        rustplus.info.updateInfo(info.info);
        rustplus.mapMarkers.updateMapMarkers(mapMarkers.mapMarkers);

        const Client = require('../../index.js');
        if (Client.ha) {
            Client.ha.publishServerInfo(rustplus.serverId, info.info);
        }

        await InformationHandler.handler(rustplus);
        await StorageMonitorHandler.handler(rustplus, client);
        await SmartAlarmHandler.handler(rustplus, client);
        await require('./basePowerHandler.js').handler(rustplus, client);
        await require('./alarmTriggerHandler.js').tick(rustplus, client);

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