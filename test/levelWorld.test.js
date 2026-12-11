'use strict';

const test = require('node:test');
const assert = require('node:assert');
const Fs = require('fs');
const Os = require('os');
const Path = require('path');
const RustMapFile = require('../src/util/rustMapFile.js');
const LevelWorld = require('../src/util/levelWorld.js');

function sampleMap() {
    const res = 3;
    const h = Buffer.alloc(res * res * 2);
    for (let i = 0; i < res * res; i++) h.writeInt16LE(16383 + i * 33, i * 2);   /* 0 m rising */
    const splat = Buffer.alloc(8 * 4);
    splat.fill(255, 4 * 4, 5 * 4);   /* all grass */
    return RustMapFile.writeMapFile({
        size: 1000,
        maps: [{ name: 'height', data: h }, { name: 'splat', data: splat }],
        prefabs: [
            { category: 'Decor', id: 11, position: { x: 10, y: 5, z: 10 } },
            { category: 'Monument', id: 22, position: { x: 400, y: 5, z: 400 } }
        ],
        paths: [{ name: 'River 1', width: 20, nodes: [{ x: 0, y: 0, z: 0 }, { x: 50, y: 0, z: 0 }] }]
    }, 10);
}

function response(status, body, headers = {}) {
    return {
        ok: status >= 200 && status < 300,
        status,
        headers: { get: (k) => headers[k.toLowerCase()] ?? null },
        body: (async function* () { if (body) yield body; })()
    };
}

test('checkUrl allows only https host names', () => {
    assert.ok(LevelWorld.checkUrl('https://maps.rustmaps.com/a/b.map?sig=1'));
    for (const bad of ['http://maps.rustmaps.com/x.map', 'https://127.0.0.1/x.map', 'https://localhost/x.map',
        'https://[::1]/x.map', 'https://maps.example.com:8443/x.map', 'https://user:pw@maps.example.com/x',
        'https://homeassistant/x.map', 'https://nas.local/x.map', 'not a url']) {
        assert.throws(() => LevelWorld.checkUrl(bad), LevelWorld.LevelError, bad);
    }
});

test('cache key ignores the query string', () => {
    assert.strictEqual(LevelWorld.keyFor('https://a.example.com/m.map?sig=1'), LevelWorld.keyFor('https://a.example.com/m.map?sig=2'));
});

test('load downloads once, follows a safe redirect, parses and caches', async () => {
    const s = LevelWorld._state;
    s.cacheDir = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'level-'));
    s.worlds.clear(); s.failed.clear();
    const calls = [];
    s.fetch = async (url) => {
        calls.push(url);
        if (url.startsWith('https://maps.example.com/')) return response(302, null, { location: 'https://cdn.example.com/w.map' });
        return response(200, sampleMap());
    };
    const world = await LevelWorld.load('https://maps.example.com/w.map?sig=x');
    assert.strictEqual(world.size, 1000);
    assert.strictEqual(world.prefabs.count, 2);
    assert.deepStrictEqual(world.paths[0].kind, 'river');
    assert.strictEqual(calls.length, 2);
    assert.strictEqual(Fs.readdirSync(s.cacheDir).filter(f => f.endsWith('.map')).length, 1);

    /* From the disk cache after a restart: no new download. */
    s.worlds.clear();
    await LevelWorld.load('https://maps.example.com/w.map?sig=y');
    assert.strictEqual(calls.length, 2);
    assert.strictEqual(LevelWorld.status('https://maps.example.com/w.map').state, 'ready');
});

test('load refuses a redirect to a private address', async () => {
    const s = LevelWorld._state;
    s.cacheDir = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'level-'));
    s.worlds.clear(); s.failed.clear();
    s.fetch = async () => response(302, null, { location: 'https://192.168.1.10/secret' });
    await assert.rejects(LevelWorld.load('https://maps.example.com/evil.map'), /not allowed/);
    assert.strictEqual(LevelWorld.status('https://maps.example.com/evil.map').state, 'error');
});

test('terrain window and nearby objects', () => {
    const world = LevelWorld.buildWorld(RustMapFile.readMapFile(sampleMap()));
    const t = LevelWorld.terrainWindow(world, 0, 0, 50, 25);
    assert.strictEqual(t.n, 5);
    assert.ok(Math.abs(t.heights[12] - world.height.heights[4]) < 0.01, 'centre height');
    assert.deepStrictEqual(Array.from(t.colours.subarray(36, 39)), [104, 124, 62]);
    const near = LevelWorld.objectsNear(world, 0, 0, 100);
    assert.deepStrictEqual(near.prefabs.map(p => p.id), [11]);
    assert.strictEqual(near.paths.length, 1);
});
