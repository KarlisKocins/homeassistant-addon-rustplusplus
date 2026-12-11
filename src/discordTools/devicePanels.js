/*
    Compact device panels (Discord Components V2) for #switches and #switchgroups.

    Instead of one large card per device, each channel holds a panel for the connected server:
    - #switches: one row per Smart Switch with a single Turn on / Turn off button;
    - #switchgroups: one row per group with Turn on and Turn off buttons.
    A "⚙" menu under each page opens the device's full card (auto mode, edit, delete, add/remove
    switches) as a message only the member who asked can see.

    The buttons keep the customIds of the old cards (SmartSwitchOn{…}, GroupTurnOn{…}, …), so the
    existing handlers are reused. A page holds at most 11 switches or 8 groups (the 40-component limit
    of a Components V2 message); larger bases get more pages.
*/

const Discord = require('discord.js');
const CustomId = require('../util/customId.js');
const { formatOffsets } = require('../util/dayNight.js');

const SWITCHES_PER_PAGE = 11;
const GROUPS_PER_PAGE = 8;
const ACCENT = 0xCE412B;

const AUTO_MODE_KEYS = {
    1: 'autoDayCap', 2: 'autoNightCap', 3: 'autoOnCap', 4: 'autoOffCap', 5: 'autoOnProximityCap',
    6: 'autoOffProximityCap', 7: 'autoOnAnyOnlineCap', 8: 'autoOffAnyOnlineCap', 9: 'autoNightAnyOnlineCap'
};

function escape(text) {
    return Discord.escapeMarkdown(`${text === undefined || text === null ? '' : text}`);
}

function byName(entries) {
    return entries.sort(([idA, a], [idB, b]) =>
        `${a.name}`.localeCompare(`${b.name}`, undefined, { sensitivity: 'base' }) || `${idA}`.localeCompare(`${idB}`));
}

function pages(list, size) {
    const result = [];
    for (let i = 0; i < list.length; i += size) result.push(list.slice(i, i + size));
    return result.length > 0 ? result : [[]];
}

function header(intl, titleKey, server, on, total, page, pageCount) {
    let text = `### ${intl(titleKey)} · ${escape(server.title)}`;
    if (total > 0) text += `\n${intl('panelOnCount', { on: on, total: total })}`;
    if (pageCount > 1) text += ` · ${intl('panelPage', { page: page + 1, pages: pageCount })}`;
    return new Discord.TextDisplayBuilder().setContent(text);
}

function payload(container) {
    return {
        components: [container],
        flags: Discord.MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] }
    };
}

function switchLine(client, guildId, prefix, entity) {
    const intl = (key, vars) => client.intlGet(guildId, key, vars);
    const parts = [`${entity.active ? ':green_circle:' : ':black_circle:'} **${escape(entity.name)}**`];
    if (entity.location) parts.push(escape(entity.location));
    if (AUTO_MODE_KEYS[entity.autoDayNightOnOff]) {
        let auto = intl(AUTO_MODE_KEYS[entity.autoDayNightOnOff]);
        const offsets = formatOffsets(entity);
        if (offsets && [1, 2, 9].includes(entity.autoDayNightOnOff)) auto += ` (${offsets})`;
        parts.push(auto);
    }
    if (entity.command) parts.push(`\`${prefix}${`${entity.command}`.replace(/`/g, '')}\``);
    if (entity.reachable === false) parts.push(`:warning: ${intl('panelUnreachable')}`);
    return parts.join(' · ');
}

/* The #switches panel pages for a server: an array of message payloads (at least one). */
function buildSwitchPages(client, guildId, serverId) {
    const intl = (key, vars) => client.intlGet(guildId, key, vars);
    const instance = client.getInstance(guildId);
    const server = instance.serverList[serverId];
    const prefix = instance.generalSettings.prefix;
    const entries = byName(Object.entries(server.switches || {}));
    const on = entries.filter(([, e]) => e.active).length;
    const split = pages(entries, SWITCHES_PER_PAGE);

    return split.map((page, index) => {
        const container = new Discord.ContainerBuilder().setAccentColor(ACCENT)
            .addTextDisplayComponents(header(intl, 'panelSwitchesTitle', server, on, entries.length, index, split.length));

        if (entries.length === 0) {
            container.addTextDisplayComponents(new Discord.TextDisplayBuilder().setContent(intl('panelNoSwitches')));
            return payload(container);
        }

        for (const [entityId, entity] of page) {
            const identifier = CustomId.encode({ serverId: serverId, entityId: entityId });
            container.addSectionComponents(new Discord.SectionBuilder()
                .addTextDisplayComponents(new Discord.TextDisplayBuilder()
                    .setContent(switchLine(client, guildId, prefix, entity)))
                .setButtonAccessory(new Discord.ButtonBuilder()
                    .setCustomId(`SmartSwitch${entity.active ? 'Off' : 'On'}${identifier}`)
                    .setLabel(intl(entity.active ? 'turnOffCap' : 'turnOnCap'))
                    .setStyle(entity.active ? Discord.ButtonStyle.Danger : Discord.ButtonStyle.Success)));
        }

        container.addActionRowComponents(new Discord.ActionRowBuilder().addComponents(
            new Discord.StringSelectMenuBuilder()
                .setCustomId(`SwitchPanelManage${CustomId.encode({ serverId: serverId, page: index })}`)
                .setPlaceholder(intl('panelManageSwitch'))
                .addOptions(page.map(([entityId, entity]) => ({
                    label: `${entity.name}`.slice(0, 100) || `${entityId}`,
                    description: `ID ${entityId}`,
                    value: `${entityId}`,
                    emoji: '⚙️'
                })))));
        return payload(container);
    });
}

/* The #switchgroups panel pages for a server. */
function buildGroupPages(client, guildId, serverId) {
    const intl = (key, vars) => client.intlGet(guildId, key, vars);
    const instance = client.getInstance(guildId);
    const server = instance.serverList[serverId];
    const prefix = instance.generalSettings.prefix;
    const entries = byName(Object.entries(server.switchGroups || {}));
    const split = pages(entries, GROUPS_PER_PAGE);

    const groupState = (group) => {
        const members = (group.switches || []).map(id => (server.switches || {})[id]).filter(Boolean);
        return { on: members.filter(e => e.active).length, total: members.length };
    };
    const groupsOn = entries.filter(([, g]) => groupState(g).on > 0).length;

    return split.map((page, index) => {
        const container = new Discord.ContainerBuilder().setAccentColor(ACCENT)
            .addTextDisplayComponents(header(intl, 'panelGroupsTitle', server, groupsOn, entries.length, index, split.length));

        if (entries.length === 0) {
            container.addTextDisplayComponents(new Discord.TextDisplayBuilder().setContent(intl('panelNoGroups')));
            return payload(container);
        }

        for (const [groupId, group] of page) {
            const state = groupState(group);
            const icon = state.on === 0 ? ':black_circle:' : state.on === state.total ? ':green_circle:' : ':yellow_circle:';
            let line = `${icon} **${escape(group.name)}** · ${intl('panelGroupOnCount', { on: state.on, total: state.total })}`;
            if (group.command) line += ` · \`${prefix}${`${group.command}`.replace(/`/g, '')}\``;
            const identifier = CustomId.encode({ serverId: serverId, groupId: groupId });
            container
                .addTextDisplayComponents(new Discord.TextDisplayBuilder().setContent(line))
                .addActionRowComponents(new Discord.ActionRowBuilder().addComponents(
                    new Discord.ButtonBuilder().setCustomId(`GroupTurnOn${identifier}`)
                        .setLabel(intl('turnOnCap')).setStyle(Discord.ButtonStyle.Success),
                    new Discord.ButtonBuilder().setCustomId(`GroupTurnOff${identifier}`)
                        .setLabel(intl('turnOffCap')).setStyle(Discord.ButtonStyle.Danger)));
        }

        container.addActionRowComponents(new Discord.ActionRowBuilder().addComponents(
            new Discord.StringSelectMenuBuilder()
                .setCustomId(`GroupPanelManage${CustomId.encode({ serverId: serverId, page: index })}`)
                .setPlaceholder(intl('panelManageGroup'))
                .addOptions(page.map(([groupId, group]) => ({
                    label: `${group.name}`.slice(0, 100) || `${groupId}`,
                    description: intl('panelGroupSwitches', { count: (group.switches || []).length }),
                    value: `${groupId}`,
                    emoji: '⚙️'
                })))));
        return payload(container);
    });
}

/* Count every component, nested ones included (Discord allows 40 per message). */
function countComponents(json) {
    let count = 0;
    const walk = (component) => {
        count += 1;
        for (const child of component.components || []) walk(child);
        if (component.accessory) walk(component.accessory);
    };
    for (const component of json.components || []) walk(component);
    return count;
}

module.exports = { buildSwitchPages, buildGroupPages, countComponents, SWITCHES_PER_PAGE, GROUPS_PER_PAGE };
