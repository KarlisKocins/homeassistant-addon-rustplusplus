/*
    Rust+ request budget and reconnect watchdog (node --test).
*/

const { test } = require('node:test');
const assert = require('node:assert');

const { TokenBucket } = require('../src/util/tokenBucket.js');
const Watchdog = require('../src/util/reconnectWatchdog.js');

function clock(start = 1000000) {
    const c = { t: start, now: () => c.t };
    return c;
}

test('token bucket starts full and refills from the clock, capped at the limit', () => {
    const c = clock();
    const bucket = new TokenBucket({ now: c.now });
    for (let i = 0; i < 24; i++) assert.ok(bucket.tryTake(1));
    assert.strictEqual(bucket.tryTake(1), false);

    c.t += 1000;
    assert.ok(Math.abs(bucket.available() - 3) < 1e-9);
    c.t += 60 * 60 * 1000;
    assert.strictEqual(bucket.available(), 24);
});

test('token bucket refills with no timer running (cannot get stuck at zero)', () => {
    const c = clock();
    const bucket = new TokenBucket({ now: c.now });
    bucket.tokens = 0;
    c.t += 10 * 1000;
    assert.ok(bucket.tryTake(5));
});

test('background requests leave a reserve for user actions', () => {
    const c = clock();
    const bucket = new TokenBucket({ now: c.now, reserve: 6 });
    bucket.tokens = 8;
    assert.strictEqual(bucket.tryTake(4, true), false);
    assert.ok(bucket.tryTake(4));
    assert.strictEqual(bucket.waitMs(1), 0);
});

test('waitMs says how long until a request fits', () => {
    const c = clock();
    const bucket = new TokenBucket({ now: c.now });
    bucket.tokens = 0;
    assert.strictEqual(bucket.waitMs(3), 1000);
    assert.strictEqual(bucket.waitMs(1, true), Math.ceil((7 / 3) * 1000));
});

test('watchdog leaves a connected or reconnecting guild alone', () => {
    const base = { active: true, hasServer: true, blocked: false, orphanSince: null, now: 0 };
    assert.strictEqual(Watchdog.decide({ ...base, hasInstance: true, hasTimer: false }).action, 'none');
    assert.strictEqual(Watchdog.decide({ ...base, hasInstance: false, hasTimer: true }).action, 'none');
});

test('watchdog reconnects a guild with no connection and no timer after the grace period', () => {
    const base = { active: true, hasServer: true, hasInstance: false, hasTimer: false, blocked: false };
    const first = Watchdog.decide({ ...base, orphanSince: null, now: 1000 });
    assert.deepStrictEqual(first, { action: 'wait', orphanSince: 1000 });
    const early = Watchdog.decide({ ...base, orphanSince: 1000, now: 1000 + Watchdog.GRACE_MS - 1 });
    assert.strictEqual(early.action, 'wait');
    const late = Watchdog.decide({ ...base, orphanSince: 1000, now: 1000 + Watchdog.GRACE_MS });
    assert.deepStrictEqual(late, { action: 'reconnect', orphanSince: null });
});

test('watchdog does not reconnect an inactive guild or a rejected token', () => {
    const base = { hasServer: true, hasInstance: false, hasTimer: false, orphanSince: 1, now: 10 ** 9 };
    assert.strictEqual(Watchdog.decide({ ...base, active: false, blocked: false }).action, 'none');
    assert.strictEqual(Watchdog.decide({ ...base, active: true, blocked: true }).action, 'none');
    assert.strictEqual(Watchdog.decide({ ...base, active: true, blocked: false, hasServer: false }).action, 'none');
});

test('watchdog check creates the connection for an orphaned guild', () => {
    const created = [];
    const client = {
        activeRustplusInstances: { g1: true },
        rustplusInstances: {},
        rustplusReconnectTimers: { g1: null },
        getInstance: () => ({
            activeServer: '1.2.3.4-28082',
            serverList: { '1.2.3.4-28082': { serverIp: '1.2.3.4', appPort: 28082, steamId: '7656', playerToken: 1 } }
        }),
        log: () => { },
        intlGet: () => 'WARNING',
        createRustplusInstance: (...args) => created.push(args)
    };
    Watchdog.check(client, 0);
    assert.strictEqual(created.length, 0);
    Watchdog.check(client, Watchdog.GRACE_MS);
    assert.deepStrictEqual(created, [['g1', '1.2.3.4', 28082, '7656', 1]]);
});
