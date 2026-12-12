/*
    Base power sensor (src/util/basePower.js has the rules). Runs from the poll, which only gets here
    when the server answered this round, so a server that is down never looks like a power outage.

    Every PROBE_EVERY_POLLS polls it asks Rust+ about each counted device (all at once), turns the
    answers into a verdict, debounces it, saves the status when it changes, announces outages and
    restores in #activity and keeps Home Assistant and the WebUI up to date.
*/

const BasePower = require('../util/basePower.js');
const Constants = require('../util/constants.js');
const { USER_RESERVE } = require('../util/tokenBucket.js');
const StepTimeout = require('../util/stepTimeout.js');

/* Longest the poll waits for the Discord outage message before it moves on. */
const ANNOUNCE_MS = 30 * 1000;

function deps() {
    return {
        Client: require('../../index.js'),
        DiscordMessages: require('../discordTools/discordMessages.js')
    };
}

function duration(ms) {
    const minutes = Math.max(1, Math.round(ms / 60000));
    if (minutes < 60) return `${minutes} min`;
    const hours = Math.floor(minutes / 60);
    return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
}

function publishHa(rustplus, server) {
    const { Client } = deps();
    if (!Client.ha || typeof Client.ha.publishBasePower !== 'function') return;
    const settings = BasePower.settings(server);
    const payload = settings.enabled ?
        BasePower.haPayload(BasePower.view(server, rustplus.basePowerSignals || {})) : null;
    Client.ha.publishBasePower(rustplus.serverId, server.title, payload);
}

async function announce(rustplus, client, result, view) {
    const { DiscordMessages } = deps();
    const guildId = rustplus.guildId;
    let text;
    let color;
    if (result.event === 'out') {
        const names = view.devices.filter(d => d.signal === 'unpowered').map(d => d.name).join(', ');
        text = client.intlGet(guildId, 'basePowerOut', { devices: names || '-' });
        color = Constants.COLOR_INACTIVE;
    }
    else {
        text = client.intlGet(guildId, 'basePowerRestored', {
            duration: result.outageMs ? duration(result.outageMs) : '?'
        });
        color = Constants.COLOR_ACTIVE;
    }
    await DiscordMessages.sendActivityNotificationMessage(guildId, rustplus.serverId, color, text, null,
        client.intlGet(guildId, 'basePowerTitle'), result.event === 'out' && view.everyone);
}

module.exports = {
    duration,
    ANNOUNCE_MS,

    /* Forget the streaks and probe at the next poll (after the settings changed). */
    reset: function (rustplus) {
        if (!rustplus) return;
        rustplus.basePowerCounts = null;
        rustplus.basePowerSignals = {};
        rustplus.basePowerCounter = undefined;
    },

    handler: async function (rustplus, client, now = Date.now()) {
        try {
            const guildId = rustplus.guildId;
            const serverId = rustplus.serverId;
            let instance = client.getInstance(guildId);
            let server = instance.serverList[serverId];
            if (!server) return;

            if (!BasePower.settings(server).enabled) {
                publishHa(rustplus, server);
                return;
            }

            rustplus.basePowerCounter = rustplus.basePowerCounter === undefined ? 0 :
                (rustplus.basePowerCounter + 1) % BasePower.PROBE_EVERY_POLLS;
            if (rustplus.basePowerCounter !== 0) {
                publishHa(rustplus, server);
                return;
            }

            const devices = BasePower.chosen(server);

            /* Like the poll: leave the request budget to user actions (switch presses). When it is
               low, skip this round and try again at the next poll; a skipped round is no answer,
               not an "unknown" one. */
            if (rustplus.tokenBucket && typeof rustplus.tokenBucket.available === 'function' &&
                rustplus.tokenBucket.available() < devices.length + USER_RESERVE) {
                rustplus.basePowerCounter = BasePower.PROBE_EVERY_POLLS - 1;
                publishHa(rustplus, server);
                return;
            }

            const answers = await Promise.all(devices.map(d =>
                rustplus.getEntityInfoAsync(d.entityId).catch(e => e)));
            const signals = {};
            devices.forEach((d, i) => { signals[d.key] = BasePower.signalFromInfo(d.kind, answers[i]); });

            /* The awaits above take time: work on the instance as it is now. */
            instance = client.getInstance(guildId);
            server = instance.serverList[serverId];
            if (!server || !BasePower.settings(server).enabled) return;

            rustplus.basePowerSignals = signals;
            const verdict = BasePower.evaluate(Object.values(signals));
            const result = BasePower.step(BasePower.settings(server).status, rustplus.basePowerCounts, verdict, now);
            rustplus.basePowerCounts = result.counts;

            if (result.changed) {
                server.basePower = { ...(server.basePower || {}), status: result.status };
                client.setInstance(guildId, instance);
                rustplus.log('Base power', `${server.title}: ${result.status.state} (${JSON.stringify(signals)})`, 'info');
                if (client.webServer && typeof client.webServer.broadcastServerUpdate === 'function') {
                    client.webServer.broadcastServerUpdate(guildId);
                }
            }
            if (result.event) {
                /* Discord is waited for at most ANNOUNCE_MS, so a request that never answers can't
                   hold up the poll; the message still goes out when Discord answers. */
                const view = BasePower.view(server, signals);
                const outcome = await StepTimeout.run(`${guildId}:${serverId}:basePower:${result.event}`, module.exports.ANNOUNCE_MS,
                    () => announce(rustplus, client, result, view));
                if (!outcome.done) {
                    rustplus.log('POLL', `Base power: ${outcome.skipped ? 'skipped' : 'still waiting for'} the Discord ` +
                        `"${result.event}" message.`, 'warn');
                }
            }
            publishHa(rustplus, server);
        }
        catch (e) {
            client.log(client.intlGet(null, 'warningCap'), `Base power: ${e.message}`, 'warn');
        }
    }
};
