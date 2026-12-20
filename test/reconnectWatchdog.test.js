const { test } = require('node:test');
const assert = require('node:assert');

/* These tests cover the restart path; read-only companion mode pauses instead (companionMode.test.js). */
require('../src/util/companionMode.js').setOverride({ enabled: false });

test('stall check: restarts only after 10 minutes without a finished poll', () => {
    const W = require('../src/util/reconnectWatchdog.js');
    const t0 = 1000000;
    assert.deepStrictEqual(W.stalled({ activeGuilds: ['g'], lastPollOkAt: {}, startedAt: t0, now: t0 + W.STALL_MS - 1 }), []);
    assert.deepStrictEqual(W.stalled({ activeGuilds: ['g'], lastPollOkAt: {}, startedAt: t0, now: t0 + W.STALL_MS }), ['g']);
    assert.deepStrictEqual(W.stalled({ activeGuilds: ['g'], lastPollOkAt: { g: t0 + 60000 }, startedAt: t0, now: t0 + W.STALL_MS }), []);
    assert.deepStrictEqual(W.stalled({ activeGuilds: [], lastPollOkAt: {}, startedAt: t0, now: t0 + 10 * W.STALL_MS }), []);
});

test('stall check does not count the time a refused token blocks the guild', () => {
    const Watchdog = require('../src/util/reconnectWatchdog.js');
    const RustRelay = require('../src/util/rustRelay.js');
    RustRelay.resetConnectionState();
    const server = { serverIp: '1.2.3.4', appPort: 28082, steamId: '7656' };
    const client = {
        watchdogStartedAt: 0,
        activeRustplusInstances: { g: true },
        lastPollOkAt: { g: 0 },
        getInstance: () => ({ activeServer: 's', serverList: { s: server } }),
        log: () => { },
        intlGet: () => 'x'
    };
    const key = RustRelay.stateKey('g', '1.2.3.4-28082', '7656');
    RustRelay.markAuthBlocked(key, 'rejected');
    let exited = false;
    assert.strictEqual(Watchdog.stallCheck(client, 30 * 60 * 1000, () => { exited = true; }), false);
    RustRelay.markWorked(key, 'relay');
    assert.strictEqual(Watchdog.stallCheck(client, 30 * 60 * 1000 + 1000, () => { exited = true; }), false);
    assert.strictEqual(Watchdog.stallCheck(client, 41 * 60 * 1000, () => { exited = true; }), true);
    RustRelay.resetConnectionState();
});
