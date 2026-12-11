/*
    Reads a Rust world file (.map): the file a Rust server builds its world from, which the server
    hands out to Rust+ since the December 2026 update (AppInfo.levelUrl). The 3D camera world
    builds its terrain, water, roads, rivers and prefab positions from it.

    Format (Facepunch WorldSerialization, as in RustMapMaking/RustMapEditor, MIT):
    - uint32 little-endian version,
    - then an LZ4Stream (lz4net, MiloszKrajewski, MIT): chunks of
      varint flags (bit 0: compressed), varint original length, [varint compressed length], bytes,
      each compressed chunk one raw LZ4 block,
    - holding the protobuf WorldData { size, maps[{name, data}], prefabs[], paths[] }.

    Maps: "height" / "terrain" / "water" are res x res int16 (0..32766 is -500..+500 m),
    "splat" 8 x res x res bytes (dirt, snow, sand, rock, grass, forest, stones, gravel),
    "biome" 4 channels, "alpha" 1, "topology" int32 bit flags. Row 0 is the south edge (world z = -size/2).
*/

const Path = require('path');

const LIB_DIR = Path.dirname(require.resolve('@liamcottle/rustplus.js'));
const protobuf = require(require.resolve('protobufjs', { paths: [LIB_DIR] }));

const MAX_OUTPUT = 1024 * 1024 * 1024;     /* a 6k map decompresses to a few hundred MB at most */

class MapFileError extends Error { }

/* One raw LZ4 block. */
function lz4DecodeBlock(src, start, end, dst, dstStart, dstEnd) {
    let s = start;
    let d = dstStart;
    while (s < end) {
        const token = src[s++];
        let literals = token >>> 4;
        if (literals === 15) {
            let b;
            do {
                if (s >= end) throw new MapFileError('LZ4: literal length runs past the block.');
                b = src[s++];
                literals += b;
            } while (b === 255);
        }
        if (s + literals > end || d + literals > dstEnd) throw new MapFileError('LZ4: literals run past the block.');
        src.copy(dst, d, s, s + literals);
        s += literals;
        d += literals;
        if (s >= end) break;           /* the last sequence has literals only */

        if (s + 2 > end) throw new MapFileError('LZ4: missing match offset.');
        const offset = src[s] | (src[s + 1] << 8);
        s += 2;
        if (offset === 0 || offset > d - dstStart) throw new MapFileError('LZ4: bad match offset.');
        let length = token & 15;
        if (length === 15) {
            let b;
            do {
                if (s >= end) throw new MapFileError('LZ4: match length runs past the block.');
                b = src[s++];
                length += b;
            } while (b === 255);
        }
        length += 4;
        if (d + length > dstEnd) throw new MapFileError('LZ4: match runs past the output.');
        let m = d - offset;
        if (offset >= length) {
            dst.copy(dst, d, m, m + length);
            d += length;
        }
        else {
            for (let k = 0; k < length; k++) dst[d++] = dst[m++];
        }
    }
    return d - dstStart;
}

function readVarint(buf, pos) {
    let result = 0;
    let shift = 0;
    for (; ;) {
        if (pos.i >= buf.length) return null;
        const b = buf[pos.i++];
        result += (b & 0x7f) * 2 ** shift;
        if ((b & 0x80) === 0) return result;
        shift += 7;
        if (shift > 49) throw new MapFileError('Bad varint in the map file.');
    }
}

/* Decompresses an lz4net LZ4Stream starting at offset. */
function decompressLz4Stream(buf, offset = 0) {
    const pos = { i: offset };
    const parts = [];
    let total = 0;
    for (; ;) {
        const flags = readVarint(buf, pos);
        if (flags === null) break;
        const original = readVarint(buf, pos);
        if (original === null) throw new MapFileError('Map file ends inside a chunk header.');
        const compressed = (flags & 1) !== 0;
        const length = compressed ? readVarint(buf, pos) : original;
        if (length === null || length > original && compressed) throw new MapFileError('Bad chunk header in the map file.');
        if ((flags >> 2) !== 0) throw new MapFileError('Map file chunk uses several passes.');
        if (pos.i + length > buf.length) throw new MapFileError('Map file is cut short.');
        total += original;
        if (total > MAX_OUTPUT) throw new MapFileError('Map file is too large.');
        if (!compressed) {
            parts.push(buf.subarray(pos.i, pos.i + length));
        }
        else {
            const out = Buffer.allocUnsafe(original);
            const n = lz4DecodeBlock(buf, pos.i, pos.i + length, out, 0, original);
            if (n !== original) throw new MapFileError('Map file chunk decodes to the wrong size.');
            parts.push(out);
        }
        pos.i += length;
    }
    return parts.length === 1 ? parts[0] : Buffer.concat(parts, total);
}

const SCHEMA = {
    nested: {
        rust: {
            nested: {
                VectorData: { fields: { x: { type: 'float', id: 1 }, y: { type: 'float', id: 2 }, z: { type: 'float', id: 3 } } },
                MapData: { fields: { name: { type: 'string', id: 1 }, data: { type: 'bytes', id: 2 } } },
                PrefabData: {
                    fields: {
                        category: { type: 'string', id: 1 },
                        id: { type: 'uint32', id: 2 },
                        position: { type: 'VectorData', id: 3 },
                        rotation: { type: 'VectorData', id: 4 },
                        scale: { type: 'VectorData', id: 5 }
                    }
                },
                PathData: {
                    fields: {
                        name: { type: 'string', id: 1 },
                        spline: { type: 'bool', id: 2 },
                        start: { type: 'bool', id: 3 },
                        end: { type: 'bool', id: 4 },
                        width: { type: 'float', id: 5 },
                        innerPadding: { type: 'float', id: 6 },
                        outerPadding: { type: 'float', id: 7 },
                        innerFade: { type: 'float', id: 8 },
                        outerFade: { type: 'float', id: 9 },
                        randomScale: { type: 'float', id: 10 },
                        meshOffset: { type: 'float', id: 11 },
                        terrainOffset: { type: 'float', id: 12 },
                        splat: { type: 'int32', id: 13 },
                        topology: { type: 'int32', id: 14 },
                        nodes: { rule: 'repeated', type: 'VectorData', id: 15 }
                    }
                },
                WorldData: {
                    fields: {
                        size: { type: 'uint32', id: 1 },
                        maps: { rule: 'repeated', type: 'MapData', id: 2 },
                        prefabs: { rule: 'repeated', type: 'PrefabData', id: 3 },
                        paths: { rule: 'repeated', type: 'PathData', id: 4 }
                    }
                }
            }
        }
    }
};

const root = protobuf.Root.fromJSON(SCHEMA);
const WorldData = root.lookupType('rust.WorldData');

/* Reads a whole .map file. Returns { version, size, maps: { name: Buffer }, prefabs, paths }. */
function readMapFile(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 8) throw new MapFileError('Not a Rust map file.');
    const version = buf.readUInt32LE(0);
    if (version < 1 || version > 100) throw new MapFileError(`Not a Rust map file (version ${version}).`);
    /* Version 10 and later put an 8-byte timestamp after the version (Facepunch wiki, Map Data). */
    const start = version >= 10 ? 12 : 4;
    if (buf.length <= start) throw new MapFileError('Map file is cut short.');
    const timestamp = version >= 10 ? Number(buf.readBigInt64LE(4)) : null;
    const raw = decompressLz4Stream(buf, start);
    let world;
    try {
        world = WorldData.decode(raw);
    }
    catch (e) {
        throw new MapFileError(`The map file could not be read: ${e.message}`);
    }
    const maps = {};
    for (const m of world.maps || []) {
        if (m && m.name) maps[m.name] = Buffer.from(m.data.buffer, m.data.byteOffset, m.data.byteLength);
    }
    return {
        version: version,
        timestamp: timestamp,
        size: world.size || 4000,
        maps: maps,
        prefabs: world.prefabs || [],
        paths: world.paths || []
    };
}

/* Builds a .map file (stored chunks, no compression): used by the tests. */
function writeMapFile(world, version = 9, timestamp = 0) {
    const payload = Buffer.from(WorldData.encode(WorldData.fromObject(world)).finish());
    const varint = (n) => {
        const out = [];
        do {
            let b = n % 128;
            n = Math.floor(n / 128);
            if (n > 0) b |= 0x80;
            out.push(b);
        } while (n > 0);
        return out;
    };
    const header = Buffer.alloc(version >= 10 ? 12 : 4);
    header.writeUInt32LE(version, 0);
    if (version >= 10) header.writeBigInt64LE(BigInt(timestamp), 4);
    return Buffer.concat([header, Buffer.from([...varint(0), ...varint(payload.length)]), payload]);
}

/* A res x res int16 map as heights in metres (row 0 south). */
function heightsFromMap(data) {
    if (!data || data.length < 2) return null;
    const count = data.length >> 1;
    const res = Math.round(Math.sqrt(count));
    if (res * res !== count) throw new MapFileError('Height map is not square.');
    const out = new Float32Array(count);
    for (let i = 0; i < count; i++) out[i] = data.readInt16LE(i * 2) / 32766 * 1000 - 500;
    return { res: res, heights: out };
}

/* Splat weights to an RGB colour per texel. Colours are our own picks for each ground type. */
const SPLAT_COLOURS = [
    [110, 92, 66],    /* dirt */
    [232, 236, 240],  /* snow */
    [214, 196, 150],  /* sand */
    [118, 112, 104],  /* rock */
    [104, 124, 62],   /* grass */
    [72, 92, 48],     /* forest */
    [140, 134, 124],  /* stones */
    [150, 140, 120]   /* gravel */
];

function splatColours(data) {
    if (!data || data.length < 8) return null;
    const count = Math.floor(data.length / 8);
    const res = Math.round(Math.sqrt(count));
    if (res * res !== count) throw new MapFileError('Splat map is not square.');
    const rgb = Buffer.alloc(count * 3);
    for (let i = 0; i < count; i++) {
        let r = 0, g = 0, b = 0, sum = 0;
        for (let c = 0; c < 8; c++) {
            const w = data[c * count + i];
            if (!w) continue;
            r += SPLAT_COLOURS[c][0] * w;
            g += SPLAT_COLOURS[c][1] * w;
            b += SPLAT_COLOURS[c][2] * w;
            sum += w;
        }
        if (sum === 0) { r = 110; g = 100; b = 80; sum = 1; }
        rgb[i * 3] = r / sum;
        rgb[i * 3 + 1] = g / sum;
        rgb[i * 3 + 2] = b / sum;
    }
    return { res: res, rgb: rgb };
}

/* What is in a map, for the log and to decide how to draw it. */
function summarize(world) {
    const categories = {};
    const ids = new Map();
    for (const p of world.prefabs) {
        const c = p.category || '';
        categories[c] = (categories[c] || 0) + 1;
        ids.set(p.id, (ids.get(p.id) || 0) + 1);
    }
    return {
        version: world.version,
        size: world.size,
        maps: Object.fromEntries(Object.entries(world.maps).map(([k, v]) => [k, v.length])),
        prefabs: world.prefabs.length,
        topCategories: Object.entries(categories).sort((a, b) => b[1] - a[1]).slice(0, 15),
        categoryCount: Object.keys(categories).length,
        topIds: [...ids.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25),
        paths: world.paths.length,
        pathNames: [...new Set(world.paths.map(p => (p.name || '').replace(/\s*\d+$/, '')))].slice(0, 20)
    };
}

module.exports = {
    MapFileError,
    lz4DecodeBlock,
    decompressLz4Stream,
    readMapFile,
    writeMapFile,
    heightsFromMap,
    splatColours,
    summarize,
    SPLAT_COLOURS
};
