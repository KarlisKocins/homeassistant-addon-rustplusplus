const { test } = require('node:test');
const assert = require('node:assert');
const Path = require('path');

/* Requiring index.js would start the bot; give the handlers a stub instead. */
const indexPath = require.resolve(Path.join(__dirname, '..', 'index.js'));
require.cache[indexPath] = { id: indexPath, filename: indexPath, loaded: true, exports: { client: {} } };

const Handler = require('../src/handlers/storageMonitorHandler.js');
const StepTimeout = require('../src/util/stepTimeout.js');

function fakes() {
    const logs = [];
    const rustplus = { guildId: 'g', serverId: 's', pollStep: '', log: (title, text, level) => logs.push({ title, text, level }) };
    const client = { log: (title, text, level) => logs.push({ title, text, level }), intlGet: () => 'WARNING' };
    return { logs, rustplus, client };
}

test('a hung storage message does not hold up the poll', async () => {
    StepTimeout._reset();
    const saved = Handler.SIDE_WORK_MS;
    Handler.SIDE_WORK_MS = 20;
    try {
        const { logs, rustplus, client } = fakes();
        await Handler.sideWork(rustplus, client, '123', 'storage message', (trace) => {
            trace.step = 'Discord edit message';
            return new Promise(() => { });
        });
        assert.strictEqual(rustplus.pollStep, 'storageMonitors: storage message');
        assert.match(logs[0].text, /123: storage message still running after \d+ s in "Discord edit message"/);

        await Handler.sideWork(rustplus, client, '123', 'storage message', () => assert.fail('started twice'));
        assert.match(logs[1].text, /Discord REST trace \(last \d+ lines\)/);
        assert.match(logs[2].text, /skipped storage message/);
    }
    finally {
        Handler.SIDE_WORK_MS = saved;
    }
});

test('a failing storage message is logged and the poll carries on', async () => {
    StepTimeout._reset();
    const { logs, rustplus, client } = fakes();
    await Handler.sideWork(rustplus, client, '9', 'upkeep alerts', async () => { throw new Error('nope'); });
    assert.match(logs[0].text, /9: upkeep alerts failed: nope/);
});
