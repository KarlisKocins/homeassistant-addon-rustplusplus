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
const Fs = require('fs');
const Path = require('path');

const DiscordBot = require('./src/structures/DiscordBot');
const HomeAssistant = require('./src/structures/HomeAssistant');

/* Stable boot marker used by the startup smoke test */
console.log(`rustplusplus starting (node ${process.version})`);

createMissingDirectories();

const { DefaultRestOptions } = require('@discordjs/rest');
const RestTrace = require('./src/util/restTrace.js');
/* Each new 429 reason once in the log, e.g. Discord's error code for refused message edits. */
RestTrace.onNewReason = (reason) => console.log(`RATELIMIT: Discord 429 reason: ${reason}`);

/* Longest Discord rate limit wait before a request fails instead of hanging. */
const MAX_DISCORD_WAIT_MS = 60 * 1000;
/* 429 answers in a row to the same request before it fails instead of being retried. */
const MAX_REPEATED_429 = 3;

const client = new DiscordBot({
    intents: [
        Discord.GatewayIntentBits.Guilds,
        Discord.GatewayIntentBits.GuildMessages,
        Discord.GatewayIntentBits.MessageContent,
        Discord.GatewayIntentBits.GuildMembers,
        Discord.GatewayIntentBits.GuildVoiceStates],
    retryLimit: 2,
    restRequestTimeout: 60000,
    disableEveryone: false,
    rest: {
        version: '10',
        /* Every Discord HTTP request in the REST trace (util/restTrace.js): start, end, time taken. */
        makeRequest: RestTrace.tracedRequest(DefaultRestOptions.makeRequest),
        /* Logs long waits, including Discord's hidden sublimits (unexpected 429s), which discord.js
           waits out without emitting a rateLimited event. A wait over a minute is turned into an
           error instead: on 2026-12-12 a message edit waited over 15 minutes, and after a reconnect
           the connect sequence (which posts Discord messages) never finished, so polling never
           restarted. */
        rejectOnRateLimit: (data) => {
            /* Discord can answer one request with 429 again and again (seen on edits of one message);
               discord.js would retry it every second forever. */
            const repeated = RestTrace.consecutive429(data.url);
            if (repeated >= MAX_REPEATED_429) {
                if (client && typeof client.log === 'function') {
                    const path = String(data.url || '').replace(/^https?:\/\/[^/]+\/api\/v\d+/, '');
                    client.log('RATELIMIT', `Discord answered ${repeated} times in a row with 429: ` +
                        `${String(data.method).toUpperCase()} ${path || data.route}; retry after ` +
                        `${data.retryAfter} ms, scope ${data.scope}, global ${Boolean(data.global)}, ` +
                        `limit ${data.limit}, bucket ${data.hash}; giving up on this request.`, 'warn');
                }
                return true;
            }
            const waitMs = Math.max(data.retryAfter || 0, data.sublimitTimeout || 0, data.timeToReset || 0);
            if (waitMs >= 10000 && client && typeof client.log === 'function') {
                client.log('RATELIMIT', `Discord makes us wait ${Math.round(waitMs / 1000)} s: ` +
                    `${String(data.method).toUpperCase()} ${data.route}` +
                    `${data.sublimitTimeout ? ` (sublimit ${Math.round(data.sublimitTimeout / 1000)} s)` : ''}` +
                    `${data.global ? ' (global)' : ''}, scope ${data.scope}` +
                    `${waitMs > MAX_DISCORD_WAIT_MS ? '; giving up on this request' : ''}.`, 'warn');
            }
            return waitMs > MAX_DISCORD_WAIT_MS;
        }
    }
});

client.build();

function createMissingDirectories() {
    const directories = ['logs', 'instances', 'credentials', 'maps', 'icons'];

    directories.forEach(dir => {
        const dirPath = Path.join(__dirname, dir);
        try {
            // Try to create directory, but ignore errors if it already exists
            // This handles both regular directories and symlinks
            Fs.mkdirSync(dirPath, { recursive: true });
        } catch (error) {
            // Ignore EEXIST errors (directory/symlink already exists)
            if (error.code !== 'EEXIST') {
                console.error(`Failed to create directory ${dirPath}:`, error);
            }
        }
    });
}

process.on('unhandledRejection', error => {
    client.log(client.intlGet(null, 'errorCap'), client.intlGet(null, 'unhandledRejection', {
        error: error
    }), 'error');
    console.log(error);
});

process.on('uncaughtException', error => {
    client.log(client.intlGet(null, 'errorCap'), `uncaughtException: ${error?.stack || error}`, 'error');
    console.error(error);
});

exports.client = client;
exports.ha = new HomeAssistant(client);

/* The Supervisor sends SIGTERM when the add-on is stopped or restarted. Announce 'offline' on the
   MQTT availability topic before exiting so Home Assistant marks the Rust entities unavailable
   immediately instead of waiting for the broker's keepalive timeout to trigger the Last Will. */
let shuttingDown = false;
for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, async () => {
        if (shuttingDown) return;
        shuttingDown = true;

        console.log(`Received ${signal}, shutting down.`);
        try {
            await exports.ha.shutdown();
        } catch (error) {
            console.error(`Error during MQTT shutdown: ${error?.message || error}`);
        }
        process.exit(0);
    });
}
