/*
    Compact Discord custom_id payloads (node --test): round trips, old JSON ids still decode, and
    every custom_id built with a server key fits Discord's 100-character cap.
*/

const { test } = require('node:test');
const assert = require('node:assert');
const Fs = require('node:fs');
const Path = require('node:path');

const CustomId = require('../src/util/customId.js');

const RELAY = 'relay-ead625ed-0fa4-47a2-8c52-7d172914f1cb';
const LONG_HOST = 'rust.some-really-long-community-hostname.example.com-28082';

test('the custom_id from the crash report now fits', () => {
    const id = `StorageMonitorToolCupboardEveryone${CustomId.encode({ serverId: RELAY, entityId: '87390302' })}`;
    assert.ok(id.length <= 100, `${id} is ${id.length} characters`);
    assert.deepStrictEqual(CustomId.decode(id.replace('StorageMonitorToolCupboardEveryone', '')),
        { serverId: RELAY, entityId: '87390302' });
});

test('round trips keep strings and numbers', () => {
    for (const ids of [
        { serverId: '123.45.67.89-28082', entityId: '4294967295' },
        { serverId: RELAY, groupId: '7' },
        { serverId: 'relay-abc_DEF-123', page: 3 },
        { trackerId: '12' },
        { serverId: 'odd;id=with%chars', entityId: '1' },
        { serverId: '[2001:db8::1]-28082', entityId: '5' }
    ]) {
        assert.deepStrictEqual(CustomId.decode(CustomId.encode(ids)), ids);
    }
});

test('a relay key in upper case is hashed, then resolved exactly', () => {
    const upper = RELAY.toUpperCase().replace('RELAY', 'relay');
    const instance = { serverList: { [upper]: {} } };
    assert.deepStrictEqual(CustomId.decode(CustomId.encode({ serverId: upper }), instance), { serverId: upper });
});

test('an over-long server key is hashed and resolved through the instance', () => {
    const payload = CustomId.encode({ serverId: LONG_HOST, entityId: '1' });
    assert.ok(!payload.includes(LONG_HOST));
    const instance = { serverList: { [LONG_HOST]: {}, '1.2.3.4-1': {} }, serverListLite: {} };
    assert.deepStrictEqual(CustomId.decode(payload, instance), { serverId: LONG_HOST, entityId: '1' });
    /* Unknown server: still decodes, to a key no server has, so handlers treat it as stale. */
    assert.strictEqual(CustomId.decode(payload, { serverList: {} }).serverId.startsWith('^'), true);
});

test('old JSON ids on existing messages still decode', () => {
    const legacy = `{"serverId":"1.2.3.4-28082","entityId":"99"}`;
    assert.deepStrictEqual(CustomId.decode(legacy), { serverId: '1.2.3.4-28082', entityId: '99' });
    assert.deepStrictEqual(CustomId.decode('{"serverId":"x","page":2}'), { serverId: 'x', page: 2 });
});

test('every custom_id prefix in the source fits with a worst-case payload', () => {
    const dir = Path.join(__dirname, '..', 'src');
    const files = ['discordTools/discordButtons.js', 'discordTools/discordSelectMenus.js',
        'discordTools/discordModals.js', 'discordTools/devicePanels.js', 'discordTools/raidIncidentMessages.js'];
    const prefixes = new Set();
    for (const file of files) {
        const src = Fs.readFileSync(Path.join(dir, file), 'utf8');
        for (const m of src.matchAll(/`([A-Za-z]+)(?:\$\{[^}]*\?[^}]*\})?([A-Za-z]*)\$\{(?:identifier|CustomId\.encode)/g)) {
            prefixes.add(m[1] + m[2]);
        }
        for (const m of src.matchAll(/`([A-Za-z]+)\$\{entity\.active \? '(\w+)' : '(\w+)'\}/g)) {
            prefixes.add(m[1] + m[2]);
            prefixes.add(m[1] + m[3]);
        }
    }
    assert.ok(prefixes.size > 30, `found only ${prefixes.size} prefixes`);

    const worst = [
        { serverId: RELAY, entityId: '4294967295' },
        { serverId: LONG_HOST, entityId: '4294967295' },
        { serverId: 'relay-' + 'x'.repeat(25), entityId: '4294967295' },
        { serverId: RELAY, groupId: '999999' },
        { serverId: RELAY, page: 9999 },
        { trackerId: '999999' }
    ];
    for (const prefix of prefixes) {
        for (const ids of worst) {
            const id = `${prefix}${CustomId.encode(ids)}`;
            assert.ok(id.length <= 100, `${id} is ${id.length} characters`);
        }
    }
});
