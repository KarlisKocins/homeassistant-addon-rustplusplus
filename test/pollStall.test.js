const { test } = require('node:test');
const assert = require('node:assert');

const Path = require('node:path');

/* The handlers require index.js, which would start the bot: give them a stand-in. */
const indexPath = require.resolve(Path.join(__dirname, '..', 'index.js'));
require.cache[indexPath] = { id: indexPath, filename: indexPath, loaded: true, exports: { client: {} } };

const Polling = require('../src/handlers/pollingHandler.js');

function fakeRustplus() {
    return {
        logs: [],
        isCurrentInstance: () => true,
        tokenBucket: { available: () => 24 },
        log(title, text, level) { this.logs.push({ title, text, level }); }
    };
}

test('a poll that never finishes is given up after the stall time and the next poll runs', async () => {
    const rp = fakeRustplus();
    const original = Polling.poll;
    let calls = 0;
    Polling.poll = async (r) => {
        calls += 1;
        r.pollStep = 'information';
        if (calls === 1) await new Promise(() => { });  /* hangs forever */
    };
    try {
        Polling.pollingHandler(rp, {});
        await new Promise(r => setImmediate(r));
        assert.strictEqual(rp.pollInFlight, true);

        await Polling.pollingHandler(rp, {});
        assert.strictEqual(calls, 1, 'a running poll is not joined');

        rp.pollStartedAt = Date.now() - Polling.POLL_STALL_MS - 1000;
        await Polling.pollingHandler(rp, {});
        assert.strictEqual(calls, 2, 'the stuck poll was given up');
        assert.strictEqual(rp.pollInFlight, false);
        assert.strictEqual(rp.pollStalls, 1);
        assert.ok(rp.logs.some(l => l.title === 'POLL' && /information/.test(l.text)));
    }
    finally {
        Polling.poll = original;
    }
});
