/*
    Copyright (C) 2026 rustplusplus contributors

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

/*
    Keeps the #camera-alerts control panel (discordTools/cameraAlertPanel.js) posted and current, and
    answers its buttons, menus and the "Add camera" modal.
*/

const Discord = require('discord.js');

const CameraAlerts = require('../util/cameraAlerts.js');
const CameraList = require('../util/cameraList.js');
const Panel = require('../discordTools/cameraAlertPanel.js');

const lastAlerts = new Map();   /* guildId -> { at, cameraId, who } */

function serverIdFor(client, guildId) {
    const instance = client.getInstance(guildId);
    const rustplus = client.rustplusInstances ? client.rustplusInstances[guildId] : null;
    const id = rustplus && rustplus.serverId ? rustplus.serverId : instance.activeServer;
    return id && instance.serverList && instance.serverList[id] ? id : null;
}

function panelData(client, guildId) {
    const instance = client.getInstance(guildId);
    const serverId = serverIdFor(client, guildId);
    if (!serverId) return null;
    const rustplus = client.rustplusInstances ? client.rustplusInstances[guildId] : null;
    const connected = Boolean(rustplus && rustplus.isOperational && rustplus.serverId === serverId);
    const watcher = connected && rustplus.cameraWatcher ? rustplus.cameraWatcher.describe() : { state: 'not_connected' };
    return {
        serverId,
        serverTitle: instance.serverList[serverId].title || '',
        settings: CameraAlerts.get(instance, serverId),
        cameras: CameraList.list(instance, serverId),
        state: watcher.state,
        lastScan: watcher.lastScan || null,
        lastAlert: lastAlerts.get(guildId) || null
    };
}

async function fetchPanelMessage(channel, messageId) {
    if (!channel || !messageId) return null;
    try {
        return await channel.messages.fetch(messageId);
    }
    catch (e) {
        return null;
    }
}

/* Post the panel if it is missing, otherwise update it. */
async function ensure(client, guildId) {
    const instance = client.getInstance(guildId);
    const channelId = instance.channelId ? instance.channelId.cameraAlerts : null;
    if (!channelId) return;
    const DiscordTools = require('../discordTools/discordTools.js');
    const channel = DiscordTools.getTextChannelById(guildId, channelId);
    if (!channel) return;

    const content = Panel.build(panelData(client, guildId));
    const message = await fetchPanelMessage(channel, instance.cameraAlertPanelMessageId);
    if (message) {
        try {
            await message.edit(content);
            return;
        }
        catch (e) {
            client.log('CAMERA ALERTS', `Could not update the panel: ${e.message}`, 'warn');
            return;
        }
    }
    try {
        const sent = await channel.send(content);
        const fresh = client.getInstance(guildId);
        fresh.cameraAlertPanelMessageId = sent.id;
        client.setInstance(guildId, fresh);
    }
    catch (e) {
        client.log('CAMERA ALERTS', `Could not post the panel: ${e.message}`, 'error');
    }
}

/* Settings changed somewhere else (WebUI, /cameraalert) or an alert was sent. */
function refresh(client, guildId) {
    ensure(client, guildId).catch(() => { });
}

function noteAlert(client, guildId, alert) {
    lastAlerts.set(guildId, { at: Date.now(), cameraId: alert.cameraId, who: CameraAlerts.describePlayers(alert.players) });
    refresh(client, guildId);
}

async function replyError(interaction, message) {
    const content = { content: message, flags: Discord.MessageFlags.Ephemeral };
    try {
        if (interaction.replied || interaction.deferred) await interaction.followUp(content);
        else await interaction.reply(content);
    }
    catch (e) { /* interaction expired */ }
}

/* Returns true when the interaction belonged to the panel (and was answered). */
async function handle(client, interaction) {
    if (!Panel.isPanelId(interaction.customId)) return false;
    const guildId = interaction.guildId;

    if (interaction.customId === Panel.IDS.add) {
        if (!serverIdFor(client, guildId)) {
            await replyError(interaction, 'Connect to a Rust server first.');
            return true;
        }
        await interaction.showModal(Panel.addCameraModal());
        return true;
    }

    const serverId = serverIdFor(client, guildId);
    if (serverId && interaction.customId !== Panel.IDS.refresh) {
        const instance = client.getInstance(guildId);
        const action = { id: interaction.customId, userId: interaction.user.id, values: interaction.values };
        if (interaction.customId === Panel.IDS.addModal) {
            action.fields = {
                id: interaction.fields.getTextInputValue(Panel.IDS.addId),
                name: interaction.fields.getTextInputValue(Panel.IDS.addName)
            };
        }
        const result = Panel.apply(instance, serverId, action);
        if (result.error) {
            await replyError(interaction, result.error);
            return true;
        }
        if (result.changed) {
            client.setInstance(guildId, instance);
            client.log('CAMERA ALERTS', `Panel: ${interaction.customId} by ${interaction.user.username}.`);
            const rustplus = client.rustplusInstances ? client.rustplusInstances[guildId] : null;
            if (rustplus && rustplus.cameraWatcher) rustplus.cameraWatcher.poke();
        }
    }

    const content = Panel.build(panelData(client, guildId));
    try {
        if (interaction.customId === Panel.IDS.addModal && !(interaction.isFromMessage && interaction.isFromMessage())) {
            await interaction.reply({ content: 'Camera added.', flags: Discord.MessageFlags.Ephemeral });
            refresh(client, guildId);
        }
        else {
            await interaction.update(content);
        }
    }
    catch (e) {
        client.log('CAMERA ALERTS', `Could not answer the panel: ${e.message}`, 'warn');
    }
    return true;
}

module.exports = { handle, ensure, refresh, noteAlert, panelData, serverIdFor };
