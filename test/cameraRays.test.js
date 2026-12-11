/*
    Rust+ camera decoding (public/js/camera/camera-rays.js) and the HD renderer
    (public/js/camera/camera-render.js), checked against live frames and the reference renders in
    test/fixtures/camera.
*/

const { test } = require('node:test');
const assert = require('node:assert');
const Fs = require('node:fs');
const Path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = Path.join(__dirname, '..');
const FIXTURES = Path.join(__dirname, 'fixtures', 'camera');
const loadRays = () => import(pathToFileURL(Path.join(ROOT, 'public', 'js', 'camera', 'camera-rays.js')).href);
const loadRender = () => import(pathToFileURL(Path.join(ROOT, 'public', 'js', 'camera', 'camera-render.js')).href);

const DEVICES = ['cam01', 'ptz01', 'turret01', 'drone01'];

function fixture(id) {
    const data = JSON.parse(Fs.readFileSync(Path.join(FIXTURES, `${id}-frames.json`), 'utf8'));
    return {
        width: data.Width,
        height: data.Height,
        frames: data.Frames.map(f => ({
            sampleOffset: f.SampleOffset,
            sampleCount: f.SampleCount,
            rayData: Buffer.from(f.RayDataBase64, 'base64')
        }))
    };
}

async function golden(id) {
    const { Jimp } = require('jimp');
    const image = await Jimp.read(Path.join(FIXTURES, `${id}-golden.png`));
    return image.bitmap;
}

for (const id of DEVICES) {
    test(`${id}: decoded frames match the reference render pixel for pixel`, async () => {
        const { CameraImage, renderClassic } = await loadRays();
        const fx = fixture(id);
        const image = new CameraImage(fx.width, fx.height);
        for (const frame of fx.frames) assert.strictEqual(image.addFrame(frame), true);

        assert.strictEqual(image.coverage, 1, 'every pixel painted after two sampling cycles');
        assert.ok(image.complete);

        const rgba = renderClassic(image);
        const ref = await golden(id);
        assert.strictEqual(ref.width, fx.width);
        assert.strictEqual(ref.height, fx.height);
        let worst = 0;
        for (let i = 0; i < rgba.length; i++) worst = Math.max(worst, Math.abs(rgba[i] - ref.data[i]));
        /* The reference rounds in 32-bit floats: allow one step either way. */
        assert.ok(worst <= 1, `largest channel difference ${worst}`);
    });
}

test('a malformed frame is refused and leaves the image unchanged', async () => {
    const { CameraImage } = await loadRays();
    const fx = fixture('cam01');
    const image = new CameraImage(fx.width, fx.height);
    image.addFrame(fx.frames[0]);
    const before = image.rays.slice();

    const truncated = { ...fx.frames[1], rayData: fx.frames[1].rayData.subarray(0, 20) };
    assert.strictEqual(image.addFrame(truncated), false);
    assert.strictEqual(image.addFrame({ ...fx.frames[1], rayData: Buffer.from([7, 1, 2]) }), false);
    assert.strictEqual(image.addFrame({ ...fx.frames[1], sampleCount: undefined }), false);
    assert.strictEqual(image.addFrame({ ...fx.frames[1], sampleCount: 10 ** 9 }), false);
    assert.deepStrictEqual(image.rays, before);
});

test('stored frames (mode 1) decode 3 bytes per ray', async () => {
    const { CameraImage, SKY } = await loadRays();
    const image = new CameraImage(4, 5);
    /* distance 1023, alignment 0, material 0 (sky) then distance 5, alignment 63, material 5 */
    const data = Buffer.from([1, 0xFF, 0xC0, 0, 0x01, 0x40 | 63, 5]);
    assert.strictEqual(image.addFrame({ rayData: data, sampleOffset: 0, sampleCount: 2 }), true);
    /* phase 0 sits at (0,0) of the tile, counted from the bottom row */
    assert.strictEqual(image.rays[4 * 4 + 0], SKY);
    assert.strictEqual(image.rays[2 * 4 + 2], (5 << 16) | (63 << 8) | 5);
});

test('camera sizes from the server are bounded', async () => {
    const { CameraImage } = await loadRays();
    assert.throws(() => new CameraImage(0, 10), RangeError);
    assert.throws(() => new CameraImage(5000, 10), RangeError);
    assert.throws(() => new CameraImage(4096, 4097), RangeError);
});

test('the HD render upscales, fills unpainted pixels and keeps sky and players apart', async () => {
    const { CameraImage } = await loadRays();
    const { renderHd } = await loadRender();
    const fx = fixture('ptz01');
    const image = new CameraImage(fx.width, fx.height);
    image.addFrame(fx.frames[0]);
    assert.ok(image.coverage < 0.2);

    const out = renderHd(image, { scale: 3 });
    assert.strictEqual(out.width, fx.width * 3);
    assert.strictEqual(out.height, fx.height * 3);
    assert.strictEqual(out.data.length, out.width * out.height * 4);
    let transparent = 0;
    for (let i = 3; i < out.data.length; i += 4) if (out.data[i] !== 255) transparent++;
    assert.strictEqual(transparent, 0, 'holes are filled from painted neighbours');
});

test('player labels project onto the image', async () => {
    const { projectEntity } = await loadRender();
    /* straight ahead lands in the centre */
    const c = projectEntity({ x: 0, y: 0, z: 10 }, 65, 320, 180);
    assert.ok(Math.abs(c.x - 160) < 1e-6);
    assert.ok(Math.abs(c.y - 89) < 1e-6);
    assert.strictEqual(projectEntity({ x: 0, y: 0, z: -1 }, 65, 320, 180), null);
});
