/*
    Rust+ camera ray decoding for the camera protocol of Rust server build 27096015 and later
    (the December 2026 update). Used by the WebUI live camera view and by the add-on for Discord
    snapshots (src/structures/CameraFeed.js imports this ES module).

    Ported from HandyS11/RustPlusApi (src/RustPlusApi.Camera: SamplePattern.cs, RayDataDecoder.cs,
    CameraRenderer.cs), MIT License, Copyright (c) 2024 Clergue Valentin. That decoder is the
    mirror of the server's RaycastOutputRangeCodeJob and RaycastSamplePositionsJob.

    A ray is packed as distance << 16 | alignment << 8 | material:
    - distance 0..1023 (1023 with alignment 0 and material 0 is sky),
    - alignment 0..63, how squarely the surface faces the camera,
    - material 0..7: default, terrain, water, rock, stones, wood, metal, player (8+ escape).

    The server data is untrusted: anything its encoder cannot produce throws, and every loop is
    bounded by the frame's sample count.
*/

export const SKY = 1023 << 16;
export const UNPAINTED = -1;

export const MATERIALS = ['default', 'terrain', 'water', 'rock', 'stones', 'wood', 'metal', 'player'];

const MAX_DIMENSION = 4096;
const MAX_PIXELS = 4096 * 4096;

const TILE_W = 4;
const TILE_H = 5;
const PHASES = 20;
const PHASE_X = [0, 2, 2, 0, 1, 3, 1, 3, 1, 3, 0, 2, 1, 3, 0, 2, 0, 1, 2, 3];
const PHASE_Y = [0, 2, 0, 2, 1, 1, 3, 3, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4, 4];

/* The order the server casts its rays: the image is cut into 4x5 tiles and each of 20 phases
   visits one fixed position inside every tile, row by row. -1 marks tile overhang. */
export class SamplePattern {
    constructor(width, height) {
        this.tilesX = Math.ceil(width / TILE_W);
        this.tilesPerPhase = this.tilesX * Math.ceil(height / TILE_H);
        this.pixels = new Int32Array(this.tilesPerPhase * PHASES);
        let index = 0;
        for (let phase = 0; phase < PHASES; phase++) {
            for (let tile = 0; tile < this.tilesPerPhase; tile++) {
                const x = (tile % this.tilesX) * TILE_W + PHASE_X[phase];
                const y = Math.floor(tile / this.tilesX) * TILE_H + PHASE_Y[phase];
                this.pixels[index++] = x < width && y < height ? y * width + x : -1;
            }
        }
    }

    get cycleLength() { return this.pixels.length; }
}

const CLASS_SKY = 8;
const CLASS_ESCAPE = 9;
const CLASS_NONE = 10;

const COPY_UP = 242;
const CLASS_CTX = 363;
const DIST_ZERO = 2299;
const DIST_SIGN = 2619;
const DIST_GAMMA = 2699;
const DIST_DIRECT_GAMMA = 5259;
const ALIGN_ZERO = 6059;
const ALIGN_SIGN = 6079;
const ALIGN_GAMMA = 6089;
const ALIGN_TREE = 6889;
const PROBABILITY_COUNT = 7593;
const GAMMA_SIZE = 80;
const MAX_GAMMA_BITS = 10;

const PROB_BITS = 12;
const PROB_ONE = 1 << PROB_BITS;
const ADAPT_SHIFT = 4;
const TOP = 1 << 24;

class InvalidRayData extends Error { }

/* The decoding half of the server's adaptive binary range coder (unsigned 32-bit arithmetic). */
class RangeDecoder {
    constructor(data) {
        this.data = data;
        this.pos = 1; /* byte 0 is the mode byte, also the coder's first output byte */
        this.prob = new Uint16Array(PROBABILITY_COUNT).fill(PROB_ONE / 2);
        this.range = 0xFFFFFFFF;
        this.code = 0;
        for (let i = 0; i < 4; i++) this.code = ((this.code << 8) | this.next()) >>> 0;
    }

    next() {
        if (this.pos >= this.data.length) throw new InvalidRayData('Ray data ends before its last sample.');
        return this.data[this.pos++];
    }

    normalize() {
        while (this.range < TOP) {
            this.range = (this.range << 8) >>> 0;
            this.code = ((this.code << 8) | this.next()) >>> 0;
        }
    }

    bit(ctx) {
        const p = this.prob[ctx];
        const bound = ((this.range >>> PROB_BITS) * p) >>> 0;
        let one;
        if (this.code < bound) {
            this.range = bound;
            this.prob[ctx] = p + ((PROB_ONE - p) >> ADAPT_SHIFT);
            one = false;
        }
        else {
            this.code = (this.code - bound) >>> 0;
            this.range = (this.range - bound) >>> 0;
            this.prob[ctx] = p - (p >> ADAPT_SHIFT);
            one = true;
        }
        this.normalize();
        return one;
    }

    direct(bits) {
        let value = 0;
        for (let i = 0; i < bits; i++) {
            this.range = this.range >>> 1;
            let b = 0;
            if (this.code >= this.range) {
                this.code = (this.code - this.range) >>> 0;
                b = 1;
            }
            value = (value << 1) | b;
            this.normalize();
        }
        return value;
    }

    tree(ctx, bits) {
        let node = 1;
        for (let i = 0; i < bits; i++) node = (node << 1) | (this.bit(ctx + node) ? 1 : 0);
        return node - (1 << bits);
    }

    gamma(ctx) {
        let bits = 0;
        while (this.bit(ctx + bits)) {
            if (++bits > MAX_GAMMA_BITS) throw new InvalidRayData('Gamma code too long.');
        }
        const group = ctx + 16 + bits * 4;
        let value = 1;
        for (let k = 0; k < bits; k++) {
            let b;
            if (k === 0) b = this.bit(group);
            else if (k === 1) b = this.bit(group + 1 + (value & 1));
            else b = this.direct(1) === 1;
            value = (value << 1) | (b ? 1 : 0);
        }
        return value - 1;
    }
}

const pack = (d, a, m) => (d << 16) | (a << 8) | m;
const distanceOf = (ray) => ray >> 16;
const alignmentOf = (ray) => (ray >> 8) & 63;

function classOf(ray) {
    if (ray === SKY) return CLASS_SKY;
    const m = ray & 0xFF;
    return m >= 8 ? CLASS_ESCAPE : m;
}

function activity(diff) {
    if (diff <= 2) return diff;
    if (diff <= 4) return 3;
    if (diff <= 8) return 4;
    if (diff <= 16) return 5;
    if (diff <= 64) return 6;
    return 7;
}

function median(left, up, upLeft) {
    if (upLeft >= Math.max(left, up)) return Math.min(left, up);
    return upLeft <= Math.min(left, up) ? Math.max(left, up) : left + up - upLeft;
}

function checkRange(value, max, name) {
    if (value < 0 || value > max) throw new InvalidRayData(`Decoded ${name} ${value} is out of range.`);
}

function decodeRay(dec, rays, left, up) {
    const leftClass = left >= 0 ? classOf(rays[left]) : CLASS_NONE;
    const upClass = up >= 0 ? classOf(rays[up]) : CLASS_NONE;
    const neighbours = leftClass * 11 + upClass;

    if (left >= 0) {
        const leftIsUp = up >= 0 && rays[left] === rays[up];
        if (dec.bit(neighbours * 2 + (leftIsUp ? 1 : 0))) return rays[left];
        if (up >= 0 && !leftIsUp && dec.bit(COPY_UP + neighbours)) return rays[up];
    }

    const cls = dec.tree(CLASS_CTX + neighbours * 16, 4);
    if (cls === CLASS_ESCAPE) {
        const d = dec.direct(10);
        const a = dec.direct(6);
        return pack(d, a, dec.direct(8));
    }
    if (cls === CLASS_SKY) return SKY;
    if (cls > CLASS_ESCAPE) throw new InvalidRayData(`Invalid ray class ${cls}.`);

    const fromLeft = left >= 0 && leftClass === cls;
    const fromUp = up >= 0 && upClass === cls;
    const leftBucket = left >= 0 ? 2 : 3;

    let predicted;
    let act;
    if (fromLeft && fromUp) {
        const ld = distanceOf(rays[left]);
        const ud = distanceOf(rays[up]);
        const upLeft = up - 1;
        predicted = upLeft >= 0 && classOf(rays[upLeft]) === cls ?
            median(ld, ud, distanceOf(rays[upLeft])) : (ld + ud) >> 1;
        act = activity(Math.abs(ld - ud));
    }
    else if (fromLeft) {
        predicted = distanceOf(rays[left]);
        act = 3;
    }
    else if (fromUp) {
        predicted = distanceOf(rays[up]);
        act = 1 + leftBucket;
    }
    else {
        predicted = -1;
        act = 0;
    }

    let distance;
    if (predicted < 0) {
        distance = dec.gamma(DIST_DIRECT_GAMMA + cls * GAMMA_SIZE);
    }
    else if (dec.bit(DIST_ZERO + ((cls * 8 + act) * 4) + leftBucket)) {
        const negative = dec.bit(DIST_SIGN + cls * 8 + act);
        const magnitude = dec.gamma(DIST_GAMMA + ((act * 4 + leftBucket) * GAMMA_SIZE)) + 1;
        distance = predicted + (negative ? -magnitude : magnitude);
    }
    else {
        distance = predicted;
    }
    checkRange(distance, 1023, 'distance');

    let alignment;
    if (!fromLeft && !fromUp) {
        alignment = dec.tree(ALIGN_TREE + cls * 64, 6);
    }
    else {
        alignment = fromLeft && fromUp ?
            (alignmentOf(rays[left]) + alignmentOf(rays[up]) + 1) >> 1 :
            alignmentOf(rays[fromLeft ? left : up]);
        if (dec.bit(ALIGN_ZERO + cls * 2 + (distance === predicted ? 1 : 0))) {
            const negative = dec.bit(ALIGN_SIGN + cls);
            const magnitude = dec.gamma(ALIGN_GAMMA + cls * GAMMA_SIZE) + 1;
            alignment += negative ? -magnitude : magnitude;
            checkRange(alignment, 63, 'alignment');
        }
    }

    return pack(distance, alignment, cls);
}

function checkCount(count, pattern) {
    if (!Number.isInteger(count) || count < 0 || count > pattern.cycleLength) {
        throw new InvalidRayData(`Sample count ${count} is outside 0..${pattern.cycleLength}.`);
    }
    return count;
}

/* Decodes one frame's ray data into packed rays, one per sample. sampleOffset must already be
   reduced to [0, cycleLength). */
export function decodeRayData(data, sampleCount, sampleOffset, pattern) {
    if (!data || data.length === 0) throw new InvalidRayData('Ray data has no mode byte.');

    if (data[0] === 1) {
        const count = checkCount(sampleCount ?? Math.floor((data.length - 1) / 3), pattern);
        if (data.length !== 1 + 3 * count) throw new InvalidRayData('Stored ray data has the wrong length.');
        const rays = new Int32Array(count);
        for (let k = 0; k < count; k++) {
            const high = data[1 + 3 * k];
            const middle = data[2 + 3 * k];
            rays[k] = pack((high << 2) | (middle >> 6), middle & 63, data[3 + 3 * k]);
        }
        return rays;
    }

    if (data[0] === 0) {
        if (sampleCount === undefined || sampleCount === null) {
            throw new InvalidRayData('Range-coded ray data needs the frame\'s sample count.');
        }
        const count = checkCount(sampleCount, pattern);
        const dec = new RangeDecoder(data);
        const rays = new Int32Array(count);
        for (let j = 0; j < count; j++) {
            const inPhase = ((sampleOffset + j) % pattern.cycleLength) % pattern.tilesPerPhase;
            const column = inPhase % pattern.tilesX;
            const left = column > 0 && j >= 1 ? j - 1 : -1;
            const up = inPhase >= pattern.tilesX && j >= pattern.tilesX ? j - pattern.tilesX : -1;
            rays[j] = decodeRay(dec, rays, left, up);
        }
        return rays;
    }

    throw new InvalidRayData(`Unknown ray data mode ${data[0]}.`);
}

/* Bytes from a Uint8Array, a Node Buffer, an ArrayBuffer or a base64 string. */
export function toBytes(rayData) {
    if (rayData instanceof Uint8Array) return rayData;
    if (rayData instanceof ArrayBuffer) return new Uint8Array(rayData);
    if (typeof rayData === 'string') {
        const bin = atob(rayData);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
    }
    if (rayData && rayData.buffer instanceof ArrayBuffer) {
        return new Uint8Array(rayData.buffer, rayData.byteOffset || 0, rayData.byteLength);
    }
    return new Uint8Array(0);
}

/*
    The image of one camera: the latest ray seen at each pixel (row 0 at the top). Frames carry
    the next slice of the sampling cycle, so the picture sharpens as they arrive.
*/
export class CameraImage {
    constructor(width, height) {
        if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
            width > MAX_DIMENSION || height > MAX_DIMENSION || width * height > MAX_PIXELS) {
            throw new RangeError(`Camera size ${width}x${height} is not supported.`);
        }
        this.width = width;
        this.height = height;
        this.pattern = new SamplePattern(width, height);
        this.rays = new Int32Array(width * height).fill(UNPAINTED);
        this.painted = 0;
        this.frames = 0;
        this.samples = 0;
    }

    /* frame: { rayData, sampleOffset, sampleCount }. Returns false for a malformed frame (the
       image is left unchanged). */
    addFrame(frame) {
        const data = toBytes(frame.rayData);
        if (data.length === 0) return true;
        const cycle = this.pattern.cycleLength;
        const start = (((frame.sampleOffset | 0) % cycle) + cycle) % cycle;
        let rays;
        try {
            rays = decodeRayData(data, frame.sampleCount, start, this.pattern);
        }
        catch (e) {
            if (e instanceof InvalidRayData) return false;
            throw e;
        }
        const { width, height } = this;
        for (let j = 0; j < rays.length; j++) {
            const pixel = this.pattern.pixels[(start + j) % cycle];
            if (pixel < 0) continue;
            /* The server counts rows up from the bottom; store them top-down. */
            const x = pixel % width;
            const y = height - 1 - Math.floor(pixel / width);
            const i = y * width + x;
            if (this.rays[i] === UNPAINTED) this.painted++;
            this.rays[i] = rays[j];
        }
        this.frames++;
        this.samples += rays.length;
        return true;
    }

    /* 0..1, how much of the picture has been painted at least once. */
    get coverage() {
        return this.painted / this.rays.length;
    }

    /* True once a whole sampling cycle has arrived: every pixel is fresh. */
    get complete() {
        return this.samples >= this.pattern.cycleLength;
    }

    reset() {
        this.rays.fill(UNPAINTED);
        this.painted = 0;
        this.frames = 0;
        this.samples = 0;
    }
}

const PALETTE = [
    [0.5, 0.5, 0.5], [0.8, 0.7, 0.7], [0.3, 0.7, 1], [0.6, 0.6, 0.6],
    [0.7, 0.7, 0.7], [0.8, 0.6, 0.4], [1, 0.4, 0.4], [1, 0.1, 0.1]
];

/* The classic Rust+ app look (rustplus.js / RustPlusApi colouring): RGBA, unpainted transparent.
   Kept to compare against the reference renders in the tests. */
export function renderClassic(image) {
    const out = new Uint8ClampedArray(image.width * image.height * 4);
    for (let i = 0; i < image.rays.length; i++) {
        const ray = image.rays[i];
        if (ray === UNPAINTED) continue;
        const o = i * 4;
        if (ray === SKY) {
            out[o] = 208; out[o + 1] = 230; out[o + 2] = 252;
        }
        else {
            const a = alignmentOf(ray) / 63;
            const p = PALETTE[(ray & 255) % PALETTE.length];
            out[o] = Math.trunc(a * p[0] * 255);
            out[o + 1] = Math.trunc(a * p[1] * 255);
            out[o + 2] = Math.trunc(a * p[2] * 255);
        }
        out[o + 3] = 255;
    }
    return out;
}
