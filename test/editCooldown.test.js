const test = require('node:test');
const assert = require('node:assert');
const EditCooldown = require('../src/util/editCooldown.js');

test('a refused edit waits, doubling up to the cap, and a success clears it', () => {
    EditCooldown._reset();
    let t = 1000;
    const clock = () => t;
    assert.strictEqual(EditCooldown.remaining('m1', clock), 0);
    assert.strictEqual(EditCooldown.refused('m1', clock), EditCooldown.FIRST_MS);
    assert.strictEqual(EditCooldown.remaining('m1', clock), EditCooldown.FIRST_MS);
    assert.strictEqual(EditCooldown.remaining('m2', clock), 0);
    t += EditCooldown.FIRST_MS;
    assert.strictEqual(EditCooldown.remaining('m1', clock), 0);
    assert.strictEqual(EditCooldown.refused('m1', clock), EditCooldown.FIRST_MS * 2);
    for (let i = 0; i < 10; i++) EditCooldown.refused('m1', clock);
    assert.strictEqual(EditCooldown.remaining('m1', clock), EditCooldown.MAX_MS);
    EditCooldown.succeeded('m1');
    assert.strictEqual(EditCooldown.remaining('m1', clock), 0);
});
