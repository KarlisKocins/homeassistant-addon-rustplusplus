const test = require('node:test');
const assert = require('node:assert');
const EditThrottle = require('../src/util/editThrottle.js');

test('edit throttle allows one edit per gap and one shared catch-up', () => {
    let t = 0;
    const timers = [];
    const throttle = EditThrottle.create(60000, { now: () => t, setTimeout: (fn, ms) => timers.push({ fn, ms }) });
    assert.strictEqual(throttle.wait('a'), 0);
    throttle.started('a');
    t = 1000;
    assert.strictEqual(throttle.wait('a'), 59000);
    assert.strictEqual(throttle.wait('b'), 0);
    let runs = 0;
    assert.strictEqual(throttle.later('a', 59000, () => runs++), true);
    assert.strictEqual(throttle.later('a', 58000, () => runs++), false);
    assert.strictEqual(timers.length, 1);
    t = 60000;
    assert.strictEqual(throttle.wait('a'), 0);
    timers[0].fn();
    assert.strictEqual(runs, 1);
    assert.strictEqual(throttle.later('a', 1000, () => runs++), true);
});
