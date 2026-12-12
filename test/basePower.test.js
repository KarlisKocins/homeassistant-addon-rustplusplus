/*
    Base power sensor: signals, verdict, debounce, device choice, Home Assistant entity and the
    poll handler end to end with a fake Rust+ connection (node --test).
*/

const { test } = require('node:test');
const assert = require('node:assert');
const Path = require('node:path');

process.env.RPP_MQTT_DISCOVERY = 'false';

/* Stand-ins for the bot (index.js) and Discord, installed before the handler loads them. */
const announced = [];
const haCalls = [];
const indexPath = Path.join(__dirname, '..', 'index.js');
require.cache[indexPath] = {
    id: indexPath, filename: indexPath, loaded: true,
    exports: { client: {}, ha: { publishBasePower: (...args) => haCalls.push(args) } }
};
const messagesPath = require.resolve('../src/discordTools/discordMessages.js');
require.cache[messagesPath] = {
    id: messagesPath, filename: messagesPath, loaded: true,
    exports: {
        sendActivityNotificationMessage: async (guildId, serverId, color, text, steamId, title, everyone) =>
            announced.push({ text, title, everyone })
    }
};

const BasePower = require('../src/util/basePower.js');
const BasePowerHandler = require('../src/handlers/basePowerHandler.js');
const HomeAssistant = require('../src/structures/HomeAssistant.js');

const T0 = Date.UTC(2026, 11, 11, 1, 0, 0);

function monitorInfo(capacity) {
    return { entityInfo: { type: 3, payload: { capacity: capacity, items: [], hasProtection: false } } };
}
function alarmInfo(value) {
    return { entityInfo: { type: 2, payload: { value: value } } };
}

function server(extra = {}) {
    return {
        title: 'Test server',
        storageMonitors: { 11: { name: 'TC' }, 12: { name: 'Loot box' } },
        alarms: { 21: { name: 'Power line', mode: 'state' }, 22: { name: 'Door', mode: 'alarm' } },
        switches: { 31: { name: 'Lights' } },
        ...extra
    };
}

/* ------------------------------------------------------------------ signals */

test('a Storage Monitor with capacity 0 has no power, one with slots has power', () => {
    assert.strictEqual(BasePower.signalFromInfo('storageMonitors', monitorInfo(0)), 'unpowered');
    assert.strictEqual(BasePower.signalFromInfo('storageMonitors', monitorInfo(24)), 'powered');
    assert.strictEqual(BasePower.signalFromInfo('storageMonitors', monitorInfo(undefined)), 'unpowered');
});

test('a power sensor alarm follows its input', () => {
    assert.strictEqual(BasePower.signalFromInfo('alarms', alarmInfo(true)), 'powered');
    assert.strictEqual(BasePower.signalFromInfo('alarms', alarmInfo(false)), 'unpowered');
});

test('errors, timeouts, empty answers and wrong types are unknown, never "no power"', () => {
    assert.strictEqual(BasePower.signalFromInfo('storageMonitors', { error: { error: 'not_found' } }), 'unknown');
    assert.strictEqual(BasePower.signalFromInfo('storageMonitors', { error: 'Tokens did not replenish' }), 'unknown');
    assert.strictEqual(BasePower.signalFromInfo('storageMonitors', new Error('Timeout reached while waiting for response')), 'unknown');
    assert.strictEqual(BasePower.signalFromInfo('storageMonitors', {}), 'unknown');
    assert.strictEqual(BasePower.signalFromInfo('storageMonitors', undefined), 'unknown');
    assert.strictEqual(BasePower.signalFromInfo('storageMonitors', alarmInfo(false)), 'unknown');
    assert.strictEqual(BasePower.signalFromInfo('alarms', { entityInfo: { type: 'Alarm', payload: { value: true } } }), 'powered');
});

/* ------------------------------------------------------------------ verdict */

test('off only when every device that answered has no power', () => {
    assert.strictEqual(BasePower.evaluate(['unpowered', 'unpowered']), 'off');
    assert.strictEqual(BasePower.evaluate(['unpowered', 'unknown']), 'off');
    assert.strictEqual(BasePower.evaluate(['unpowered', 'powered']), 'on');
    assert.strictEqual(BasePower.evaluate(['unknown', 'unknown']), 'unknown');
    assert.strictEqual(BasePower.evaluate([]), 'unknown');
});

/* ------------------------------------------------------------------ debounce */

function run(verdicts, status = null) {
    let counts = null;
    const events = [];
    const states = [];
    verdicts.forEach((v, i) => {
        const r = BasePower.step(status, counts, v, T0 + i * 30000);
        status = r.status;
        counts = r.counts;
        states.push(status.state);
        if (r.event) events.push({ event: r.event, at: i, outageMs: r.outageMs });
    });
    return { status, states, events };
}

test('first state after turning on is not announced', () => {
    const r = run(['off', 'off']);
    assert.deepStrictEqual(r.states, ['unknown', 'off']);
    assert.deepStrictEqual(r.events, []);
});

test('on -> off needs two probes in a row, and is announced once', () => {
    const r = run(['on', 'on', 'off', 'on', 'off', 'off', 'off', 'off']);
    assert.deepStrictEqual(r.states, ['unknown', 'on', 'on', 'on', 'on', 'off', 'off', 'off']);
    assert.deepStrictEqual(r.events.map(e => e.event), ['out']);
});

test('restore also needs two probes and reports how long it was out', () => {
    const r = run(['on', 'on', 'off', 'off', 'off', 'on', 'off', 'on', 'on']);
    assert.deepStrictEqual(r.events.map(e => e.event), ['out', 'restored']);
    /* Confirmed out at probe 3, confirmed back at probe 8: 5 probes of 30 s. */
    assert.strictEqual(r.events[1].outageMs, 5 * 30000);
});

test('one unknown probe does not hide an outage; four in a row turn the state unknown', () => {
    const r = run(['on', 'on', 'off', 'off', 'unknown', 'off', 'off']);
    assert.deepStrictEqual(r.states.slice(3), ['off', 'off', 'off', 'off']);
    const long = run(['on', 'on', 'unknown', 'unknown', 'unknown', 'unknown']);
    assert.deepStrictEqual(long.states.slice(2), ['on', 'on', 'on', 'unknown']);
});

test('coming back from unknown to the same state is not announced and keeps the original time', () => {
    const r = run(['on', 'on', 'off', 'off', 'unknown', 'unknown', 'unknown', 'unknown', 'off', 'off']);
    assert.deepStrictEqual(r.events.map(e => e.event), ['out']);
    assert.strictEqual(r.status.state, 'off');
    assert.strictEqual(r.status.since, T0 + 3 * 30000);
});

test('unknown in the middle of an outage, then power back: announced as restored', () => {
    const r = run(['on', 'on', 'off', 'off', 'unknown', 'unknown', 'unknown', 'unknown', 'on', 'on']);
    assert.deepStrictEqual(r.events.map(e => e.event), ['out', 'restored']);
});

test('a saved status survives a restart: no second announcement for the same outage', () => {
    const before = run(['on', 'on', 'off', 'off']);
    const after = run(['off', 'off', 'off'], before.status);
    assert.deepStrictEqual(after.events, []);
    const back = run(['on', 'on'], before.status);
    assert.deepStrictEqual(back.events.map(e => e.event), ['restored']);
});

test('changed is only true when state or known changes, so the instance is not rewritten every probe', () => {
    let r = BasePower.step(null, null, 'on', T0);
    assert.strictEqual(r.changed, false);
    r = BasePower.step(r.status, r.counts, 'on', T0 + 1);
    assert.strictEqual(r.changed, true);
    r = BasePower.step(r.status, r.counts, 'on', T0 + 2);
    assert.strictEqual(r.changed, false);
});

/* ------------------------------------------------------------------ devices */

test('by default all Storage Monitors and only power sensor alarms count; switches never', () => {
    const keys = BasePower.chosen(server()).map(d => d.key);
    assert.deepStrictEqual(keys, ['storageMonitors:11', 'storageMonitors:12', 'alarms:21']);
});

test('a saved choice counts only the picked devices that still exist', () => {
    const s = server({ basePower: { enabled: true, devices: ['storageMonitors:12', 'storageMonitors:99'] } });
    assert.deepStrictEqual(BasePower.chosen(s).map(d => d.key), ['storageMonitors:12']);
});

test('an alarm switched away from power sensor mode stops counting', () => {
    const s = server({ basePower: { enabled: true, devices: ['alarms:21'] } });
    s.alarms[21].mode = 'incident';
    assert.deepStrictEqual(BasePower.chosen(s), []);
});

test('settings from the WebUI drop unknown, duplicate and non-power devices', () => {
    const clean = BasePower.sanitizeSettings(server(), {
        enabled: 1, devices: ['storageMonitors:11', 'storageMonitors:11', 'alarms:22', 'switches:31', 'junk', 'alarms:21']
    });
    assert.deepStrictEqual(clean, { enabled: true, everyone: false, devices: ['storageMonitors:11', 'alarms:21'] });
});

test('Home Assistant payload: ON/OFF/null with counts and per-device attributes', () => {
    const s = server({ basePower: { enabled: true, devices: [], status: { state: 'off', since: T0 } } });
    const view = BasePower.view(s, { 'storageMonitors:11': 'unpowered', 'alarms:21': 'unpowered' });
    const payload = BasePower.haPayload(view);
    assert.strictEqual(payload.state, 'OFF');
    assert.strictEqual(payload.since, new Date(T0).toISOString());
    assert.deepStrictEqual([payload.powered, payload.unpowered, payload.unknown], [0, 2, 1]);
    assert.strictEqual(payload.devices['Loot box'], 'unknown');
    const disabled = BasePower.view(server(), {});
    assert.strictEqual(BasePower.haPayload(disabled).state, null);
});

/* ------------------------------------------------------------------ HA entity */

test('HA: binary_sensor with device_class power, removed when turned off', () => {
    const ha = new HomeAssistant({});
    const published = [];
    ha.connected = true;
    ha.mqttClient = { publish: (topic, payload, options) => published.push({ topic, payload: `${payload}`, options }) };

    ha.publishBasePower('srv1', 'Test server', { state: 'ON', since: null, powered: 1, unpowered: 0, unknown: 0, devices: {} });
    const config = published.find(p => p.topic.endsWith('_base_power/config'));
    assert.ok(config, 'discovery config published');
    const parsed = JSON.parse(config.payload);
    assert.strictEqual(parsed.device_class, 'power');
    assert.ok(config.topic.startsWith('homeassistant/binary_sensor/'));
    assert.strictEqual(parsed.availability_mode, 'all');
    assert.ok(published.some(p => p.topic.endsWith('/power/state') && JSON.parse(p.payload).state === 'ON'));

    published.length = 0;
    ha.publishBasePower('srv1', 'Test server', { state: 'ON', since: null, powered: 1, unpowered: 0, unknown: 0, devices: {} });
    assert.strictEqual(published.length, 0, 'nothing republished when unchanged');

    ha.publishBasePower('srv1', 'Test server', null);
    assert.ok(published.some(p => p.topic.endsWith('_base_power/config') && p.payload === ''));
    published.length = 0;
    ha.publishBasePower('srv1', 'Test server', null);
    assert.strictEqual(published.length, 0, 'removal is sent once');
});

/* ------------------------------------------------------------------ handler */

function fakeWorld(serverData, answers) {
    const instance = { serverList: { srv1: serverData } };
    const client = {
        saved: 0,
        getInstance: () => instance,
        setInstance: () => { client.saved += 1; },
        intlGet: (g, id, vars) => `${id}${vars ? ' ' + JSON.stringify(vars) : ''}`,
        log: () => { }
    };
    const rustplus = {
        guildId: 'g1', serverId: 'srv1', log: () => { }, asked: [],
        getEntityInfoAsync: async (id) => {
            rustplus.asked.push(`${id}`);
            const answer = answers[`${id}`];
            return typeof answer === 'function' ? answer() : answer;
        }
    };
    return { instance, client, rustplus };
}

async function polls(world, count, start = T0) {
    for (let i = 0; i < count; i++) await BasePowerHandler.handler(world.rustplus, world.client, start + i * 10000);
}

test('handler: does nothing but keep HA clean while turned off', async () => {
    haCalls.length = 0;
    const world = fakeWorld(server(), {});
    await polls(world, 3);
    assert.deepStrictEqual(world.rustplus.asked, []);
    assert.ok(haCalls.every(c => c[2] === null));
});

test('handler: probes every third poll, announces the outage and the restore', async () => {
    announced.length = 0;
    const answers = { 11: monitorInfo(24), 12: monitorInfo(30), 21: alarmInfo(true) };
    const s = server({ basePower: { enabled: true, everyone: true, devices: [] } });
    const world = fakeWorld(s, answers);

    await polls(world, 6, T0); /* probes at poll 0 and 3: on, on */
    assert.strictEqual(world.rustplus.asked.length, 6);
    assert.strictEqual(s.basePower.status.state, 'on');
    assert.deepStrictEqual(announced, []);

    answers[11] = monitorInfo(0);
    answers[12] = monitorInfo(0);
    answers[21] = alarmInfo(false);
    await polls(world, 6, T0 + 60000);
    assert.strictEqual(s.basePower.status.state, 'off');
    assert.strictEqual(announced.length, 1);
    assert.match(announced[0].text, /basePowerOut/);
    assert.match(announced[0].text, /TC, Loot box, Power line/);
    assert.strictEqual(announced[0].everyone, true);

    answers[11] = monitorInfo(24);
    await polls(world, 6, T0 + 120000);
    assert.strictEqual(s.basePower.status.state, 'on');
    assert.strictEqual(announced.length, 2);
    assert.match(announced[1].text, /basePowerRestored/);
    assert.strictEqual(announced[1].everyone, false);
});

test('handler: destroyed or timing-out devices never cause an outage', async () => {
    announced.length = 0;
    const answers = { 11: monitorInfo(24), 12: monitorInfo(24), 21: alarmInfo(true) };
    const s = server({ basePower: { enabled: true, devices: [] } });
    const world = fakeWorld(s, answers);
    await polls(world, 6);
    answers[11] = { error: { error: 'not_found' } };
    answers[12] = () => new Error('Timeout reached while waiting for response');
    answers[21] = () => { throw new Error('socket closed'); };
    await polls(world, 30, T0 + 60000);
    assert.strictEqual(s.basePower.status.state, 'unknown');
    assert.deepStrictEqual(announced, []);
});

test('handler: one monitor on its own circuit keeps the base "on"', async () => {
    announced.length = 0;
    const answers = { 11: monitorInfo(0), 12: monitorInfo(24), 21: alarmInfo(false) };
    const s = server({ basePower: { enabled: true, devices: [] } });
    const world = fakeWorld(s, answers);
    await polls(world, 9);
    assert.strictEqual(s.basePower.status.state, 'on');
});

test('handler: duration text', () => {
    assert.strictEqual(BasePowerHandler.duration(20 * 1000), '1 min');
    assert.strictEqual(BasePowerHandler.duration(45 * 60000), '45 min');
    assert.strictEqual(BasePowerHandler.duration(120 * 60000), '2 h');
    assert.strictEqual(BasePowerHandler.duration(135 * 60000), '2 h 15 min');
});

test('handler: skips a round when the request budget is low, and tries again at the next poll', async () => {
    const answers = { 11: monitorInfo(24), 12: monitorInfo(24), 21: alarmInfo(true) };
    const s = server({ basePower: { enabled: true, devices: [] } });
    const world = fakeWorld(s, answers);
    let tokens = 5;
    world.rustplus.tokenBucket = { available: () => tokens };
    await polls(world, 3);
    assert.deepStrictEqual(world.rustplus.asked, [], 'nothing asked while the budget is low');
    assert.strictEqual(s.basePower.status, undefined, 'a skipped round is not an answer');
    tokens = 24;
    await polls(world, 1, T0 + 30000);
    assert.strictEqual(world.rustplus.asked.length, 3, 'asked at the very next poll');
});

test('handler: a Discord message that never answers does not hold up the poll', async () => {
    const messages = require.cache[messagesPath].exports;
    const original = messages.sendActivityNotificationMessage;
    messages.sendActivityNotificationMessage = () => new Promise(() => { });
    const previousMs = BasePowerHandler.ANNOUNCE_MS;
    BasePowerHandler.ANNOUNCE_MS = 20;
    try {
        const answers = { 11: monitorInfo(24), 12: monitorInfo(24), 21: alarmInfo(true) };
        const s = server({ title: 'Hang test', basePower: { enabled: true, devices: [] } });
        const world = fakeWorld(s, answers);
        world.rustplus.guildId = 'g-hang';
        await polls(world, 6);
        answers[11] = monitorInfo(0); answers[12] = monitorInfo(0); answers[21] = alarmInfo(false);
        const started = Date.now();
        await polls(world, 6, T0 + 60000);
        assert.strictEqual(s.basePower.status.state, 'off');
        assert.ok(Date.now() - started < 1000, 'poll moved on');
    }
    finally {
        messages.sendActivityNotificationMessage = original;
        BasePowerHandler.ANNOUNCE_MS = previousMs;
    }
});
