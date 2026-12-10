/*
    What a storage monitor's box looks like, like the game's own loot window: one slot per stack, in
    the order Rust+ sends them, with item, amount and a BP mark for blueprints. Also what changed since
    the contents last changed (+128 explosive ammo, -2 C4), so the card can badge it.

    Pure functions plus one in-memory tracker (`recordChange`). The Discord card
    (discordTools/storageCard.js) and the WebUI draw from `cardData`.
*/

/* Most slots drawn; a box bigger than this shows the first ones and "+N more". */
const MAX_SLOTS = 48;

/* Key of one kind of item: blueprints count apart from the items themselves. */
function itemKey(item) {
    return `${item.itemId}${item.itemIsBlueprint ? ':bp' : ''}`;
}

/* { itemKey: total quantity } of a list of Rust+ items. */
function totals(items) {
    const out = {};
    for (const item of items || []) {
        const key = itemKey(item);
        out[key] = (out[key] || 0) + (Number(item.quantity) || 0);
    }
    return out;
}

function sameTotals(a, b) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const key of keys) if ((a[key] || 0) !== (b[key] || 0)) return false;
    return true;
}

/* { itemKey: change } from `before` to `after`, without the unchanged ones. */
function diff(before, after) {
    const out = {};
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const key of keys) {
        const change = (after[key] || 0) - (before[key] || 0);
        if (change !== 0) out[key] = change;
    }
    return out;
}

/*
    Remembers the last two different contents of each box (by `key`, e.g. guild + entity id). Calling
    it again with the same contents changes nothing, so the badges stay until the box changes again.
    Returns { changes, changedAt } where changes is diff(previous, current) and changedAt the unix
    time of the last change (null before the first one this session).
*/
const seen = new Map();
function recordChange(key, items, now = Math.floor(Date.now() / 1000)) {
    const current = totals(items);
    const entry = seen.get(key);
    if (!entry) {
        seen.set(key, { current, changes: {}, changedAt: null });
        return { changes: {}, changedAt: null };
    }
    if (!sameTotals(entry.current, current)) {
        entry.changes = diff(entry.current, current);
        entry.current = current;
        entry.changedAt = now;
    }
    return { changes: entry.changes, changedAt: entry.changedAt };
}

function forget(key) {
    seen.delete(key);
}

/* Unix time the box last changed this session, or null. */
function lastChange(key) {
    const entry = seen.get(key);
    return entry ? entry.changedAt : null;
}

/* The tracker key of one storage monitor. */
function boxKey(guildId, serverId, entityId) {
    return `${guildId}:${serverId}:${entityId}`;
}

/*
    `state` is the live Rust+ state ({ items, capacity }), `lookup(itemId)` gives { shortname, name }
    or undefined, `tracked` is what recordChange returned (or null).

    { capacity, used, more, changedAt,
      slots: [{ itemId, shortname, name, quantity, blueprint, change }],
      removed: [{ itemId, shortname, name, blueprint, change }] }

    A change is shown once per kind of item, on its first slot. Items that are gone entirely are in
    `removed` so the card can show them as faded slots with their negative change.
*/
function cardData(state, lookup, tracked = null) {
    if (!state || !state.capacity) return null;
    const changes = tracked ? tracked.changes : {};
    const describe = (itemId) => {
        const info = lookup(`${itemId}`) || {};
        return { shortname: info.shortname || null, name: info.name || `${itemId}` };
    };

    const marked = new Set();
    const items = state.items || [];
    const slots = items.slice(0, MAX_SLOTS).map(item => {
        const key = itemKey(item);
        let change = 0;
        if (!marked.has(key) && changes[key]) {
            change = changes[key];
            marked.add(key);
        }
        return {
            itemId: `${item.itemId}`,
            ...describe(item.itemId),
            quantity: Number(item.quantity) || 0,
            blueprint: Boolean(item.itemIsBlueprint),
            change: change
        };
    });

    const present = new Set(items.map(itemKey));
    const removed = Object.entries(changes)
        .filter(([key, change]) => change < 0 && !present.has(key))
        .map(([key, change]) => {
            const [itemId, bp] = key.split(':');
            return { itemId, ...describe(itemId), blueprint: bp === 'bp', change };
        });

    return {
        capacity: Number(state.capacity) || 0,
        used: items.length,
        more: Math.max(0, items.length - MAX_SLOTS),
        changedAt: tracked ? tracked.changedAt : null,
        slots: slots,
        removed: removed
    };
}

/* 18000 to "18k", 3400 to "3,400", like short labels in the game's slots. */
function slotCount(n) {
    if (n >= 100000) return `${Math.floor(n / 1000)}k`;
    if (n >= 10000 && n % 1000 === 0) return `${n / 1000}k`;
    return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

module.exports = {
    MAX_SLOTS, itemKey, totals, diff, recordChange, forget, lastChange, boxKey, cardData, slotCount
};
