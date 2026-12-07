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
const DiscordTools = require('../discordTools/discordTools.js');

/* The event information message (cargo, heli, oil rigs, ...) was dropped when Facepunch stopped
   sending event markers to Rust+. Delete the old one once, so it does not stay frozen in #information. */
async function removeEventInformationMessage(rustplus) {
    const Client = require('../../index.js');
    const instance = Client.client.getInstance(rustplus.guildId);
    const messageId = instance.informationMessageId && instance.informationMessageId.event;
    if (!messageId) return;
    try {
        await DiscordTools.deleteMessageById(rustplus.guildId, instance.channelId.information, messageId);
    }
    catch (e) {
        /* Already gone */
    }
    delete instance.informationMessageId.event;
    Client.client.setInstance(rustplus.guildId, instance);
}

module.exports = {
    handler: async function (rustplus) {
        if (rustplus.informationIntervalCounter === 0) {
            await DiscordMessages.sendUpdateServerInformationMessage(rustplus);
            await removeEventInformationMessage(rustplus);
            await DiscordMessages.sendUpdateTeamInformationMessage(rustplus);
        }

        if (rustplus.informationIntervalCounter === 5) {
            rustplus.informationIntervalCounter = 0;
        }
        else {
            rustplus.informationIntervalCounter += 1;
        }
    },
}