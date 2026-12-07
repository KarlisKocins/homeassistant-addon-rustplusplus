/*
    Raid incidents (pure state, no Discord): one per server at a time, opened by the first trigger of
    an alarm in "incident" mode and closed after QUIET_MS without a new trigger.

    The incident is stored in the instance file (server.incident) so it survives a restart. Finished
    incidents are kept in server.incidentHistory (newest first, at most HISTORY_MAX) for the WebUI.
*/

const QUIET_MS = 30 * 60 * 1000;
const FLUSH_MS = 60 * 1000;
const MAX_EVENTS = 200;
const HISTORY_MAX = 20;

/* { itemId: quantity } for a storage monitor's items, blueprints left out. */
function itemsMap(items) {
    const map = {};
    for (const item of Array.isArray(items) ? items : []) {
        if (!item || item.itemIsBlueprint) continue;
        const id = `${item.itemId}`;
        map[id] = (map[id] || 0) + (Number(item.quantity) || 0);
    }
    return map;
}

/* What went down between two item maps: { itemId: quantity lost } (only decreases). */
function losses(before, after) {
    const lost = {};
    for (const [id, quantity] of Object.entries(before || {})) {
        const now = (after || {})[id] || 0;
        if (now < quantity) lost[id] = quantity - now;
    }
    return lost;
}

/*
    The contents of every storage monitor of the server right now, from the live Rust+ state:
    { entityId: { name, items: { itemId: quantity } } }. Unknown (unreachable) monitors are skipped.
*/
function storageSnapshot(serverMonitors, liveMonitors) {
    const snapshot = {};
    for (const [entityId, monitor] of Object.entries(serverMonitors || {})) {
        const live = liveMonitors ? liveMonitors[entityId] : null;
        if (!live || live.capacity === 0) continue;
        snapshot[entityId] = { name: monitor.name, items: itemsMap(live.items) };
    }
    return snapshot;
}

function open(entityId, alarm, now, snapshot) {
    return {
        id: `${now}`,
        startedAt: now,
        lastTrigger: now,
        endedAt: null,
        messageId: null,
        channelId: null,
        threadId: null,
        alarms: {
            [entityId]: { name: alarm.name, location: alarm.location || null, triggers: 1, first: now, last: now }
        },
        responders: [],
        deaths: [],
        events: [{ at: now, type: 'trigger', entityId: entityId, text: alarm.name }],
        before: snapshot || {},
        seen: JSON.parse(JSON.stringify(snapshot || {})),
        pendingLosses: {},
        lastFlush: now
    };
}

function pushEvent(incident, event) {
    incident.events.push(event);
    if (incident.events.length > MAX_EVENTS) incident.events.splice(1, incident.events.length - MAX_EVENTS);
}

/* Another trigger during the incident. */
function recordTrigger(incident, entityId, alarm, now) {
    const entry = incident.alarms[entityId] ||
        (incident.alarms[entityId] = { name: alarm.name, location: alarm.location || null, triggers: 0, first: now, last: now });
    entry.triggers += 1;
    entry.last = now;
    incident.lastTrigger = now;
    pushEvent(incident, { at: now, type: 'trigger', entityId: entityId, text: alarm.name });
    return entry.triggers;
}

/* "I'm on it". Returns false when that member already responded. */
function addResponder(incident, userId, name, now) {
    if (incident.responders.some(r => r.userId === userId)) return false;
    incident.responders.push({ userId: userId, name: name, at: now });
    pushEvent(incident, { at: now, type: 'responder', text: name });
    return true;
}

function addDeath(incident, name, location, now) {
    incident.deaths.push({ name: name, location: location || null, at: now });
    pushEvent(incident, { at: now, type: 'death', text: location ? `${name} (${location})` : name });
}

function addNote(incident, type, text, now) {
    pushEvent(incident, { at: now, type: type, text: text });
}

/*
    A storage monitor changed: remember what went down since the last time it was seen. The losses
    are posted in batches (see takeLosses) so a box emptied item by item gives one line, not twenty.
*/
function recordStorage(incident, entityId, name, items) {
    const current = itemsMap(items);
    const previous = incident.seen[entityId];
    if (!previous) {
        incident.seen[entityId] = { name: name, items: current };
        if (!incident.before[entityId]) incident.before[entityId] = { name: name, items: current };
        return {};
    }
    const lost = losses(previous.items, current);
    previous.items = current;
    if (Object.keys(lost).length === 0) return lost;
    const pending = incident.pendingLosses[entityId] || (incident.pendingLosses[entityId] = { name: name, items: {} });
    for (const [id, quantity] of Object.entries(lost)) pending.items[id] = (pending.items[id] || 0) + quantity;
    return lost;
}

/* The batched losses, once FLUSH_MS has passed since the last batch (or when forced). */
function takeLosses(incident, now, force = false) {
    if (!force && now - incident.lastFlush < FLUSH_MS) return [];
    incident.lastFlush = now;
    const batch = Object.entries(incident.pendingLosses).map(([entityId, entry]) => ({ entityId, ...entry }));
    incident.pendingLosses = {};
    for (const entry of batch) {
        pushEvent(incident, { at: now, type: 'loss', entityId: entry.entityId, text: entry.name, items: entry.items });
    }
    return batch;
}

function shouldClose(incident, now, quietMs = QUIET_MS) {
    return Boolean(incident) && !incident.endedAt && now - incident.lastTrigger >= quietMs;
}

/* The end-of-incident summary. finalSnapshot is storageSnapshot() at the end. */
function summarize(incident, now, finalSnapshot = {}) {
    const triggers = Object.values(incident.alarms).reduce((sum, a) => sum + a.triggers, 0);
    const lost = [];
    for (const [entityId, before] of Object.entries(incident.before || {})) {
        const after = finalSnapshot[entityId];
        /* A monitor that no longer answers was probably destroyed, with what it held. */
        const items = losses(before.items, after ? after.items : {});
        if (Object.keys(items).length > 0) {
            lost.push({ entityId: entityId, name: before.name, items: items, gone: !after });
        }
    }
    return {
        startedAt: incident.startedAt,
        endedAt: now,
        durationMs: incident.lastTrigger - incident.startedAt,
        triggers: triggers,
        alarms: Object.entries(incident.alarms).map(([entityId, a]) => ({ entityId, ...a })),
        responders: incident.responders.map(r => r.name),
        deaths: incident.deaths,
        lost: lost
    };
}

/* What is kept of a finished incident for the WebUI timeline. */
function historyEntry(incident, summary) {
    return {
        id: incident.id,
        startedAt: incident.startedAt,
        endedAt: summary.endedAt,
        triggers: summary.triggers,
        alarms: summary.alarms.map(a => ({ name: a.name, location: a.location, triggers: a.triggers })),
        responders: summary.responders,
        deaths: summary.deaths,
        lost: summary.lost,
        events: incident.events.map(e => ({ at: e.at, type: e.type, text: e.text, items: e.items }))
    };
}

function addToHistory(history, entry) {
    const list = Array.isArray(history) ? history.slice() : [];
    list.unshift(entry);
    return list.slice(0, HISTORY_MAX);
}

module.exports = {
    QUIET_MS, FLUSH_MS, HISTORY_MAX,
    itemsMap, losses, storageSnapshot, open, recordTrigger, addResponder, addDeath, addNote,
    recordStorage, takeLosses, shouldClose, summarize, historyEntry, addToHistory
};
