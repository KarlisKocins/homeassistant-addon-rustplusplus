/*
    #settings as three Components V2 panels (node --test): every panel within Discord's limits,
    the existing control ids kept, and a control's answer replaced by its whole panel.
*/

const { test } = require('node:test');
const assert = require('node:assert');
const Path = require('node:path');
const Fs = require('node:fs');

const en = require('../src/languages/en.json');

const GUILD = '123456789012345678';

let instance;
const client = {
    intlGet: (g, key, vars = {}) => {
        assert.ok(Object.prototype.hasOwnProperty.call(en, key), `missing string ${key}`);
        return en[key].replace(/\{(\w+)\}/g, (m, n) => (n in vars ? `${vars[n]}` : m));
    },
    getInstance: () => instance,
    setInstance: (g, value) => { instance = value; }
};

function stub(modulePath, exports) {
    const resolved = require.resolve(modulePath);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}
stub(Path.join(__dirname, '..', 'index.js'), { client });

const SettingsPanel = require('../src/discordTools/settingsPanel.js');

function freshInstance() {
    const template = JSON.parse(Fs.readFileSync(Path.join(__dirname, '..', 'src', 'templates', 'generalSettingsTemplate.json')));
    return {
        generalSettings: { ...template, language: 'en' },
        channelId: { settings: 'chSettings' },
        settingsPanelMessageIds: ['p1', 'p2', 'p3']
    };
}

test('three panels, each a valid V2 message under 40 components, with every old control', () => {
    instance = freshInstance();
    const panels = SettingsPanel.build(client, GUILD);
    assert.strictEqual(panels.length, 3);
    const ids = [];
    for (const panel of panels) {
        const json = panel.components[0].toJSON();
        const count = SettingsPanel.countComponents(json);
        assert.ok(count <= 40, `${count} components`);
        assert.ok(panel.flags & (1 << 15));
        for (const match of JSON.stringify(json).matchAll(/"custom_id":"([^"]+)"/g)) ids.push(match[1]);
    }
    for (const id of ['language', 'Prefix', 'Trademark', 'CommandDelay', 'VoiceGender', 'AllowInGameCommands',
        'BotMutedInGame', 'InGameTeammateConnection', 'InGameTeammateAfk', 'InGameTeammateDeath',
        'FcmAlarmNotification', 'FcmAlarmNotificationEveryone', 'SmartAlarmNotifyInGame', 'SmartAlarmVoiceSiren',
        'SmartSwitchNotifyInGameWhenChangedFromDiscord', 'LeaderCommandEnabled', 'LeaderCommandOnlyForPaired',
        'MapWipeNotifyEveryone', 'DisplayInformationBattlemetricsAllOnlinePlayers']) {
        assert.ok(ids.includes(id), `control ${id}`);
    }
    assert.strictEqual(new Set(ids).size, ids.length, 'no duplicate ids');
});

test('a control on a panel is answered with its whole re-rendered panel, and the change is signed', async () => {
    instance = freshInstance();
    const answers = [];
    const interaction = {
        customId: 'BotMutedInGame',
        message: { id: 'p1' },
        user: { id: '42' },
        update: async (content) => { answers.push(content); }
    };
    interaction.editReply = interaction.update;
    SettingsPanel.interceptPanelAnswer(client, GUILD, interaction);

    /* What the existing handler does: flip the setting, answer with its own row only. */
    instance.generalSettings.muteInGameBotMessages = !instance.generalSettings.muteInGameBotMessages;
    await interaction.update({ components: ['just my row'] });

    assert.strictEqual(answers.length, 1);
    const json = JSON.stringify(answers[0].components[0].toJSON());
    assert.match(json, /"custom_id":"BotMutedInGame"/);
    assert.match(json, /"custom_id":"language"/, 'the whole General panel');
    assert.match(json, /Last changed by <@42> <t:\d+:R>/);
    assert.deepStrictEqual(answers[0].allowedMentions, { parse: [] }, 'the mention does not ping');
});

test('controls on other messages are left alone', () => {
    instance = freshInstance();
    const update = async () => 'original';
    const interaction = { customId: 'BotMutedInGame', message: { id: 'other' }, update, editReply: update };
    SettingsPanel.interceptPanelAnswer(client, GUILD, interaction);
    assert.strictEqual(interaction.update, update);
    assert.strictEqual(instance.settingsLastChange, undefined);
});
