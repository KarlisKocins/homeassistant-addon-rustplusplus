/*
    Rust item icons for every item, for the Discord cards and the WebUI.

    The add-on ships only a few icons (src/resources/images/items). Any other icon is downloaded
    the first time it is needed, on the machine the add-on runs on, and kept in `icons/`
    (/data/icons in Home Assistant, so it survives updates). The repository holds no copies.

    Source: Facepunch's item renders at 180 px, named by shortname, as served by a Rust wiki
    (rustlabs.com redirects its /img/items180/ to the same files). Only shortnames listed in
    items.json are fetched, so a request can't make the add-on fetch anything else.
*/

const Fs = require('fs');
const Path = require('path');

const SOURCE = 'https://wiki.rustclash.com/img/items180/';
const BUNDLED_DIR = Path.join(__dirname, '..', 'resources', 'images', 'items');
const CACHE_DIR = Path.join(__dirname, '..', '..', 'icons');
const MAX_BYTES = 512 * 1024;
const TIMEOUT_MS = 10000;
/* After a failed download, wait this long before trying the same icon again. */
const RETRY_AFTER_MS = 6 * 60 * 60 * 1000;
const MAX_PARALLEL = 4;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

let shortnames = null;
function knownShortnames() {
    if (!shortnames) {
        const items = JSON.parse(Fs.readFileSync(Path.join(__dirname, '..', 'staticFiles', 'items.json'), 'utf8'));
        shortnames = new Set(Object.values(items).map(item => item.shortname));
    }
    return shortnames;
}

/* A shortname we may fetch: listed in items.json and safe as a file name. */
function isValidShortname(shortname) {
    return typeof shortname === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(shortname) &&
        !shortname.includes('..') && knownShortnames().has(shortname);
}

function isPng(buffer) {
    return Buffer.isBuffer(buffer) && buffer.length > PNG_MAGIC.length &&
        buffer.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC);
}

const state = {
    cacheDir: CACHE_DIR,
    fetch: (...args) => globalThis.fetch(...args),
    failedAt: new Map(),
    pending: new Map(),
    active: 0,
    queue: []
};

/* Runs `task` when fewer than MAX_PARALLEL downloads are running. */
function limited(task) {
    return new Promise((resolve, reject) => {
        const run = () => {
            state.active++;
            task().then(resolve, reject).finally(() => {
                state.active--;
                const next = state.queue.shift();
                if (next) next();
            });
        };
        if (state.active < MAX_PARALLEL) run();
        else state.queue.push(run);
    });
}

async function download(shortname) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
        const response = await state.fetch(`${SOURCE}${encodeURIComponent(shortname)}.png`, {
            signal: controller.signal,
            headers: { 'User-Agent': 'rustplusplus-addon' }
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const length = Number(response.headers.get('content-length') || 0);
        if (length > MAX_BYTES) throw new Error('too large');
        const buffer = Buffer.from(await response.arrayBuffer());
        if (buffer.length > MAX_BYTES || !isPng(buffer)) throw new Error('not a PNG icon');
        return buffer;
    }
    finally {
        clearTimeout(timer);
    }
}

/*
    Path of the icon PNG for `shortname`, downloading it the first time. Resolves to null when there
    is no icon (unknown shortname, offline, or a recent download failed).
*/
async function iconPath(shortname) {
    if (!isValidShortname(shortname)) return null;

    const bundled = Path.join(BUNDLED_DIR, `${shortname}.png`);
    if (Fs.existsSync(bundled)) return bundled;
    const cached = Path.join(state.cacheDir, `${shortname}.png`);
    if (Fs.existsSync(cached)) return cached;

    const failed = state.failedAt.get(shortname);
    if (failed && Date.now() - failed < RETRY_AFTER_MS) return null;
    if (state.pending.has(shortname)) return state.pending.get(shortname);

    const job = limited(async () => {
        try {
            const buffer = await download(shortname);
            await Fs.promises.mkdir(state.cacheDir, { recursive: true });
            const temp = `${cached}.${process.pid}.tmp`;
            await Fs.promises.writeFile(temp, buffer);
            await Fs.promises.rename(temp, cached);
            state.failedAt.delete(shortname);
            return cached;
        }
        catch (e) {
            state.failedAt.set(shortname, Date.now());
            return null;
        }
    }).finally(() => state.pending.delete(shortname));
    state.pending.set(shortname, job);
    return job;
}

/* Icon paths of several shortnames at once: { shortname: path | null }. */
async function iconPaths(list) {
    const unique = [...new Set(list)];
    const paths = await Promise.all(unique.map(shortname => iconPath(shortname)));
    return Object.fromEntries(unique.map((shortname, i) => [shortname, paths[i]]));
}

/* For tests: another cache folder and fetch, and a clean state. */
function _configure({ cacheDir, fetch } = {}) {
    if (cacheDir) state.cacheDir = cacheDir;
    if (fetch) state.fetch = fetch;
    state.failedAt.clear();
    state.pending.clear();
}

module.exports = { SOURCE, CACHE_DIR, isValidShortname, isPng, iconPath, iconPaths, _configure };
