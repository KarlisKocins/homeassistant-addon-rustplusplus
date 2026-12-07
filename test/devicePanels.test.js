/*
    Compact switch and group panels (node --test): valid Components V2 pages within Discord's
    40-component limit, reusing the old cards' button ids.
*/

const { test } = require('node:test');
const assert = require('node:assert');
const Path = require('node:path');

const en = require('../src/languages/en.json');

const GUILD = '123456789012345678';
const SERVER = '1.2.3.4-28082';

function intlGet(guildId, key, vars = {}) {
    assert.ok(Object.prototype.hasOwnProperty.call(en, key), `missing string ${key}`);
    return en[key].replace(/\{(\w+)\}/g, (m, name) => (name in vars ? `${vars[name]}` : m));
}

let instance;
const client = { intlGet, getInstance: () => instance };

function stub(modulePath, exports) {
    const resolved = require.resolve(modulePath);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}
stub(Path.join(__dirname, '..', 'index.js'), { client });

const DevicePanels = require('../src/discordTools/devicePanels.js');

function makeSwitches(count) {
    const switches = {};
    for (let i = 0; i < count; i++) {
        switches[`${1000 + i}`] = {
            name: `Switch ${String(count - i).padStart(2, '0')}`, active: i % 2 === 0, reachable: i !== 3,
            location: 'G12', command: `sw${i}`, autoDayNightOnOff: i === 1 ? 2 : 0, dayNightOffset: i === 1 ? -10 : 0
        };
    }
    return switches;
}

function texts(json) {
    const out = [];
    const walk = (c) => {
        if (c.content) out.push(c.content);
        for (const child of c.components || []) walk(child);
    };
    walk(json);
    return out.join('\n');
}

test('switch panel: one row per switch with a single toggle, sorted by name, paged under 40 components', () => {
    instance = {
        generalSettings: { prefix: '!' },
        serverList: { [SERVER]: { title: 'My *server*', switches: makeSwitches(25), switchGroups: {} } }
    };
    const pages = DevicePanels.buildSwitchPages(client, GUILD, SERVER);
    assert.strictEqual(pages.length, 3, '25 switches at 11 per page');

    for (const page of pages) {
        assert.ok(page.flags & (1 << 15));
        assert.deepStrictEqual(page.allowedMentions, { parse: [] });
        const json = page.components[0].toJSON();
        assert.ok(DevicePanels.countComponents({ components: [json] }) <= 40,
            `${DevicePanels.countComponents({ components: [json] })} components`);
    }

    const first = page => page.components[0].toJSON();
    const all = texts(first(pages[0]));
    assert.match(all, /### Switches · My \\\*server\\\*/);
    assert.match(all, /13\/25 on · page 1\/3/);
    assert.ok(all.indexOf('Switch 01') < all.indexOf('Switch 02'), 'sorted by name');

    const everything = pages.map(p => JSON.stringify(first(p))).join('');
    assert.match(everything, /AUTO-NIGHT \(-10m\)/);
    assert.match(everything, /unreachable/);
    assert.match(everything, /`!sw0`/);
    assert.match(everything, /"custom_id":"SmartSwitchOff\{\\"serverId\\":\\"1\.2\.3\.4-28082\\",\\"entityId\\":\\"1000\\"\}"/);
    assert.match(everything, /"custom_id":"SmartSwitchOn\{/);
    assert.match(everything, /"custom_id":"SwitchPanelManage\{\\"serverId\\":\\"1\.2\.3\.4-28082\\",\\"page\\":2\}"/);
});

test('group panel: on/off buttons per group and a state count', () => {
    instance = {
        generalSettings: { prefix: '!' },
        serverList: {
            [SERVER]: {
                title: 'S',
                switches: makeSwitches(4),
                switchGroups: {
                    7: { name: 'Lights', command: 'lights', switches: ['1000', '1001', '1002'] },
                    8: { name: 'Empty', command: 'e', switches: [] }
                }
            }
        }
    };
    const pages = DevicePanels.buildGroupPages(client, GUILD, SERVER);
    assert.strictEqual(pages.length, 1);
    const json = JSON.stringify(pages[0].components[0].toJSON());
    assert.match(json, /:yellow_circle: \*\*Lights\*\* · 2\/3 switches on · `!lights`/);
    assert.match(json, /:black_circle: \*\*Empty\*\* · 0\/0 switches on/);
    assert.match(json, /GroupTurnOn\{\\"serverId\\":\\"1\.2\.3\.4-28082\\",\\"groupId\\":\\"7\\"\}/);
    assert.match(json, /GroupTurnOff/);
    assert.match(json, /GroupPanelManage/);

    instance.serverList[SERVER].switchGroups = Object.fromEntries(
        Array.from({ length: 9 }, (_, i) => [`${i}`, { name: `G${i}`, command: `g${i}`, switches: [] }]));
    const many = DevicePanels.buildGroupPages(client, GUILD, SERVER);
    assert.strictEqual(many.length, 2);
    for (const page of many) {
        assert.ok(DevicePanels.countComponents({ components: [page.components[0].toJSON()] }) <= 40);
    }
});

test('empty panels explain how to add devices', () => {
    instance = { generalSettings: { prefix: '!' }, serverList: { [SERVER]: { title: 'S', switches: {}, switchGroups: {} } } };
    assert.match(texts(DevicePanels.buildSwitchPages(client, GUILD, SERVER)[0].components[0].toJSON()), /No Smart Switches yet/);
    assert.match(texts(DevicePanels.buildGroupPages(client, GUILD, SERVER)[0].components[0].toJSON()), /No switch groups yet/);
});
