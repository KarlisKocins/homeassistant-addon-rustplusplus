/*
    Home Assistant live entities: teammates, clock, Tool Cupboards, events and team chat (node --test).
*/

const { test } = require('node:test');
const assert = require('node:assert');

process.env.RPP_MQTT_DISCOVERY = 'false';

const HaLive = require('../src/util/haLive.js');
const HomeAssistant = require('../src/structures/HomeAssistant.js');

const SERVER_ID = 'relay-1234';
const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);

function fakeMqtt() {
    return {
        published: [],
        publish(topic, payload, options) {
            this.published.push({ topic, payload: Buffer.isBuffer(payload) ? payload : `${payload}`, options });
        }
    };
}

function player(fields = {}) {
    return {
        steamId: '76561198000000001', name: 'Ruuds', x: 1500.4, y: 900.6, isOnline: true, isAlive: true,
        spawnTime: 1765400000, deathTime: 0, afkSeconds: 0, wentOfflineTime: null,
        pos: { location: 'G14', monument: null, string: 'G14' }, ...fields
    };
}

function toolCupboard() {
    return {
        entity: { name: 'Main base', type: 'toolCupboard', upkeepHistory: [] },
        state: {
            capacity: 29, hasProtection: true, expiry: Math.floor(NOW / 1000) + 30 * 3600,
            items: [{ itemId: -151838493, quantity: 5000, itemIsBlueprint: false }]
        }
    };
}

function createHa(rustplus, server) {
    const instance = { serverList: { [SERVER_ID]: server } };
    const ha = new HomeAssistant({
        instances: { g1: instance },
        rustplusInstances: { g1: rustplus },
        getInstance: () => instance
    });
    ha.mqttClient = fakeMqtt();
    ha.connected = true;
    return ha;
}

function rustplusStub(extra = {}) {
    return {
        guildId: 'g1', serverId: SERVER_ID, isOperational: true,
        time: { time: 21.25, sunrise: 7, sunset: 19.5, getSecondsTillDayOrNight: () => 600 },
        info: { wipeTime: 1765000000 },
        team: { leaderSteamId: '76561198000000001', players: [player(), player({ steamId: '76561198000000002', name: 'Mika', isOnline: false })] },
        storageMonitors: {},
        sent: [],
        sendInGameMessage(text) { this.sent.push(text); },
        ...extra
    };
}

test('teammate state: offline beats dead, dead beats afk', () => {
    assert.strictEqual(HaLive.teamMemberState(player(), null, NOW).state, 'online');
    assert.strictEqual(HaLive.teamMemberState(player({ afkSeconds: 600 }), null, NOW).state, 'afk');
    assert.strictEqual(HaLive.teamMemberState(player({ isAlive: false, afkSeconds: 600 }), null, NOW).state, 'dead');
    assert.strictEqual(HaLive.teamMemberState(player({ isOnline: false, isAlive: false }), null, NOW).state, 'offline');
});

test('teammate attributes carry grid, leader, afk minutes and times', () => {
    const state = HaLive.teamMemberState(player({ afkSeconds: 610 }), '76561198000000001', NOW);
    assert.strictEqual(state.grid, 'G14');
    assert.strictEqual(state.leader, true);
    assert.strictEqual(state.afk_minutes, 10);
    assert.strictEqual(state.spawned_at, new Date(1765400000 * 1000).toISOString());
    assert.strictEqual(state.died_at, null);
    assert.strictEqual(state.x, 1500);
});

test('server state: clock, night and next change', () => {
    const live = HaLive.serverState({ time: 21.25, sunrise: 7, sunset: 19.5 }, 600, { wipeTime: 1765000000 },
        { players: [{ isOnline: true }, { isOnline: false }] }, NOW);
    assert.strictEqual(live.time, '21:15');
    assert.strictEqual(live.night, 'ON');
    assert.strictEqual(live.next_phase, 'day');
    assert.strictEqual(live.next_change, new Date(NOW + 600000).toISOString());
    assert.strictEqual(live.wipe_started, new Date(1765000000 * 1000).toISOString());
    assert.strictEqual(live.team_online, 1);
    assert.strictEqual(live.team_size, 2);
});

test('server state before the day length is learned has no next change', () => {
    const live = HaLive.serverState({ time: 12, sunrise: 7, sunset: 19.5 }, null, null, null, NOW);
    assert.strictEqual(live.night, 'OFF');
    assert.strictEqual(live.next_change, null);
    assert.strictEqual(live.wipe_started, null);
});

test('clock wraps and rejects junk', () => {
    assert.strictEqual(HaLive.clock(0), '00:00');
    assert.strictEqual(HaLive.clock(23.999), '23:59');
    assert.strictEqual(HaLive.clock(undefined), null);
});

test('tool cupboard: protected until and hours left, null while decaying', () => {
    const { entity, state } = toolCupboard();
    const tc = HaLive.toolCupboardState(entity, state, NOW);
    assert.strictEqual(tc.protected_until, new Date(state.expiry * 1000).toISOString());
    assert.strictEqual(tc.decaying, false);
    assert.strictEqual(tc.hours_left, 30);
    assert.strictEqual(tc.materials.Wood, 5000);

    const decaying = HaLive.toolCupboardState(entity, { ...state, expiry: 0 }, NOW);
    assert.strictEqual(decaying.protected_until, null);
    assert.strictEqual(decaying.decaying, true);
    assert.strictEqual(decaying.hours_left, 0);
});

test('storage state adds a total that fits a sensor state', () => {
    const state = HaLive.storageState({ items: [{ quantity: 64 }, { quantity: 400 }], capacity: 30 });
    assert.strictEqual(state.total, 464);
    assert.strictEqual(state.slots_used, 2);
    assert.strictEqual(HaLive.storageState(null), null);
});

test('storage monitor discovery no longer uses value_json.items (the dict method in Jinja)', () => {
    const ha = createHa(rustplusStub(), { title: 'EU Main', storageMonitors: {} });
    ha.publishStorageMonitorDiscovery(SERVER_ID, '42', 'Loot box', 'g1');
    const config = JSON.parse(ha.mqttClient.published[0].payload);
    assert.ok(!config.value_template.includes('value_json.items'));
    assert.ok(config.value_template.includes('value_json.total'));
});

test('publishLive announces the server entities, teammates and tool cupboards once', () => {
    const { entity, state } = toolCupboard();
    const rustplus = rustplusStub({ storageMonitors: { 99: state } });
    const ha = createHa(rustplus, { title: 'EU Main', storageMonitors: { 99: entity } });

    ha.publishLive(rustplus, NOW);
    const topics = ha.mqttClient.published.map(p => p.topic);
    const deviceId = 'rustplus_relay_1234';
    for (const expected of [
        `homeassistant/sensor/${deviceId}_ingame_time/config`,
        `homeassistant/binary_sensor/${deviceId}_night/config`,
        `homeassistant/event/${deviceId}_raid/config`,
        `homeassistant/notify/${deviceId}_team_chat/config`,
        `homeassistant/image/${deviceId}_map/config`,
        `homeassistant/sensor/${deviceId}_team_76561198000000001/config`,
        `homeassistant/sensor/rustplus_relay-1234_99_protected_until/config`,
        `rustplus/${SERVER_ID}/live/state`,
        `rustplus/${SERVER_ID}/team/76561198000000002/state`,
        `rustplus/${SERVER_ID}/99/upkeep`,
        `rustplus/${SERVER_ID}/99/state`
    ]) {
        assert.ok(topics.includes(expected), `missing ${expected}`);
    }

    const teammate = JSON.parse(ha.mqttClient.published.find(p => p.topic.endsWith('team_76561198000000001/config')).payload);
    assert.strictEqual(teammate.device_class, 'enum');
    assert.deepStrictEqual(teammate.options, HaLive.TEAM_STATES);
    assert.strictEqual(teammate.device.name, 'EU Main');

    const notify = JSON.parse(ha.mqttClient.published.find(p => p.topic.endsWith('_team_chat/config')).payload);
    assert.strictEqual(notify.command_topic, `rustplus/${SERVER_ID}/team_chat/set`);

    /* Nothing changed: the second poll publishes nothing. */
    const count = ha.mqttClient.published.length;
    ha.publishLive(rustplus, NOW + 5000);
    assert.strictEqual(ha.mqttClient.published.length, count);
});

test('a teammate who leaves is removed from Home Assistant', () => {
    const rustplus = rustplusStub();
    const ha = createHa(rustplus, { title: 'EU Main', storageMonitors: {} });
    ha.publishLive(rustplus, NOW);
    rustplus.team.players = rustplus.team.players.slice(0, 1);
    ha.publishLive(rustplus, NOW + 5000);

    const removal = ha.mqttClient.published.filter(p =>
        p.topic === 'homeassistant/sensor/rustplus_relay_1234_team_76561198000000002/config' && p.payload === '');
    assert.strictEqual(removal.length, 1);
});

test('events go out unretained with an event_type', () => {
    const ha = createHa(rustplusStub(), { title: 'EU Main', storageMonitors: {} });
    ha.publishTeamEvent(SERVER_ID, 'died', { name: 'Ruuds', location: 'G14' });
    ha.publishRaidEvent(SERVER_ID, 'started', { alarm: 'Core' });
    ha.publishChatEvent(SERVER_ID, { name: 'Mika', message: 'brb' });

    const [team, raid, chat] = ha.mqttClient.published;
    assert.strictEqual(team.topic, `rustplus/${SERVER_ID}/events/team`);
    assert.strictEqual(JSON.parse(team.payload).event_type, 'died');
    assert.strictEqual(team.options.retain, false);
    assert.strictEqual(raid.topic, `rustplus/${SERVER_ID}/events/raid`);
    assert.strictEqual(JSON.parse(chat.payload).message, 'brb');
});

test('the notify entity sends to the in-game team chat, not to a switch', async () => {
    const rustplus = rustplusStub({ turnSmartSwitchAsync: () => { throw new Error('must not toggle a switch'); } });
    const ha = createHa(rustplus, { title: 'EU Main', storageMonitors: {} });
    await ha.handleCommand(`rustplus/${SERVER_ID}/team_chat/set`, 'On my way, 2 min');
    assert.deepStrictEqual(rustplus.sent, ['On my way, 2 min']);

    await ha.handleCommand(`rustplus/${SERVER_ID}/team_chat/set`, '   ');
    assert.strictEqual(rustplus.sent.length, 1);
});

test('removing a server clears its live entities', () => {
    const rustplus = rustplusStub();
    const ha = createHa(rustplus, { title: 'EU Main', storageMonitors: {} });
    ha.publishLive(rustplus, NOW);
    ha.mqttClient.published = [];
    ha.removeServerDiscovery(SERVER_ID);
    const cleared = ha.mqttClient.published.filter(p => p.payload === '').map(p => p.topic);
    assert.ok(cleared.includes('homeassistant/event/rustplus_relay_1234_raid/config'));
    assert.ok(cleared.includes('homeassistant/sensor/rustplus_relay_1234_team_76561198000000001/config'));
    assert.ok(cleared.includes(`rustplus/${SERVER_ID}/map/image`));
});
