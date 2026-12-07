/*
    Wall display helpers (public/js/wall-math.js, an ES module) with node --test.
*/

const { test } = require('node:test');
const assert = require('node:assert');
const Path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(Path.join(__dirname, '..', 'public', 'js', 'wall-math.js')).href);

test('in-game clock speed is measured per phase and resets on jumps', async () => {
    const W = await load();
    let samples = [];
    samples = W.addTimeSample(samples, { at: 0, time: 12 }, true);
    samples = W.addTimeSample(samples, { at: 10000, time: 12.1 }, true);
    assert.strictEqual(W.gameRate(samples), null, 'under 20 s of samples');
    samples = W.addTimeSample(samples, { at: 30000, time: 12.3 }, true);
    assert.ok(Math.abs(W.gameRate(samples) - 0.3 / 30000) < 1e-15);

    const night = W.addTimeSample(samples, { at: 40000, time: 20 }, false);
    assert.strictEqual(night.length, 1, 'a new phase starts a new measurement');

    const skipped = W.addTimeSample(samples, { at: 40000, time: 18 }, true);
    assert.strictEqual(skipped.length, 1, 'a skip restarts the measurement');

    let midnight = W.addTimeSample([], { at: 0, time: 23.9 }, false);
    midnight = W.addTimeSample(midnight, { at: 30000, time: 0.1 }, false);
    assert.ok(Math.abs(W.gameRate(midnight) - 0.2 / 30000) < 1e-12, 'across midnight');
});

test('countdown to the next sunset or sunrise', async () => {
    const W = await load();
    const rate = 1 / 60000; /* one in-game hour per real minute */
    assert.strictEqual(W.untilPhaseChange({ time: 18, sunrise: 7, sunset: 19.5, isDay: true }, rate), 90000);
    assert.strictEqual(W.untilPhaseChange({ time: 23, sunrise: 7, sunset: 19.5, isDay: false }, rate), 8 * 60000);
    assert.strictEqual(W.untilPhaseChange({ time: 23, sunrise: 7, sunset: 19.5, isDay: false }, null), null);
});

test('new alarm triggers, never on the first update', async () => {
    const W = await load();
    const a = [{ entityId: '1', lastTrigger: 100 }, { entityId: '2', lastTrigger: null }];
    assert.deepStrictEqual(W.newAlarmTriggers(null, a), []);
    const b = [{ entityId: '1', lastTrigger: 100 }, { entityId: '2', lastTrigger: 200 }, { entityId: '3', lastTrigger: 300 }];
    assert.deepStrictEqual(W.newAlarmTriggers(a, b).map(x => x.entityId), ['2'], 'a newly added alarm is not a trigger');
});

test('formatting, runway levels, burn-in and the wake signature', async () => {
    const W = await load();
    assert.strictEqual(W.formatDuration(30), '<1m');
    assert.strictEqual(W.formatDuration(45 * 60), '45m');
    assert.strictEqual(W.formatDuration(3 * 3600 + 12 * 60), '3h 12m');
    assert.strictEqual(W.formatDuration(2 * 86400 + 4 * 3600), '2d 4h');

    const now = 1000000;
    assert.strictEqual(W.runwayLevel({ reachable: false }, now), 'unknown');
    assert.strictEqual(W.runwayLevel({ reachable: true, decaying: true }, now), 'decaying');
    assert.strictEqual(W.runwayLevel({ reachable: true, expiry: now + 3600 }, now), 'danger');
    assert.strictEqual(W.runwayLevel({ reachable: true, expiry: now + 12 * 3600 }, now), 'warn');
    assert.strictEqual(W.runwayLevel({ reachable: true, expiry: now + 48 * 3600 }, now), 'ok');

    const offsets = Array.from({ length: 8 }, (_, i) => W.burnInOffset(i));
    assert.ok(offsets.every(o => Math.hypot(o.x, o.y) <= 4.5));
    assert.deepStrictEqual(W.burnInOffset(8), W.burnInOffset(0));

    const data = { team: { players: [{ steamId: '1', isOnline: true, isAlive: true, x: 1 }] }, base: { alarms: [] }, time: { isDay: true } };
    const moved = { ...data, team: { players: [{ steamId: '1', isOnline: true, isAlive: true, x: 500 }] } };
    assert.strictEqual(W.wallSignature(data), W.wallSignature(moved), 'movement alone does not wake the screen');
    const died = { ...data, team: { players: [{ steamId: '1', isOnline: true, isAlive: false }] } };
    assert.notStrictEqual(W.wallSignature(data), W.wallSignature(died));
});
