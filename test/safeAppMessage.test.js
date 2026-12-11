const { test } = require('node:test');
const assert = require('node:assert');
const Path = require('path');
const protobuf = require('protobufjs');

const SafeAppMessage = require('../src/util/safeAppMessage.js');

const PROTO = Path.join(Path.dirname(require.resolve('@liamcottle/rustplus.js')), 'rustplus.proto');
const root = protobuf.loadSync(PROTO);
const AppMessage = root.lookupType('rustplus.AppMessage');

const STEAM_ID = '76561198244012724';

function raysMessage(entity) {
    return AppMessage.encode(AppMessage.create({
        broadcast: {
            cameraRays: {
                verticalFov: 65, sampleOffset: 0, rayData: Buffer.from([1, 2, 3]), distance: 250,
                entities: entity ? [entity] : []
            }
        }
    })).finish();
}

test('a player entity with a Steam ID decodes with every field', () => {
    const data = raysMessage({
        entityId: STEAM_ID, type: 2, position: { x: 1, y: 2, z: 3 }, rotation: { x: 0, y: 1, z: 0 },
        size: { x: 1, y: 2, z: 1 }, name: 'Bob'
    });
    const message = AppMessage.decode(data);
    const e = message.broadcast.cameraRays.entities[0];
    assert.strictEqual(e.entityId.toString(), STEAM_ID);
    assert.strictEqual(e.type, 2);
    assert.deepStrictEqual({ ...e.position }, { x: 1, y: 2, z: 3 });
    assert.strictEqual(e.name, 'Bob');
});

test('a camera frame with an unreadable entity still delivers its rays', () => {
    /* A valid frame whose entity body is replaced by bytes with an invalid wire type (6). */
    const Rays = root.lookupType('rustplus.AppCameraRays');
    const rays = Rays.encode(Rays.create({
        verticalFov: 65, rayData: Buffer.from([1, 2, 3]), distance: 250
    })).finish();
    const badEntity = Buffer.from([0x2a, 0x02, 0x3e, 0x00]); /* field 5, length 2: field 7 with wire type 6 */
    const badRays = Buffer.concat([rays, badEntity]);
    const broadcast = Buffer.concat([Buffer.from([0x52, badRays.length]), badRays]);
    const data = Buffer.concat([Buffer.from([0x12, broadcast.length]), broadcast]);

    assert.throws(() => AppMessage.decode(data), /invalid wire type/);

    const failures = [];
    const safe = SafeAppMessage.guard(AppMessage, (error, bytes, recovered) => failures.push({ error, recovered }));
    const message = safe.decode(data);
    assert.deepStrictEqual([...message.broadcast.cameraRays.rayData], [1, 2, 3]);
    assert.strictEqual(message.broadcast.cameraRays.distance, 250);
    assert.deepStrictEqual(message.broadcast.cameraRays.entities, []);
    assert.strictEqual(failures.length, 1);
    assert.strictEqual(failures[0].recovered, true);
});

test('garbage decodes to an empty message instead of throwing', () => {
    const failures = [];
    const safe = SafeAppMessage.guard(AppMessage, (error, bytes, recovered) => failures.push(recovered));
    const message = safe.decode(Buffer.from([0x0e, 0xff, 0xff]));
    assert.ok(!message.response && !message.broadcast);
    assert.deepStrictEqual(failures, [false]);
});

test('install guards the type the library assigns in connect()', () => {
    const instance = {};
    SafeAppMessage.install(instance, () => {});
    instance.AppMessage = AppMessage;
    assert.strictEqual(instance.AppMessage.isGuarded, true);
    assert.doesNotThrow(() => instance.AppMessage.decode(Buffer.from([0x0e])));
    const ok = instance.AppMessage.decode(raysMessage(null));
    assert.strictEqual(ok.broadcast.cameraRays.distance, 250);
});

test('RelayRustPlus guards its AppMessage', () => {
    const RelayRustPlus = require('../src/structures/RelayRustPlus.js');
    const client = new RelayRustPlus('127.0.0.1', 1, '1', 1, false);
    const logged = [];
    client.log = (title, text, level) => logged.push(level);
    client.AppMessage = AppMessage;
    const message = client.AppMessage.decode(Buffer.from([0x0e]));
    assert.ok(!message.broadcast);
    assert.strictEqual(client.decodeFailures, 1);
    assert.deepStrictEqual(logged, ['warn']);
});
