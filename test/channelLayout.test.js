/*
    Control / Feeds / Admin channel layout (node --test): names, grouping, and the one-time move
    of an existing single-category guild to the new layout.
*/

const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const Path = require('node:path');
const Discord = require('discord.js');

const en = require('../src/languages/en.json');
const Layout = require('../src/discordTools/channelLayout.js');

const GUILD = '123456789012345678';
const CAT = Discord.ChannelType.GuildCategory;
const TEXT = Discord.ChannelType.GuildText;

/* ---------- pure layout ---------- */

test('toKebab turns camelCase and spaces into kebab case', () => {
    assert.strictEqual(Layout.toKebab('storageMonitors'), 'storage-monitors');
    assert.strictEqual(Layout.toKebab('switchGroups'), 'switch-groups');
    assert.strictEqual(Layout.toKebab('schalter-gruppen'), 'schalter-gruppen');
    assert.strictEqual(Layout.toKebab('팀 채팅'), '팀-채팅');
    assert.strictEqual(Layout.toKebab('  Team  Chat '), 'team-chat');
});

test('channelName puts the emoji in front of the kebab-case name', () => {
    assert.strictEqual(Layout.channelName('📦', 'storageMonitors'), '📦・storage-monitors');
});

test('every channel belongs to a category and has an English name and topic', () => {
    for (const def of Layout.CHANNELS) {
        assert.ok(Layout.categoryForGroup(def.group), `${def.idName} has a category`);
        assert.ok(en[def.nameKey], `${def.nameKey} exists`);
        assert.ok(en[def.topicKey], `${def.topicKey} exists`);
        assert.ok(en[def.topicKey].length <= 1024, `${def.topicKey} fits a Discord topic`);
    }
});

test('channels are grouped into Control, Feeds and Admin', () => {
    const group = id => Layout.CHANNELS.find(c => c.idName === id).group;
    assert.deepStrictEqual(
        ['information', 'commands', 'switches', 'switchGroups', 'alarms', 'storageMonitors'].map(group),
        Array(6).fill('control'));
    assert.deepStrictEqual(['teamchat', 'activity', 'trackers'].map(group), Array(3).fill('feeds'));
    assert.deepStrictEqual(['servers', 'settings', 'debugMapMarkers'].map(group), Array(3).fill('admin'));
});

test('only commands and teamchat are writable', () => {
    assert.deepStrictEqual(Layout.CHANNELS.filter(c => c.write).map(c => c.idName), ['commands', 'teamchat']);
});

test('debug channels are only set up in debug mode', () => {
    assert.ok(!Layout.channelsFor().some(c => c.idName === 'debugMapMarkers'));
    assert.ok(Layout.channelsFor({ debug: true }).some(c => c.idName === 'debugMapMarkers'));
});

test('the Control category keeps the old instance key', () => {
    assert.strictEqual(Layout.categoryForGroup('control').key, 'category');
    assert.deepStrictEqual(Layout.CATEGORY_KEYS, ['category', 'categoryFeeds', 'categoryAdmin']);
});

test('needsMigration is true until the layout version is stored', () => {
    assert.strictEqual(Layout.needsMigration({}), true);
    assert.strictEqual(Layout.needsMigration({ channelLayoutVersion: 1 }), true);
    assert.strictEqual(Layout.needsMigration({ channelLayoutVersion: Layout.LAYOUT_VERSION }), false);
});

/* ---------- setup against a fake guild ---------- */

let instance;
let channels;
let nextId;
const edits = [];

const client = {
    intlGet: (g, key) => en[key] ?? key,
    getInstance: () => instance,
    setInstance: (g, value) => { instance = value; },
    log: () => { }
};

function stub(modulePath, exports) {
    const resolved = require.resolve(modulePath);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}
stub(Path.join(__dirname, '..', 'index.js'), { client });

const DiscordTools = require('../src/discordTools/discordTools.js');
const SetupGuildCategory = require('../src/discordTools/SetupGuildCategory.js');
const SetupGuildChannels = require('../src/discordTools/SetupGuildChannels.js');

function makeChannel(fields) {
    const channel = {
        id: String(nextId++),
        createdTimestamp: nextId,
        parentId: null,
        topic: null,
        ...fields,
        permissionOverwrites: { set: async () => { } },
        lockPermissions: async () => { },
        setName: async (name) => { edits.push({ id: channel.id, name }); channel.name = name; },
        edit: async (data) => {
            edits.push({ id: channel.id, ...data });
            if (data.name !== undefined) channel.name = data.name;
            if (data.topic !== undefined) channel.topic = data.topic;
            if (data.parent !== undefined) channel.parentId = data.parent;
        },
        delete: async () => { channels.delete(channel.id); }
    };
    channels.set(channel.id, channel);
    return channel;
}

const guild = {
    id: GUILD,
    roles: { everyone: { id: GUILD } },
    channels: { cache: null, fetch: async () => { } }
};

DiscordTools.getCategoryById = (g, id) => {
    const c = channels.get(id);
    return c && c.type === CAT ? c : undefined;
};
DiscordTools.getTextChannelById = (g, id) => {
    const c = channels.get(id);
    return c && c.type === TEXT ? c : undefined;
};
DiscordTools.addCategory = async (g, name) => makeChannel({ type: CAT, name });
DiscordTools.addTextChannel = async (g, name) => makeChannel({ type: TEXT, name });

function freshInstance() {
    const channelId = { category: null, categoryFeeds: null, categoryAdmin: null };
    for (const def of Layout.CHANNELS) channelId[def.idName] = null;
    return { role: null, blacklist: { discordIds: [] }, channelId };
}

beforeEach(() => {
    channels = new Map();
    guild.channels.cache = channels;
    nextId = 1000;
    edits.length = 0;
    instance = freshInstance();
});

async function setup() {
    const categories = await SetupGuildCategory(client, guild);
    await SetupGuildChannels(client, guild, categories);
    return categories;
}

test('a new guild gets three categories with every channel in its place', async () => {
    const categories = await setup();

    assert.strictEqual(categories.control.name, '🎮 Rust+ Control');
    assert.strictEqual(categories.feeds.name, '📡 Rust+ Feeds');
    assert.strictEqual(categories.admin.name, '🛠️ Rust+ Admin');
    assert.strictEqual(instance.channelId.categoryFeeds, categories.feeds.id);

    const info = channels.get(instance.channelId.information);
    assert.strictEqual(info.name, '🏠・information');
    assert.strictEqual(info.parentId, categories.control.id);
    assert.strictEqual(info.topic, en.channelTopicInformation);

    assert.strictEqual(channels.get(instance.channelId.storageMonitors).name, '📦・storage-monitors');
    assert.strictEqual(channels.get(instance.channelId.teamchat).parentId, categories.feeds.id);
    assert.strictEqual(channels.get(instance.channelId.settings).parentId, categories.admin.id);
    assert.strictEqual(instance.channelLayoutVersion, Layout.LAYOUT_VERSION);
});

test('an old single-category guild is moved over, keeping its channel and category ids', async () => {
    const legacy = makeChannel({ type: CAT, name: 'rustplusplus' });
    instance.channelId.category = legacy.id;
    const oldIds = {};
    for (const def of Layout.channelsFor()) {
        const c = makeChannel({ type: TEXT, name: en[def.nameKey], parentId: legacy.id });
        instance.channelId[def.idName] = c.id;
        oldIds[def.idName] = c.id;
    }

    const categories = await setup();

    assert.strictEqual(categories.control.id, legacy.id, 'old category becomes Control');
    assert.strictEqual(legacy.name, '🎮 Rust+ Control');
    for (const def of Layout.channelsFor()) {
        const c = channels.get(oldIds[def.idName]);
        assert.ok(c, `${def.idName} still exists`);
        assert.strictEqual(instance.channelId[def.idName], c.id, `${def.idName} keeps its id`);
        assert.strictEqual(c.name, Layout.channelName(def.emoji, en[def.nameKey]));
        assert.strictEqual(c.parentId, categories[def.group].id);
        assert.strictEqual(c.topic, en[def.topicKey]);
    }
    const textChannels = [...channels.values()].filter(c => c.type === TEXT);
    assert.strictEqual(textChannels.length, Layout.channelsFor().length, 'no new channels were created');
});

test('after the move, a restart sends no renames', async () => {
    await setup();
    edits.length = 0;

    await setup();

    assert.deepStrictEqual(edits, []);
});

test('a lost instance file reuses the old channels instead of making new ones', async () => {
    const legacy = makeChannel({ type: CAT, name: 'rustplusplus' });
    const oldInfo = makeChannel({ type: TEXT, name: 'information', parentId: legacy.id });

    const categories = await setup();

    assert.strictEqual(categories.control.id, legacy.id);
    assert.strictEqual(instance.channelId.information, oldInfo.id);
    assert.strictEqual(oldInfo.name, '🏠・information');
});

test('a channel moved out of its category by hand is put back without renaming it', async () => {
    const categories = await setup();
    const teamchat = channels.get(instance.channelId.teamchat);
    teamchat.parentId = categories.admin.id;
    teamchat.name = 'my-chat';
    edits.length = 0;

    await setup();

    assert.strictEqual(teamchat.parentId, categories.feeds.id);
    assert.strictEqual(teamchat.name, 'my-chat');
    assert.deepStrictEqual(edits, [{ id: teamchat.id, parent: categories.feeds.id }]);
});
