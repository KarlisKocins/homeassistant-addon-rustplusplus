const { test } = require('node:test');
const assert = require('node:assert');
const Path = require('path');

const indexPath = require.resolve(Path.join(__dirname, '..', 'index.js'));
if (!require.cache[indexPath]) {
    require.cache[indexPath] = { id: indexPath, filename: indexPath, loaded: true, exports: { client: {} } };
}
const DiscordMessages = require('../src/discordTools/discordMessages.js');

test('storage monitor fingerprint ignores fields that change but are not shown', () => {
    const f = DiscordMessages.storageMonitorFingerprint;
    const entity = { name: 'TC', type: 'toolCupboard', reachable: true, messageId: '1', upkeepHistory: [1], lastRunwayHours: 5 };
    const state = { items: [{ itemId: 1, quantity: 5 }], expiry: 100, capacity: 24 };
    const a = f(entity, state);
    assert.strictEqual(f({ ...entity, messageId: '2', upkeepHistory: [1, 2], lastRunwayHours: 4 }, state), a);
    assert.notStrictEqual(f(entity, { ...state, items: [{ itemId: 1, quantity: 4 }] }), a);
    assert.notStrictEqual(f({ ...entity, name: 'Main TC' }, state), a);
});
