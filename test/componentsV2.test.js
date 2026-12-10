/*
    Embed payloads as Components V2 messages (node --test): src/discordTools/componentsV2.js.
*/

const { test } = require('node:test');
const assert = require('node:assert');
const Discord = require('discord.js');

const ComponentsV2 = require('../src/discordTools/componentsV2.js');

const V2 = Discord.MessageFlags.IsComponentsV2;
const EPHEMERAL = Discord.MessageFlags.Ephemeral;
const T = Discord.ComponentType;

/* The payload's components as API JSON; toJSON() also runs the builders' validation. */
function json(payload) {
    return payload.components.map(c => typeof c.toJSON === 'function' ? c.toJSON() : c);
}

function texts(component) {
    const out = [];
    const walk = (c) => {
        if (c.type === T.TextDisplay) out.push(c.content);
        for (const child of c.components || []) walk(child);
    };
    walk(component);
    return out;
}

function row(customId) {
    return new Discord.ActionRowBuilder().addComponents(new Discord.ButtonBuilder()
        .setCustomId(customId).setLabel('Go').setStyle(Discord.ButtonStyle.Primary));
}

test('a card: accent colour, title and thumbnail in a section, fields, footer, buttons inside', () => {
    const embed = new Discord.EmbedBuilder()
        .setColor('#CE412B')
        .setTitle('Rusty Moose')
        .setDescription('Main server')
        .setThumbnail('https://example.com/server.png')
        .addFields(
            { name: 'Connect', value: '`connect 1.2.3.4:28015`', inline: true },
            { name: 'Hoster', value: '`ann (765)`', inline: false })
        .setFooter({ text: 'footer text' })
        .setTimestamp(new Date('2026-01-01T00:00:00Z'));

    const payload = ComponentsV2.convert({ embeds: [embed], components: [row('ServerConnect{}')] });
    assert.ok(payload.flags & V2);
    assert.strictEqual(payload.embeds, undefined);
    assert.deepStrictEqual(payload.allowedMentions, { parse: [] });

    const [container] = json(payload);
    assert.strictEqual(container.type, T.Container);
    assert.strictEqual(container.accent_color, 0xCE412B);

    const section = container.components[0];
    assert.strictEqual(section.type, T.Section);
    assert.strictEqual(section.accessory.media.url, 'https://example.com/server.png');
    assert.strictEqual(section.components[0].content, '### Rusty Moose\nMain server');

    const all = texts(container);
    assert.ok(all.includes('**Connect** `connect 1.2.3.4:28015`'));
    assert.ok(all.includes('**Hoster**\n`ann (765)`'));
    assert.ok(all.includes(`-# footer text · <t:${Date.parse('2026-01-01T00:00:00Z') / 1000}:R>`));

    const last = container.components[container.components.length - 1];
    assert.strictEqual(last.type, T.ActionRow);
    assert.strictEqual(last.components[0].custom_id, 'ServerConnect{}');
});

test('equal columns (Item | Quantity) are zipped into rows under a small header', () => {
    const embed = new Discord.EmbedBuilder().setTitle('Box').addFields(
        { name: 'Item', value: '`Wood`\n`Stones`\n', inline: true },
        { name: 'Quantity', value: '`5000`\n`300`\n', inline: true });
    const [container] = json(ComponentsV2.convert({ embeds: [embed] }));
    assert.ok(texts(container).includes('-# Item · Quantity\n`Wood` · `5000`\n`Stones` · `300`'));
});

test('nameless continuation fields join the list before them', () => {
    const embed = new Discord.EmbedBuilder().setTitle('Online').addFields(
        { name: 'Players', value: 'a\nb\nc', inline: true },
        { name: '\u200B', value: 'd\ne', inline: true });
    const [container] = json(ComponentsV2.convert({ embeds: [embed] }));
    assert.ok(texts(container).includes('**Players**\na\nb\nc\nd\ne'));
});

test('activity: the author line is the message and its icon the thumbnail; image becomes a gallery', () => {
    const embed = new Discord.EmbedBuilder()
        .setColor('#00FF40')
        .setAuthor({ name: 'Ann just connected', iconURL: 'https://example.com/a.png', url: 'https://example.com/ann' })
        .setImage('attachment://map.png');
    const [container] = json(ComponentsV2.convert({ embeds: [embed] }));
    const section = container.components[0];
    assert.strictEqual(section.components[0].content, '**[Ann just connected](https://example.com/ann)**');
    assert.strictEqual(section.accessory.media.url, 'https://example.com/a.png');
    const gallery = container.components.find(c => c.type === T.MediaGallery);
    assert.strictEqual(gallery.items[0].media.url, 'attachment://map.png');
});

test('imageFirst puts the image under the header, before the fields, and is not sent on', () => {
    const embed = new Discord.EmbedBuilder().setTitle('Main TC').setDescription('ID 1')
        .addFields({ name: 'Item', value: 'Wood', inline: true })
        .setImage('attachment://upkeep.png');
    const payload = ComponentsV2.convert({ embeds: [embed], imageFirst: true });
    assert.strictEqual(payload.imageFirst, undefined);
    const [container] = json(payload);
    const types = container.components.map(c => c.type);
    assert.ok(types.indexOf(T.MediaGallery) < types.lastIndexOf(T.TextDisplay));
    assert.strictEqual(types[1], T.MediaGallery);
    const plain = json(ComponentsV2.convert({ embeds: [embed] }))[0].components.map(c => c.type);
    assert.strictEqual(plain[plain.length - 1], T.MediaGallery);
    assert.strictEqual(ComponentsV2.classic({ embeds: [embed], imageFirst: true, classicEmbed: true }).imageFirst, undefined);
});

test('@everyone content becomes a text display above the card and is the only thing that pings', () => {
    const embed = new Discord.EmbedBuilder().setTitle('Alarm').setDescription('<@123> was here @everyone');
    const payload = ComponentsV2.convert({ embeds: [embed], content: '@everyone', files: ['f'] });
    const [top, container] = json(payload);
    assert.strictEqual(top.type, T.TextDisplay);
    assert.strictEqual(top.content, '@everyone');
    assert.strictEqual(container.type, T.Container);
    assert.deepStrictEqual(payload.allowedMentions, { parse: ['everyone'] });
    assert.deepStrictEqual(payload.files, ['f']);
    assert.strictEqual(payload.content, undefined);
});

test('ephemeral replies keep the flag; edits drop it', () => {
    const embed = new Discord.EmbedBuilder().setDescription('ok');
    const reply = ComponentsV2.convert({ embeds: [embed], ephemeral: true });
    assert.ok(reply.flags & EPHEMERAL);
    assert.strictEqual(reply.ephemeral, undefined);

    const card = ComponentsV2.convert({ embeds: [embed], flags: EPHEMERAL });
    assert.ok(card.flags & EPHEMERAL && card.flags & V2);

    const edit = ComponentsV2.convert({ embeds: [embed], ephemeral: true }, { edit: true });
    assert.ok(!(edit.flags & EPHEMERAL));
    assert.ok(edit.flags & V2);
});

test('payloads without embeds, already V2, or marked classic are left alone', () => {
    const plain = { content: 'hi' };
    assert.strictEqual(ComponentsV2.convert(plain), plain);

    const v2 = { components: [], flags: V2 };
    assert.strictEqual(ComponentsV2.convert(v2), v2);

    const embed = new Discord.EmbedBuilder().setDescription('chat');
    const classic = ComponentsV2.convert({ embeds: [embed], classicEmbed: true });
    assert.deepStrictEqual(Object.keys(classic), ['embeds']);
    assert.strictEqual(ComponentsV2.wouldConvert({ embeds: [embed], classicEmbed: true }), false);
    assert.strictEqual(ComponentsV2.wouldConvert({ embeds: [embed] }), true);
});

test('forMessage: Components V2 only for a message that already is', () => {
    const embed = new Discord.EmbedBuilder().setDescription('card');
    const flags = (...bits) => new Discord.MessageFlagsBitField(bits);
    assert.ok(ComponentsV2.forMessage({ flags: flags(V2) }, { embeds: [embed] }).flags & V2);
    assert.ok(ComponentsV2.forMessage({ flags: flags() }, { embeds: [embed] }).embeds);
});

test('long cards are cut at a line break to stay under the 4000 character limit', () => {
    const lines = Array.from({ length: 400 }, (_, i) => `player number ${i} · online`);
    const embed = new Discord.EmbedBuilder().setTitle('Trackers').setFooter({ text: 'server' })
        .addFields(
            { name: 'Players', value: lines.slice(0, 30).join('\n') },
            ...Array.from({ length: 20 }, (_, i) => ({ name: '\u200B', value: lines.slice(30 + i * 18, 48 + i * 18).join('\n') })));
    const payload = ComponentsV2.convert({ embeds: [embed] });
    const all = texts(json(payload)[0]);
    const total = all.reduce((n, t) => n + t.length, 0);
    assert.ok(total <= 4000, `${total} characters`);
    assert.ok(all.some(t => t.endsWith('\n…')));
    assert.strictEqual(all[all.length - 1], '-# server');
});

test('mentionsFor allows only the users and roles named in the content', () => {
    assert.deepStrictEqual(ComponentsV2.mentionsFor('hi <@1> and <@&2>'), { parse: [], users: ['1'], roles: ['2'] });
    assert.deepStrictEqual(ComponentsV2.mentionsFor(undefined), { parse: [] });
});
