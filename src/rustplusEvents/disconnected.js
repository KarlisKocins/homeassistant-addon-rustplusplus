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

const DiscordMessages = require('../discordTools/discordMessages.js');

const Client = require('../../index.js');
const Config = require('../../config');

module.exports = {
    name: 'disconnected',
    async execute(rustplus, client) {
        if (!rustplus.isServerAvailable() && !rustplus.isDeleted) {
            rustplus.deleteThisRustplusInstance();
        }

        rustplus.log(client.intlGet(null, 'disconnectedCap'), client.intlGet(null, 'disconnectedFromServer'));

        const guildId = rustplus.guildId;
        const serverId = rustplus.serverId;

        /* Mark this server's entities unavailable in Home Assistant rather than leaving them on
           their last known state. */
        if (Client.ha) {
            Client.ha.publishServerAvailability(serverId, false);
        }

        if (rustplus.leaderRustPlusInstance !== null) {
            if (client.rustplusLiteReconnectTimers[guildId]) {
                clearTimeout(client.rustplusLiteReconnectTimers[guildId]);
                client.rustplusLiteReconnectTimers[guildId] = null;
            }
            rustplus.leaderRustPlusInstance.isActive = false;
            rustplus.leaderRustPlusInstance.disconnect();
            rustplus.leaderRustPlusInstance = null;
        }

        /* Stop current tasks */
        if (rustplus.cameraWatcher) rustplus.cameraWatcher.stop();
        if (rustplus.cameraFeed) rustplus.cameraFeed.reset();
        clearInterval(rustplus.pollingTaskId);
        clearTimeout(rustplus.inGameChatTimeout);

        /* Reset map markers, timers & arrays */
        if (rustplus.mapMarkers) rustplus.mapMarkers.reset();

        /* Stop all custom timers */
        for (const [id, timer] of Object.entries(rustplus.timers)) timer.timer.stop();

        if (rustplus.isDeleted) return;

        /* Was the disconnection unexpected? */
        if (client.activeRustplusInstances[guildId]) {
            if (!client.rustplusReconnecting[guildId]) {
                await DiscordMessages.sendServerChangeStateMessage(guildId, serverId, 1);
                await DiscordMessages.sendServerMessage(guildId, serverId, 2);
            }

            client.rustplusReconnecting[guildId] = true;

            rustplus.log(client.intlGet(null, 'reconnectingCap'), client.intlGet(null, 'reconnectingToServer'));

            delete client.rustplusInstances[guildId];

            if (client.rustplusReconnectTimers[guildId]) {
                clearTimeout(client.rustplusReconnectTimers[guildId]);
                client.rustplusReconnectTimers[guildId] = null;
            }

            /* Read-only companion mode: a refused or silent connection is not retried until a
               person presses Connect (util/companionPause.js). */
            const CompanionMode = require('../util/companionMode.js');
            const stopReason = rustplus.getCompanionStopReason ? rustplus.getCompanionStopReason() : null;
            if (stopReason && !CompanionMode.mayAutoRetry(stopReason)) {
                await require('../util/companionPause.js').pause(client, guildId, serverId, stopReason);
                return;
            }

            /* The relay refused the Rust+ auth token: reconnecting with it cannot succeed. A new
               token (saveAuthToken) restarts the connection. */
            if (rustplus.isRelayBlocked()) {
                rustplus.log(client.intlGet(null, 'warningCap'),
                    'Not reconnecting: the Rust+ auth token is expired or was rejected. Add a new one.', 'warn');
                client.updatePresence();
                return;
            }

            client.rustplusReconnectTimers[guildId] = setTimeout(
                client.createRustplusInstance.bind(client),
                rustplus.getReconnectDelayMs(Config.general.reconnectIntervalMs),
                guildId,
                rustplus.server,
                rustplus.port,
                rustplus.playerId,
                rustplus.playerToken
            );
        }

        client.updatePresence();
    },
};