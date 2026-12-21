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
const Path = require('path');

const Constants = require('../util/constants.js');
const Client = require('../../index.js');
const DiscordButtons = require('./discordButtons.js');
const DiscordEmbeds = require('./discordEmbeds.js');
const DiscordSelectMenus = require('./discordSelectMenus.js');
const DiscordTools = require('./discordTools.js');
const Scrape = require('../util/scrape.js');
const UpkeepCard = require('./upkeepCard.js');
const StorageCard = require('./storageCard.js');
const RecipeCard = require('./recipeCard.js');
const RecipeView = require('../util/recipeView.js');
const StorageView = require('../util/storageView.js');
const ItemIcons = require('../util/itemIcons.js');
const UpkeepView = require('../util/upkeepView.js');

/* Device panels: pending refreshes and what each panel message last showed. */
const devicePanelTimers = new Map();
const devicePanelSignatures = new Map();

/* guild:server:entity -> fingerprint of the storage monitor message as last sent. */
const storageEditThrottle = require('../util/editThrottle.js').create(60 * 1000);
const storageMessageShown = new Map();

module.exports = {
    sendMessage: async function (guildId, content, messageId, channelId, interaction = null, trace = {}) {
        if (interaction) {
            /* A Message comes back only when an old embed card was re-sent as Components V2. */
            const result = await Client.client.interactionUpdate(interaction, content);
            return result instanceof Discord.Message ? result : undefined;
        }

        trace.step = 'Discord fetch message';
        const fetched = {};
        let message = messageId !== null && messageId !== undefined ?
            await DiscordTools.getMessageById(guildId, channelId, messageId, fetched) : undefined;
        if (fetched.failed) {
            /* Could not read the message (not "it was deleted"): keep it, try again later. */
            return undefined;
        }

        if (message !== undefined) {
            trace.step = 'Discord edit message';
            return await Client.client.messageEdit(message, content);
        }
        else {
            const channel = DiscordTools.getTextChannelById(guildId, channelId);

            if (!channel) {
                Client.client.log(Client.client.intlGet(null, 'errorCap'),
                    Client.client.intlGet(null, 'couldNotGetChannelWithId', { id: channelId }), 'error');
                return;
            }

            trace.step = 'Discord send message';
            if (messageId) {
                Client.client.log('INFO', `Message ${messageId} in channel ${channelId} is gone; posting it again.`);
            }
            return await Client.client.messageSend(channel, content);
        }
    },

    sendServerMessage: async function (guildId, serverId, state = null, interaction = null) {
        const instance = Client.client.getInstance(guildId);
        const server = instance.serverList[serverId];

        const content = {
            embeds: [await DiscordEmbeds.getServerEmbed(guildId, serverId)],
            components: DiscordButtons.getServerButtons(guildId, serverId, state)
        }

        const message = await module.exports.sendMessage(guildId, content, server.messageId,
            instance.channelId.servers, interaction);

        if (message) {
            instance.serverList[serverId].messageId = message.id;
            Client.client.setInstance(guildId, instance);
        }
    },

    sendTrackerMessage: async function (guildId, trackerId, interaction = null) {
        const instance = Client.client.getInstance(guildId);
        const tracker = instance.trackers[trackerId];

        const content = {
            embeds: [DiscordEmbeds.getTrackerEmbed(guildId, trackerId)],
            components: DiscordButtons.getTrackerButtons(guildId, trackerId)
        }

        const message = await module.exports.sendMessage(guildId, content, tracker.messageId,
            instance.channelId.trackers, interaction);

        if (message) {
            instance.trackers[trackerId].messageId = message.id;
            Client.client.setInstance(guildId, instance);
        }
    },

    /* The full card of one Smart Switch (embed, auto mode menu, buttons), shown from the panel's ⚙ menu. */
    getSmartSwitchCardContent: function (guildId, serverId, entityId) {
        const instance = Client.client.getInstance(guildId);
        const entity = instance.serverList[serverId].switches[entityId];

        return {
            embeds: [entity.reachable ?
                DiscordEmbeds.getSmartSwitchEmbed(guildId, serverId, entityId) :
                DiscordEmbeds.getNotFoundSmartDeviceEmbed(guildId, serverId, entityId, 'switches')],
            components: [
                DiscordSelectMenus.getSmartSwitchSelectMenu(guildId, serverId, entityId),
                DiscordButtons.getSmartSwitchButtons(guildId, serverId, entityId)
            ],
            files: [
                new Discord.AttachmentBuilder(Path.join(__dirname, '..', `resources/images/electrics/${entity.image}`))
            ]
        };
    },

    /*
        A Smart Switch changed. Switches live in the #switches panel now: without an interaction the
        panel is refreshed (batched); from a panel button that panel page is updated in place; from a
        switch's own card (opened with ⚙) the card is updated and the panel refreshed.
    */
    sendSmartSwitchMessage: async function (guildId, serverId, entityId, interaction = null) {
        await module.exports.updateDevicePanelsFor(guildId, serverId, 'switches', interaction, () =>
            module.exports.getSmartSwitchCardContent(guildId, serverId, entityId),
            () => Boolean((Client.client.getInstance(guildId).serverList[serverId] || { switches: {} })
                .switches[entityId]));
    },

    sendSmartAlarmMessage: async function (guildId, serverId, entityId, interaction = null) {
        const instance = Client.client.getInstance(guildId);
        const entity = instance.serverList[serverId].alarms[entityId];

        const content = {
            embeds: [entity.reachable ?
                DiscordEmbeds.getSmartAlarmEmbed(guildId, serverId, entityId) :
                DiscordEmbeds.getNotFoundSmartDeviceEmbed(guildId, serverId, entityId, 'alarms')],
            components: [DiscordButtons.getSmartAlarmButtons(guildId, serverId, entityId),
                require('./discordSelectMenus.js').getSmartAlarmModeSelectMenu(guildId, serverId, entityId)],
            files: [new Discord.AttachmentBuilder(
                Path.join(__dirname, '..', `resources/images/electrics/${entity.image}`))]
        }

        const message = await module.exports.sendMessage(guildId, content, entity.messageId,
            instance.channelId.alarms, interaction);

        if (message) {
            instance.serverList[serverId].alarms[entityId].messageId = message.id;
            Client.client.setInstance(guildId, instance);
        }
    },

    /* The in-game style upkeep card of a Tool Cupboard as upkeep.png, or null when it can't be read. */
    getUpkeepCardFile: async function (guildId, serverId, entityId) {
        const rustplus = Client.client.rustplusInstances[guildId];
        if (!rustplus || rustplus.serverId !== serverId || !rustplus.storageMonitors) return null;
        const instance = Client.client.getInstance(guildId);
        const data = UpkeepView.cardData(instance.serverList[serverId].storageMonitors[entityId],
            rustplus.storageMonitors[entityId]);
        if (!data) return null;
        try {
            const buffer = await UpkeepCard.render(data, {
                title: Client.client.intlGet(guildId, 'upkeepCardTitle'),
                contents: Client.client.intlGet(guildId, 'upkeepCardContents'),
                protectedFor: Client.client.intlGet(guildId, 'upkeepCardProtected', { time: '{time}' }),
                lasts: Client.client.intlGet(guildId, 'upkeepCardLasts', { time: '{time}' }),
                inCupboard: Client.client.intlGet(guildId, 'upkeepCardInCupboard', { count: '{count}' }),
                firstOut: Client.client.intlGet(guildId, 'upkeepCardFirstOut'),
                decaying: Client.client.intlGet(guildId, 'upkeepCardDecaying'),
                learning: Client.client.intlGet(guildId, 'upkeepCardLearning'),
                notUsed: Client.client.intlGet(guildId, 'upkeepCardNotUsed'),
                usedNote: Client.client.intlGet(guildId, 'upkeepCardUsedNote')
            });
            return new Discord.AttachmentBuilder(buffer, { name: 'upkeep.png' });
        }
        catch (e) {
            Client.client.log(Client.client.intlGet(null, 'errorCap'), `Upkeep card: ${e.message}`, 'error');
            return null;
        }
    },

    /*
        A box (not a TC) drawn like the in-game loot window as storage.png, or null when it can't be
        read or drawn. Also notes what changed in it since it last changed (StorageView.recordChange).
    */
    getStorageCardFile: async function (guildId, serverId, entityId) {
        const rustplus = Client.client.rustplusInstances[guildId];
        if (!rustplus || rustplus.serverId !== serverId || !rustplus.storageMonitors) return null;
        const state = rustplus.storageMonitors[entityId];
        if (!state || !state.capacity) return null;
        try {
            const tracked = StorageView.recordChange(StorageView.boxKey(guildId, serverId, entityId), state.items);
            const data = StorageView.cardData(state, (itemId) => Client.client.items.items[itemId], tracked);
            if (!data) return null;
            const shortnames = [...data.slots, ...data.removed].map(slot => slot.shortname).filter(Boolean);
            const icons = await ItemIcons.iconPaths(shortnames);
            const buffer = await StorageCard.render(data, icons, {
                blueprint: Client.client.intlGet(guildId, 'storageCardBlueprint'),
                more: Client.client.intlGet(guildId, 'storageCardMore', { count: '{count}' })
            });
            return new Discord.AttachmentBuilder(buffer, { name: 'storage.png' });
        }
        catch (e) {
            Client.client.log(Client.client.intlGet(null, 'errorCap'), `Storage card: ${e.message}`, 'error');
            return null;
        }
    },

    /*
        What the storage monitor message shows, as a string: the saved monitor (without fields that
        change every round but are not shown) and its live Rust+ state.
    */
    storageMonitorFingerprint: function (entity, state) {
        const shown = { ...entity };
        delete shown.messageId;
        delete shown.upkeepHistory;
        delete shown.lastRunwayHours;
        return JSON.stringify({ shown, state: state || null });
    },

    sendStorageMonitorMessage: async function (guildId, serverId, entityId, interaction = null, trace = {}) {
        let instance = Client.client.getInstance(guildId);
        const entity = instance.serverList[serverId].storageMonitors[entityId];

        /* The polling loop calls this every 5 minutes. Editing a message re-uploads its pictures,
           and Discord sometimes left those edits hanging, so edit only when something shown changed. */
        const rustplus = Client.client.rustplusInstances ? Client.client.rustplusInstances[guildId] : null;
        const key = `${guildId}:${serverId}:${entityId}`;
        const fingerprint = module.exports.storageMonitorFingerprint(entity,
            rustplus && rustplus.storageMonitors ? rustplus.storageMonitors[entityId] : null);
        if (!interaction && entity.messageId && storageMessageShown.get(key) === fingerprint) {
            trace.step = 'unchanged';
            return;
        }
        /* Rust+ sends a Tool Cupboard update every time upkeep is taken from it, several a second at
           times (Dec 2026: Discord refused the resulting edits with 429). Edit a message at most once
           a minute; a call inside that minute leaves one catch-up edit for the end of it. */
        if (!interaction && entity.messageId) {
            const wait = storageEditThrottle.wait(key);
            if (wait > 0) {
                trace.step = 'throttled';
                storageEditThrottle.later(key, wait, () => module.exports
                    .sendStorageMonitorMessage(guildId, serverId, entityId).catch(() => { }));
                return;
            }
            storageEditThrottle.started(key);
        }

        trace.step = 'card picture';
        const upkeepCard = entity.reachable && entity.type === 'toolCupboard' ?
            await module.exports.getUpkeepCardFile(guildId, serverId, entityId) : null;
        const storageCard = entity.reachable && entity.type !== 'toolCupboard' ?
            await module.exports.getStorageCardFile(guildId, serverId, entityId) : null;
        const card = upkeepCard ? 'upkeep' : storageCard ? 'storage' : false;

        const content = {
            embeds: [entity.reachable ?
                DiscordEmbeds.getStorageMonitorEmbed(guildId, serverId, entityId, card) :
                DiscordEmbeds.getNotFoundSmartDeviceEmbed(guildId, serverId, entityId, 'storageMonitors')],
            components: [entity.type === 'toolCupboard' ?
                DiscordButtons.getStorageMonitorToolCupboardButtons(guildId, serverId, entityId) :
                DiscordButtons.getStorageMonitorContainerButton(guildId, serverId, entityId)],
            files: [
                new Discord.AttachmentBuilder(
                    Path.join(__dirname, '..', `resources/images/electrics/${entity.image}`)),
                ...(upkeepCard ? [upkeepCard] : []),
                ...(storageCard ? [storageCard] : [])],
            ...(card ? { imageFirst: true } : {})
        }

        instance = Client.client.getInstance(guildId);

        trace.step = 'Discord message';
        const message = await module.exports.sendMessage(guildId, content, entity.messageId,
            instance.channelId.storageMonitors, interaction, trace);
        trace.step = 'done';

        if (message) {
            storageMessageShown.set(key, fingerprint);
            instance.serverList[serverId].storageMonitors[entityId].messageId = message.id;
            Client.client.setInstance(guildId, instance);
        }
    },

    getSmartSwitchGroupCardContent: function (guildId, serverId, groupId) {
        const instance = Client.client.getInstance(guildId);
        const group = instance.serverList[serverId].switchGroups[groupId];

        return {
            embeds: [DiscordEmbeds.getSmartSwitchGroupEmbed(guildId, serverId, groupId)],
            components: DiscordButtons.getSmartSwitchGroupButtons(guildId, serverId, groupId),
            files: [new Discord.AttachmentBuilder(
                Path.join(__dirname, '..', `resources/images/electrics/${group.image}`))]
        };
    },

    /* A switch group changed: same routing as sendSmartSwitchMessage, for the #switchgroups panel. */
    sendSmartSwitchGroupMessage: async function (guildId, serverId, groupId, interaction = null) {
        await module.exports.updateDevicePanelsFor(guildId, serverId, 'groups', interaction, () =>
            module.exports.getSmartSwitchGroupCardContent(guildId, serverId, groupId),
            () => Boolean((Client.client.getInstance(guildId).serverList[serverId] || { switchGroups: {} })
                .switchGroups[groupId]));
    },

    /* Shared routing of sendSmartSwitchMessage and sendSmartSwitchGroupMessage. */
    updateDevicePanelsFor: async function (guildId, serverId, kind, interaction, cardContent, exists) {
        if (interaction && !module.exports.isPanelMessage(interaction.message)) {
            if (exists()) await Client.client.interactionUpdate(interaction, cardContent());
            module.exports.refreshDevicePanels(guildId, serverId, kind);
            return;
        }
        if (interaction) {
            await module.exports.updatePanelFromInteraction(guildId, serverId, kind, interaction);
            return;
        }
        module.exports.refreshDevicePanels(guildId, serverId, kind);
    },

    /*
        A button or menu was used for a device that no longer exists. On a panel the panel is
        refreshed; on a device card opened from ⚙ (only the asker sees it) the card says so; an
        old-style card in the channel is deleted as before.
    */
    answerStaleDeviceInteraction: async function (interaction, guildId, serverId, kind) {
        if (module.exports.isPanelMessage(interaction.message)) {
            await interaction.deferUpdate().catch(() => { });
            module.exports.refreshDevicePanels(guildId, serverId, kind);
            return;
        }
        if (interaction.message && interaction.message.flags &&
            interaction.message.flags.has(Discord.MessageFlags.Ephemeral)) {
            await module.exports.closeDeviceCard(interaction, Client.client.intlGet(guildId, 'panelDeviceGone'));
            return;
        }
        await interaction.message.delete().catch(() => { });
    },

    /* Replace a device card opened from ⚙ by a short text (after a delete, or when the device is gone). */
    closeDeviceCard: async function (interaction, text) {
        if (module.exports.isComponentsV2(interaction.message)) {
            await Client.client.interactionUpdate(interaction, {
                components: [new Discord.TextDisplayBuilder().setContent(text)],
                attachments: [], files: [], flags: Discord.MessageFlags.IsComponentsV2
            });
            return;
        }
        await Client.client.interactionUpdate(interaction, {
            content: text, embeds: [], components: [], attachments: [], files: []
        });
    },

    isComponentsV2: function (message) {
        return Boolean(message && message.flags && message.flags.has(Discord.MessageFlags.IsComponentsV2));
    },

    /* A #switches or #switchgroups panel page; device cards opened from ⚙ are Components V2 too, but ephemeral. */
    isPanelMessage: function (message) {
        return module.exports.isComponentsV2(message) && !message.flags.has(Discord.MessageFlags.Ephemeral);
    },

    /* Forget what the panels last showed, so the next refresh re-sends them (after a channel was cleared). */
    resetDevicePanelCache: function (guildId) {
        for (const key of [...devicePanelSignatures.keys()]) {
            if (key.startsWith(`${guildId}:`)) devicePanelSignatures.delete(key);
        }
    },

    /* Make the next refresh edit this panel message even if its content did not change. */
    forgetPanelMessage: function (guildId, messageId) {
        devicePanelSignatures.delete(`${guildId}:${messageId}`);
    },

    /* Refresh a server's panel soon; changes within 1.5 seconds (auto-night at dusk) make one edit. */
    refreshDevicePanels: function (guildId, serverId, kind) {
        const key = `${guildId}:${serverId}:${kind}`;
        if (devicePanelTimers.has(key)) return;
        devicePanelTimers.set(key, setTimeout(async () => {
            devicePanelTimers.delete(key);
            try {
                await module.exports.sendDevicePanels(guildId, serverId, kind);
            }
            catch (e) {
                Client.client.log(Client.client.intlGet(null, 'errorCap'), `Device panel: ${e.message}`, 'error');
            }
        }, 1500));
    },

    sendDevicePanels: async function (guildId, serverId, kind) {
        const DevicePanels = require('./devicePanels.js');
        const instance = Client.client.getInstance(guildId);
        const server = instance.serverList[serverId];
        if (!server) return;

        const isSwitches = kind === 'switches';
        const channelId = isSwitches ? instance.channelId.switches : instance.channelId.switchGroups;
        const devices = isSwitches ? server.switches : server.switchGroups;
        const idsKey = isSwitches ? 'switchPanelMessageIds' : 'groupPanelMessageIds';

        /* One-time move from the old one-card-per-device messages. */
        for (const device of Object.values(devices || {})) {
            if (device.messageId) {
                await DiscordTools.deleteMessageById(guildId, channelId, device.messageId);
                device.messageId = null;
            }
        }

        const pages = isSwitches ? DevicePanels.buildSwitchPages(Client.client, guildId, serverId) :
            DevicePanels.buildGroupPages(Client.client, guildId, serverId);
        const oldIds = Array.isArray(server[idsKey]) ? server[idsKey] : [];
        const newIds = [];

        for (let i = 0; i < pages.length; i++) {
            const id = oldIds[i] || null;
            const signature = JSON.stringify(pages[i].components.map(c => c.toJSON()));
            const cached = id ? devicePanelSignatures.get(`${guildId}:${id}`) : null;
            if (cached && cached.signature === signature && Date.now() - cached.at < 60 * 1000) {
                newIds.push(id);
                continue;
            }
            const message = await module.exports.sendMessage(guildId, pages[i], id, channelId);
            if (!message) {
                if (id) newIds.push(id);
                continue;
            }
            devicePanelSignatures.set(`${guildId}:${message.id}`, { signature: signature, at: Date.now() });
            newIds.push(message.id);
        }
        for (const id of oldIds.slice(pages.length)) {
            if (id && !newIds.includes(id)) await DiscordTools.deleteMessageById(guildId, channelId, id);
        }

        const fresh = Client.client.getInstance(guildId);
        if (fresh.serverList[serverId]) {
            for (const device of Object.values((isSwitches ? fresh.serverList[serverId].switches :
                fresh.serverList[serverId].switchGroups) || {})) {
                device.messageId = null;
            }
            fresh.serverList[serverId][idsKey] = newIds;
            Client.client.setInstance(guildId, fresh);
        }
    },

    /* A button on a panel page was used: update that page as the interaction's answer. */
    updatePanelFromInteraction: async function (guildId, serverId, kind, interaction) {
        const DevicePanels = require('./devicePanels.js');
        const instance = Client.client.getInstance(guildId);
        const server = instance.serverList[serverId];
        const idsKey = kind === 'switches' ? 'switchPanelMessageIds' : 'groupPanelMessageIds';
        const ids = server && Array.isArray(server[idsKey]) ? server[idsKey] : [];
        const index = ids.indexOf(interaction.message.id);

        if (server && index !== -1) {
            const pages = kind === 'switches' ? DevicePanels.buildSwitchPages(Client.client, guildId, serverId) :
                DevicePanels.buildGroupPages(Client.client, guildId, serverId);
            if (index < pages.length) {
                await Client.client.interactionUpdate(interaction, pages[index]);
                devicePanelSignatures.set(`${guildId}:${interaction.message.id}`, {
                    signature: JSON.stringify(pages[index].components.map(c => c.toJSON())),
                    at: Date.now()
                });
            }
            else if (!interaction.replied && !interaction.deferred) {
                await interaction.deferUpdate().catch(() => { });
            }
        }
        else if (!interaction.replied && !interaction.deferred) {
            await interaction.deferUpdate().catch(() => { });
        }
        module.exports.refreshDevicePanels(guildId, serverId, kind);
    },

    sendStorageMonitorRecycleMessage: async function (guildId, serverId, entityId, items) {
        const instance = Client.client.getInstance(guildId);
        const card = items['recycler'] && items['recycler'].length > 0 ?
            await module.exports.getRecipeCardFile(lookup => RecipeView.recycled(lookup, items['recycler'])) : null;

        const content = {
            embeds: [DiscordEmbeds.getStorageMonitorRecycleEmbed(guildId, serverId, entityId, items, card !== null)],
            components: [DiscordButtons.getRecycleDeleteButton()],
            files: [new Discord.AttachmentBuilder(
                Path.join(__dirname, '..', 'resources/images/electrics/recycler.png')),
            ...(card ? [card] : [])]
        }

        return await module.exports.sendMessage(guildId, content, null, instance.channelId.storageMonitors);
    },

    sendDecayingNotificationMessage: async function (guildId, serverId, entityId) {
        const instance = Client.client.getInstance(guildId);
        const entity = instance.serverList[serverId].storageMonitors[entityId];

        const content = {
            embeds: [DiscordEmbeds.getDecayingNotificationEmbed(guildId, serverId, entityId)],
            files: [new Discord.AttachmentBuilder(
                Path.join(__dirname, '..', `resources/images/electrics/${entity.image}`))],
            content: entity.everyone ? '@everyone' : ''
        }

        await module.exports.sendMessage(guildId, content, null, instance.channelId.activity);
    },

    sendUpkeepAlertMessage: async function (guildId, serverId, entityId, hours) {
        const instance = Client.client.getInstance(guildId);
        const entity = instance.serverList[serverId].storageMonitors[entityId];

        const content = {
            embeds: [DiscordEmbeds.getUpkeepAlertEmbed(guildId, serverId, entityId, hours)],
            files: [new Discord.AttachmentBuilder(
                Path.join(__dirname, '..', `resources/images/electrics/${entity.image}`))],
            content: entity.everyone ? '@everyone' : ''
        }

        await module.exports.sendMessage(guildId, content, null, instance.channelId.activity);
    },

    sendStorageMonitorDisconnectNotificationMessage: async function (guildId, serverId, entityId) {
        const instance = Client.client.getInstance(guildId);
        const entity = instance.serverList[serverId].storageMonitors[entityId];

        const content = {
            embeds: [DiscordEmbeds.getStorageMonitorDisconnectNotificationEmbed(guildId, serverId, entityId)],
            files: [new Discord.AttachmentBuilder(
                Path.join(__dirname, '..', `resources/images/electrics/${entity.image}`))],
            content: entity.everyone ? '@everyone' : ''
        }

        await module.exports.sendMessage(guildId, content, null, instance.channelId.activity);
    },

    sendStorageMonitorNotFoundMessage: async function (guildId, serverId, entityId) {
        const instance = Client.client.getInstance(guildId);
        const entity = instance.serverList[serverId].storageMonitors[entityId];

        const content = {
            embeds: [await DiscordEmbeds.getStorageMonitorNotFoundEmbed(guildId, serverId, entityId)],
            files: [new Discord.AttachmentBuilder(
                Path.join(__dirname, '..', `resources/images/electrics/${entity.image}`))],
            content: entity.everyone ? '@everyone' : ''
        }

        await module.exports.sendMessage(guildId, content, null, instance.channelId.activity);
    },

    sendSmartSwitchNotFoundMessage: async function (guildId, serverId, entityId) {
        const instance = Client.client.getInstance(guildId);
        const entity = instance.serverList[serverId].switches[entityId];

        const content = {
            embeds: [await DiscordEmbeds.getSmartSwitchNotFoundEmbed(guildId, serverId, entityId)],
            files: [new Discord.AttachmentBuilder(
                Path.join(__dirname, '..', `resources/images/electrics/${entity.image}`))]
        }

        await module.exports.sendMessage(guildId, content, null, instance.channelId.activity);
    },

    sendSmartAlarmNotFoundMessage: async function (guildId, serverId, entityId) {
        const instance = Client.client.getInstance(guildId);
        const entity = instance.serverList[serverId].alarms[entityId];

        const content = {
            embeds: [await DiscordEmbeds.getSmartAlarmNotFoundEmbed(guildId, serverId, entityId)],
            files: [new Discord.AttachmentBuilder(
                Path.join(__dirname, '..', `resources/images/electrics/${entity.image}`))],
            content: entity.everyone ? '@everyone' : ''
        }

        await module.exports.sendMessage(guildId, content, null, instance.channelId.activity);
    },

    sendSmartAlarmTriggerMessage: async function (guildId, serverId, entityId) {
        const instance = Client.client.getInstance(guildId);
        const entity = instance.serverList[serverId].alarms[entityId];

        const content = {
            embeds: [await DiscordEmbeds.getAlarmEmbed(guildId, serverId, entityId)],
            files: [new Discord.AttachmentBuilder(
                Path.join(__dirname, '..', `resources/images/electrics/${entity.image}`))],
            content: entity.everyone ? '@everyone' : ''
        }

        await module.exports.sendMessage(guildId, content, null, instance.channelId.activity);
    },

    sendServerChangeStateMessage: async function (guildId, serverId, state) {
        const instance = Client.client.getInstance(guildId);

        const content = {
            embeds: [DiscordEmbeds.getServerChangedStateEmbed(guildId, serverId, state)]
        }

        await module.exports.sendMessage(guildId, content, null, instance.channelId.activity);
    },

    sendServerWipeDetectedMessage: async function (guildId, serverId) {
        const instance = Client.client.getInstance(guildId);

        const content = {
            embeds: [DiscordEmbeds.getServerWipeDetectedEmbed(guildId, serverId)],
            files: [new Discord.AttachmentBuilder(
                Path.join(__dirname, '..', '..', `maps/${guildId}_map_full.png`))],
            content: instance.generalSettings.mapWipeNotifyEveryone ? '@everyone' : ''
        }

        await module.exports.sendMessage(guildId, content, null, instance.channelId.activity);
    },

    sendServerConnectionInvalidMessage: async function (guildId, serverId) {
        const instance = Client.client.getInstance(guildId);

        const content = {
            embeds: [DiscordEmbeds.getServerConnectionInvalidEmbed(guildId, serverId)]
        }

        await module.exports.sendMessage(guildId, content, null, instance.channelId.activity);
    },

    /* The map in #information: a Components V2 card with the map as a media gallery. */
    getInformationMapContent: function (guildId) {
        const instance = Client.client.getInstance(guildId);
        const rustplus = Client.client.rustplusInstances ? Client.client.rustplusInstances[guildId] : null;
        const server = rustplus && instance.serverList ? instance.serverList[rustplus.serverId] : null;
        const file = `${guildId}_map_full.png`;

        let title = `### 🗺️ ${Client.client.intlGet(guildId, 'map')}`;
        if (server && server.title) title += ` · ${Discord.escapeMarkdown(`${server.title}`)}`;

        const container = new Discord.ContainerBuilder()
            .setAccentColor(Discord.resolveColor(Constants.COLOR_DEFAULT))
            .addTextDisplayComponents(new Discord.TextDisplayBuilder().setContent(title))
            .addMediaGalleryComponents(new Discord.MediaGalleryBuilder()
                .addItems(new Discord.MediaGalleryItemBuilder().setURL(`attachment://${file}`)))
            .addTextDisplayComponents(new Discord.TextDisplayBuilder()
                .setContent(`-# <t:${Math.floor(Date.now() / 1000)}:R>`));

        return {
            components: [container],
            files: [new Discord.AttachmentBuilder(Path.join(__dirname, '..', '..', 'maps', file), { name: file })],
            attachments: [],
            flags: Discord.MessageFlags.IsComponentsV2,
            allowedMentions: { parse: [] }
        };
    },

    /* Map messages were plain attachments: re-send those once as the new card. */
    sendMapContent: async function (guildId, messageId, channelId) {
        let id = messageId;
        if (id) {
            const old = await DiscordTools.getMessageById(guildId, channelId, id);
            if (old && !module.exports.isComponentsV2(old)) {
                await old.delete().catch(() => { });
                id = null;
            }
        }
        return await module.exports.sendMessage(guildId, module.exports.getInformationMapContent(guildId), id,
            channelId);
    },

    sendInformationMapMessage: async function (guildId) {
        const instance = Client.client.getInstance(guildId);

        const message = await module.exports.sendMapContent(guildId, instance.informationMessageId.map,
            instance.channelId.information);

        if (message) {
            instance.informationMessageId.map = message.id;
            Client.client.setInstance(guildId, instance);
        }
    },

    sendActivityNotificationMessage: async function (guildId, serverId, color, text, steamId, title = null, everyone = false) {
        const instance = Client.client.getInstance(guildId);

        let png = null;
        if (steamId !== null) {
            png = await Scrape.scrapeSteamProfilePicture(Client.client, steamId);
        }
        const content = {
            embeds: [DiscordEmbeds.getActivityNotificationEmbed(guildId, serverId, color, text, steamId, png, title)]
        }

        if (everyone) {
            content.content = '@everyone';
        }

        await module.exports.sendMessage(guildId, content, null, instance.channelId.activity);
    },

    sendTeamChatMessage: async function (guildId, message) {
        const instance = Client.client.getInstance(guildId);

        /* As the player (name and Steam avatar) through a webhook when allowed, else as an embed. */
        const TeamChatWebhook = require('./teamChatWebhook.js');
        const channel = DiscordTools.getTextChannelById(guildId, instance.channelId.teamchat);
        if (channel && await TeamChatWebhook.send(Client.client, channel, message)) return;

        let color = Constants.COLOR_TEAMCHAT_DEFAULT;
        if (instance.teamChatColors.hasOwnProperty(message.steamId)) {
            color = instance.teamChatColors[message.steamId];
        }

        const content = {
            embeds: [DiscordEmbeds.getEmbed({
                color: color,
                description: `**${message.name}**: ${message.message}`
            })],
            /* The chat history sync (StatisticsTracker) reads these embeds back. */
            classicEmbed: true
        }

        if (message.message.includes('@everyone')) {
            content.content = '@everyone';
        }

        await module.exports.sendMessage(guildId, content, null, instance.channelId.teamchat);
    },

    /* rustplus_browser: the answer to an in-game command, posted in the Discord team chat channel
       instead of the game (util/inGameChatPolicy.js). */
    sendInGameCommandAnswerMessage: async function (guildId, command, text) {
        const instance = Client.client.getInstance(guildId);
        const asked = command && command.command ? `**${command.name || '?'}**: ${command.command}\n` : '';
        const content = {
            embeds: [DiscordEmbeds.getEmbed({
                color: Constants.COLOR_TEAMCHAT_DEFAULT,
                description: `${asked}${text}`,
                footer: { text: Client.client.intlGet(guildId, 'inGameAnswerInDiscord') }
            })]
        };
        await module.exports.sendMessage(guildId, content, null, instance.channelId.teamchat);
    },

    sendTTSMessage: async function (guildId, name, text) {
        const instance = Client.client.getInstance(guildId);

        const content = {
            content: Client.client.intlGet(guildId, 'userSaid', { user: name, text: text }),
            tts: true
        }

        await module.exports.sendMessage(guildId, content, null, instance.channelId.teamchat);
    },

    sendUpdateMapInformationMessage: async function (rustplus) {
        const instance = Client.client.getInstance(rustplus.guildId);

        const message = await module.exports.sendMapContent(rustplus.guildId,
            instance.informationMessageId.map, instance.channelId.information);

        if (message && message.id !== instance.informationMessageId.map) {
            instance.informationMessageId.map = message.id;
            Client.client.setInstance(rustplus.guildId, instance);
        }
    },

    /*
        The Base HQ board in #information. Skips the edit when nothing changed (the board uses
        client-side timestamps), but re-sends at least every 10 minutes so a deleted message
        comes back. With an interaction (the Refresh button) it updates that message.
    */
    sendBaseHqMessage: async function (rustplus, interaction = null, force = false) {
        const BaseHq = require('./baseHq.js');
        const instance = Client.client.getInstance(rustplus.guildId);

        const content = BaseHq.build(Client.client, rustplus);
        if (!content) return;

        const signature = JSON.stringify(content.components.map(c => c.toJSON()));
        const now = Date.now();
        if (!interaction && !force && rustplus.baseHqSignature === signature &&
            now - (rustplus.baseHqSentAt || 0) < 10 * 60 * 1000) {
            return;
        }

        const message = await module.exports.sendMessage(rustplus.guildId, content,
            instance.informationMessageId.hq, instance.channelId.information, interaction);
        rustplus.baseHqSignature = signature;
        rustplus.baseHqSentAt = now;

        if (!interaction && message && message.id !== instance.informationMessageId.hq) {
            instance.informationMessageId.hq = message.id;
            Client.client.setInstance(rustplus.guildId, instance);
        }
    },

    sendUpdateBattlemetricsOnlinePlayersInformationMessage: async function (rustplus, battlemetricsId) {
        const instance = Client.client.getInstance(rustplus.guildId);

        const content = {
            embeds: [DiscordEmbeds.getUpdateBattlemetricsOnlinePlayersInformationEmbed(rustplus, battlemetricsId)]
        }

        const message = await module.exports.sendMessage(rustplus.guildId, content,
            instance.informationMessageId.battlemetricsPlayers, instance.channelId.information);

        if (message && message.id !== instance.informationMessageId.battlemetricsPlayers) {
            instance.informationMessageId.battlemetricsPlayers = message.id;
            Client.client.setInstance(rustplus.guildId, instance);
        }
    },

    sendDiscordCommandResponseMessage: async function (rustplus, client, message, response) {
        const content = {
            embeds: [DiscordEmbeds.getDiscordCommandResponseEmbed(rustplus, response)]
        }

        await client.messageReply(message, content);
    },

    sendCredentialsShowMessage: async function (interaction) {
        const content = {
            embeds: [await DiscordEmbeds.getCredentialsShowEmbed(interaction.guildId)],
            ephemeral: true
        }

        await Client.client.interactionEditReply(interaction, content);
    },

    sendHelpMessage: async function (interaction) {
        const content = {
            embeds: [DiscordEmbeds.getHelpEmbed(interaction.guildId)],
            components: DiscordButtons.getHelpButtons(),
            ephemeral: true
        }

        await Client.client.interactionReply(interaction, content);
    },

    sendCctvMessage: async function (interaction, monument, cctvCodes, dynamic) {
        const content = {
            embeds: [DiscordEmbeds.getCctvEmbed(interaction.guildId, monument, cctvCodes, dynamic)],
            ephemeral: true
        }

        await Client.client.interactionReply(interaction, content);
    },

    sendUptimeMessage: async function (interaction, uptime) {
        const content = {
            embeds: [DiscordEmbeds.getUptimeEmbed(interaction.guildId, uptime)],
            ephemeral: true
        }

        await Client.client.interactionEditReply(interaction, content);
    },

    sendVoiceMessage: async function (interaction, state) {
        const content = {
            embeds: [DiscordEmbeds.getVoiceEmbed(interaction.guildId, state)],
            ephemeral: true
        }

        await Client.client.interactionEditReply(interaction, content);
    },

    /*
        A recipe card (recipeCard.js) as recipe.png from RecipeView data, or null when it can't be drawn.
        `build(lookup)` returns the RecipeView data.
    */
    getRecipeCardFile: async function (build) {
        try {
            const data = build((itemId) => Client.client.items.items[itemId]);
            const all = [...data.inputs, ...data.outputs];
            const icons = await ItemIcons.iconPaths(all.map(e => e.shortname).filter(Boolean));
            const withIcon = (list) => list.map(e => ({ ...e, icon: e.shortname ? icons[e.shortname] : null }));
            const buffer = await RecipeCard.render({
                inputs: withIcon(data.inputs), outputs: withIcon(data.outputs), joiner: data.joiner
            });
            return new Discord.AttachmentBuilder(buffer, { name: 'recipe.png' });
        }
        catch (e) {
            Client.client.log(Client.client.intlGet(null, 'errorCap'), `Recipe card: ${e.message}`, 'error');
            return null;
        }
    },

    sendCraftMessage: async function (interaction, craftDetails, quantity) {
        const card = await module.exports.getRecipeCardFile(lookup => RecipeView.craft(lookup, craftDetails, quantity));
        const content = {
            embeds: [DiscordEmbeds.getCraftEmbed(interaction.guildId, craftDetails, quantity, card !== null)],
            ...(card ? { files: [card] } : {}),
            ephemeral: true
        }

        await Client.client.interactionEditReply(interaction, content);
    },

    sendResearchMessage: async function (interaction, researchDetails) {
        const scrapId = Client.client.items.getIdByName('Scrap');
        const card = await module.exports.getRecipeCardFile(lookup =>
            RecipeView.research(lookup, researchDetails, scrapId));
        const content = {
            embeds: [DiscordEmbeds.getResearchEmbed(interaction.guildId, researchDetails, card !== null)],
            ...(card ? { files: [card] } : {}),
            ephemeral: true
        }

        await Client.client.interactionEditReply(interaction, content);
    },

    sendRecycleMessage: async function (interaction, recycleDetails, quantity, recyclerType) {
        const card = await module.exports.getRecipeCardFile(lookup =>
            RecipeView.recycle(lookup, recycleDetails, quantity, recyclerType));
        const content = {
            embeds: [DiscordEmbeds.getRecycleEmbed(interaction.guildId, recycleDetails, quantity, recyclerType,
                card !== null)],
            ...(card ? { files: [card] } : {}),
            ephemeral: true
        }

        await Client.client.interactionEditReply(interaction, content);
    },

    sendBattlemetricsEventMessage: async function (guildId, battlemetricsId, title, description, fields = null, everyone = false) {
        const instance = Client.client.getInstance(guildId);

        const content = {
            embeds: [DiscordEmbeds.getBattlemetricsEventEmbed(guildId, battlemetricsId, title, description, fields)]
        }

        if (everyone) {
            content.content = '@everyone';
        }

        await module.exports.sendMessage(guildId, content, null, instance.channelId.activity);
    },

    sendItemMessage: async function (interaction, itemName, itemId, type) {
        const content = {
            embeds: [DiscordEmbeds.getItemEmbed(interaction.guildId, itemName, itemId, type)],
            ephemeral: true
        }

        await Client.client.interactionEditReply(interaction, content);
    },
}