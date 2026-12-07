/*
    The upkeep state of every Tool Cupboard monitor of the connected server, for !upkeep, /upkeep
    and the Base HQ board.
*/

const Timer = require('./timer.js');
const Upkeep = require('./upkeep.js');

/*
    One entry per Tool Cupboard monitor:
    { entityId, name, location, reachable, expiry, runway, decaying, limiting, need }
    limiting is an item name or null; need ({ itemName: quantity }) is null while the rates are
    still being learned, or when no top-up duration was asked for.
*/
function toolCupboards(client, rustplus, hours = null, now = Math.floor(Date.now() / 1000)) {
    const instance = client.getInstance(rustplus.guildId);
    const server = instance.serverList[rustplus.serverId];
    if (!server) return [];

    const result = [];
    for (const [entityId, entity] of Object.entries(server.storageMonitors || {})) {
        if (entity.type !== 'toolCupboard') continue;
        const state = rustplus.storageMonitors ? rustplus.storageMonitors[entityId] : null;
        const known = state && state.capacity !== 0;
        const expiry = known ? state.expiry || 0 : 0;
        const summary = known ? Upkeep.summarize(entity.upkeepHistory, now, expiry, state.items) : null;

        let need = null;
        if (summary && hours !== null) {
            const raw = Upkeep.topUp(summary, hours);
            if (raw) {
                need = {};
                /* In the fixed wood, stone, frags, HQM order (object keys that look numeric would sort first). */
                for (const id of Upkeep.UPKEEP_ITEM_IDS) {
                    if (raw[id] > 0) need[client.items.getName(id)] = raw[id];
                }
            }
        }

        result.push({
            entityId: entityId,
            name: entity.name,
            location: entity.location || null,
            reachable: entity.reachable !== false && Boolean(known),
            expiry: expiry,
            runway: summary ? summary.runway : 0,
            decaying: Boolean(known) && expiry === 0,
            limiting: summary && summary.limiting ? client.items.getName(summary.limiting) : null,
            need: need
        });
    }
    return result.sort((a, b) => (a.reachable === b.reachable ? a.runway - b.runway : a.reachable ? -1 : 1));
}

/* 72 to "3d", 36 to "36h". */
function formatHours(hours) {
    return hours % 24 === 0 ? `${hours / 24}d` : `${hours}h`;
}

/* In-game lines for !upkeep [duration]. */
function inGameLines(client, rustplus, hours = null, now = Math.floor(Date.now() / 1000)) {
    const guildId = rustplus.guildId;
    const intl = (key, vars) => client.intlGet(guildId, key, vars);
    const lines = [];
    for (const tc of toolCupboards(client, rustplus, hours, now)) {
        if (!tc.reachable) continue;
        if (tc.decaying) {
            lines.push(`${tc.name}: ${intl('decayingCap')}`);
            continue;
        }
        let line = `${tc.name}: ${intl('upkeepLeft', { time: Timer.secondsToFullScale(tc.runway, 's') })}`;
        if (tc.limiting) line += `, ${intl('upkeepFirstOut', { item: tc.limiting })}`;
        if (hours !== null) {
            const duration = formatHours(hours);
            if (tc.need === null) line += `. ${intl('upkeepLearning')}`;
            else if (Object.keys(tc.need).length === 0) line += `. ${intl('upkeepEnoughFor', { time: duration })}`;
            else {
                const list = Object.entries(tc.need).map(([item, n]) => `+${n} ${item}`).join(', ');
                line += `. ${intl('upkeepAddFor', { time: duration, items: list })}`;
            }
        }
        lines.push(line);
    }
    return lines;
}

module.exports = { toolCupboards, inGameLines, formatHours };
