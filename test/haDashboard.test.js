/*
    The ready-made Home Assistant dashboard (node --test).
*/

const { test } = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');

const HaDashboard = require('../src/util/haDashboard.js');

const DEVICE = { id: 'dev1', name: 'EU Main', identifiers: [['mqtt', 'rustplus_relay_1234']] };
const ACCOUNT = { id: 'dev2', name: 'Rust+ account 1', identifiers: [['mqtt', 'rustplus_account_1']] };

function entry(entityId, uniqueId, deviceId = 'dev1', extra = {}) {
    return { entity_id: entityId, unique_id: uniqueId, platform: 'mqtt', device_id: deviceId, disabled_by: null, ...extra };
}

const ENTRIES = [
    entry('sensor.eu_main_in_game_time', 'rustplus_relay_1234_ingame_time'),
    entry('binary_sensor.eu_main_night', 'rustplus_relay_1234_night'),
    entry('sensor.eu_main_next_sunrise_or_sunset', 'rustplus_relay_1234_next_day_night'),
    entry('binary_sensor.eu_main_rust_connected', 'rustplus_relay_1234_connected'),
    entry('sensor.eu_main_player_count', 'rustplus_relay_1234_players'),
    entry('sensor.eu_main_max_players', 'rustplus_relay_1234_max_players'),
    entry('event.eu_main_raid', 'rustplus_relay_1234_raid'),
    entry('event.eu_main_team', 'rustplus_relay_1234_team_event'),
    entry('notify.eu_main_team_chat', 'rustplus_relay_1234_team_chat'),
    entry('image.eu_main_map', 'rustplus_relay_1234_map'),
    entry('sensor.eu_main_ruuds', 'rustplus_relay_1234_team_76561198000000001', 'dev1', { original_name: 'Ruuds' }),
    entry('sensor.eu_main_main_base_protected_until', 'rustplus_relay-1234_99_protected_until'),
    entry('switch.eu_main_lights', 'rustplus_relay-1234_11', 'dev1', { original_name: 'Lights', name: 'Base lights' }),
    entry('binary_sensor.eu_main_core_alarm', 'rustplus_relay-1234_12'),
    entry('sensor.eu_main_loot_box', 'rustplus_relay-1234_13'),
    entry('sensor.token_status', 'rustplus_account_1_token_status', 'dev2'),
    entry('switch.other', 'something_else'),
    entry('switch.eu_main_disabled', 'rustplus_relay-1234_14', 'dev1', { disabled_by: 'user' })
];

test('roles: longer suffixes win over shorter ones', () => {
    assert.strictEqual(HaDashboard.roleOf(entry('sensor.x', 'rustplus_a_next_day_night')), 'nextDayNight');
    assert.strictEqual(HaDashboard.roleOf(entry('sensor.x', 'rustplus_a_max_players')), 'maxPlayers');
    assert.strictEqual(HaDashboard.roleOf(entry('sensor.x', 'rustplus_a_team_online')), 'teamOnline');
    assert.strictEqual(HaDashboard.roleOf(entry('sensor.x', 'rustplus_a_team_7656')), 'teammate');
    assert.strictEqual(HaDashboard.roleOf(entry('binary_sensor.x', 'rustplus_a_77')), 'alarm');
    assert.strictEqual(HaDashboard.roleOf(entry('binary_sensor.x', 'rustplus_a_base_power')), 'basePower');
});

test('entities are grouped per Rust server, without accounts, other integrations or disabled ones', () => {
    const servers = HaDashboard.groupEntities(ENTRIES, [DEVICE, ACCOUNT]);
    assert.strictEqual(servers.length, 1);
    assert.strictEqual(servers[0].name, 'EU Main');
    const e = servers[0].entities;
    assert.deepStrictEqual(e.switch, ['switch.eu_main_lights']);
    assert.deepStrictEqual(e.alarm, ['binary_sensor.eu_main_core_alarm']);
    assert.deepStrictEqual(e.storage, ['sensor.eu_main_loot_box']);
    assert.deepStrictEqual(e.teammate, ['sensor.eu_main_ruuds']);
    assert.deepStrictEqual(e.toolCupboard, ['sensor.eu_main_main_base_protected_until']);
});

test('one sections view per server with the main cards', () => {
    const config = HaDashboard.buildDashboard(HaDashboard.groupEntities(ENTRIES, [DEVICE, ACCOUNT]));
    assert.strictEqual(config.title, 'Rust++');
    assert.strictEqual(config.views.length, 1);
    const view = config.views[0];
    assert.strictEqual(view.type, 'sections');
    assert.strictEqual(view.path, 'eu-main');
    const headings = view.sections.map(s => s.cards[0].heading);
    assert.deepStrictEqual(headings, ['Server', 'Team', 'Tool Cupboards', 'Raids and team activity', 'Map',
        'Smart Switches', 'Smart Alarms', 'Storage Monitors']);
    const logbook = view.sections[3].cards[1];
    assert.strictEqual(logbook.type, 'logbook');
    assert.deepStrictEqual(logbook.target.entity_id, ['event.eu_main_raid', 'event.eu_main_team']);
    assert.strictEqual(view.sections[4].cards[1].entity, 'image.eu_main_map');
});

test('no entities yet: a view that says what to do', () => {
    const config = HaDashboard.buildDashboard([]);
    assert.strictEqual(config.views.length, 1);
    assert.strictEqual(config.views[0].sections[0].cards[0].type, 'markdown');
});

test('two servers with the same name get different paths', () => {
    const servers = [{ name: 'EU', entities: {} }, { name: 'EU', entities: {} }];
    const paths = HaDashboard.buildDashboard(servers).views.map(v => v.path);
    assert.deepStrictEqual(paths, ['eu', 'eu-2']);
});

test('YAML output quotes what YAML would misread', () => {
    const yaml = HaDashboard.toYaml({ title: 'Rust++', on: 'on', n: 3, list: [{ type: 'tile', entity: 'switch.a' }, 'x: y'], empty: [] });
    assert.strictEqual(yaml, [
        'title: Rust++',
        '"on": "on"',
        'n: 3',
        'list:',
        '  - type: tile',
        '    entity: switch.a',
        '  - "x: y"',
        'empty: []',
        ''
    ].join('\n'));
});

/* A WebSocket stand-in that answers like Home Assistant. */
function fakeWs(handlers) {
    const sent = [];
    class FakeSocket extends EventEmitter {
        constructor() {
            super();
            setImmediate(() => this.emit('message', JSON.stringify({ type: 'auth_required' })));
        }
        send(text) {
            const message = JSON.parse(text);
            sent.push(message);
            if (message.type === 'auth') {
                setImmediate(() => this.emit('message', JSON.stringify({ type: 'auth_ok' })));
                return;
            }
            const result = handlers[message.type] ? handlers[message.type](message) : null;
            setImmediate(() => this.emit('message', JSON.stringify({ id: message.id, type: 'result', success: true, result })));
        }
        close() { }
    }
    return { FakeSocket, sent };
}

test('install creates the dashboard when missing and saves the config', async () => {
    const { FakeSocket, sent } = fakeWs({
        'config/entity_registry/list': () => ENTRIES,
        'config/device_registry/list': () => [DEVICE, ACCOUNT],
        'lovelace/dashboards/list': () => []
    });
    const result = await HaDashboard.install({ token: 't', WebSocketImpl: FakeSocket });
    assert.strictEqual(result.created, true);
    assert.strictEqual(result.servers, 1);
    const types = sent.filter(m => m.type !== 'auth').map(m => m.type);
    assert.deepStrictEqual(types, ['config/entity_registry/list', 'config/device_registry/list',
        'lovelace/dashboards/list', 'lovelace/dashboards/create', 'lovelace/config/save']);
    const save = sent.find(m => m.type === 'lovelace/config/save');
    assert.strictEqual(save.url_path, 'rust-plus');
    assert.strictEqual(save.config.views[0].title, 'EU Main');
});

test('install only saves when the dashboard exists', async () => {
    const { FakeSocket, sent } = fakeWs({
        'config/entity_registry/list': () => ENTRIES,
        'config/device_registry/list': () => [DEVICE],
        'lovelace/dashboards/list': () => [{ url_path: 'rust-plus' }]
    });
    const result = await HaDashboard.install({ token: 't', WebSocketImpl: FakeSocket });
    assert.strictEqual(result.created, false);
    assert.ok(!sent.some(m => m.type === 'lovelace/dashboards/create'));
});

test('without a Supervisor token the API is reported as unavailable', async () => {
    await assert.rejects(HaDashboard.wsCall([{ type: 'x' }], { token: '' }), err => err.code === 'noApi');
});

test('tiles are named without the server name in front (user names win)', () => {
    const view = HaDashboard.buildDashboard(HaDashboard.groupEntities(ENTRIES, [DEVICE, ACCOUNT])).views[0];
    const cards = view.sections.flatMap(sec => sec.cards);
    assert.strictEqual(cards.find(c => c.entity === 'sensor.eu_main_ruuds').name, 'Ruuds');
    assert.strictEqual(cards.find(c => c.entity === 'switch.eu_main_lights').name, 'Base lights');
    assert.ok(!('name' in cards.find(c => c.entity === 'binary_sensor.eu_main_night')));
});
