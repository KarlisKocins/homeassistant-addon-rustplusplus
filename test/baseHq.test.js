/*
    Base HQ board (node --test): the state colour rules and a full build that Discord's own
    component builders accept. The bot is replaced by a stand-in with the real English strings.
*/

const { test } = require('node:test');
const assert = require('node:assert');
const Path = require('node:path');

const en = require('../src/languages/en.json');

const GUILD = '123456789012345678';
const SERVER = '1.2.3.4-28082';
const NOW = 1_800_000_000;
const H = 3600;

function intlGet(guildId, key, vars = {}) {
    assert.ok(Object.prototype.hasOwnProperty.call(en, key), `missing string ${key}`);
    return en[key].replace(/\{(\w+)\}/g, (m, name) => (name in vars ? `${vars[name]}` : m));
}

let instance;
const client = {
    intlGet,
    getInstance: () => instance,
    setInstance: (guildId, value) => { instance = value; },
    items: { getName: (id) => ({ '69511070': 'Metal Fragments', '-151838493': 'Wood' }[id] || `item ${id}`) },
    log: () => { }
};

function stub(modulePath, exports) {
    const resolved = require.resolve(modulePath);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}
stub(Path.join(__dirname, '..', 'index.js'), { client });

const BaseHq = require('../src/discordTools/baseHq.js');

function makeInstance(overrides = {}) {
    return {
        informationMessageId: { hq: null },
        serverList: {
            [SERVER]: {
                title: 'Test *Server*',
                img: 'https://example.com/server.png',
                connect: 'client.connect 1.2.3.4:28082',
                switches: {
                    1: { name: 'Lights', active: true, reachable: true },
                    2: { name: 'Turrets', active: false, reachable: true }
                },
                alarms: {
                    3: { name: 'Door', lastTrigger: NOW - 2 * H, reachable: true }
                },
                storageMonitors: {
                    4: { name: 'TC Main', type: 'toolCupboard', location: 'G12', reachable: true, upkeepHistory: [] }
                },
                ...overrides
            }
        }
    };
}

function makeRustplus(expiry) {
    const player = (name, extra) => ({
        name, steamId: '76561198000000001', teamLeader: false, isOnline: true, isAlive: true,
        pos: { string: 'G12' }, wentOfflineTime: null, getAfkSeconds: () => 0, ...extra
    });
    return {
        guildId: GUILD,
        serverId: SERVER,
        info: { players: 120, maxPlayers: 200, queuedPlayers: 4, wipeTime: NOW - 3 * 24 * H, isQueue: () => true },
        time: { time: 13.5, isDay: () => true, getSecondsTillDayOrNight: () => 1500 },
        team: {
            players: [
                player('Offline_guy', { isOnline: false, isAlive: true, wentOfflineTime: new Date((NOW - H) * 1000) }),
                player('Leader', { teamLeader: true }),
                player('Afk', { getAfkSeconds: () => 30 * 60 })
            ]
        },
        storageMonitors: { 4: { items: [{ itemId: 69511070, quantity: 500 }], expiry: expiry, capacity: 24 } }
    };
}

test('state: green, amber for low upkeep or unreachable devices, red for alarms and decay', () => {
    const tc = (runway, extra = {}) => ({ name: 'TC', reachable: true, decaying: false, runway, ...extra });
    assert.strictEqual(BaseHq.baseState([tc(48 * H)], {}, NOW).level, 'ok');
    assert.strictEqual(BaseHq.baseState([tc(20 * H)], {}, NOW).level, 'warn');
    assert.strictEqual(BaseHq.baseState([tc(5 * H)], {}, NOW).level, 'alert');
    assert.strictEqual(BaseHq.baseState([tc(0, { decaying: true })], {}, NOW).level, 'alert');
    assert.strictEqual(BaseHq.baseState([], { switches: { 1: { reachable: false } } }, NOW).level, 'warn');
    assert.strictEqual(BaseHq.baseState([], { alarms: { 1: { name: 'A', lastTrigger: NOW - 60 } } }, NOW).level, 'alert');
    assert.strictEqual(BaseHq.baseState([], { alarms: { 1: { name: 'A', lastTrigger: NOW - 3600 } } }, NOW).level, 'ok');
    assert.strictEqual(BaseHq.baseState([tc(5 * H, { reachable: false })], {}, NOW).level, 'ok', 'unknown TCs are not judged');
});

test('builds a valid Components V2 board', () => {
    instance = makeInstance();
    const payload = BaseHq.build(client, makeRustplus(NOW + 20 * H), NOW);
    assert.ok(payload.flags & (1 << 15), 'IsComponentsV2');
    assert.deepStrictEqual(payload.allowedMentions, { parse: [] });

    const json = payload.components[0].toJSON();
    assert.strictEqual(json.accent_color, 0xF1A33C, 'amber: 20 hours of upkeep');

    const texts = [];
    const walk = (c) => {
        if (c.content) texts.push(c.content);
        for (const child of c.components || []) walk(child);
    };
    walk(json);
    const all = texts.join('\n');

    assert.match(all, /## Test \\\*Server\\\*/, 'server title is escaped');
    assert.match(all, /Players \*\*120\/200\*\* \(4 in queue\)/);
    assert.match(all, new RegExp(`Wipe <t:${NOW - 3 * 24 * H}:R>`));
    assert.match(all, new RegExp(`night <t:${Math.round((NOW + 1500) / 60) * 60}:R>`));
    assert.match(all, /Needs attention/);
    assert.match(all, /TC Main: 20h/);
    assert.match(all, /2\/3 online/);
    assert.ok(all.indexOf('Leader') < all.indexOf('Offline\\_guy'), 'online first, names escaped');
    assert.match(all, /AFK since <t:/);
    assert.match(all, new RegExp(`offline since <t:${NOW - H}:R>`));
    assert.match(all, new RegExp(`\\*\\*TC Main\\*\\* \\(G12\\) · upkeep ends <t:${NOW + 20 * H}:R> :warning:`));
    assert.match(all, /1\/2 switches on/);
    assert.match(all, new RegExp(`last alarm Door <t:${NOW - 2 * H}:R>`));
    assert.ok(all.length < 4000);

    const button = JSON.stringify(json).match(/"custom_id":"(\w+)"/)[1];
    assert.strictEqual(button, 'BaseHqRefresh');
});

test('red when a TC is decaying, no thumbnail without an https image, empty base hint', () => {
    instance = makeInstance({ img: 'http://insecure/x.png' });
    const payload = BaseHq.build(client, makeRustplus(0), NOW);
    const json = payload.components[0].toJSON();
    assert.strictEqual(json.accent_color, 0xE74C3C);
    assert.ok(!JSON.stringify(json).includes('insecure'));
    assert.match(JSON.stringify(json), /TC Main is decaying/);

    instance = makeInstance({ switches: {}, alarms: {}, storageMonitors: {} });
    const empty = JSON.stringify(BaseHq.build(client, makeRustplus(0), NOW).components[0].toJSON());
    assert.match(empty, /No paired Tool Cupboard/);
    assert.match(empty, /All good/);
});

test('a big team is cut with a "+N more" line', () => {
    instance = makeInstance();
    const rustplus = makeRustplus(NOW + 48 * H);
    rustplus.team.players = Array.from({ length: 80 }, (_, i) => ({
        name: `Player_with_a_long_name_${i}`, steamId: '76561198000000001', isOnline: false, isAlive: false,
        pos: null, wentOfflineTime: new Date((NOW - i * 60) * 1000), getAfkSeconds: () => 0
    }));
    const json = JSON.stringify(BaseHq.build(client, rustplus, NOW).components[0].toJSON());
    assert.match(json, /\+\d+ more/);
});
