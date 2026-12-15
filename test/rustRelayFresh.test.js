const test = require('node:test');
const assert = require('node:assert');
const RustRelay = require('../src/util/rustRelay.js');

const token = (iss, exp) => `${Buffer.from(JSON.stringify({ steamId: '7656', version: 0, iss, exp })).toString('base64')}.sig`;

test('a token issued in the last 30 minutes counts as fresh', () => {
    const now = 2000000000 * 1000;
    const s = now / 1000;
    assert.strictEqual(RustRelay.isFreshToken({ authToken: token(s - 60, s + 86400), expiresAt: s + 86400 }, now), true);
    assert.strictEqual(RustRelay.isFreshToken({ authToken: token(s - 3600, s + 86400), expiresAt: s + 86400 }, now), false);
    assert.strictEqual(RustRelay.isFreshToken({ authToken: token(s - 60, s - 1), expiresAt: s - 1 }, now), false);
    assert.strictEqual(RustRelay.isFreshToken(null, now), false);
});
