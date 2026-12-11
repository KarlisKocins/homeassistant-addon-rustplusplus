/*
    /camera <id>: an HD picture from a Rust+ camera (CCTV, PTZ camera, auto turret or drone).
    The bot subscribes to the camera, waits for one full picture (a few seconds) and renders it
    with the add-on's HD camera renderer (src/structures/CameraFeed.js). The live view with
    controls is in the WebUI (Cameras).

    This program is free software: you can redistribute it and/or modify it under the terms of
    the GNU General Public License as published by the Free Software Foundation, either version 3
    of the License, or (at your option) any later version.
*/

const Builder = require('@discordjs/builders');
const Discord = require('discord.js');

const CameraList = require('../util/cameraList.js');
const Constants = require('../util/constants.js');
const DiscordEmbeds = require('../discordTools/discordEmbeds.js');

const KIND_LABEL = { static: 'CCTV', ptz: 'PTZ camera', turret: 'Auto turret', drone: 'Drone' };

module.exports = {
    name: 'camera',

    getData(client, guildId) {
        return new Builder.SlashCommandBuilder()
            .setName('camera')
            .setDescription(client.intlGet(guildId, 'commandsCameraDesc'))
            .addStringOption(option => option
                .setName('id')
                .setDescription(client.intlGet(guildId, 'commandsCameraIdDesc'))
                .setMaxLength(32)
                .setRequired(true))
            .addBooleanOption(option => option
                .setName('share')
                .setDescription(client.intlGet(guildId, 'commandsCameraShareDesc'))
                .setRequired(false));
    },

    async execute(client, interaction) {
        const rustplus = client.rustplusInstances[interaction.guildId];

        const verifyId = Math.floor(100000 + Math.random() * 900000);
        client.logInteraction(interaction, verifyId, 'slashCommand');

        if (!await client.validatePermissions(interaction)) return;
        const share = interaction.options.getBoolean('share') === true;
        await interaction.deferReply({ ephemeral: !share });

        if (!rustplus || !rustplus.isOperational || !rustplus.cameraFeed) {
            const str = client.intlGet(interaction.guildId, 'notConnectedToRustServer');
            await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
            client.log(client.intlGet(null, 'warningCap'), str);
            return;
        }

        const cameraId = interaction.options.getString('id').trim();
        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'slashCommandValueChange', {
            id: `${verifyId}`,
            value: cameraId
        }));

        let shot;
        try {
            const CameraList = require('../util/cameraList.js');
            const instance = client.getInstance(interaction.guildId);
            shot = await rustplus.cameraFeed.snapshot(cameraId, {
                premium: CameraList.premium(instance, rustplus.serverId)
            });
        }
        catch (e) {
            await client.interactionEditReply(interaction,
                DiscordEmbeds.getActionInfoEmbed(1, `${cameraId}: ${e.message}`));
            return;
        }

        const instance = client.getInstance(interaction.guildId);
        if (CameraList.save(instance, rustplus.serverId, shot.info.cameraId, { kind: shot.info.kind, used: true })) {
            client.setInstance(interaction.guildId, instance);
        }
        const saved = CameraList.list(instance, rustplus.serverId).find(c => c.id === shot.info.cameraId);
        const title = saved && saved.name ? `${saved.name} (${shot.info.cameraId})` : shot.info.cameraId;

        const lines = [`${KIND_LABEL[shot.info.kind] || 'Camera'} · <t:${Math.floor(Date.now() / 1000)}:R>`];
        if (shot.players.length > 0) lines.push(`In view: ${shot.players.slice(0, 10).join(', ')}`);

        const fileName = 'camera.png';
        const file = new Discord.AttachmentBuilder(shot.png, { name: fileName });
        await client.interactionEditReply(interaction, {
            embeds: [DiscordEmbeds.getEmbed({
                color: Constants.COLOR_DEFAULT,
                title: title,
                description: lines.join('\n'),
                image: `attachment://${fileName}`,
                footer: { text: instance.serverList[rustplus.serverId].title }
            })],
            files: [file]
        });
    },
};
