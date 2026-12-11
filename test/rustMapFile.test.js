'use strict';

const test = require('node:test');
const assert = require('node:assert');
const M = require('../src/util/rustMapFile.js');

/* "abcabcabcabcx": 3 literals + match (offset 3, length 9), then 1 literal. */
const BLOCK = Buffer.from([0x35, 0x61, 0x62, 0x63, 0x03, 0x00, 0x10, 0x78]);

test('lz4 block with overlapping match', () => {
    const out = Buffer.alloc(13);
    assert.strictEqual(M.lz4DecodeBlock(BLOCK, 0, BLOCK.length, out, 0, 13), 13);
    assert.strictEqual(out.toString(), 'abcabcabcabcx');
});

test('lz4 rejects a bad offset', () => {
    const bad = Buffer.from([0x15, 0x61, 0x05, 0x00]);
    assert.throws(() => M.lz4DecodeBlock(bad, 0, bad.length, Buffer.alloc(20), 0, 20), M.MapFileError);
});

test('stream with compressed and stored chunks', () => {
    const stream = Buffer.concat([
        Buffer.from([0x01, 13, BLOCK.length]), BLOCK,
        Buffer.from([0x00, 3]), Buffer.from('xyz')
    ]);
    assert.strictEqual(M.decompressLz4Stream(stream).toString(), 'abcabcabcabcxxyz');
});

test('stream rejects truncated data', () => {
    assert.throws(() => M.decompressLz4Stream(Buffer.from([0x00, 10, 0x61])), M.MapFileError);
});

test('map file round trip and height map', () => {
    const res = 2;
    const h = Buffer.alloc(res * res * 2);
    [16383, 32766, 0, 16383].forEach((v, i) => h.writeInt16LE(v, i * 2));
    const world = {
        size: 3000,
        maps: [{ name: 'height', data: h }],
        prefabs: [{ category: 'Decor', id: 7, position: { x: 1, y: 2, z: 3 } }],
        paths: [{ name: 'Road 3', width: 8, nodes: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 4 }] }]
    };
    const parsed = M.readMapFile(M.writeMapFile(world, 10, 1765480000000));
    assert.strictEqual(parsed.version, 10);
    assert.strictEqual(parsed.timestamp, 1765480000000);
    assert.strictEqual(M.readMapFile(M.writeMapFile(world, 9)).size, 3000, 'version 9 has no timestamp');
    assert.strictEqual(parsed.size, 3000);
    assert.strictEqual(parsed.prefabs[0].id, 7);
    assert.strictEqual(parsed.paths[0].nodes.length, 2);
    const { res: r, heights } = M.heightsFromMap(parsed.maps.height);
    assert.strictEqual(r, 2);
    assert.deepStrictEqual(Array.from(heights).map(Math.round), [0, 500, -500, 0]);
    assert.deepStrictEqual(M.summarize(parsed).pathNames, ['Road']);
});

test('splat colours blend channels', () => {
    const res = 1;
    const data = Buffer.alloc(8 * res * res);
    data[3] = 255;   /* all rock */
    const { rgb } = M.splatColours(data);
    assert.deepStrictEqual(Array.from(rgb), M.SPLAT_COLOURS[3]);
});
