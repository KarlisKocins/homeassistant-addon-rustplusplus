const { test } = require('node:test');
const assert = require('node:assert');

const RestTrace = require('../src/util/restTrace.js');

test('rest trace records start and end of each Discord request', async () => {
    RestTrace._reset();
    const traced = RestTrace.tracedRequest(async () => ({ status: 200 }));
    await traced('https://discord.com/api/v10/channels/1/messages/2', { method: 'PATCH' });
    const lines = RestTrace.recent(5);
    assert.match(lines[0], /#1 PATCH \/channels\/1\/messages\/2 start/);
    assert.match(lines[1], /#1 PATCH \/channels\/1\/messages\/2 -> 200 in \d+ ms/);
});

test('rest trace records failures and keeps only the newest lines', async () => {
    RestTrace._reset();
    const traced = RestTrace.tracedRequest(async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e; });
    await assert.rejects(traced('https://discord.com/api/v10/x', {}), /aborted/);
    assert.match(RestTrace.recent(1)[0], /#1 GET \/x failed after \d+ ms: AbortError aborted/);
    for (let i = 0; i < RestTrace.MAX_LINES + 10; i++) RestTrace.push(`line ${i}`);
    assert.strictEqual(RestTrace.recent(1000).length, RestTrace.MAX_LINES);
});

test('rest trace counts 429 answers in a row per url', async () => {
    RestTrace._reset();
    let status = 429;
    const traced = RestTrace.tracedRequest(async () => ({ status }));
    const url = 'https://discord.com/api/v10/channels/1/messages/2';
    await traced(url, { method: 'PATCH' });
    await traced(url, { method: 'PATCH' });
    await traced(url, { method: 'PATCH' });
    assert.strictEqual(RestTrace.consecutive429(url), 3);
    assert.strictEqual(RestTrace.consecutive429('https://discord.com/api/v10/other'), 0);
    status = 200;
    await traced(url, { method: 'PATCH' });
    assert.strictEqual(RestTrace.consecutive429(url), 0);
});

test('rest trace notes the reason Discord gives for a 429 once', async () => {
    RestTrace._reset();
    const seen = [];
    RestTrace.onNewReason = (r) => seen.push(r);
    const body = '{"message": "Maximum number of edits reached.", "code": 30046}';
    const response = { status: 429, headers: { get: () => 'shared' }, clone: () => ({ text: async () => body }) };
    const traced = RestTrace.tracedRequest(async () => response);
    await traced('https://discord.com/api/v10/channels/1/messages/2', { method: 'PATCH' });
    await traced('https://discord.com/api/v10/channels/1/messages/2', { method: 'PATCH' });
    RestTrace.onNewReason = null;
    assert.strictEqual(seen.length, 1);
    assert.match(seen[0], /429 body .*30046.* scope shared/);
});
