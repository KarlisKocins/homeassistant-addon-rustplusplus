/*
    !rig: the running Oil Rig crate countdowns (Smart Alarms in "rig" mode, see util/rigTimer.js).
*/

const RigTimer = require('../util/rigTimer.js');

function minutesSeconds(seconds) {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}:${`${s}`.padStart(2, '0')}`;
}

module.exports = {
    key: 'rig',
    execute: async (rustplus, client) => {
        const instance = client.getInstance(rustplus.guildId);
        const server = instance.serverList[rustplus.serverId];
        const now = Date.now();
        const lines = [];
        for (const alarm of Object.values((server && server.alarms) || {})) {
            const left = RigTimer.secondsLeft(alarm, now);
            if (left !== null) lines.push(`${alarm.name}: ${minutesSeconds(left)}`);
        }
        return lines.length > 0 ?
            client.intlGet(rustplus.guildId, 'rigRunning', { list: lines.join(', ') }) :
            client.intlGet(rustplus.guildId, 'rigNone');
    },
    minutesSeconds: minutesSeconds
};
