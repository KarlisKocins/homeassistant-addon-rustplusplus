/*
    vendor/shims/request-promise: the fetch replacement for request-promise in push-receiver
    (node --test). A local HTTP server stands in for Google.
*/

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const Http = require('node:http');

const request = require('request-promise');
const uuidv4 = require('uuid/v4');

let server;
let base;
const seen = [];

before(async () => {
    server = Http.createServer((req, res) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
            seen.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks) });
            if (req.url === '/fail') { res.writeHead(500); return res.end('Error=BROKEN'); }
            if (req.url === '/redirect') { res.writeHead(302, { location: 'http://169.254.169.254/' }); return res.end(); }
            if (req.url === '/binary') { res.writeHead(200); return res.end(Buffer.from([0, 1, 2, 255])); }
            res.writeHead(200);
            res.end('token=abc');
        });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

test('form posts are url-encoded and the body comes back as text', async () => {
    const body = await request({ url: `${base}/register`, method: 'POST', headers: { Authorization: 'AidLogin 1:2' },
        form: { device: '1', 'X-subtype': '976529667804' } });
    assert.strictEqual(body, 'token=abc');
    const last = seen.at(-1);
    assert.strictEqual(last.headers['content-type'], 'application/x-www-form-urlencoded');
    assert.strictEqual(last.headers.authorization, 'AidLogin 1:2');
    assert.strictEqual(last.body.toString(), 'device=1&X-subtype=976529667804');
});

test('encoding null sends and returns raw bytes', async () => {
    const result = await request({ url: `${base}/binary`, method: 'POST', body: Buffer.from([9, 8]), encoding: null,
        headers: { 'Content-Type': 'application/x-protobuf' } });
    assert.ok(Buffer.isBuffer(result));
    assert.deepStrictEqual([...result], [0, 1, 2, 255]);
    assert.deepStrictEqual([...seen.at(-1).body], [9, 8]);
});

test('a status outside 2xx rejects, and redirects are not followed', async () => {
    await assert.rejects(request({ url: `${base}/fail` }), (e) => e.statusCode === 500 && e.error === 'Error=BROKEN');
    await assert.rejects(request({ url: `${base}/redirect` }), (e) => e.statusCode === 302);
});

test('uuid/v4 gives random v4 ids', () => {
    const id = uuidv4();
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.notStrictEqual(id, uuidv4());
});
