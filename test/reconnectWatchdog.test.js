const { test } = require('node:test');
const assert = require('node:assert');

test('stall check: restarts only after 10 minutes without a finished poll', () => {
    const W = require('../src/util/reconnectWatchdog.js');
    const t0 = 1000000;
    assert.deepStrictEqual(W.stalled({ activeGuilds: ['g'], lastPollOkAt: {}, startedAt: t0, now: t0 + W.STALL_MS - 1 }), []);
    assert.deepStrictEqual(W.stalled({ activeGuilds: ['g'], lastPollOkAt: {}, startedAt: t0, now: t0 + W.STALL_MS }), ['g']);
    assert.deepStrictEqual(W.stalled({ activeGuilds: ['g'], lastPollOkAt: { g: t0 + 60000 }, startedAt: t0, now: t0 + W.STALL_MS }), []);
    assert.deepStrictEqual(W.stalled({ activeGuilds: [], lastPollOkAt: {}, startedAt: t0, now: t0 + 10 * W.STALL_MS }), []);
});
