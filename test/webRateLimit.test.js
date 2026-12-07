/*
    WebUI rate limits (node --test): a real Express app on a random port.
*/

const { test, after } = require('node:test');
const assert = require('node:assert');
const Express = require('express');
const { createRateLimitMiddleware } = require('../src/webserver/rateLimit.js');

const app = Express();
const limit = createRateLimitMiddleware(2, 60 * 1000, 'Too many requests.');
app.get('/api/x/:guildId', limit, (req, res) => res.json({ ok: true }));
const server = app.listen(0, '127.0.0.1');
after(() => server.close());

async function get(path) {
    const { port } = server.address();
    const response = await fetch(`http://127.0.0.1:${port}${path}`);
    return { status: response.status, body: await response.json(), headers: response.headers };
}

test('requests over the limit get 429 with the JSON error, counted per guild', async () => {
    await new Promise((resolve) => server.listening ? resolve() : server.once('listening', resolve));
    assert.strictEqual((await get('/api/x/1')).status, 200);
    assert.strictEqual((await get('/api/x/1')).status, 200);
    const blocked = await get('/api/x/1');
    assert.strictEqual(blocked.status, 429);
    assert.deepStrictEqual(blocked.body, { success: false, error: 'Too many requests.' });
    assert.ok(blocked.headers.get('retry-after'));
    assert.strictEqual((await get('/api/x/2')).status, 200, 'another guild has its own count');
});
