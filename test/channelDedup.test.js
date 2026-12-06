/*
    Unit tests for duplicate category/channel detection (node --test).
*/

const { test } = require('node:test');
const assert = require('node:assert');
const Discord = require('discord.js');
const ChannelDedup = require('../src/util/channelDedup.js');

const CAT = Discord.ChannelType.GuildCategory;
const TEXT = Discord.ChannelType.GuildText;

function guildWith(channels) {
    return { channels: { cache: new Map(channels.map(c => [c.id, c])) } };
}

test('pickKeeper keeps the stored channel and removes the rest', () => {
    const a = { id: '1', createdTimestamp: 100 };
    const b = { id: '2', createdTimestamp: 200 };
    const c = { id: '3', createdTimestamp: 300 };
    const { keep, remove } = ChannelDedup.pickKeeper([a, b, c], '2');
    assert.strictEqual(keep, b);
    assert.deepStrictEqual(remove, [a, c]);
});

test('pickKeeper falls back to the oldest when the stored id is missing', () => {
    const a = { id: '1', createdTimestamp: 300 };
    const b = { id: '2', createdTimestamp: 100 };
    const { keep, remove } = ChannelDedup.pickKeeper([a, b], null);
    assert.strictEqual(keep, b);
    assert.deepStrictEqual(remove, [a]);
});

test('pickKeeper handles no candidates', () => {
    assert.deepStrictEqual(ChannelDedup.pickKeeper([], '1'), { keep: undefined, remove: [] });
});

test('findCategories matches only categories with the name, case-insensitively', () => {
    const guild = guildWith([
        { id: '1', type: CAT, name: 'rustplusplus' },
        { id: '2', type: CAT, name: 'RustPlusPlus' },
        { id: '3', type: TEXT, name: 'rustplusplus' },
        { id: '4', type: CAT, name: 'other' }
    ]);
    assert.deepStrictEqual(ChannelDedup.findCategories(guild, 'rustplusplus').map(c => c.id), ['1', '2']);
});

test('findTextChannelsInCategory only looks inside the given category', () => {
    const guild = guildWith([
        { id: '1', type: TEXT, name: 'settings', parentId: 'A' },
        { id: '2', type: TEXT, name: 'settings', parentId: 'A' },
        { id: '3', type: TEXT, name: 'settings', parentId: 'B' },
        { id: '4', type: TEXT, name: 'events', parentId: 'A' }
    ]);
    assert.deepStrictEqual(ChannelDedup.findTextChannelsInCategory(guild, 'A', 'settings').map(c => c.id), ['1', '2']);
});

test('deleteCategoryWithChildren deletes the children and then the category', async () => {
    const deleted = [];
    const mk = (id, extra) => ({ id, name: id, delete: async () => { deleted.push(id); }, ...extra });
    const cat = mk('cat', { type: CAT });
    const guild = guildWith([cat, mk('a', { parentId: 'cat' }), mk('b', { parentId: 'cat' }), mk('c', { parentId: 'x' })]);
    const client = { log: () => {}, intlGet: () => '' };
    await ChannelDedup.deleteCategoryWithChildren(client, guild, cat);
    assert.deepStrictEqual(deleted, ['a', 'b', 'cat']);
});
