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

const DiscordTools = require('../discordTools/discordTools.js');
const PermissionHandler = require('../handlers/permissionHandler.js');
const ChannelDedup = require('../util/channelDedup.js');

const CATEGORY_NAME = 'rustplusplus';

module.exports = async (client, guild) => {
    const instance = client.getInstance(guild.id);

    /* Make sure the channel cache holds every channel in the guild before looking for existing ones. */
    try {
        await guild.channels.fetch();
    }
    catch (e) {
        client.log(client.intlGet(null, 'errorCap'), `Could not fetch guild channels: ${e.message}`, 'error');
    }

    /* Reuse an existing rustplusplus category and delete any duplicates (with their channels). */
    const { keep, remove } = ChannelDedup.pickKeeper(
        ChannelDedup.findCategories(guild, CATEGORY_NAME), instance.channelId.category);
    for (const duplicate of remove) {
        await ChannelDedup.deleteCategoryWithChildren(client, guild, duplicate);
    }

    let category = undefined;
    if (instance.channelId.category !== null) {
        category = DiscordTools.getCategoryById(guild.id, instance.channelId.category);
    }
    if (category === undefined && keep) {
        category = keep;
        instance.channelId.category = category.id;
        client.setInstance(guild.id, instance);
        client.log(client.intlGet(null, 'infoCap'), `Reusing existing category '${category.name}' (${category.id}).`);
    }
    if (category === undefined) {
        category = await DiscordTools.addCategory(guild.id, CATEGORY_NAME);
        if (category) {
            instance.channelId.category = category.id;
            client.setInstance(guild.id, instance);
        } else {
            client.log(client.intlGet(null, 'errorCap'),
                'Failed to create category: addCategory returned undefined', 'error');
            return undefined;
        }
    }

    const perms = PermissionHandler.getPermissionsReset(client, guild, false);

    try {
        await category.permissionOverwrites.set(perms);
    }
    catch (e) {
        /* Ignore */
    }

    return category;
};