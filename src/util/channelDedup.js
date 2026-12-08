/*
    Helpers for finding and cleaning up duplicate rustplusplus categories and channels in a guild.

    Duplicates appear when the bot loses its instance file (add-on reinstall, wiped /data, /reset)
    and creates a fresh category next to the old one. On startup the bot keeps one copy (the one
    the instance points at, otherwise the oldest) and deletes the rest.
*/

const Discord = require('discord.js');

function sameName(a, b) {
    return typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
}

/**
 * Choose which of several same-named channels to keep.
 * The channel the instance already points at wins; otherwise the oldest one.
 * @param {Array<{id: string, createdTimestamp?: number}>} candidates
 * @param {string|null} storedId
 * @returns {{keep: object|undefined, remove: object[]}}
 */
function pickKeeper(candidates, storedId) {
    if (!candidates || candidates.length === 0) return { keep: undefined, remove: [] };

    let keep = storedId ? candidates.find(c => c.id === storedId) : undefined;
    if (!keep) {
        keep = [...candidates].sort((a, b) =>
            (a.createdTimestamp ?? 0) - (b.createdTimestamp ?? 0) || String(a.id).localeCompare(String(b.id)))[0];
    }
    return { keep, remove: candidates.filter(c => c !== keep) };
}

function findCategories(guild, name) {
    return [...guild.channels.cache.values()].filter(c =>
        c.type === Discord.ChannelType.GuildCategory && sameName(c.name, name));
}

function findTextChannelsInCategory(guild, categoryId, name) {
    return [...guild.channels.cache.values()].filter(c =>
        c.type === Discord.ChannelType.GuildText && c.parentId === categoryId && sameName(c.name, name));
}

/**
 * Text channels inside any of the given categories whose name matches any of the given names.
 */
function findTextChannelsInCategories(guild, categoryIds, names) {
    const wanted = names.filter(n => typeof n === 'string' && n.length > 0);
    return [...guild.channels.cache.values()].filter(c =>
        c.type === Discord.ChannelType.GuildText && categoryIds.includes(c.parentId) &&
        wanted.some(n => sameName(c.name, n)));
}

async function deleteChannel(client, channel, reason) {
    try {
        await channel.delete(reason);
        client.log(client.intlGet(null, 'infoCap'), `Deleted duplicate channel '${channel.name}' (${channel.id}).`);
    }
    catch (e) {
        client.log(client.intlGet(null, 'errorCap'),
            `Could not delete duplicate channel '${channel.name}' (${channel.id}): ${e.message}`, 'error');
    }
}

/**
 * Delete a category together with every channel inside it.
 */
async function deleteCategoryWithChildren(client, guild, category) {
    const children = [...guild.channels.cache.values()].filter(c => c.parentId === category.id);
    for (const child of children) {
        await deleteChannel(client, child, 'rustplusplus: duplicate category cleanup');
    }
    await deleteChannel(client, category, 'rustplusplus: duplicate category cleanup');
}

module.exports = {
    sameName,
    pickKeeper,
    findCategories,
    findTextChannelsInCategory,
    findTextChannelsInCategories,
    deleteChannel,
    deleteCategoryWithChildren
};
