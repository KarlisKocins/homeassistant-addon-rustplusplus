/*
    Raid incidents in Discord (see util/raidIncident.js for the state):

    - the alert card in #activity: what went off, when, who is responding, with "I'm on it",
      "Snooze 15m" and a menu to turn on a switch group;
    - a thread from that card where repeat triggers, deaths, loot losses and responders are posted;
    - a summary in the thread when the incident ends, after which the thread is archived.

    Without the Create Public Threads permission, the lines go to #activity instead.
*/

const Discord = require('discord.js');
const Path = require('path');

const ComponentsV2 = require('./componentsV2.js');
const Constants = require('../util/constants.js');
const CustomId = require('../util/customId.js');
const RaidIncident = require('../util/raidIncident.js');
const AlarmModes = require('../util/alarmModes.js');

const REPEAT_LINE_MS = 60 * 1000;
const repeatPosted = new Map();     /* `${incidentId}:${entityId}` -> ms of the last "again" line */

const sec = (ms) => Math.floor(ms / 1000);

function escape(text) {
    return Discord.escapeMarkdown(`${text === undefined || text === null ? '' : text}`);
}

function itemList(client, items) {
    return Object.entries(items || {})
        .sort((a, b) => b[1] - a[1])
        .map(([id, quantity]) => {
            let name = id;
            try {
                name = client.items.getName(id) || id;
            }
            catch (e) {
                name = id;
            }
            return `−${quantity.toLocaleString('en-US')} ${name}`;
        }).join(', ');
}

function formatDuration(ms) {
    const minutes = Math.max(0, Math.round(ms / 60000));
    if (minutes < 60) return `${minutes}m`;
    return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/* The alert card for an incident (an embed message, so @everyone can ping). */
function buildCard(client, guildId, serverId, incident, now = Date.now()) {
    const intl = (key, vars) => client.intlGet(guildId, key, vars);
    const instance = client.getInstance(guildId);
    const server = instance.serverList[serverId];
    const ended = Boolean(incident.endedAt);

    const alarms = Object.entries(incident.alarms);
    const title = `${ended ? '✅' : '🚨'} ${intl('incidentTitle')} · ${alarms.map(([, a]) => a.name).join(', ')}`.slice(0, 256);

    const lines = [];
    lines.push(intl('incidentStarted', { time: `<t:${sec(incident.startedAt)}:T>`, ago: `<t:${sec(incident.startedAt)}:R>` }));
    lines.push(alarms.map(([, a]) =>
        `• **${escape(a.name)}**${a.location ? ` (${escape(a.location)})` : ''} ×${a.triggers}` +
        ` · ${intl('incidentLast')} <t:${sec(a.last)}:R>`).join('\n'));
    lines.push(incident.responders.length > 0 ?
        `🙋 ${intl('incidentResponding')}: ${incident.responders.map(r => escape(r.name)).join(', ')}` :
        `🙋 ${intl('incidentNoResponder')}`);
    if (incident.deaths.length > 0) {
        lines.push(`💀 ${incident.deaths.map(d => escape(d.name)).join(', ')}`);
    }
    const snoozed = alarms.map(([id]) => server && server.alarms[id]).filter(a => AlarmModes.isSnoozed(a, now));
    if (!ended && snoozed.length > 0) {
        const until = Math.max(...snoozed.map(a => a.snoozedUntil));
        lines.push(`🔕 ${intl('incidentSnoozedUntil', { time: `<t:${sec(until)}:t>` })}`);
    }
    if (ended) {
        lines.push(intl('incidentEnded', {
            time: `<t:${sec(incident.endedAt)}:R>`,
            duration: formatDuration(incident.lastTrigger - incident.startedAt)
        }));
    }
    else {
        lines.push(`-# ${intl('incidentEndsAfterQuiet', { minutes: RaidIncident.QUIET_MS / 60000 })}`);
    }

    /* The card's picture follows its state: raid on, snoozed, over. */
    const picture = ended ? 'raid_over.png' : snoozed.length > 0 ? 'snoozed.png' : 'raid_active.png';

    const embed = new Discord.EmbedBuilder()
        .setColor(ended ? Constants.COLOR_GREY : Constants.COLOR_INACTIVE)
        .setThumbnail(`attachment://${picture}`)
        .setTitle(title)
        .setDescription(lines.join('\n').slice(0, 4000))
        .setFooter({ text: server ? `${server.title}`.slice(0, 2048) : `${serverId}` })
        .setTimestamp(new Date(incident.startedAt));

    const components = [];
    if (!ended) {
        const identifier = CustomId.encode({ serverId: serverId });
        components.push(new Discord.ActionRowBuilder().addComponents(
            new Discord.ButtonBuilder().setCustomId(`IncidentAck${identifier}`)
                .setLabel(intl('incidentOnIt')).setEmoji('🙋').setStyle(Discord.ButtonStyle.Success),
            new Discord.ButtonBuilder().setCustomId(`IncidentSnooze${identifier}`)
                .setLabel(intl('incidentSnooze')).setEmoji('🔕').setStyle(Discord.ButtonStyle.Secondary)));

        const groups = Object.entries((server && server.switchGroups) || {}).slice(0, 25);
        if (groups.length > 0) {
            components.push(new Discord.ActionRowBuilder().addComponents(
                new Discord.StringSelectMenuBuilder()
                    .setCustomId(`IncidentGroup${identifier}`)
                    .setPlaceholder(intl('incidentTurnOnGroup'))
                    .addOptions(groups.map(([groupId, group]) => ({
                        label: `${group.name}`.slice(0, 100) || `${groupId}`,
                        value: `${groupId}`,
                        emoji: '🔌'
                    })))));
        }
    }
    const files = [new Discord.AttachmentBuilder(Path.join(__dirname, '..', 'resources/images/incident', picture), { name: picture })];
    return { embeds: [embed], components: components, files: files };
}

async function fetchChannel(client, channelId) {
    if (!channelId) return null;
    try {
        return await client.channels.fetch(channelId);
    }
    catch (e) {
        return null;
    }
}

/* Post the card for a new incident and open its thread. Stores the ids on the incident. */
async function postCard(client, guildId, serverId, incident, everyone) {
    const instance = client.getInstance(guildId);
    const channel = await fetchChannel(client, instance.channelId.activity);
    if (!channel) return;

    const content = buildCard(client, guildId, serverId, incident);
    content.content = everyone ? '@everyone' : '';
    content.allowedMentions = { parse: everyone ? ['everyone'] : [] };
    const message = await channel.send(ComponentsV2.convert(content));
    incident.messageId = message.id;
    incident.channelId = channel.id;

    try {
        const first = Object.values(incident.alarms)[0];
        const time = new Date(incident.startedAt).toTimeString().slice(0, 5);
        const thread = await message.startThread({
            name: `${client.intlGet(guildId, 'incidentTitle')} · ${first.name} · ${time}`.slice(0, 100),
            autoArchiveDuration: Discord.ThreadAutoArchiveDuration.OneDay
        });
        incident.threadId = thread.id;
    }
    catch (e) {
        client.log(client.intlGet(null, 'warningCap'),
            `Raid incident: no thread (${e.message}); lines go to #activity. Give the bot Create Public Threads.`, 'warn');
    }
}

async function refreshCard(client, guildId, serverId, incident) {
    if (!incident.messageId) return;
    const channel = await fetchChannel(client, incident.channelId);
    if (!channel) return;
    try {
        const message = await channel.messages.fetch(incident.messageId);
        /* A card posted as an embed stays one: its thread hangs off that message. */
        await message.edit(ComponentsV2.forMessage(message, buildCard(client, guildId, serverId, incident)));
    }
    catch (e) {
        /* Deleted card: the thread lines still work. */
    }
}

/* A line in the incident thread (or in #activity without a thread). */
async function postLine(client, incident, text) {
    const target = await fetchChannel(client, incident.threadId || incident.channelId);
    if (!target) return;
    try {
        await target.send({ content: text.slice(0, 2000), allowedMentions: { parse: [] } });
    }
    catch (e) {
        client.log(client.intlGet(null, 'warningCap'), `Raid incident: could not post: ${e.message}`, 'warn');
    }
}

function repeatLineDue(incident, entityId, now) {
    const key = `${incident.id}:${entityId}`;
    const last = repeatPosted.get(key) || 0;
    if (now - last < REPEAT_LINE_MS) return false;
    repeatPosted.set(key, now);
    return true;
}

function lossLine(client, guildId, entry) {
    return `📦 **${escape(entry.name)}**: ${itemList(client, entry.items)}`;
}

/* The summary posted in the thread when the incident ends. */
function buildSummary(client, guildId, summary, toolCupboards = []) {
    const intl = (key, vars) => client.intlGet(guildId, key, vars);
    const fields = [
        { name: intl('incidentDuration'), value: formatDuration(summary.durationMs), inline: true },
        { name: intl('incidentTriggers'), value: `${summary.triggers}`, inline: true },
        {
            name: intl('incidentResponders'),
            value: summary.responders.length > 0 ? summary.responders.map(escape).join(', ').slice(0, 1024) : '—',
            inline: true
        },
        {
            name: intl('incidentDeaths'),
            value: summary.deaths.length > 0 ?
                summary.deaths.map(d => `${escape(d.name)}${d.location ? ` (${escape(d.location)})` : ''}`).join(', ').slice(0, 1024) :
                '—',
            inline: false
        },
        {
            name: intl('incidentLost'),
            value: summary.lost.length > 0 ?
                summary.lost.map(l => `**${escape(l.name)}**${l.gone ? ` (${intl('incidentGone')})` : ''}: ${itemList(client, l.items)}`)
                    .join('\n').slice(0, 1024) :
                intl('incidentNothingLost'),
            inline: false
        }
    ];
    if (toolCupboards.length > 0) {
        fields.push({
            name: intl('incidentUpkeepNow'),
            value: toolCupboards.map(tc => `${escape(tc.name)}: ${tc.decaying ? intl('decayingCap') :
                tc.expiry ? `<t:${tc.expiry}:R>` : '?'}`).join('\n').slice(0, 1024),
            inline: false
        });
    }
    return new Discord.EmbedBuilder()
        .setColor(Constants.COLOR_GREY)
        .setTitle(`📋 ${intl('incidentSummary')}`)
        .setDescription(`<t:${sec(summary.startedAt)}:f> – <t:${sec(summary.endedAt)}:t>`)
        .addFields(fields);
}

async function postSummaryAndArchive(client, guildId, incident, summary, toolCupboards) {
    const target = await fetchChannel(client, incident.threadId || incident.channelId);
    if (!target) return;
    try {
        await target.send(ComponentsV2.convert({
            embeds: [buildSummary(client, guildId, summary, toolCupboards)], allowedMentions: { parse: [] }
        }));
        if (incident.threadId && typeof target.setArchived === 'function') await target.setArchived(true);
    }
    catch (e) {
        client.log(client.intlGet(null, 'warningCap'), `Raid incident: summary failed: ${e.message}`, 'warn');
    }
}

module.exports = {
    buildCard, buildSummary, postCard, refreshCard, postLine, postSummaryAndArchive, repeatLineDue,
    lossLine, itemList, formatDuration
};
