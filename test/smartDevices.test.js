/*
    Adding Smart Switches, Smart Alarms and Storage Monitors by entity id (WebUI), and editing and
    removing them (node --test). Discord, Home Assistant and the Rust+ connection are stubbed.
*/

const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const Path = require('node:path');

const GUILD = '123456789012345678';
const SERVER = '1.2.3.4-28082';

let instance;
const calls = [];
const rustplus = {
    serverId: SERVER,
    isOperational: true,
    playerId: '76561198000000001',
    info: { correctedMapSize: 4000 },
    storageMonitors: {},
    entities: {},
    getEntityInfoAsync: async (id) => {
        const entity = rustplus.entities[id];
        return entity ? { entityInfo: entity } : { error: 'not_found' };
    },
    isResponseValid: async (response) => Boolean(response && !response.error),
    getTeamInfoAsync: async () => ({ error: 'no team' })
};
const client = {
    rustplusInstances: { [GUILD]: rustplus },
    intlGet: (g, key) => key,
    getInstance: () => instance,
    setInstance: (g, value) => { instance = value; },
    log: () => { }
};

function stub(modulePath, exports) {
    const resolved = require.resolve(modulePath);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}
const ha = {
    publishSwitchDiscovery: (...a) => calls.push(['haSwitch', ...a]),
    publishAlarmDiscovery: (...a) => calls.push(['haAlarm', ...a]),
    publishStorageMonitorDiscovery: (...a) => calls.push(['haStorage', ...a]),
    publishState: () => { },
    removeDiscovery: (...a) => calls.push(['haRemove', ...a])
};
stub(Path.join(__dirname, '..', 'index.js'), { client, ha });
stub(Path.join(__dirname, '..', 'src', 'discordTools', 'discordMessages.js'), {
    sendSmartSwitchMessage: async (...a) => calls.push(['switchMsg', ...a]),
    sendSmartAlarmMessage: async (...a) => calls.push(['alarmMsg', ...a]),
    sendStorageMonitorMessage: async (...a) => calls.push(['storageMsg', ...a]),
    sendSmartSwitchGroupMessage: async (...a) => calls.push(['groupMsg', ...a]),
    refreshDevicePanels: (...a) => calls.push(['panels', ...a])
});
stub(Path.join(__dirname, '..', 'src', 'discordTools', 'discordTools.js'), {
    deleteMessageById: async (...a) => calls.push(['deleteMsg', ...a])
});
stub(Path.join(__dirname, '..', 'src', 'util', 'keywords.js'), {
    getListOfUsedKeywords: () => ['taken']
});

const SmartDevices = require('../src/util/smartDevices.js');

beforeEach(() => {
    calls.length = 0;
    rustplus.isOperational = true;
    rustplus.storageMonitors = {};
    rustplus.entities = {
        111: { type: 1, payload: { value: true } },
        222: { type: 2, payload: { value: false } },
        333: { type: 3, payload: { value: false, capacity: 29, items: [{}, {}], protectionExpiry: 100, hasProtection: true } }
    };
    instance = {
        channelId: { switches: 'chS', alarms: 'chA', storageMonitors: 'chM' },
        serverList: {
            [SERVER]: {
                title: 'Test Server',
                switches: {},
                switchGroups: { g1: { name: 'G', switches: ['111', '999'] } },
                alarms: {},
                storageMonitors: {}
            }
        }
    };
});

test('parseEntityId accepts whole numbers in the 32-bit range only', () => {
    assert.strictEqual(SmartDevices.parseEntityId(' 42 '), '42');
    assert.strictEqual(SmartDevices.parseEntityId(42), '42');
    assert.strictEqual(SmartDevices.parseEntityId('0042'), '42');
    for (const bad of ['', '0', '-1', '1.5', 'abc', '4294967296', '__proto__', null, undefined, {}]) {
        assert.strictEqual(SmartDevices.parseEntityId(bad), null, `${bad}`);
    }
});

test('entityTypeMatches reads numeric and named Rust+ entity types', () => {
    assert.ok(SmartDevices.entityTypeMatches({ type: 1 }, 'switches'));
    assert.ok(SmartDevices.entityTypeMatches({ type: 'Alarm' }, 'alarms'));
    assert.ok(!SmartDevices.entityTypeMatches({ type: 3 }, 'alarms'));
    assert.strictEqual(SmartDevices.kindOfType(3), 'storageMonitors');
});

test('adding a switch by id stores it, sends its Discord message and announces it to Home Assistant', async () => {
    const result = await SmartDevices.addDeviceById(client, GUILD, 'switches', '111');
    assert.strictEqual(result.entityId, '111');
    const sw = instance.serverList[SERVER].switches['111'];
    assert.strictEqual(sw.active, true);
    assert.strictEqual(sw.reachable, true);
    assert.strictEqual(sw.server, 'Test Server');
    assert.ok(calls.some(c => c[0] === 'switchMsg' && c[3] === '111'));
    assert.ok(calls.some(c => c[0] === 'haSwitch'));
});

test('adding a storage monitor detects a Tool Cupboard and keeps its live contents', async () => {
    await SmartDevices.addDeviceById(client, GUILD, 'storageMonitors', '333');
    const monitor = instance.serverList[SERVER].storageMonitors['333'];
    assert.strictEqual(monitor.type, 'toolCupboard');
    assert.strictEqual(rustplus.storageMonitors['333'].items.length, 2);
    assert.ok(calls.some(c => c[0] === 'storageMsg'));
});

test('adding refuses unknown ids, the wrong type, duplicates and a disconnected bot', async () => {
    await assert.rejects(SmartDevices.addDeviceById(client, GUILD, 'alarms', '555'), { code: 'notFound', status: 404 });
    await assert.rejects(SmartDevices.addDeviceById(client, GUILD, 'alarms', '111'), { code: 'wrongType', status: 422 });
    await assert.rejects(SmartDevices.addDeviceById(client, GUILD, 'alarms', 'x1'), { code: 'invalidId' });
    await assert.rejects(SmartDevices.addDeviceById(client, GUILD, 'constructor', '111'), { code: 'invalidKind' });
    await SmartDevices.addDeviceById(client, GUILD, 'alarms', '222');
    await assert.rejects(SmartDevices.addDeviceById(client, GUILD, 'alarms', '222'), { code: 'exists', status: 409 });
    rustplus.isOperational = false;
    await assert.rejects(SmartDevices.addDeviceById(client, GUILD, 'switches', '111'), { code: 'notConnected' });
    assert.deepStrictEqual(Object.keys(instance.serverList[SERVER].switches), []);
});

test('editing an alarm changes name, message and @everyone but keeps a command already in use', async () => {
    await SmartDevices.addDeviceById(client, GUILD, 'alarms', '222');
    calls.length = 0;
    await SmartDevices.editDevice(client, GUILD, SERVER, 'alarms', '222',
        { name: '  Main\nbase ', message: 'Raid!', command: 'taken', everyone: true });
    const alarm = instance.serverList[SERVER].alarms['222'];
    assert.strictEqual(alarm.name, 'Main base');
    assert.strictEqual(alarm.message, 'Raid!');
    assert.strictEqual(alarm.everyone, true);
    assert.strictEqual(alarm.command, '222');
    assert.ok(calls.some(c => c[0] === 'alarmMsg'));
    assert.ok(calls.some(c => c[0] === 'haAlarm' && c[3] === 'Main base'));

    await SmartDevices.editDevice(client, GUILD, SERVER, 'alarms', '222', { name: '', command: 'door' });
    assert.strictEqual(alarm.name, 'Main base');
    assert.strictEqual(instance.serverList[SERVER].alarms['222'].command, 'door');
});

test('removing a switch deletes its message, Home Assistant entity and group membership', async () => {
    await SmartDevices.addDeviceById(client, GUILD, 'switches', '111');
    instance.serverList[SERVER].switches['111'].messageId = 'msg1';
    calls.length = 0;
    await SmartDevices.removeDevice(client, GUILD, SERVER, 'switches', '111');
    assert.ok(!instance.serverList[SERVER].switches['111']);
    assert.deepStrictEqual(instance.serverList[SERVER].switchGroups.g1.switches, ['999']);
    assert.ok(calls.some(c => c[0] === 'deleteMsg' && c[2] === 'chS' && c[3] === 'msg1'));
    assert.ok(calls.some(c => c[0] === 'haRemove' && c[3] === 'switch'));
    assert.ok(calls.some(c => c[0] === 'groupMsg' && c[3] === 'g1'));
    await assert.rejects(SmartDevices.removeDevice(client, GUILD, SERVER, 'switches', '111'), { code: 'notFound' });
});

test('removing a storage monitor removes its Home Assistant sensor', async () => {
    await SmartDevices.addDeviceById(client, GUILD, 'storageMonitors', '333');
    await SmartDevices.removeDevice(client, GUILD, SERVER, 'storageMonitors', '333');
    assert.ok(calls.some(c => c[0] === 'haRemove' && c[3] === 'sensor'));
    assert.ok(!rustplus.storageMonitors['333']);
});

test('listDevices returns sorted lists with live storage contents', async () => {
    await SmartDevices.addDeviceById(client, GUILD, 'storageMonitors', '333');
    instance.serverList[SERVER].switches = { 5: { name: 'b' }, 6: { name: 'a', reachable: false } };
    const list = SmartDevices.listDevices(client, GUILD, SERVER);
    assert.deepStrictEqual(list.switches.map(s => s.entityId), ['6', '5']);
    assert.strictEqual(list.switches[0].reachable, false);
    assert.strictEqual(list.storageMonitors[0].itemCount, 2);
    assert.strictEqual(list.storageMonitors[0].capacity, 29);
});
