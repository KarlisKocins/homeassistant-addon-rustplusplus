/*
    Base power: is the electricity in the base on? Rust+ has no "power" entity, so this is worked out
    from the smart devices that need power to answer:

    - Storage Monitor: draws 1 power. Unpowered, Rust+ still answers getEntityInfo for it, but with
      capacity 0 and no items (the same answer as a monitor that is not attached to a box).
    - Smart Alarm: its value is "has power at its input". An alarm wired straight to the base power
      (the alarm "state" mode) is a power sensor.
    - Smart Switch: needs no power and only reports on/off, so it says nothing about power.

    A device that does not answer (error, timeout, destroyed, unpaired) counts as unknown, never as
    "no power". Base power is OFF when every counted device that answered has no power, for two probes
    in a row (about 30-60 s); it is ON again at the first probe where one has power. Nothing is
    evaluated while the server itself is not answering (the poll stops before this runs), so a lost
    connection never looks like an outage.

    Saved per server in instance.serverList[serverId].basePower:
      { enabled, everyone, devices: ['storageMonitors:123', 'alarms:456'], status: { state, since, known, knownSince } }
    An empty devices list means "all Storage Monitors and all alarms in state mode".
*/

const AlarmModes = require('./alarmModes.js');

const KINDS = ['storageMonitors', 'alarms'];
const PROBE_EVERY_POLLS = 3;
const CONFIRM_PROBES = 2;
const UNKNOWN_PROBES = 4;
const MAX_DEVICES = 12;

function key(kind, entityId) {
    return `${kind}:${entityId}`;
}

function parseKey(value) {
    const match = /^(storageMonitors|alarms):(\d{1,10})$/.exec(`${value}`);
    return match ? { kind: match[1], entityId: match[2] } : null;
}

function settings(server) {
    const saved = server && server.basePower ? server.basePower : {};
    return {
        enabled: saved.enabled === true,
        everyone: saved.everyone === true,
        devices: Array.isArray(saved.devices) ? saved.devices.filter(d => parseKey(d)) : [],
        status: saved.status || null
    };
}

/* Every device that can count, with whether it does by default. */
function candidates(server) {
    const list = [];
    for (const [entityId, monitor] of Object.entries((server && server.storageMonitors) || {})) {
        list.push({ key: key('storageMonitors', entityId), kind: 'storageMonitors', entityId: `${entityId}`,
            name: monitor.name, byDefault: true });
    }
    /* Only alarms in "state" mode: in the other modes an alarm is wired to a sensor or a door, so
       "no power at its input" is its normal resting state, not an outage. */
    for (const [entityId, alarm] of Object.entries((server && server.alarms) || {})) {
        if (AlarmModes.modeOf(alarm) !== 'state') continue;
        list.push({ key: key('alarms', entityId), kind: 'alarms', entityId: `${entityId}`,
            name: alarm.name, byDefault: true });
    }
    return list;
}

/* The devices that count: the saved choice (only those that still exist), else the defaults. */
function chosen(server) {
    const all = candidates(server);
    const picked = settings(server).devices;
    const list = picked.length > 0 ? all.filter(d => picked.includes(d.key)) : all.filter(d => d.byDefault);
    return list.slice(0, MAX_DEVICES);
}

/* Rust+ AppEntityType of each kind. */
const ENTITY_TYPE = { alarms: [2, 'Alarm'], storageMonitors: [3, 'StorageMonitor'] };

/*
    One getEntityInfo answer -> 'powered', 'unpowered' or 'unknown'. Anything that is not a clean
    answer of the right type (an error such as not_found for a destroyed or unpaired device, a
    timeout, no tokens left) is unknown.
*/
function signalFromInfo(kind, info) {
    if (!info || info instanceof Error || info.error || !info.entityInfo || !info.entityInfo.payload) return 'unknown';
    const type = info.entityInfo.type;
    if (type !== undefined && type !== null && !(ENTITY_TYPE[kind] || []).includes(type)) return 'unknown';
    const payload = info.entityInfo.payload;
    if (kind === 'storageMonitors') return Number(payload.capacity) > 0 ? 'powered' : 'unpowered';
    if (kind === 'alarms') return payload.value ? 'powered' : 'unpowered';
    return 'unknown';
}

/* Signals of the counted devices -> 'on', 'off' or 'unknown'. */
function evaluate(signals) {
    const known = signals.filter(s => s === 'powered' || s === 'unpowered');
    if (known.length === 0) return 'unknown';
    return known.every(s => s === 'unpowered') ? 'off' : 'on';
}

/*
    Debounce. `status` is the saved status ({ state, since, known, knownSince } or null), `counts` the
    runtime streaks ({ off, on, unknown }, not saved), `verdict` this probe's evaluate().

    - state is what Home Assistant and the WebUI show: 'on', 'off' or 'unknown'. On and off need
      CONFIRM_PROBES probes in a row, so one odd answer (a flicker, a battery switching over) does
      not flip it. Unknown needs UNKNOWN_PROBES in a row, so one timeout does not hide an outage.
    - known is the last confirmed on/off and survives unknown spells. Only a change of known is
      announced: 'out' (on -> off) and 'restored' (off -> on, with how long it was out). The first
      state after turning the sensor on is not announced, and since a restart keeps the saved status,
      an outage that was already announced is not announced again.
*/
function step(status, counts, verdict, now = Date.now()) {
    const prev = status || { state: 'unknown', since: null, known: null, knownSince: null };
    const c = counts || { off: 0, on: 0, unknown: 0 };
    const next = { ...prev };
    const nextCounts = {
        off: verdict === 'off' ? c.off + 1 : 0,
        on: verdict === 'on' ? c.on + 1 : 0,
        unknown: verdict === 'unknown' ? c.unknown + 1 : 0
    };
    let event = null;
    let outageMs = null;

    if ((verdict === 'off' || verdict === 'on') && nextCounts[verdict] >= CONFIRM_PROBES && prev.state !== verdict) {
        next.state = verdict;
        if (prev.known === verdict) {
            /* Back from unknown to what it was: no announcement, and the time keeps counting. */
            next.since = prev.knownSince;
        }
        else {
            if (prev.known === 'on' && verdict === 'off') event = 'out';
            if (prev.known === 'off' && verdict === 'on') {
                event = 'restored';
                outageMs = prev.knownSince ? now - prev.knownSince : null;
            }
            next.since = now;
            next.known = verdict;
            next.knownSince = now;
        }
    }
    else if (verdict === 'unknown' && nextCounts.unknown >= UNKNOWN_PROBES && prev.state !== 'unknown') {
        next.state = 'unknown';
        next.since = now;
    }

    const changed = next.state !== prev.state || next.known !== prev.known;
    return { status: next, counts: nextCounts, changed: changed, event: event, outageMs: outageMs };
}

/* What the WebUI and Home Assistant show. `signals` is { key: signal } from the last probe. */
function view(server, signals = {}) {
    const s = settings(server);
    const status = s.status || { state: 'unknown', since: null };
    const devices = chosen(server).map(d => ({
        key: d.key, kind: d.kind, entityId: d.entityId, name: d.name, signal: signals[d.key] || 'unknown'
    }));
    return {
        enabled: s.enabled,
        everyone: s.everyone,
        custom: s.devices.length > 0,
        state: s.enabled ? status.state : 'unknown',
        since: s.enabled && status.since ? status.since : null,
        devices: devices,
        candidates: candidates(server)
    };
}

function haPayload(view) {
    const count = (signal) => view.devices.filter(d => d.signal === signal).length;
    return {
        state: view.state === 'on' ? 'ON' : view.state === 'off' ? 'OFF' : null,
        since: view.since ? new Date(view.since).toISOString() : null,
        powered: count('powered'),
        unpowered: count('unpowered'),
        unknown: count('unknown'),
        devices: Object.fromEntries(view.devices.map(d => [d.name || d.key, d.signal]))
    };
}

/* Validates a WebUI change: { enabled, everyone, devices }. Unknown device keys are dropped. */
function sanitizeSettings(server, body) {
    const allowed = new Set(candidates(server).map(d => d.key));
    const devices = Array.isArray(body && body.devices) ?
        [...new Set(body.devices.map(d => `${d}`).filter(d => allowed.has(d)))].slice(0, MAX_DEVICES) : [];
    return { enabled: Boolean(body && body.enabled), everyone: Boolean(body && body.everyone), devices: devices };
}

module.exports = {
    KINDS, PROBE_EVERY_POLLS, CONFIRM_PROBES, UNKNOWN_PROBES, MAX_DEVICES, ENTITY_TYPE,
    key, parseKey, settings, candidates, chosen, signalFromInfo, evaluate, step, view, haPayload, sanitizeSettings
};
