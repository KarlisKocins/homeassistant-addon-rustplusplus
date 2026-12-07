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

const DiscordTools = require('./discordTools.js');
const SettingsPanel = require('./settingsPanel.js');

module.exports = async (client, guild, forced = false) => {
    const instance = client.getInstance(guild.id);
    const channel = DiscordTools.getTextChannelById(guild.id, instance.channelId.settings);

    if (!channel) {
        client.log(client.intlGet(null, 'errorCap'), 'SetupSettingsMenu: ' +
            client.intlGet(null, 'invalidGuildOrChannel'), 'error');
        return;
    }

    /* rebuildSettingsMenu: set once by CreateInstanceFile when the settings layout changed (event
       notification settings removed in 3.7.0, panels in 3.9.0), so the channel is rebuilt. */
    if (instance.firstTime || forced || instance.rebuildSettingsMenu) {
        await DiscordTools.clearTextChannel(guild.id, instance.channelId.settings, 100);

        const ids = [];
        for (const panel of SettingsPanel.build(client, guild.id)) {
            const message = await client.messageSend(channel, panel);
            if (message) ids.push(message.id);
        }

        const fresh = client.getInstance(guild.id);
        fresh.settingsPanelMessageIds = ids;
        fresh.firstTime = false;
        delete fresh.rebuildSettingsMenu;
        client.setInstance(guild.id, fresh);
    }
};
