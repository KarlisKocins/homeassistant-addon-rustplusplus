const { test } = require('node:test');
const assert = require('node:assert');

const MemoryLog = require('../src/util/memoryLog.js');

test('memory line shows what is left after a full GC when gc is exposed', () => {
    MemoryLog.reset();
    let ran = 0;
    const text = MemoryLog.maybeLog(() => { }, Date.now(), process.memoryUsage(), null, () => { ran += 1; });
    assert.strictEqual(ran, 1);
    assert.match(text, /After full GC \(\d+ ms\): rss \d+ MB, heap \d+\/\d+ MB, external \d+ MB \(buffers \d+ MB\)\./);

    MemoryLog.reset();
    const plain = MemoryLog.maybeLog(() => { }, Date.now(), process.memoryUsage(), null, null);
    assert.doesNotMatch(plain, /After full GC/);
});
