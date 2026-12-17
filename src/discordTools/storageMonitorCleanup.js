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
    Removes duplicate storage monitor cards from #storage-monitors (Dec 2026: 3.24.8 reposted the
    cards again and again and left many copies). Only the bot's own messages that carry a storage
    monitor "Edit" button are looked at. For each storage monitor the card the bot tracks is kept
    (or the newest card when the tracked one is not among them); every other copy is deleted.
    Alerts and other messages in the channel are never touched.
*/

const EDIT_PREFIX = 'StorageMonitorEdit';
const MAX_PAGES = 5;          /* look at the newest 500 messages */
const BULK_MAX_AGE_MS = 13 * 24 * 60 * 60 * 1000;   /* Discord bulk delete: younger than 14 days */

/* Every customId in a message's components, at any depth (classic rows and Components V2). */
function customIds(components) {
    const out = [];
    const walk = (node) => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) {
            node.forEach(walk);
            return;
        }
        const data = typeof node.toJSON === 'function' ? node.toJSON() : node;
        if (typeof data.custom_id === 'string') out.push(data.custom_id);
        if (typeof data.customId === 'string') out.push(data.customId);
        if (data.components) walk(data.components);
        if (data.accessory) walk(data.accessory);
    };
    walk(components);
    return out;
}

/*
    messages: [{ id, authorId, createdTimestamp, customIds }]. Returns the ids to delete.
    trackedIds: the message ids the bot keeps for its storage monitors.
*/
function pickDuplicates(messages, botId, trackedIds) {
    const tracked = new Set([...trackedIds].filter(Boolean).map(String));
    const groups = new Map();   /* card identifier -> messages */
    for (const message of messages) {
        if (`${message.authorId}` !== `${botId}`) continue;
        const edit = (message.customIds || []).find(id => id.startsWith(EDIT_PREFIX));
        if (!edit) continue;
        const key = edit.slice(EDIT_PREFIX.length);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(message);
    }
    const remove = [];
    for (const list of groups.values()) {
        if (list.length < 2) continue;
        const keep = list.find(m => tracked.has(`${m.id}`)) ||
            list.reduce((a, b) => (b.createdTimestamp > a.createdTimestamp ? b : a));
        for (const m of list) if (m !== keep) remove.push(`${m.id}`);
    }
    return remove;
}

function trackedMessageIds(instance) {
    const ids = [];
    for (const server of Object.values(instance.serverList || {})) {
        for (const entity of Object.values(server.storageMonitors || {})) {
            if (entity && entity.messageId) ids.push(`${entity.messageId}`);
        }
    }
    return ids;
}

/* Never throws. Returns how many messages were deleted. */
async function run(client, guildId) {
    try {
        const DiscordTools = require('./discordTools.js');
        const instance = client.getInstance(guildId);
        const channel = DiscordTools.getTextChannelById(guildId, instance.channelId.storageMonitors);
        if (!channel || !client.user) return 0;

        const messages = [];
        const byId = new Map();
        let before;
        for (let page = 0; page < MAX_PAGES; page++) {
            const fetched = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
            const list = [...fetched.values()];
            for (const m of list) {
                byId.set(m.id, m);
                messages.push({
                    id: m.id, authorId: m.author ? m.author.id : null,
                    createdTimestamp: m.createdTimestamp, customIds: customIds(m.components)
                });
            }
            if (list.length < 100) break;
            before = list[list.length - 1].id;
        }

        const remove = pickDuplicates(messages, client.user.id, trackedMessageIds(instance));
        if (remove.length === 0) return 0;

        const now = Date.now();
        const young = remove.filter(id => now - byId.get(id).createdTimestamp < BULK_MAX_AGE_MS);
        const old = remove.filter(id => !young.includes(id));
        let deleted = 0;
        for (let i = 0; i < young.length; i += 100) {
            const chunk = young.slice(i, i + 100);
            if (chunk.length === 1) {
                await byId.get(chunk[0]).delete();
                deleted += 1;
            }
            else {
                const done = await channel.bulkDelete(chunk, true);
                deleted += done ? done.size : 0;
            }
        }
        for (const id of old) {
            await byId.get(id).delete().then(() => { deleted += 1; }).catch(() => { });
        }
        client.log(client.intlGet(null, 'infoCap'),
            `Storage monitors: deleted ${deleted} duplicate card(s) in #storage-monitors.`);
        return deleted;
    }
    catch (e) {
        client.log(client.intlGet(null, 'warningCap'),
            `Storage monitors: duplicate clean-up failed: ${e && e.message}`, 'warn');
        return 0;
    }
}

module.exports = { run, pickDuplicates, customIds, trackedMessageIds };
