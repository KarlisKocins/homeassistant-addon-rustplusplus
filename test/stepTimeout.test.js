const { test } = require('node:test');
const assert = require('node:assert');

const StepTimeout = require('../src/util/stepTimeout.js');

test('stepTimeout returns the value of work that finishes in time', async () => {
    StepTimeout._reset();
    const result = await StepTimeout.run('a', 1000, async () => 42);
    assert.deepStrictEqual(result, { done: true, value: 42 });
    assert.strictEqual(StepTimeout.isBusy('a'), false);
});

test('stepTimeout passes errors on', async () => {
    StepTimeout._reset();
    await assert.rejects(StepTimeout.run('b', 1000, async () => { throw new Error('boom'); }), /boom/);
    assert.strictEqual(StepTimeout.isBusy('b'), false);
});

test('stepTimeout gives up on hung work, names its step and skips it until it ends', async () => {
    StepTimeout._reset();
    let finish;
    const hung = new Promise(resolve => { finish = resolve; });
    const first = await StepTimeout.run('c', 30, async (trace) => {
        trace.step = 'Discord edit message';
        await hung;
    });
    assert.strictEqual(first.done, false);
    assert.strictEqual(first.step, 'Discord edit message');
    assert.strictEqual(StepTimeout.isBusy('c'), true);

    let started = false;
    const second = await StepTimeout.run('c', 30, async () => { started = true; });
    assert.strictEqual(second.skipped, true);
    assert.strictEqual(started, false);

    finish();
    await new Promise(resolve => setImmediate(resolve));
    assert.strictEqual(StepTimeout.isBusy('c'), false);
    const third = await StepTimeout.run('c', 30, async () => 'again');
    assert.deepStrictEqual(third, { done: true, value: 'again' });
});
