const Client = require('../../index');
const Upkeep = require('../util/upkeep.js');
const UpkeepReport = require('../util/upkeepReport.js');

/*
    !upkeep           runway of every Tool Cupboard monitor and the resource that runs out first
    !upkeep <3d|36h>  also what to add so each TC lasts that long
*/
module.exports = {
    key: 'upkeep',
    execute: async (rustplus, client, command = '') => {
        const guildId = rustplus.guildId;
        const argument = `${command || ''}`.trim().split(/\s+/).slice(1).join(' ');
        let hours = null;
        if (argument !== '') {
            hours = Upkeep.parseDuration(argument);
            if (hours === null) return Client.client.intlGet(guildId, 'upkeepBadDuration');
        }

        const lines = UpkeepReport.inGameLines(Client.client, rustplus, hours);
        if (lines.length === 0) return Client.client.intlGet(guildId, 'noToolCupboardWereFound');
        return lines;
    }
};
