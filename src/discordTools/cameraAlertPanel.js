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
    The #camera-alerts channel: one Components V2 panel at the top to set camera player alerts up
    with buttons and menus, and the alerts themselves below it.

    Controls (custom ids start with CameraAlert): on/off, post in this channel, DM me (for whoever
    presses it), add a camera (modal), which cameras (multi-select), cooldown (select), refresh.
    Settings and rules: util/cameraAlerts.js. The panel shows the settings of the server the bot is
    connected to (or the active server).
*/

const Discord = require('discord.js');

const CameraAlerts = require('../util/cameraAlerts.js');
const CameraList = require('../util/cameraList.js');

const ACCENT = 0xE8A33D;
const PREFIX = 'CameraAlert';
const IDS = {
    toggle: 'CameraAlertToggle',
    channel: 'CameraAlertChannel',
    dm: 'CameraAlertDm',
    add: 'CameraAlertAdd',
    refresh: 'CameraAlertRefresh',
    cameras: 'CameraAlertCameras',
    cooldown: 'CameraAlertCooldown',
    addModal: 'CameraAlertAddModal',
    addId: 'CameraAlertAddId',
    addName: 'CameraAlertAddName'
};
const ALL = '__all__';
const COOLDOWNS = [2, 5, 10, 15, 30, 60, 120];
const MAX_SELECT = 25;

const STATE_TEXT = {
    off: '⚪ Off',
    not_connected: '🟡 Waiting for the Rust server connection',
    no_cameras: '🔴 No cameras to watch: add one with ➕ Add camera',
    paused_online: '🟡 Paused: Rust+ blocks cameras while you are in game. Starts again when you log off.',
    busy: '🟡 Paused while someone has a camera open',
    cameras_failing: '🔴 The cameras do not answer: check their IDs',
    watching: '🟢 Watching'
};

function text(content) {
    return new Discord.TextDisplayBuilder().setContent(content);
}

function button(customId, label, style, emoji) {
    const b = new Discord.ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(style);
    if (emoji) b.setEmoji(emoji);
    return b;
}

/*
    The panel payload. data: { serverTitle, settings, cameras: [{ id, name, kind }], state, lastScan,
    lastAlert: { at, cameraId, who } | null }. With no server, a short notice.
*/
function build(data) {
    const container = new Discord.ContainerBuilder().setAccentColor(ACCENT);
    container.addTextDisplayComponents(text('## 👁️ Camera alerts\n' +
        '-# When one of your cameras sees a player outside your team, the camera picture is posted here ' +
        '(and sent by DM to who asked). Rust+ shows cameras only while you are offline in game.'));

    if (!data || !data.settings) {
        container.addTextDisplayComponents(text('Connect to a Rust server first (#servers), then press 🔄.'));
        container.addActionRowComponents(new Discord.ActionRowBuilder().addComponents(
            button(IDS.refresh, 'Refresh', Discord.ButtonStyle.Secondary, '🔄')));
        return payload(container);
    }

    const s = data.settings;
    const watched = CameraAlerts.watchList(s, data.cameras);
    const lines = [];
    lines.push(`**Status:** ${s.enabled ? (STATE_TEXT[data.state] || data.state || '') : STATE_TEXT.off}`);
    if (data.serverTitle) lines.push(`**Server:** ${data.serverTitle}`);
    lines.push(`**Cameras:** ${watched.length > 0 ? watched.map(id => {
        const cam = data.cameras.find(c => c.id === id);
        return cam && cam.name ? `${cam.name} (\`${id}\`)` : `\`${id}\``;
    }).join(', ') : 'none yet'}${s.cameras.length === 0 && watched.length > 0 ? ' · all saved' : ''}`);
    const where = [];
    if (s.channel) where.push('this channel');
    if (s.dmUserIds.length > 0) where.push(`DM to ${s.dmUserIds.map(id => `<@${id}>`).join(', ')}`);
    lines.push(`**Alerts go to:** ${where.length > 0 ? where.join(' and ') : 'nowhere yet: turn on 📢 or ✉️'}`);
    lines.push(`**Same player, same camera:** at most every ${s.cooldownMinutes} min`);
    if (data.lastAlert) {
        lines.push(`**Last alert:** ${data.lastAlert.who} on \`${data.lastAlert.cameraId}\` <t:${Math.floor(data.lastAlert.at / 1000)}:R>`);
    }
    container.addTextDisplayComponents(text(lines.join('\n')));
    container.addSeparatorComponents(new Discord.SeparatorBuilder().setDivider(true)
        .setSpacing(Discord.SeparatorSpacingSize.Small));

    container.addActionRowComponents(new Discord.ActionRowBuilder().addComponents(
        button(IDS.toggle, s.enabled ? 'Alerts on' : 'Alerts off',
            s.enabled ? Discord.ButtonStyle.Success : Discord.ButtonStyle.Danger, s.enabled ? '🔔' : '🔕'),
        button(IDS.channel, s.channel ? 'Post here: on' : 'Post here: off',
            s.channel ? Discord.ButtonStyle.Success : Discord.ButtonStyle.Secondary, '📢'),
        button(IDS.dm, 'DM me on/off', Discord.ButtonStyle.Primary, '✉️'),
        button(IDS.add, 'Add camera', Discord.ButtonStyle.Secondary, '➕'),
        button(IDS.refresh, 'Refresh', Discord.ButtonStyle.Secondary, '🔄')));

    if (data.cameras.length > 0) {
        const cameras = data.cameras.slice(0, MAX_SELECT - 1);
        const select = new Discord.StringSelectMenuBuilder()
            .setCustomId(IDS.cameras)
            .setPlaceholder('Cameras to watch')
            .setMinValues(1)
            .setMaxValues(cameras.length + 1)
            .addOptions([
                { label: 'All saved cameras', value: ALL, emoji: '📷', default: s.cameras.length === 0,
                    description: 'Also every camera you add later' },
                ...cameras.map(c => ({
                    label: (c.name ? `${c.name} (${c.id})` : c.id).slice(0, 100),
                    value: c.id,
                    default: s.cameras.includes(c.id),
                    description: c.kind ? ({ static: 'CCTV', ptz: 'PTZ camera', turret: 'Auto turret', drone: 'Drone' }[c.kind] || c.kind) : 'Camera'
                }))
            ]);
        container.addActionRowComponents(new Discord.ActionRowBuilder().addComponents(select));
    }

    const cooldowns = COOLDOWNS.includes(s.cooldownMinutes) ? COOLDOWNS : [...COOLDOWNS, s.cooldownMinutes].sort((a, b) => a - b);
    container.addActionRowComponents(new Discord.ActionRowBuilder().addComponents(
        new Discord.StringSelectMenuBuilder()
            .setCustomId(IDS.cooldown)
            .setPlaceholder('Cooldown')
            .addOptions(cooldowns.map(m => ({
                label: `Same player again after ${m} min`, value: `${m}`, default: m === s.cooldownMinutes
            })))));

    container.addTextDisplayComponents(text('-# Teammates are never reported. Also in the WebUI (Cameras → Player alerts) and `/cameraalert`.'));
    return payload(container);
}

function payload(container) {
    return { components: [container], flags: Discord.MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

function addCameraModal() {
    return new Discord.ModalBuilder()
        .setCustomId(IDS.addModal)
        .setTitle('Add a camera')
        .addComponents(
            new Discord.ActionRowBuilder().addComponents(new Discord.TextInputBuilder()
                .setCustomId(IDS.addId).setLabel('Camera ID (as set in game, case-sensitive)')
                .setStyle(Discord.TextInputStyle.Short).setMaxLength(32).setRequired(true)),
            new Discord.ActionRowBuilder().addComponents(new Discord.TextInputBuilder()
                .setCustomId(IDS.addName).setLabel('Name (optional), e.g. Front gate')
                .setStyle(Discord.TextInputStyle.Short).setMaxLength(40).setRequired(false)));
}

/*
    Apply a panel interaction to the stored data (pure). action: { id, userId, values, fields }.
    Returns { changed, error }.
*/
function apply(instance, serverId, action) {
    const s = CameraAlerts.get(instance, serverId);
    switch (action.id) {
        case IDS.toggle: CameraAlerts.set(instance, serverId, { enabled: !s.enabled }); break;
        case IDS.channel: CameraAlerts.set(instance, serverId, { channel: !s.channel }); break;
        case IDS.dm: CameraAlerts.setDm(instance, serverId, action.userId, !s.dmUserIds.includes(`${action.userId}`)); break;
        case IDS.cameras: {
            const values = action.values || [];
            CameraAlerts.set(instance, serverId, { cameras: values.includes(ALL) ? [] : values });
        } break;
        case IDS.cooldown: CameraAlerts.set(instance, serverId, { cooldownMinutes: Number((action.values || [])[0]) }); break;
        case IDS.addModal: {
            const id = `${(action.fields || {}).id || ''}`.trim();
            const name = `${(action.fields || {}).name || ''}`.trim();
            if (!CameraList.save(instance, serverId, id, { name })) {
                return { changed: false, error: 'Enter the camera ID as set in game (letters and digits, at most 32).' };
            }
        } break;
        case IDS.refresh: return { changed: false };
        default: return { changed: false, error: 'unknown' };
    }
    return { changed: true };
}

function isPanelId(customId) {
    return typeof customId === 'string' && customId.startsWith(PREFIX);
}

module.exports = { IDS, ALL, COOLDOWNS, build, apply, addCameraModal, isPanelId };
