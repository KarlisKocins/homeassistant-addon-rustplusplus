/*
    Copyright (C) 2022 Alexander Emanuelsson (alexemanuelol)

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

const Config = require('../../config');
const DiscordTools = require('../discordTools/discordTools.js');
const PermissionHandler = require('../handlers/permissionHandler.js');
const ChannelDedup = require('../util/channelDedup.js');
const Layout = require('./channelLayout.js');

/**
 * Create the bot's text channels in their categories, or bring existing ones in line.
 * @param {object} categories {control, feeds, admin} from SetupGuildCategory.
 */
module.exports = async (client, guild, categories) => {
    if (!categories) return;

    const instance = client.getInstance(guild.id);
    const migrate = Layout.needsMigration(instance);
    const ourCategoryIds = Object.values(categories).map(c => c.id);

    for (const def of Layout.channelsFor({ debug: Config.general.logLevel === 'debug' })) {
        await addTextChannel(client, guild, def, categories[def.group], ourCategoryIds, migrate);
    }

    if (migrate) {
        const updated = client.getInstance(guild.id);
        updated.channelLayoutVersion = Layout.LAYOUT_VERSION;
        client.setInstance(guild.id, updated);
    }
};

async function addTextChannel(client, guild, def, parent, ourCategoryIds, migrate) {
    const instance = client.getInstance(guild.id);
    const idName = def.idName;
    const baseName = client.intlGet(guild.id, def.nameKey);
    const name = Layout.channelName(def.emoji, baseName);
    const topic = client.intlGet(guild.id, def.topicKey);

    let channel = undefined;
    if (instance.channelId[idName] !== null && instance.channelId[idName] !== undefined) {
        channel = DiscordTools.getTextChannelById(guild.id, instance.channelId[idName]);
    }

    /* Reuse an existing copy of this channel in any of our categories, under its new or its old
       (layout 1) name, and delete any duplicates of it. */
    const candidates = ChannelDedup.findTextChannelsInCategories(guild, ourCategoryIds, [name, baseName]);
    let { keep, remove } = ChannelDedup.pickKeeper(candidates, channel ? channel.id : null);
    if (channel !== undefined) remove = candidates.filter(c => c.id !== channel.id);
    for (const duplicate of remove) {
        await ChannelDedup.deleteChannel(client, duplicate, 'rustplusplus: duplicate channel cleanup');
    }
    if (channel === undefined && keep) {
        channel = keep;
        instance.channelId[idName] = channel.id;
        client.setInstance(guild.id, instance);
        client.log(client.intlGet(null, 'infoCap'), `Reusing existing channel '${channel.name}' (${channel.id}).`);
    }

    if (channel === undefined) {
        channel = await DiscordTools.addTextChannel(guild.id, name);
        if (!channel) return;
        instance.channelId[idName] = channel.id;
        client.setInstance(guild.id, instance);

        await editChannel(client, channel, { topic: topic, parent: parent.id });
    }
    else {
        /* Name and topic changes are rate limited by Discord (two per ten minutes), so they are
           only sent once, when moving to the new layout. Moving the channel is always safe. */
        const edit = {};
        if (channel.parentId !== parent.id) edit.parent = parent.id;
        if (migrate && !ChannelDedup.sameName(channel.name, name)) edit.name = name;
        if (migrate && channel.topic !== topic) edit.topic = topic;
        if (Object.keys(edit).length > 0) await editChannel(client, channel, edit);
    }

    const perms = PermissionHandler.getPermissionsReset(client, guild, def.write);

    try {
        await channel.permissionOverwrites.set(perms);
    }
    catch (e) {
        /* Ignore */
    }

    try {
        await channel.lockPermissions();
    }
    catch (e) {
        /* Ignore */
    }
}

async function editChannel(client, channel, edit) {
    try {
        await channel.edit(edit);
    }
    catch (e) {
        client.log(client.intlGet(null, 'errorCap'),
            `Could not update channel '${channel.name}' (${channel.id}): ${e.message}`, 'error');
    }
}
