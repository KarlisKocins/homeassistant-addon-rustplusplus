/*
    Routing of sendSmartSwitchMessage to the device panels (node --test): batched refreshes,
    in-place updates from panel buttons, and device cards opened from the ⚙ menu.
*/

const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const Path = require('node:path');
const Discord = require('discord.js');

const en = require('../src/languages/en.json');

const GUILD = '123456789012345678';
const SERVER = '1.2.3.4-28082';

let instance;
const updates = [];
const client = {
    intlGet: (g, key, vars = {}) => (en[key] || key).replace(/\{(\w+)\}/g, (m, n) => `${vars[n]}`),
    getInstance: () => instance,
    setInstance: (g, value) => { instance = value; },
    log: () => { },
    interactionUpdate: async (interaction, content) => { updates.push({ interaction, content }); return true; }
};

function stub(modulePath, exports) {
    const resolved = require.resolve(modulePath);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}
stub(Path.join(__dirname, '..', 'index.js'), { client });

const DiscordMessages = require('../src/discordTools/discordMessages.js');

const sent = [];
let nextId = 1;
DiscordMessages.sendMessage = async (guildId, content, messageId, channelId) => {
    sent.push({ content, messageId, channelId });
    return { id: messageId || `m${nextId++}` };
};

beforeEach(() => {
    sent.length = 0;
    updates.length = 0;
    DiscordMessages.resetDevicePanelCache(GUILD);
    instance = {
        channelId: { switches: 'chSwitches', switchGroups: 'chGroups' },
        generalSettings: { prefix: '!' },
        serverList: {
            [SERVER]: {
                title: 'S',
                switches: {
                    1: { name: 'A', active: false, reachable: true, location: null, image: 'smart_switch.png', command: 'a', server: 'S', autoDayNightOnOff: 0 },
                    2: { name: 'B', active: true, reachable: true, location: null, image: 'smart_switch.png', command: 'b', server: 'S', autoDayNightOnOff: 0 }
                },
                switchGroups: {}
            }
        }
    };
});

const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const flags = (...bits) => new Discord.MessageFlagsBitField(bits);

test('changes without an interaction are batched into one panel send', async () => {
    await DiscordMessages.sendSmartSwitchMessage(GUILD, SERVER, '1');
    await DiscordMessages.sendSmartSwitchMessage(GUILD, SERVER, '2');
    await DiscordMessages.sendSmartSwitchMessage(GUILD, SERVER, '1');
    assert.strictEqual(sent.length, 0, 'nothing yet');
    await wait(1700);
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(sent[0].channelId, 'chSwitches');
    assert.deepStrictEqual(instance.serverList[SERVER].switchPanelMessageIds, ['m1']);

    /* Same content again within a minute: no edit. */
    DiscordMessages.refreshDevicePanels(GUILD, SERVER, 'switches');
    await wait(1700);
    assert.strictEqual(sent.length, 1);

    /* A change edits the same message. */
    instance.serverList[SERVER].switches[1].active = true;
    DiscordMessages.refreshDevicePanels(GUILD, SERVER, 'switches');
    await wait(1700);
    assert.strictEqual(sent.length, 2);
    assert.strictEqual(sent[1].messageId, 'm1');
});

test('old one-card-per-switch messages are removed once', async () => {
    const DiscordTools = require('../src/discordTools/discordTools.js');
    const deleted = [];
    const original = DiscordTools.deleteMessageById;
    DiscordTools.deleteMessageById = async (g, c, id) => { deleted.push(id); };
    instance.serverList[SERVER].switches[1].messageId = 'old1';
    instance.serverList[SERVER].switches[2].messageId = 'old2';
    try {
        await DiscordMessages.sendDevicePanels(GUILD, SERVER, 'switches');
    }
    finally {
        DiscordTools.deleteMessageById = original;
    }
    assert.deepStrictEqual(deleted.sort(), ['old1', 'old2']);
    assert.strictEqual(instance.serverList[SERVER].switches[1].messageId, null);
});

test('a panel button updates that panel page in place', async () => {
    await DiscordMessages.sendDevicePanels(GUILD, SERVER, 'switches');
    const panelId = instance.serverList[SERVER].switchPanelMessageIds[0];
    instance.serverList[SERVER].switches[1].active = true;

    const interaction = { message: { id: panelId, flags: flags(Discord.MessageFlags.IsComponentsV2) } };
    await DiscordMessages.sendSmartSwitchMessage(GUILD, SERVER, '1', interaction);
    assert.strictEqual(updates.length, 1);
    const json = JSON.stringify(updates[0].content.components[0].toJSON());
    assert.match(json, /2\/2 on/);

    const before = sent.length;
    await wait(1700);
    assert.strictEqual(sent.length, before, 'the follow-up refresh does not edit the page again');
});

test('a button on a card opened from ⚙ updates the card, then the panel', async () => {
    const interaction = { message: { id: 'ephemeral', flags: flags(Discord.MessageFlags.Ephemeral) } };
    await DiscordMessages.sendSmartSwitchMessage(GUILD, SERVER, '2', interaction);
    assert.strictEqual(updates.length, 1);
    assert.ok(updates[0].content.embeds, 'the old-style card');
    await wait(1700);
    assert.strictEqual(sent.length, 1, 'panel refreshed');
});

test('a button for a deleted switch on a ⚙ card closes the card', async () => {
    const interaction = { message: { id: 'ephemeral', flags: flags(Discord.MessageFlags.Ephemeral) } };
    await DiscordMessages.answerStaleDeviceInteraction(interaction, GUILD, SERVER, 'switches');
    assert.strictEqual(updates.length, 1);
    assert.strictEqual(updates[0].content.content, en.panelDeviceGone);
    assert.deepStrictEqual(updates[0].content.components, []);
});

test('a ⚙ card sent as Components V2 (ephemeral) is still routed as a card, not a panel', async () => {
    const interaction = {
        message: { id: 'ephemeral-v2', flags: flags(Discord.MessageFlags.Ephemeral, Discord.MessageFlags.IsComponentsV2) }
    };
    assert.strictEqual(DiscordMessages.isPanelMessage(interaction.message), false);
    await DiscordMessages.sendSmartSwitchMessage(GUILD, SERVER, '2', interaction);
    assert.strictEqual(updates.length, 1);
    assert.ok(updates[0].content.embeds, 'the card content (converted by the client helper)');
    await wait(1700);
});

test('closing a Components V2 ⚙ card replaces it with a text display', async () => {
    const interaction = {
        message: { id: 'ephemeral-v2', flags: flags(Discord.MessageFlags.Ephemeral, Discord.MessageFlags.IsComponentsV2) }
    };
    await DiscordMessages.answerStaleDeviceInteraction(interaction, GUILD, SERVER, 'switches');
    assert.strictEqual(updates.length, 1);
    assert.strictEqual(updates[0].content.content, undefined);
    assert.strictEqual(updates[0].content.components[0].toJSON().content, en.panelDeviceGone);
});
