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
    Sends a camera alert (structures/CameraWatcher.js): the camera picture with who was seen, in
    #activity and/or as a direct message to the chosen members, and as a Home Assistant event with an
    image entity. A member whose DMs are closed is mentioned in #activity instead.
*/

const Discord = require('discord.js');

const CameraAlerts = require('../util/cameraAlerts.js');

const COLOR = '#E8A33D';
const FILE_NAME = 'camera-alert.png';

function buildMessage({ cameraId, cameraName, players, serverTitle, now = Date.now(), png }) {
    const title = cameraName ? `${cameraName} (${cameraId})` : cameraId;
    const who = CameraAlerts.describePlayers(players);
    const ids = players.filter(p => p.steamId).map(p => `[${p.name || p.steamId}](https://steamcommunity.com/profiles/${p.steamId})`);
    const lines = [`**${who}** ${players.length === 1 ? 'is' : 'are'} on camera **${title}** · <t:${Math.floor(now / 1000)}:R>`];
    if (ids.length > 0) lines.push(`Steam: ${ids.slice(0, 10).join(', ')}`);
    if (players.some(p => !p.name && !p.steamId)) {
        lines.push('-# Rust+ shows a player\'s name only when they are close to the camera, and no Steam ID.');
    }

    const embed = new Discord.EmbedBuilder()
        .setColor(COLOR)
        .setTitle('👁️ Player spotted on camera')
        .setDescription(lines.join('\n'))
        .setTimestamp(new Date(now));
    if (serverTitle) embed.setFooter({ text: `${serverTitle}`.slice(0, 2048) });
    const files = [];
    if (png) {
        files.push(new Discord.AttachmentBuilder(png, { name: FILE_NAME }));
        embed.setImage(`attachment://${FILE_NAME}`);
    }
    return { embeds: [embed], files };
}

/*
    alert: { cameraId, cameraName, players, png, settings }. deps (tests): { sendToChannel(content),
    fetchUser(id), postFallback(userId, text), publishHa(attrs, png), serverTitle, now }.
    Returns { channel: bool, dms: number }.
*/
async function send(client, guildId, serverId, alert, deps = {}) {
    const now = deps.now || Date.now();
    const instance = client.getInstance(guildId);
    const serverTitle = deps.serverTitle ??
        (instance && instance.serverList && instance.serverList[serverId] ? instance.serverList[serverId].title : '');
    const make = () => buildMessage({ ...alert, serverTitle, now });

    const sendToChannel = deps.sendToChannel || (async (content) => {
        const DiscordMessages = require('./discordMessages.js');
        const channels = client.getInstance(guildId).channelId;
        return DiscordMessages.sendMessage(guildId, content, null, channels.cameraAlerts || channels.activity);
    });
    const fetchUser = deps.fetchUser || ((id) => client.users.fetch(id));
    const postFallback = deps.postFallback || (async (userId, text) => {
        await sendToChannel({ content: `<@${userId}> ${text}`, allowedMentions: { users: [userId] } });
    });

    const result = { channel: false, dms: 0 };
    if (alert.settings.channel) {
        try {
            await sendToChannel(make());
            result.channel = true;
        }
        catch (e) {
            client.log('CAMERA ALERTS', `Could not post the alert: ${e.message}`, 'error');
        }
    }
    for (const userId of alert.settings.dmUserIds) {
        try {
            const user = await fetchUser(userId);
            await user.send(make());
            result.dms += 1;
        }
        catch (e) {
            const who = CameraAlerts.describePlayers(alert.players);
            const where = alert.cameraName || alert.cameraId;
            try {
                await postFallback(userId, `${who} spotted on camera ${where} (your DMs are closed).`);
            }
            catch (err) { /* channel missing too */ }
        }
    }

    const attrs = {
        camera_id: alert.cameraId,
        camera_name: alert.cameraName || alert.cameraId,
        players: alert.players.map(p => p.name || p.steamId || 'unknown player').join(', '),
        steam_ids: alert.players.map(p => p.steamId).filter(Boolean).join(', '),
        count: alert.players.length
    };
    const publishHa = deps.publishHa || ((a, png) => {
        const Client = require('../../index.js');
        if (Client.ha && typeof Client.ha.publishCameraAlert === 'function') Client.ha.publishCameraAlert(serverId, png, a);
    });
    try {
        publishHa(attrs, alert.png);
    }
    catch (e) { /* Home Assistant is optional */ }

    client.log('CAMERA ALERTS', `${attrs.players} on camera ${attrs.camera_name}: ` +
        `${result.channel ? 'posted in the channel' : 'not posted'}, ${result.dms} DM(s).`);
    const noteAlert = deps.noteAlert || ((a) => require('../handlers/cameraAlertPanelHandler.js').noteAlert(client, guildId, a));
    try {
        noteAlert(alert);
    }
    catch (e) { /* the panel is optional */ }
    return result;
}

module.exports = { send, buildMessage };
