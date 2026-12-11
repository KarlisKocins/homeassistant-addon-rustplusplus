/*
    The live camera of a connection (src/structures/CameraFeed.js) and the saved camera list
    (src/util/cameraList.js), with a fake Rust+ connection fed by recorded frames.
*/

const { test } = require('node:test');
const assert = require('node:assert');
const Fs = require('node:fs');
const Path = require('node:path');

const CameraFeed = require('../src/structures/CameraFeed.js');
const CameraList = require('../src/util/cameraList.js');

function frames(id) {
    const data = JSON.parse(Fs.readFileSync(Path.join(__dirname, 'fixtures', 'camera', `${id}-frames.json`), 'utf8'));
    return data.Frames.map(f => ({
        sampleOffset: f.SampleOffset,
        sampleCount: f.SampleCount,
        rayData: Buffer.from(f.RayDataBase64, 'base64'),
        verticalFov: 65,
        timeOfDay: 12,
        entities: []
    }));
}

function fakeRustplus(controlFlags = 2) {
    const calls = [];
    const rustplus = {
        isOperational: true,
        calls: calls,
        async subscribeToCameraAsync(id, timeout, options) {
            calls.push(['subscribe', id, options.version]);
            if (id === 'MISSING') return { error: 'not_found' };
            return { cameraSubscribeInfo: { width: 320, height: 180, controlFlags: controlFlags, version: 1 } };
        },
        async unsubscribeFromCameraAsync() {
            calls.push(['unsubscribe']);
            return {};
        },
        async sendCameraInputAsync(buttons, x, y) {
            calls.push(['input', buttons, x, y]);
            return {};
        }
    };
    return rustplus;
}

test('start subscribes with view version 1 and passes frames to the listener', async () => {
    const rp = fakeRustplus();
    const feed = new CameraFeed(rp);
    const events = [];
    const info = await feed.start('PTZ01', (e) => events.push(e.type));
    assert.deepStrictEqual(rp.calls[0], ['subscribe', 'PTZ01', 1]);
    assert.strictEqual(info.kind, 'ptz');
    assert.strictEqual(info.width, 320);

    feed.onRays(frames('ptz01')[0]);
    assert.ok(events.includes('frame'));

    feed.stop([...feed.listeners][0]);
    await new Promise(r => setImmediate(r));
    assert.strictEqual(feed.active, false);
    assert.deepStrictEqual(rp.calls.at(-1), ['unsubscribe']);
});

test('a second viewer of another camera is refused unless forced', async () => {
    const feed = new CameraFeed(fakeRustplus());
    await feed.start('CAM1', () => { });
    await assert.rejects(feed.start('CAM2', () => { }), /being watched/);
    const info = await feed.start('CAM2', () => { }, { force: true });
    assert.strictEqual(info.cameraId, 'CAM2');
    await feed.close(false);
});

test('server errors and bad ids become readable messages', async () => {
    const feed = new CameraFeed(fakeRustplus());
    await assert.rejects(feed.start('MISSING', null), /No camera with that ID/);
    await assert.rejects(feed.start('bad id!', null), /Enter a camera ID/);
    await assert.rejects(feed.start('', null), /Enter a camera ID/);
    await assert.rejects(new CameraFeed({ isOperational: false }).start('CAM1', null), /Not connected/);
});

test('input is clamped and limited to known buttons', async () => {
    const rp = fakeRustplus();
    const feed = new CameraFeed(rp);
    assert.strictEqual(await feed.input(2, 1, 1), false, 'no input without a camera');
    await feed.start('CAM1', () => { });
    await feed.input(0x7fffffff, 1e9, -1e9);
    const [, buttons, x, y] = rp.calls.at(-1);
    assert.strictEqual(buttons & ~0x3FFE, 0);
    assert.strictEqual(x, 100);
    assert.strictEqual(y, -100);
    await feed.close(false);
});

test('snapshot waits for a whole picture and renders an HD PNG', async () => {
    const rp = fakeRustplus(0);
    const feed = new CameraFeed(rp);
    const recorded = frames('cam01');
    const pending = feed.snapshot('CAM01', { scale: 2 });
    /* feed frames once the subscription is up */
    while (!feed.active) await new Promise(r => setImmediate(r));
    for (const f of recorded) feed.onRays(f);
    const shot = await pending;
    assert.strictEqual(shot.info.kind, 'static');
    assert.deepStrictEqual([...shot.png.subarray(1, 4)].map(c => String.fromCharCode(c)).join(''), 'PNG');
    const { Jimp } = require('jimp');
    const image = await Jimp.read(shot.png);
    assert.strictEqual(image.bitmap.width, 640);
    assert.strictEqual(image.bitmap.height, 360);
    await new Promise(r => setImmediate(r));
    assert.strictEqual(feed.active, false, 'the snapshot closes the camera it opened');
});

test('a disconnect resets the feed and tells the viewers', async () => {
    const feed = new CameraFeed(fakeRustplus());
    const events = [];
    await feed.start('CAM1', (e) => events.push(e.type));
    feed.onTrees({ cells: [{ index: 7, version: 3 }] });
    assert.deepStrictEqual(feed.knownCells(), [7 * 2 ** 32 + 3]);
    feed.reset();
    assert.ok(events.includes('closed'));
    assert.strictEqual(feed.active, false);
    assert.deepStrictEqual(feed.knownCells(), []);
});

test('device kinds come from the control flags', () => {
    assert.strictEqual(CameraFeed.deviceKind(0), 'static');
    assert.strictEqual(CameraFeed.deviceKind(2), 'ptz');
    assert.strictEqual(CameraFeed.deviceKind(2 | 8 | 16 | 32), 'turret');
    assert.strictEqual(CameraFeed.deviceKind(1 | 2 | 4), 'drone');
});

test('saved cameras: add, name, order by last use, remove', () => {
    const instance = { serverList: { s1: {} } };
    assert.strictEqual(CameraList.save(instance, 's1', 'BASE1', { name: '  Front <door>  ' }), true);
    assert.strictEqual(CameraList.save(instance, 's1', 'TURRET', { kind: 'turret', used: true }), true);
    assert.strictEqual(CameraList.save(instance, 's1', 'no spaces', {}), false);
    assert.strictEqual(CameraList.save(instance, 'missing', 'X1', {}), false);
    const list = CameraList.list(instance, 's1');
    assert.deepStrictEqual(list.map(c => c.id), ['TURRET', 'BASE1']);
    assert.strictEqual(list[1].name, 'Front door');
    assert.strictEqual(CameraList.remove(instance, 's1', 'BASE1'), true);
    assert.strictEqual(CameraList.remove(instance, 's1', '__proto__'), false);
    assert.deepStrictEqual(CameraList.list(instance, 's1').map(c => c.id), ['TURRET']);
});

test('the saved list is bounded: unnamed cameras make room, named ones are kept', () => {
    const instance = { serverList: { s1: {} } };
    for (let i = 0; i < CameraList.MAX_CAMERAS; i++) CameraList.save(instance, 's1', `CAM${i}`, { name: i === 0 ? '' : 'x' });
    assert.strictEqual(CameraList.save(instance, 's1', 'NEW', {}), true);
    const ids = CameraList.list(instance, 's1').map(c => c.id);
    assert.strictEqual(ids.length, CameraList.MAX_CAMERAS);
    assert.ok(!ids.includes('CAM0'));
    assert.strictEqual(CameraList.save(instance, 's1', 'NEW2', {}), true);
    assert.strictEqual(CameraList.save(instance, 's1', 'NEW3', {}), true, 'NEW2 had no name, so it made room');
});

test('monument codes skip the dynamic ones', () => {
    const codes = CameraList.monumentCodes({
        Dome: { codes: ['DOME1', 'DOMETOP'], dynamic: false },
        Base: { codes: ['COMPOUND\\*\\*'], dynamic: true }
    });
    assert.deepStrictEqual(codes, [{ monument: 'Dome', codes: ['DOME1', 'DOMETOP'] }]);
});

test('premium asks for view version 2 and passes the entity scene on', async () => {
    const rp = fakeRustplus();
    rp.subscribeToCameraAsync = async (id, timeout, options) => {
        rp.calls.push(['subscribe', id, options.version]);
        return { cameraSubscribeInfo: { width: 160, height: 90, controlFlags: 0, version: options.version } };
    };
    const feed = new CameraFeed(rp);
    const views = [];
    const info = await feed.start('CAM01', (e) => { if (e.type === 'view') views.push(e.view); }, { premium: true });
    assert.deepStrictEqual(rp.calls[0], ['subscribe', 'CAM01', 2]);
    assert.deepStrictEqual(info.premium, { requested: true, granted: true });

    feed.onView({
        allEntities: true, verticalFov: 65, hour: 13,
        cameraPosition: { x: 1, y: 2, z: 3 }, cameraRotation: { x: 0, y: 0, z: 0 },
        visibleEntities: [{ entityId: 5, prefabId: 99, position: { x: 1, y: 2, z: 10 }, name: 'Bob', player: { pose: 1 } }]
    });
    assert.strictEqual(views.length, 1);
    assert.strictEqual(views[0].entities[0].name, 'Bob');
    assert.strictEqual(views[0].entities[0].player.pose, 'ducked');
    assert.strictEqual(views[0].pose.hour, 13);
    await feed.close(false);
});

test('without Premium the server grants version 1 and views are ignored', async () => {
    const rp = fakeRustplus(0);
    const feed = new CameraFeed(rp);
    const events = [];
    const info = await feed.start('CAM02', (e) => events.push(e.type), { premium: true });
    assert.deepStrictEqual(rp.calls[0], ['subscribe', 'CAM02', 2]);
    assert.deepStrictEqual(info.premium, { requested: true, granted: false });
    feed.onView({ allEntities: true, visibleEntities: [{ entityId: 1, prefabId: 2 }] });
    assert.ok(!events.includes('view'));
    await feed.close(false);
});

test('the premium setting is stored per server', () => {
    const instance = { serverList: { s1: {} } };
    assert.strictEqual(CameraList.premium(instance, 's1'), false);
    assert.ok(CameraList.setPremium(instance, 's1', true));
    assert.strictEqual(CameraList.premium(instance, 's1'), true);
    assert.strictEqual(CameraList.setPremium(instance, 'nope', true), false);
});
