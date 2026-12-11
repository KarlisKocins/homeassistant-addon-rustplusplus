/*
    The Rust server's map file (AppInfo.levelUrl) as a world for the 3D camera view.

    The file is downloaded once per map on the machine the add-on runs on and kept in
    maps/level/ (/data/maps/level in Home Assistant), so a restart does not fetch it again.
    Only the parts the 3D view needs are kept in memory: the height map, a ground colour map,
    prefab positions and roads/rivers. The rest of the file is dropped after parsing.

    The URL comes from the game server, so it is checked first: https only, a host name (no
    IP address, no localhost, no port), and the download is capped in size and time.
*/

const Fs = require('fs');
const Path = require('path');
const Crypto = require('crypto');
const Net = require('net');
const RustMapFile = require('./rustMapFile.js');

const CACHE_DIR = Path.join(__dirname, '..', '..', 'maps', 'level');
const MAX_BYTES = 400 * 1024 * 1024;
const TIMEOUT_MS = 5 * 60 * 1000;
const KEEP_FILES = 3;
const RETRY_AFTER_MS = 30 * 60 * 1000;
/* Ground colours are sent at most this many texels across. */
const COLOUR_RES = 1024;

const state = {
    cacheDir: CACHE_DIR,
    fetch: (...args) => globalThis.fetch(...args),
    worlds: new Map(),     /* key -> world */
    loading: new Map(),    /* key -> Promise */
    failed: new Map()      /* key -> { at, message } */
};

class LevelError extends Error { }

/* A URL the add-on may download: https, a real host name, default port. */
function checkUrl(url) {
    let u;
    try {
        u = new URL(url);
    }
    catch (e) {
        throw new LevelError('The server sent an invalid map file URL.');
    }
    if (u.protocol !== 'https:') throw new LevelError('The map file URL is not https.');
    if (u.username || u.password || u.port) throw new LevelError('The map file URL is not allowed.');
    const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (Net.isIP(host) || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
        host.endsWith('.internal') || !host.includes('.')) {
        throw new LevelError('The map file URL is not allowed.');
    }
    return u;
}

/* Cache key: the URL without its query (signatures change, the file does not). */
function keyFor(url) {
    const u = checkUrl(url);
    return Crypto.createHash('sha1').update(`${u.host}${u.pathname}`).digest('hex').slice(0, 20);
}

function cachePath(key) {
    return Path.join(state.cacheDir, `${key}.map`);
}

async function download(url, file) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
        /* Redirects are followed by hand so every hop passes checkUrl. */
        let response;
        let target = checkUrl(url).href;
        for (let hop = 0; ; hop++) {
            response = await state.fetch(target, {
                signal: controller.signal,
                redirect: 'manual',
                headers: { 'User-Agent': 'rustplusplus-addon' }
            });
            if (response.status < 300 || response.status >= 400) break;
            const location = response.headers.get('location');
            if (!location || hop >= 3) throw new LevelError('The map file download was redirected too often.');
            target = checkUrl(new URL(location, target).href).href;
        }
        if (!response.ok) throw new LevelError(`The map file download failed (HTTP ${response.status}).`);
        const length = Number(response.headers.get('content-length') || 0);
        if (length > MAX_BYTES) throw new LevelError('The map file is too large.');
        const chunks = [];
        let total = 0;
        for await (const chunk of response.body) {
            total += chunk.length;
            if (total > MAX_BYTES) throw new LevelError('The map file is too large.');
            chunks.push(Buffer.from(chunk));
        }
        const buf = Buffer.concat(chunks, total);
        Fs.mkdirSync(Path.dirname(file), { recursive: true });
        const tmp = `${file}.part`;
        Fs.writeFileSync(tmp, buf);
        Fs.renameSync(tmp, file);
        return buf;
    }
    catch (e) {
        if (e.name === 'AbortError') throw new LevelError('The map file download timed out.');
        throw e;
    }
    finally {
        clearTimeout(timer);
    }
}

/* Keeps the newest few map files; a wipe brings a new one. */
function pruneCache() {
    let files;
    try {
        files = Fs.readdirSync(state.cacheDir).filter(f => f.endsWith('.map'))
            .map(f => ({ f, t: Fs.statSync(Path.join(state.cacheDir, f)).mtimeMs }))
            .sort((a, b) => b.t - a.t);
    }
    catch (e) {
        return;
    }
    for (const { f } of files.slice(KEEP_FILES)) {
        try { Fs.unlinkSync(Path.join(state.cacheDir, f)); } catch (e) { }
    }
}

/* Averages the colour map down to at most COLOUR_RES texels across. */
function shrinkColours(colours) {
    if (!colours || colours.res <= COLOUR_RES) return colours;
    const step = Math.ceil(colours.res / COLOUR_RES);
    const res = Math.floor(colours.res / step);
    const rgb = Buffer.alloc(res * res * 3);
    for (let y = 0; y < res; y++) {
        for (let x = 0; x < res; x++) {
            let r = 0, g = 0, b = 0;
            for (let dy = 0; dy < step; dy++) {
                for (let dx = 0; dx < step; dx++) {
                    const i = ((y * step + dy) * colours.res + x * step + dx) * 3;
                    r += colours.rgb[i]; g += colours.rgb[i + 1]; b += colours.rgb[i + 2];
                }
            }
            const n = step * step;
            const o = (y * res + x) * 3;
            rgb[o] = r / n; rgb[o + 1] = g / n; rgb[o + 2] = b / n;
        }
    }
    return { res, rgb };
}

/* One splat channel (0-255 weights) averaged down to at most COLOUR_RES texels across. */
function splatChannel(data, channel) {
    if (!data || data.length < 8) return null;
    const count = Math.floor(data.length / 8);
    const full = Math.round(Math.sqrt(count));
    const step = Math.max(1, Math.ceil(full / COLOUR_RES));
    const res = Math.floor(full / step);
    const out = new Uint8Array(res * res);
    const base = channel * count;
    for (let y = 0; y < res; y++) {
        for (let x = 0; x < res; x++) {
            let total = 0;
            for (let dy = 0; dy < step; dy++) {
                for (let dx = 0; dx < step; dx++) total += data[base + (y * step + dy) * full + x * step + dx];
            }
            out[y * res + x] = total / (step * step);
        }
    }
    return { res, weights: out };
}

/* The parts of a parsed map file that the 3D view uses. */
function buildWorld(parsed) {
    const heightMap = parsed.maps.height || parsed.maps.terrain;
    const height = heightMap ? RustMapFile.heightsFromMap(heightMap) : null;
    const water = parsed.maps.water ? RustMapFile.heightsFromMap(parsed.maps.water) : null;
    const colours = shrinkColours(parsed.maps.splat ? RustMapFile.splatColours(parsed.maps.splat) : null);
    /* Splat channels 4 and 5 are grass and forest: where the 3D view grows grass and trees. */
    const grass = splatChannel(parsed.maps.splat, 4);
    const forest = splatChannel(parsed.maps.splat, 5);

    const categories = [];
    const categoryIndex = new Map();
    const n = parsed.prefabs.length;
    const prefabs = {
        count: n,
        ids: new Uint32Array(n),
        category: new Uint16Array(n),
        position: new Float32Array(n * 3),
        rotation: new Float32Array(n * 3),
        scale: new Float32Array(n * 3)
    };
    parsed.prefabs.forEach((p, i) => {
        const c = p.category || '';
        if (!categoryIndex.has(c)) {
            categoryIndex.set(c, categories.length);
            categories.push(c);
        }
        prefabs.ids[i] = p.id >>> 0;
        prefabs.category[i] = categoryIndex.get(c);
        const pos = p.position || {}, rot = p.rotation || {}, sc = p.scale || {};
        prefabs.position.set([pos.x || 0, pos.y || 0, pos.z || 0], i * 3);
        prefabs.rotation.set([rot.x || 0, rot.y || 0, rot.z || 0], i * 3);
        prefabs.scale.set([sc.x ?? 1, sc.y ?? 1, sc.z ?? 1], i * 3);
    });

    const paths = parsed.paths.map(p => ({
        name: p.name || '',
        kind: /river/i.test(p.name || '') ? 'river' : /rail/i.test(p.name || '') ? 'rail' :
            /power/i.test(p.name || '') ? 'power' : 'road',
        width: p.width || 0,
        nodes: (p.nodes || []).map(v => [v.x || 0, v.y || 0, v.z || 0])
    }));

    return {
        version: parsed.version,
        size: parsed.size,
        height,
        water,
        colours,
        grass,
        forest,
        categories,
        prefabs,
        paths,
        summary: RustMapFile.summarize(parsed)
    };
}

/*
    The world for a server's map file URL, downloading and parsing it the first time.
    Resolves to null while a recent attempt failed; throws a LevelError with a readable reason.
*/
async function load(url) {
    const key = keyFor(url);
    if (state.worlds.has(key)) return state.worlds.get(key);
    if (state.loading.has(key)) return state.loading.get(key);
    const failed = state.failed.get(key);
    if (failed && Date.now() - failed.at < RETRY_AFTER_MS) throw new LevelError(failed.message);

    const task = (async () => {
        const file = cachePath(key);
        let buf = null;
        try {
            buf = Fs.readFileSync(file);
        }
        catch (e) { }
        if (!buf) buf = await download(url, file);
        else {
            const now = new Date();
            try { Fs.utimesSync(file, now, now); } catch (e) { }
        }
        pruneCache();
        const world = buildWorld(RustMapFile.readMapFile(buf));
        world.key = key;
        /* Only one map is kept in memory: the server's current one. */
        state.worlds.clear();
        state.worlds.set(key, world);
        state.failed.delete(key);
        return world;
    })();
    state.loading.set(key, task);
    try {
        return await task;
    }
    catch (e) {
        const message = e instanceof LevelError || e instanceof RustMapFile.MapFileError ? e.message :
            `The map file could not be loaded: ${e.message}`;
        state.failed.set(key, { at: Date.now(), message });
        throw new LevelError(message);
    }
    finally {
        state.loading.delete(key);
    }
}

/* Rust world (x, z) to a texel of a res x res map covering the whole map. */
function toTexel(world, res, x, z) {
    const half = world.size / 2;
    return [(x + half) / world.size * (res - 1), (z + half) / world.size * (res - 1)];
}

/*
    Heights and ground colours of a square around (x, z), radius r metres, sampled every
    `step` metres. Rows run south to north, columns west to east.
*/
function terrainWindow(world, x, z, r, step) {
    const radius = Math.max(10, Math.min(1000, Number(r) || 300));
    const s = Math.max(1, Math.min(32, Number(step) || 4));
    const n = Math.min(513, Math.floor(radius * 2 / s) + 1);
    const heights = new Float32Array(n * n);
    const colours = Buffer.alloc(n * n * 3);
    const water = new Float32Array(n * n);
    const grass = new Uint8Array(n * n);
    const forest = new Uint8Array(n * n);
    const nearest = (layer, px, pz) => {
        if (!layer) return 0;
        const [tx, tz] = toTexel(world, layer.res, px, pz);
        return layer.weights[Math.max(0, Math.min(layer.res - 1, Math.round(tz))) * layer.res +
            Math.max(0, Math.min(layer.res - 1, Math.round(tx)))];
    };
    const sample = (map, res, px, pz) => {
        const [tx, tz] = toTexel(world, res, px, pz);
        const x0 = Math.max(0, Math.min(res - 1, Math.floor(tx)));
        const z0 = Math.max(0, Math.min(res - 1, Math.floor(tz)));
        const x1 = Math.min(res - 1, x0 + 1), z1 = Math.min(res - 1, z0 + 1);
        const fx = Math.max(0, Math.min(1, tx - x0)), fz = Math.max(0, Math.min(1, tz - z0));
        const a = map[z0 * res + x0], b = map[z0 * res + x1], c = map[z1 * res + x0], d = map[z1 * res + x1];
        return (a * (1 - fx) + b * fx) * (1 - fz) + (c * (1 - fx) + d * fx) * fz;
    };
    const x0 = x - (n - 1) * s / 2, z0 = z - (n - 1) * s / 2;
    for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
            const px = x0 + i * s, pz = z0 + j * s, k = j * n + i;
            heights[k] = world.height ? sample(world.height.heights, world.height.res, px, pz) : 0;
            water[k] = world.water ? sample(world.water.heights, world.water.res, px, pz) : 0;
            grass[k] = nearest(world.grass, px, pz);
            forest[k] = nearest(world.forest, px, pz);
            if (world.colours) {
                const { res, rgb } = world.colours;
                const [tx, tz] = toTexel(world, res, px, pz);
                const ti = (Math.max(0, Math.min(res - 1, Math.round(tz))) * res +
                    Math.max(0, Math.min(res - 1, Math.round(tx)))) * 3;
                colours[k * 3] = rgb[ti]; colours[k * 3 + 1] = rgb[ti + 1]; colours[k * 3 + 2] = rgb[ti + 2];
            }
        }
    }
    return { originX: x0, originZ: z0, step: s, n, heights, water, colours, grass, forest };
}

/* Prefabs and paths within r metres of (x, z). */
function objectsNear(world, x, z, r, limit = 5000) {
    const radius = Math.max(10, Math.min(1000, Number(r) || 300));
    const r2 = radius * radius;
    const prefabs = [];
    const p = world.prefabs;
    for (let i = 0; i < p.count && prefabs.length < limit; i++) {
        const dx = p.position[i * 3] - x, dz = p.position[i * 3 + 2] - z;
        if (dx * dx + dz * dz > r2) continue;
        prefabs.push({
            id: p.ids[i],
            category: world.categories[p.category[i]],
            position: Array.from(p.position.subarray(i * 3, i * 3 + 3)),
            rotation: Array.from(p.rotation.subarray(i * 3, i * 3 + 3)),
            scale: Array.from(p.scale.subarray(i * 3, i * 3 + 3))
        });
    }
    const paths = [];
    for (const path of world.paths) {
        if (path.nodes.some(([nx, , nz]) => (nx - x) ** 2 + (nz - z) ** 2 <= r2 * 1.5)) paths.push(path);
    }
    return { prefabs, paths };
}

/* Rust+ map coordinates (0..size, origin south-west) to world (centre origin). */
function fromMapCoords(world, mx, my) {
    return { x: mx - world.size / 2, z: my - world.size / 2 };
}

function status(url) {
    if (!url) return { state: 'none' };
    let key;
    try {
        key = keyFor(url);
    }
    catch (e) {
        return { state: 'error', message: e.message };
    }
    if (state.worlds.has(key)) return { state: 'ready', summary: state.worlds.get(key).summary };
    if (state.loading.has(key)) return { state: 'loading' };
    const failed = state.failed.get(key);
    if (failed) return { state: 'error', message: failed.message };
    return { state: 'idle' };
}

module.exports = {
    LevelError,
    checkUrl,
    keyFor,
    load,
    status,
    buildWorld,
    terrainWindow,
    objectsNear,
    fromMapCoords,
    _state: state
};
