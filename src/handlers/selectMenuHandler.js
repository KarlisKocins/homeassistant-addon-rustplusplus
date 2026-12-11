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

const DiscordMessages = require('../discordTools/discordMessages.js');
const CustomId = require('../util/customId.js');
const SettingsPanel = require('../discordTools/settingsPanel.js');
const DiscordSelectMenus = require('../discordTools/discordSelectMenus.js');
const DiscordTools = require('../discordTools/discordTools.js');
const { normalizeLanguage } = require('../util/languageFallback.js');

module.exports = async (client, interaction) => {
    const instance = client.getInstance(interaction.guildId);
    const guildId = interaction.guildId;
    const rustplus = client.rustplusInstances[guildId];

    const verifyId = Math.floor(100000 + Math.random() * 900000);
    client.logInteraction(interaction, verifyId, 'userSelectMenu');

    if (instance.blacklist['discordIds'].includes(interaction.user.id) &&
        !interaction.member.permissions.has(Discord.PermissionsBitField.Flags.Administrator)) {
        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'userPartOfBlacklist', {
            id: `${verifyId}`,
            user: `${interaction.user.username} (${interaction.user.id})`
        }));
        return;
    }

    if (await require('./cameraAlertPanelHandler.js').handle(client, interaction)) return;

    /* On a #settings panel, answer with the whole re-rendered panel instead of the control's own row. */
    SettingsPanel.interceptPanelAnswer(client, guildId, interaction);

    if (interaction.customId === 'language') {
        /* An old settings message can still offer a language that is no longer shipped. */
        const language = normalizeLanguage(interaction.values[0]);
        instance.generalSettings.language = language;
        client.setInstance(guildId, instance);

        if (rustplus) rustplus.generalSettings.language = language;

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'selectMenuValueChange', {
            id: `${verifyId}`,
            value: `${instance.generalSettings.language}`
        }));

        await interaction.deferUpdate();

        client.loadGuildIntl(guildId);

        await client.interactionEditReply(interaction, {
            components: [DiscordSelectMenus.getLanguageSelectMenu(guildId, interaction.values[0])]
        });

        const guild = DiscordTools.getGuild(guildId);
        await require('../discordTools/RegisterSlashCommands')(client, guild);
    }
    else if (interaction.customId === 'Prefix') {
        instance.generalSettings.prefix = interaction.values[0];
        client.setInstance(guildId, instance);

        if (rustplus) rustplus.generalSettings.prefix = interaction.values[0];

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'selectMenuValueChange', {
            id: `${verifyId}`,
            value: `${instance.generalSettings.prefix}`
        }));

        await client.interactionUpdate(interaction, {
            components: [DiscordSelectMenus.getPrefixSelectMenu(guildId, interaction.values[0])]
        });
    }
    else if (interaction.customId === 'Trademark') {
        instance.generalSettings.trademark = interaction.values[0];
        client.setInstance(guildId, instance);

        if (rustplus) {
            rustplus.generalSettings.trademark = interaction.values[0];
            rustplus.trademarkString = (instance.generalSettings.trademark === 'NOT SHOWING') ?
                '' : `${instance.generalSettings.trademark} | `;
        }

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'selectMenuValueChange', {
            id: `${verifyId}`,
            value: `${instance.generalSettings.trademark}`
        }));

        await client.interactionUpdate(interaction, {
            components: [DiscordSelectMenus.getTrademarkSelectMenu(guildId, interaction.values[0])]
        });
    }
    else if (interaction.customId === 'CommandDelay') {
        instance.generalSettings.commandDelay = interaction.values[0];
        client.setInstance(guildId, instance);

        if (rustplus) rustplus.generalSettings.commandDelay = interaction.values[0];

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'selectMenuValueChange', {
            id: `${verifyId}`,
            value: `${instance.generalSettings.commandDelay}`
        }));

        await client.interactionUpdate(interaction, {
            components: [DiscordSelectMenus.getCommandDelaySelectMenu(guildId, interaction.values[0])]
        });
    }
    else if (interaction.customId === 'VoiceGender') {
        instance.generalSettings.voiceGender = interaction.values[0];
        client.setInstance(guildId, instance);

        if (rustplus) rustplus.generalSettings.voiceGender = interaction.values[0];

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'selectMenuValueChange', {
            id: `${verifyId}`,
            value: `${instance.generalSettings.voiceGender}`
        }));

        await client.interactionUpdate(interaction, {
            components: [DiscordSelectMenus.getVoiceGenderSelectMenu(guildId, interaction.values[0])]
        });
    }
    else if (interaction.customId.startsWith('SwitchPanelManage') ||
        interaction.customId.startsWith('GroupPanelManage')) {
        /* ⚙ on a device panel: show that device's full card to the member who asked. */
        const isSwitch = interaction.customId.startsWith('SwitchPanelManage');
        const ids = CustomId.decode(interaction.customId.replace('SwitchPanelManage', '').replace('GroupPanelManage', ''), instance);
        const server = instance.serverList[ids.serverId];
        const deviceId = interaction.values[0];
        const devices = server ? (isSwitch ? server.switches : server.switchGroups) : null;

        if (!devices || !devices.hasOwnProperty(deviceId)) {
            await DiscordMessages.answerStaleDeviceInteraction(interaction, guildId, ids.serverId,
                isSwitch ? 'switches' : 'groups');
            return;
        }

        const content = isSwitch ?
            DiscordMessages.getSmartSwitchCardContent(guildId, ids.serverId, deviceId) :
            DiscordMessages.getSmartSwitchGroupCardContent(guildId, ids.serverId, deviceId);
        await client.interactionReply(interaction, { ...content, flags: Discord.MessageFlags.Ephemeral });

        /* Reset the menu, so the same device can be picked again. */
        DiscordMessages.forgetPanelMessage(guildId, interaction.message.id);
        DiscordMessages.refreshDevicePanels(guildId, ids.serverId, isSwitch ? 'switches' : 'groups');
    }
    else if (interaction.customId.startsWith('IncidentGroup')) {
        const ids = CustomId.decode(interaction.customId.replace('IncidentGroup', ''), instance);
        await interaction.deferReply({ flags: Discord.MessageFlags.Ephemeral });
        const answer = await require('./alarmTriggerHandler.js').incidentAction(client, guildId, ids.serverId,
            'group', interaction.user, interaction.values[0]);
        await client.interactionEditReply(interaction, { content: answer || '✅' });
    }
    else if (interaction.customId.startsWith('AlarmMode')) {
        const ids = CustomId.decode(interaction.customId.replace('AlarmMode', ''), instance);
        const server = instance.serverList[ids.serverId];
        const AlarmModes = require('../util/alarmModes.js');

        if (!server || !server.alarms.hasOwnProperty(ids.entityId)) {
            await interaction.message.delete();
            return;
        }

        const mode = interaction.values[0];
        if (AlarmModes.MODES.includes(mode)) {
            const alarm = server.alarms[ids.entityId];
            alarm.mode = mode;
            if (mode !== 'rig') delete alarm.rig;
            client.setInstance(guildId, instance);

            const Client = require('../../index.js');
            if (Client.ha) {
                /* The device class changes with the mode ('power' for a power sensor). */
                Client.ha.publishAlarmDiscovery(ids.serverId, ids.entityId, alarm.name, guildId,
                    AlarmModes.haDeviceClass(alarm));
                Client.ha.publishState(ids.serverId, ids.entityId, alarm.active ? 'ON' : 'OFF');
            }
        }

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'selectMenuValueChange', {
            id: `${verifyId}`,
            value: `${server.alarms[ids.entityId].mode}`
        }));

        await DiscordMessages.sendSmartAlarmMessage(guildId, ids.serverId, ids.entityId, interaction);
    }
    else if (interaction.customId.startsWith('AutoDayNightOnOff')) {
        const ids = CustomId.decode(interaction.customId.replace('AutoDayNightOnOff', ''), instance);
        const server = instance.serverList[ids.serverId];

        if (!server || (server && !server.switches.hasOwnProperty(ids.entityId))) {
            await DiscordMessages.answerStaleDeviceInteraction(interaction, guildId, ids.serverId, 'switches');
            return;
        }

        const value = parseInt(interaction.values[0]);
        if ((value !== 5 && value !== 6) ||
            ((value === 5 || value === 6) && server.switches[ids.entityId].location !== null)) {
            server.switches[ids.entityId].autoDayNightOnOff = value;
            client.setInstance(guildId, instance);
        }

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'selectMenuValueChange', {
            id: `${verifyId}`,
            value: `${server.switches[ids.entityId].autoDayNightOnOff}`
        }));

        DiscordMessages.sendSmartSwitchMessage(guildId, ids.serverId, ids.entityId, interaction);
    }

    client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'userSelectMenuInteractionSuccess', {
        id: `${verifyId}`
    }));
}