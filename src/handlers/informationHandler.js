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

/*
    Messages #information no longer has, deleted once so they do not stay frozen there:
    - event (cargo, heli, oil rigs, ...): Facepunch stopped sending event markers to Rust+ (3.7.0);
    - server and team: replaced by the Base HQ board (3.9.0).
*/
const RETIRED_MESSAGES = ['event', 'server', 'team'];

async function removeRetiredInformationMessages(rustplus) {
    const Client = require('../../index.js');
    const instance = Client.client.getInstance(rustplus.guildId);
    if (!instance.informationMessageId) return;
    let changed = false;
    for (const key of RETIRED_MESSAGES) {
        const messageId = instance.informationMessageId[key];
        if (!messageId) continue;
        try {
            await DiscordTools.deleteMessageById(rustplus.guildId, instance.channelId.information, messageId);
        }
        catch (e) {
            /* Already gone */
        }
        if (key === 'event') delete instance.informationMessageId.event;
        else instance.informationMessageId[key] = null;
        changed = true;
    }
    if (changed) Client.client.setInstance(rustplus.guildId, instance);
}

module.exports = {
    handler: async function (rustplus) {
        if (rustplus.informationIntervalCounter === 0) {
            await removeRetiredInformationMessages(rustplus);
            await DiscordMessages.sendBaseHqMessage(rustplus);
        }

        if (rustplus.informationIntervalCounter === 5) {
            rustplus.informationIntervalCounter = 0;
        }
        else {
            rustplus.informationIntervalCounter += 1;
        }
    },
}