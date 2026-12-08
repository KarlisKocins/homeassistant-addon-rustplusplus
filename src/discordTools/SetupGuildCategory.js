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
const Layout = require('./channelLayout.js');

/**
 * Find or create the bot's three categories (Control, Feeds, Admin).
 * On a guild that still has the old single "rustplusplus" category, that category is kept and
 * renamed to Control, so its id (instance.channelId.category) does not change.
 * @returns {Promise<{control: object, feeds: object, admin: object}|undefined>} undefined if a
 *          category could not be created.
 */
module.exports = async (client, guild) => {
    /* Make sure the channel cache holds every channel in the guild before looking for existing ones. */
    try {
        await guild.channels.fetch();
    }
    catch (e) {
        client.log(client.intlGet(null, 'errorCap'), `Could not fetch guild channels: ${e.message}`, 'error');
    }

    const categories = {};
    for (const def of Layout.CATEGORIES) {
        const category = await setupCategory(client, guild, def);
        if (!category) return undefined;
        categories[def.group] = category;
    }
    return categories;
};

async function setupCategory(client, guild, def) {
    const instance = client.getInstance(guild.id);
    const storedId = instance.channelId[def.key] ?? null;

    /* Reuse an existing category of ours and delete any duplicates (with their channels).
       Control also matches the old "rustplusplus" name. */
    let candidates = ChannelDedup.findCategories(guild, def.name);
    if (def.key === 'category') {
        candidates = candidates.concat(ChannelDedup.findCategories(guild, Layout.LEGACY_CATEGORY_NAME));
    }
    const { keep, remove } = ChannelDedup.pickKeeper(candidates, storedId);
    for (const duplicate of remove) {
        await ChannelDedup.deleteCategoryWithChildren(client, guild, duplicate);
    }

    let category = undefined;
    if (storedId !== null) {
        category = DiscordTools.getCategoryById(guild.id, storedId);
    }
    if (category === undefined && keep) {
        category = keep;
        instance.channelId[def.key] = category.id;
        client.setInstance(guild.id, instance);
        client.log(client.intlGet(null, 'infoCap'), `Reusing existing category '${category.name}' (${category.id}).`);
    }
    if (category === undefined) {
        category = await DiscordTools.addCategory(guild.id, def.name);
        if (category) {
            instance.channelId[def.key] = category.id;
            client.setInstance(guild.id, instance);
        } else {
            client.log(client.intlGet(null, 'errorCap'),
                `Failed to create category '${def.name}': addCategory returned undefined`, 'error');
            return undefined;
        }
    }

    /* Rename once, when moving to the new layout. Discord allows only two renames per channel
       every ten minutes, so this never runs on every start. */
    if (Layout.needsMigration(instance) && !ChannelDedup.sameName(category.name, def.name)) {
        try {
            await category.setName(def.name);
        }
        catch (e) {
            client.log(client.intlGet(null, 'errorCap'),
                `Could not rename category '${category.name}' (${category.id}): ${e.message}`, 'error');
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
}
