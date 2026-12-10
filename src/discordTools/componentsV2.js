/*
    Classic embed payloads as Discord Components V2 messages.

    The bot builds its cards as embeds (discordEmbeds.js). `convert` turns such a payload
    ({ content, embeds, components, files, ephemeral, ... }) into a Components V2 payload that
    matches the settings and switch panels: each embed becomes a container with the embed colour
    as its accent, a `###` title, the thumbnail as a section accessory, fields as text, the image
    as a media gallery, the footer and timestamp as small text, and the button rows inside the
    container. Message `content` (an @everyone ping) becomes a text display above the container.
    A payload with `imageFirst: true` puts the image right under the header, before the fields.

    The client's send, reply and edit helpers (DiscordBot.js) convert every payload, so cards and
    slash command replies change in one place. A payload with `classicEmbed: true` stays an embed.

    A message can't be turned into a Components V2 message by an edit: the helpers re-send an old
    embed message instead (see DiscordBot.messageEdit and interactionUpdate).
*/

const Discord = require('discord.js');

/* Discord allows 4000 characters across all text displays of a message; keep some room. */
const TEXT_BUDGET = 3900;

function flagsOf(flags) {
    try {
        return new Discord.MessageFlagsBitField(flags ?? 0);
    }
    catch (e) {
        return new Discord.MessageFlagsBitField(0);
    }
}

function isV2Payload(payload) {
    return Boolean(payload && typeof payload === 'object' && payload.flags !== undefined &&
        flagsOf(payload.flags).has(Discord.MessageFlags.IsComponentsV2));
}

function isV2Message(message) {
    return Boolean(message && message.flags && typeof message.flags.has === 'function' &&
        message.flags.has(Discord.MessageFlags.IsComponentsV2));
}

function hasEmbeds(payload) {
    return Boolean(payload && typeof payload === 'object' && Array.isArray(payload.embeds) && payload.embeds.length > 0);
}

/* True when `convert` would change this payload. */
function wouldConvert(payload) {
    return hasEmbeds(payload) && !payload.classicEmbed && !isV2Payload(payload);
}

function isBlank(text) {
    return text === undefined || text === null || `${text}`.replace(/[\u200B\s]/g, '') === '';
}

/* Field names were padded with "\n\u200B" to line up embed columns. */
function cleanName(name) {
    if (isBlank(name)) return '';
    /* Split and trim rather than a regex replace, which is slow on long runs of spaces. */
    return `${name}`.replace(/\u200B/g, '').split('\n').map(part => part.trim()).filter(part => part !== '').join(' ');
}

function linesOf(value) {
    const lines = `${value}`.split('\n');
    while (lines.length > 0 && isBlank(lines[lines.length - 1])) lines.pop();
    return lines;
}

function embedData(embed) {
    if (!embed) return {};
    if (typeof embed.toJSON === 'function') return embed.toJSON();
    return embed.data ? embed.data : embed;
}

/* Hands out the message's text budget in order; cuts the text that crosses it at a line break. */
class Budget {
    constructor(size) {
        this.left = size;
    }

    take(text) {
        if (isBlank(text)) return null;
        if (text.length <= this.left) {
            this.left -= text.length;
            return text;
        }
        if (this.left < 40) {
            this.left = 0;
            return null;
        }
        const room = this.left - 2;
        let cut = text.lastIndexOf('\n', room);
        if (cut < room / 2) cut = room;
        this.left = 0;
        return `${text.slice(0, cut).trimEnd()}\n…`;
    }
}

function trimTrailingNewlines(text) {
    let end = text.length;
    while (end > 0 && text[end - 1] === '\n') end--;
    return text.slice(0, end);
}

/* One field as text: a bold name over its value. */
function fieldText(field) {
    const name = cleanName(field.name);
    const value = isBlank(field.value) ? '' : trimTrailingNewlines(`${field.value}`);
    if (name === '') return value;
    if (value === '') return `**${name}**`;
    return `**${name}**\n${value}`;
}

/*
    A row of inline fields (up to three side by side in an embed). Components V2 has no columns:
    - all one-line values: one "**Name** value" line each;
    - equal multi-line columns (Item | Quantity): zipped into rows under a small header;
    - otherwise: one field after the other.
*/
function inlineGroupText(group) {
    const columns = group.map(f => isBlank(f.value) ? [] : linesOf(f.value));
    const used = group.map((f, i) => ({ name: cleanName(f.name), lines: columns[i] })).filter(c => c.lines.length > 0);
    if (used.length === 0) return group.map(fieldText).filter(t => t !== '').join('\n');

    if (used.every(c => c.lines.length === 1)) {
        return used.map(c => c.name === '' ? c.lines[0] : `**${c.name}** ${c.lines[0]}`).join('\n');
    }

    const rows = used[0].lines.length;
    if (used.length > 1 && used.every(c => c.lines.length === rows)) {
        const names = used.map(c => c.name).filter(n => n !== '');
        const out = names.length > 0 ? [`-# ${names.join(' · ')}`] : [];
        for (let r = 0; r < rows; r++) {
            const cells = used.map(c => c.lines[r]).filter(cell => !isBlank(cell));
            if (cells.length > 0) out.push(cells.join(' · '));
        }
        return out.join('\n');
    }

    /* A nameless field continues the list of the field before it. */
    let text = '';
    for (const field of group) {
        const part = fieldText(field);
        if (part === '') continue;
        text += text === '' ? part : `${cleanName(field.name) === '' ? '\n' : '\n\n'}${part}`;
    }
    return text;
}

/* The fields as text blocks; a field without a name continues the block before it. */
function fieldBlocks(fields) {
    const blocks = [];
    let i = 0;
    while (i < fields.length) {
        if (fields[i].inline) {
            let j = i;
            while (j < fields.length && fields[j].inline) j++;
            for (let k = i; k < j; k += 3) {
                const text = inlineGroupText(fields.slice(k, Math.min(k + 3, j)));
                if (text !== '') blocks.push({ text: text, continues: false });
            }
            i = j;
            continue;
        }
        const text = fieldText(fields[i]);
        if (text !== '') blocks.push({ text: text, continues: cleanName(fields[i].name) === '' && blocks.length > 0 });
        i++;
    }

    const merged = [];
    for (const block of blocks) {
        if (block.continues && merged.length > 0) merged[merged.length - 1] += `\n${block.text}`;
        else merged.push(block.text);
    }
    return merged;
}

function footerText(data) {
    const parts = [];
    if (data.footer && !isBlank(data.footer.text)) parts.push(`${data.footer.text}`);
    if (data.timestamp) {
        const time = Math.floor(new Date(data.timestamp).getTime() / 1000);
        if (Number.isFinite(time)) parts.push(`<t:${time}:R>`);
    }
    return parts.length > 0 ? `-# ${parts.join(' · ')}` : '';
}

function textDisplay(text) {
    return new Discord.TextDisplayBuilder().setContent(text);
}

function separator(divider = true) {
    return new Discord.SeparatorBuilder().setDivider(divider).setSpacing(Discord.SeparatorSpacingSize.Small);
}

function addImage(container, data) {
    if (data.image && data.image.url) {
        container.addMediaGalleryComponents(new Discord.MediaGalleryBuilder()
            .addItems(new Discord.MediaGalleryItemBuilder().setURL(data.image.url)));
    }
}

/* One embed as a container. `rows` (action rows) go at the bottom of it. */
function containerFromEmbed(embed, budget, rows = [], imageFirst = false) {
    const data = embedData(embed);
    const container = new Discord.ContainerBuilder();
    if (data.color !== undefined && data.color !== null) container.setAccentColor(data.color);

    const footer = footerText(data);
    if (footer !== '') budget.left -= Math.min(budget.left, footer.length);

    /* Header: author (the activity feed's whole message), title, description. */
    const head = [];
    if (data.author && !isBlank(data.author.name)) {
        head.push(data.author.url ? `**[${data.author.name}](${data.author.url})**` : `**${data.author.name}**`);
    }
    if (!isBlank(data.title)) head.push(`### ${data.url ? `[${data.title}](${data.url})` : data.title}`);
    if (!isBlank(data.description)) head.push(`${data.description}`);

    const thumbnail = (data.thumbnail && data.thumbnail.url) || (data.author && data.author.icon_url) || null;
    const headText = budget.take(head.join('\n'));
    if (headText && thumbnail) {
        container.addSectionComponents(new Discord.SectionBuilder()
            .addTextDisplayComponents(textDisplay(headText))
            .setThumbnailAccessory(new Discord.ThumbnailBuilder().setURL(thumbnail)));
    }
    else if (headText) {
        container.addTextDisplayComponents(textDisplay(headText));
    }

    if (imageFirst) addImage(container, data);

    const blocks = fieldBlocks(Array.isArray(data.fields) ? data.fields : []);
    let first = !imageFirst;
    for (const block of blocks) {
        const text = budget.take(block);
        if (!text) break;
        if (first && headText) container.addSeparatorComponents(separator(true));
        first = false;
        container.addTextDisplayComponents(textDisplay(text));
    }

    if (!imageFirst) addImage(container, data);

    if (footer !== '') {
        if (headText || blocks.length > 0) container.addSeparatorComponents(separator(false));
        container.addTextDisplayComponents(textDisplay(footer));
    }

    if (rows.length > 0) {
        container.addSeparatorComponents(separator(true));
        container.addActionRowComponents(...rows);
    }

    /* A container needs at least one component. */
    if (container.components.length === 0) container.addTextDisplayComponents(textDisplay('\u200B'));
    return container;
}

/* Pings only what the message content asks for (an @everyone alarm); card text never pings. */
function mentionsFor(content) {
    const text = typeof content === 'string' ? content : '';
    const allowed = { parse: [] };
    if (/@(everyone|here)\b/.test(text)) allowed.parse.push('everyone');
    const users = [...text.matchAll(/<@!?(\d+)>/g)].map(m => m[1]);
    const roles = [...text.matchAll(/<@&(\d+)>/g)].map(m => m[1]);
    if (users.length > 0) allowed.users = [...new Set(users)];
    if (roles.length > 0) allowed.roles = [...new Set(roles)];
    return allowed;
}

/*
    The payload as a Components V2 payload, or unchanged when it has no embeds, is already
    Components V2, or asks to stay classic. `edit`: for an edit, where the Ephemeral flag
    and message content can't be set.
*/
function convert(payload, options = {}) {
    if (!hasEmbeds(payload)) {
        if (payload && typeof payload === 'object' && 'classicEmbed' in payload) return classic(payload);
        return payload;
    }
    if (payload.classicEmbed) return classic(payload);
    if (isV2Payload(payload)) return payload;

    const { embeds, content, components, ephemeral, flags, allowedMentions, tts, classicEmbed, imageFirst, ...rest } = payload;
    const budget = new Budget(TEXT_BUDGET);
    const out = [];

    if (typeof content === 'string' && !isBlank(content)) {
        const text = budget.take(content);
        if (text) out.push(textDisplay(text));
    }

    const rows = (Array.isArray(components) ? components : []).filter(Boolean);
    embeds.forEach((embed, index) => {
        out.push(containerFromEmbed(embed, budget, index === embeds.length - 1 ? rows : [], Boolean(imageFirst)));
    });

    const bits = flagsOf(flags);
    bits.add(Discord.MessageFlags.IsComponentsV2);
    if (options.edit) bits.remove(Discord.MessageFlags.Ephemeral);
    else if (ephemeral) bits.add(Discord.MessageFlags.Ephemeral);

    return {
        ...rest,
        components: out,
        flags: bits.bitfield,
        allowedMentions: allowedMentions !== undefined ? allowedMentions : mentionsFor(content)
    };
}

/* The payload without the classicEmbed marker (discord.js would reject it). */
function classic(payload) {
    if (!payload || typeof payload !== 'object' || !('classicEmbed' in payload || 'imageFirst' in payload)) return payload;
    const { classicEmbed, imageFirst, ...rest } = payload;
    return rest;
}

/* For an edit of `message`: Components V2 when the message already is, else the classic payload. */
function forMessage(message, payload) {
    return isV2Message(message) ? convert(payload, { edit: true }) : classic(payload);
}

module.exports = {
    TEXT_BUDGET,
    convert,
    classic,
    forMessage,
    wouldConvert,
    isV2Message,
    isV2Payload,
    containerFromEmbed,
    fieldBlocks,
    mentionsFor,
    Budget
};
