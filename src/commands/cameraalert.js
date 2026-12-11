/*
    /cameraalert: alerts when a camera sees a player who is not in the team (off by default).
      on      turn on; channel (post in #activity), dm (direct message me), cameras (IDs, or "all"),
              cooldown (minutes before the same player on the same camera alerts again)
      off     turn off
      status  what is watched and where alerts go
    The watching itself: src/structures/CameraWatcher.js; settings: src/util/cameraAlerts.js.

    This program is free software: you can redistribute it and/or modify it under the terms of
    the GNU General Public License as published by the Free Software Foundation, either version 3
    of the License, or (at your option) any later version.
*/

const Builder = require('@discordjs/builders');

const CameraAlerts = require('../util/cameraAlerts.js');
const CameraList = require('../util/cameraList.js');
const DiscordEmbeds = require('../discordTools/discordEmbeds.js');

const STATE_TEXT = {
    off: 'off',
    not_connected: 'waiting for the Rust server connection',
    no_cameras: 'no saved cameras to watch (save cameras with /camera or in the WebUI)',
    paused_online: 'paused: Rust+ blocks cameras while you are in game',
    busy: 'paused while someone watches a camera',
    cameras_failing: 'the watched cameras do not answer (check their IDs)',
    watching: 'watching'
};

function statusText(client, guildId, rustplus, instance) {
    const serverId = rustplus.serverId;
    const settings = CameraAlerts.get(instance, serverId);
    const cameras = CameraAlerts.watchList(settings, CameraList.list(instance, serverId));
    const lines = [];
    lines.push(`Camera alerts: **${settings.enabled ? 'on' : 'off'}**`);
    if (settings.enabled) {
        const state = rustplus.cameraWatcher ? rustplus.cameraWatcher.describe().state : 'off';
        lines.push(`Status: ${STATE_TEXT[state] || state}`);
    }
    lines.push(`Cameras: ${cameras.length > 0 ? cameras.join(', ') : 'none'}` +
        `${settings.cameras.length === 0 ? ' (all saved cameras)' : ''}`);
    const where = [];
    if (settings.channel) where.push(instance.channelId && instance.channelId.cameraAlerts ? `<#${instance.channelId.cameraAlerts}>` : '#activity');
    if (settings.dmUserIds.length > 0) where.push(`DM to ${settings.dmUserIds.map(id => `<@${id}>`).join(', ')}`);
    lines.push(`Alerts go to: ${where.length > 0 ? where.join(' and ') : 'nowhere (turn on channel or dm)'}`);
    lines.push(`Same player on the same camera: at most every ${settings.cooldownMinutes} min`);
    lines.push('Teammates are never reported. Rust+ shows cameras only while you are offline in game.');
    return lines.join('\n');
}

module.exports = {
    name: 'cameraalert',

    getData(client, guildId) {
        return new Builder.SlashCommandBuilder()
            .setName('cameraalert')
            .setDescription('Get an alert with the picture when a camera sees a player outside your team')
            .addSubcommand(sub => sub
                .setName('on')
                .setDescription('Turn camera alerts on (or change them)')
                .addBooleanOption(o => o.setName('channel')
                    .setDescription('Post alerts in the camera alerts channel (default: yes)').setRequired(false))
                .addBooleanOption(o => o.setName('dm')
                    .setDescription('Also send alerts to me as a direct message').setRequired(false))
                .addStringOption(o => o.setName('cameras')
                    .setDescription('Camera IDs to watch, separated by commas, or "all" (default: all saved)')
                    .setMaxLength(400).setRequired(false))
                .addIntegerOption(o => o.setName('cooldown')
                    .setDescription('Minutes before the same player on the same camera alerts again (default 10)')
                    .setMinValue(CameraAlerts.MIN_COOLDOWN_MINUTES).setMaxValue(CameraAlerts.MAX_COOLDOWN_MINUTES)
                    .setRequired(false)))
            .addSubcommand(sub => sub
                .setName('off')
                .setDescription('Turn camera alerts off'))
            .addSubcommand(sub => sub
                .setName('status')
                .setDescription('Show camera alert settings'));
    },

    async execute(client, interaction) {
        const guildId = interaction.guildId;
        const verifyId = Math.floor(100000 + Math.random() * 900000);
        client.logInteraction(interaction, verifyId, 'slashCommand');

        if (!await client.validatePermissions(interaction)) return;
        await interaction.deferReply({ ephemeral: true });

        const rustplus = client.rustplusInstances[guildId];
        const instance = client.getInstance(guildId);
        if (!rustplus || !instance.serverList[rustplus.serverId]) {
            const str = client.intlGet(guildId, 'notConnectedToRustServer');
            await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
            return;
        }
        const serverId = rustplus.serverId;
        const sub = interaction.options.getSubcommand();

        if (sub === 'on') {
            const changes = { enabled: true };
            const channel = interaction.options.getBoolean('channel');
            if (channel !== null) changes.channel = channel;
            const cameras = interaction.options.getString('cameras');
            if (cameras !== null) {
                changes.cameras = cameras.trim().toLowerCase() === 'all' ? [] :
                    cameras.split(/[,\s]+/).map(c => c.trim()).filter(Boolean);
            }
            const cooldown = interaction.options.getInteger('cooldown');
            if (cooldown !== null) changes.cooldownMinutes = cooldown;
            CameraAlerts.set(instance, serverId, changes);
            const dm = interaction.options.getBoolean('dm');
            if (dm !== null) CameraAlerts.setDm(instance, serverId, interaction.user.id, dm);
            /* A camera typed here that is not saved yet gets saved, so it can be watched. */
            for (const id of CameraAlerts.get(instance, serverId).cameras) {
                if (!CameraList.list(instance, serverId).some(c => c.id === id)) CameraList.save(instance, serverId, id, {});
            }
            client.setInstance(guildId, instance);
        }
        else if (sub === 'off') {
            CameraAlerts.set(instance, serverId, { enabled: false });
            client.setInstance(guildId, instance);
        }

        if (rustplus.cameraWatcher) rustplus.cameraWatcher.poke();
        if (sub !== 'status') require('../handlers/cameraAlertPanelHandler.js').refresh(client, guildId);
        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'slashCommandValueChange', {
            id: `${verifyId}`,
            value: `cameraalert ${sub}`
        }));
        await client.interactionEditReply(interaction, {
            embeds: [DiscordEmbeds.getEmbed({
                color: '#E8A33D',
                title: '👁️ Camera alerts',
                description: statusText(client, guildId, rustplus, client.getInstance(guildId))
            })]
        });
    },

    statusText
};
