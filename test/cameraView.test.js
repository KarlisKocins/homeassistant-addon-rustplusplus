'use strict';

const test = require('node:test');
const assert = require('node:assert');
const Fs = require('fs');
const Path = require('path');
const { pathToFileURL } = require('url');

const LIB_DIR = Path.dirname(require.resolve('@liamcottle/rustplus.js'));
const protobuf = require(require.resolve('protobufjs', { paths: [LIB_DIR] }));

async function load() {
    const M = await import(pathToFileURL(Path.join(__dirname, '..', 'public', 'js', 'camera', 'camera-view.js')).href);
    const root = protobuf.loadSync(Path.join(LIB_DIR, 'rustplus.proto'));
    const AppMessage = root.lookupType('rustplus.AppMessage');
    const rec = JSON.parse(Fs.readFileSync(Path.join(__dirname, 'fixtures', 'camera', 'cam01-view-v2.json'), 'utf8'));
    const messages = rec.Messages.map(m => AppMessage.decode(Buffer.from(m.Base64, 'base64')));
    return { M, messages };
}

test('the vendored proto decodes the live Premium stream', async () => {
    const { messages } = await load();
    const views = messages.filter(m => m.broadcast && m.broadcast.cameraView);
    assert.ok(views.length > 200, `only ${views.length} views`);
    const granted = messages.filter(m => m.response && m.response.cameraSubscribeInfo)
        .map(m => m.response.cameraSubscribeInfo.version);
    assert.deepStrictEqual(granted, [2, 2, 2]);
});

test('folding deltas over the first snapshot gives the next snapshot', async () => {
    const { M, messages } = await load();
    const scene = new M.CameraScene();
    let checked = false;
    for (const m of messages) {
        const view = m.broadcast && m.broadcast.cameraView;
        if (!view) continue;
        if (view.allEntities && scene.hasSnapshot) {
            const expected = view.visibleEntities.map(e => M.idKey(e.entityId)).sort();
            assert.deepStrictEqual([...scene.entities.keys()].sort(), expected);
            checked = true;
            break;
        }
        scene.apply(view);
    }
    assert.ok(checked, 'no second snapshot');
});

test('entities project onto the camera picture with the view pose', async () => {
    const { M, messages } = await load();
    const info = messages.find(m => m.response && m.response.cameraSubscribeInfo).response.cameraSubscribeInfo;
    const scene = new M.CameraScene();
    const first = messages.find(m => m.broadcast && m.broadcast.cameraView).broadcast.cameraView;
    scene.apply(first);
    const list = scene.list();
    assert.ok(list.length > 5);
    const inside = list.filter((e) => {
        const p = M.projectWorld(e.position, scene.latest, info.width, info.height);
        return p && p.x >= -2 && p.x <= info.width + 2 && p.y >= -2 && p.y <= info.height + 2;
    });
    /* Entities are listed because rays hit them, so nearly all should land on the picture. */
    assert.ok(inside.length / list.length > 0.8, `${inside.length} of ${list.length} in frame`);
});

test('the view pose matches the ray frame of the same render', async () => {
    const { messages } = await load();
    let rays = null, compared = 0;
    for (const m of messages) {
        if (m.broadcast && m.broadcast.cameraRays) { rays = m.broadcast.cameraRays; continue; }
        const view = m.broadcast && m.broadcast.cameraView;
        if (!rays || !view) continue;
        assert.ok(Math.abs(rays.cameraPosition.x - view.cameraPosition.x) < 1e-3);
        assert.ok(Math.abs(rays.cameraRotation.y - view.cameraRotation.y) < 1e-4);
        compared++;
    }
    assert.ok(compared >= 20);
});

test('idKey handles longs, numbers and strings', async () => {
    const { M } = await load();
    assert.strictEqual(M.idKey({ low: 1, high: 1 }), String(2 ** 32 + 1));
    assert.strictEqual(M.idKey(42), '42');
    assert.strictEqual(M.idKey('7'), '7');
});

test('cameraToWorld undoes worldToCamera and the axes are orthonormal', async () => {
    const { M } = await load();
    const pos = { x: -788.3, y: 8.6, z: 1045.6 }, rot = { x: 0.2, y: 0.6, z: 0.05 };
    const world = { x: -770, y: 4, z: 1080 };
    const back = M.cameraToWorld(M.worldToCamera(world, pos, rot), pos, rot);
    for (const k of ['x', 'y', 'z']) assert.ok(Math.abs(back[k] - world[k]) < 1e-9);
    const { right, up, forward } = M.cameraAxes(rot);
    const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
    assert.ok(Math.abs(dot(right, up)) < 1e-9 && Math.abs(dot(up, forward)) < 1e-9);
    assert.ok(Math.abs(dot(forward, forward) - 1) < 1e-9);
    /* A point straight ahead projects to the picture centre. */
    const ahead = { x: pos.x + forward.x * 50, y: pos.y + forward.y * 50, z: pos.z + forward.z * 50 };
    const p = M.projectWorld(ahead, { cameraPosition: pos, cameraRotation: rot, verticalFov: 65 }, 320, 180);
    assert.ok(Math.abs(p.x - 160) < 1e-6 && Math.abs(p.y - 89) < 1e-6);
});

test('ray distances are farPlane/1023 metres (checked on the live Premium stream)', async () => {
    const { M, messages } = await load();
    const rays = await import(require('url').pathToFileURL(require('path').join(__dirname, '..', 'public', 'js', 'camera', 'camera-rays.js')).href);
    const info = messages.find(m => m.response && m.response.cameraSubscribeInfo).response.cameraSubscribeInfo;
    const image = new rays.CameraImage(info.width, info.height);
    const scene = new M.CameraScene();
    for (const m of messages) {
        if (m.broadcast && m.broadcast.cameraRays) image.addFrame(m.broadcast.cameraRays);
        if (m.broadcast && m.broadcast.cameraView) scene.apply(m.broadcast.cameraView);
    }
    const ratios = [];
    for (const e of scene.list()) {
        const p = M.projectWorld(e.position, scene.latest, info.width, info.height);
        if (!p) continue;
        const x = Math.round(p.x), y = Math.round(p.y);
        if (x < 0 || y < 0 || x >= info.width || y >= info.height) continue;
        const ray = image.rays[y * info.width + x];
        if (ray === rays.SKY || ray < 0) continue;
        const c = M.worldToCamera(e.position, scene.latest.cameraPosition, scene.latest.cameraRotation);
        ratios.push((ray >> 16) * info.farPlane / 1023 / Math.hypot(c.x, c.y, c.z));
    }
    ratios.sort((a, b) => a - b);
    const median = ratios[Math.floor(ratios.length / 2)];
    assert.ok(ratios.length > 30 && median > 0.9 && median < 1.05, `median ${median}`);
});
