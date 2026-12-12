/*
    Camera player alerts: settings and rules (src/util/cameraAlerts.js), the watcher
    (src/structures/CameraWatcher.js), the sender (src/discordTools/cameraAlertSender.js) and the
    background snapshot a viewer takes over (src/structures/CameraFeed.js).
*/

const { test } = require('node:test');
const assert = require('node:assert');
const Fs = require('node:fs');
const Path = require('node:path');

const CameraAlerts = require('../src/util/cameraAlerts.js');
const CameraFeed = require('../src/structures/CameraFeed.js');
const CameraWatcher = require('../src/structures/CameraWatcher.js');
const CameraAlertSender = require('../src/discordTools/cameraAlertSender.js');

const STRANGER = '76561198000000001';
const MATE = '76561198000000002';
const ME = '76561198000000003';

function instanceWith(cameras = ['GATE', 'ROOF'], alerts = { enabled: true }) {
    const list = {};
    for (const id of cameras) list[id] = { name: id === 'GATE' ? 'Front gate' : '', kind: 'static' };
    return { serverList: { 's-1': { title: 'Test server', cameras: list, cameraAlerts: alerts } } };
}

test('settings are off by default and cleaned when saved', () => {
    const instance = instanceWith([], null);
    assert.deepStrictEqual(CameraAlerts.get(instance, 's-1'), {
        enabled: false, channel: true, dmUserIds: [], cameras: [], cooldownMinutes: 10
    });
    const saved = CameraAlerts.set(instance, 's-1', {
        enabled: true, cooldownMinutes: 9999, cameras: ['GATE', 'GATE', 'bad id!'], dmUserIds: ['123456789', 'x']
    });
    assert.deepStrictEqual(saved, {
        enabled: true, channel: true, dmUserIds: ['123456789'], cameras: ['GATE'], cooldownMinutes: 240
    });
    CameraAlerts.setDm(instance, 's-1', '987654321', true);
    CameraAlerts.setDm(instance, 's-1', '123456789', false);
    assert.deepStrictEqual(CameraAlerts.get(instance, 's-1').dmUserIds, ['987654321']);
    assert.strictEqual(CameraAlerts.set(instance, 'missing', { enabled: true }), null);
});

test('watch list: chosen cameras that are still saved, else all saved cameras', () => {
    const saved = [{ id: 'GATE' }, { id: 'ROOF' }];
    assert.deepStrictEqual(CameraAlerts.watchList(CameraAlerts.normalise({}), saved), ['GATE', 'ROOF']);
    assert.deepStrictEqual(CameraAlerts.watchList(CameraAlerts.normalise({ cameras: ['ROOF', 'GONE'] }), saved), ['ROOF']);
});

test('teammates are never strangers, by Steam ID or by name', () => {
    const team = [{ steamId: MATE, name: 'Mate' }];
    const seen = [
        { steamId: MATE, name: '' },
        { steamId: null, name: 'mate' },
        { steamId: STRANGER, name: 'Raider' },
        { steamId: STRANGER, name: 'Raider' },
        { steamId: null, name: '' }
    ];
    assert.deepStrictEqual(CameraAlerts.strangers(seen, team), [
        { key: STRANGER, steamId: STRANGER, name: 'Raider' },
        { key: CameraAlerts.UNKNOWN_KEY, steamId: null, name: '' }
    ]);
});

test('a ray entity id that is not a Steam ID is an unknown player, never a Steam link', () => {
    assert.strictEqual(CameraAlerts.isSteamId(STRANGER), true);
    assert.strictEqual(CameraAlerts.isSteamId('12803022388819912826'), false);
    assert.strictEqual(CameraAlerts.isSteamId('123456'), false);
    const seen = [
        { entityId: '12803022388819912826', name: '' },
        { entityId: '12803022388819912826', name: '' },
        { entityId: '99', name: '' }
    ];
    const found = CameraAlerts.strangers(seen, []);
    assert.deepStrictEqual(found, [
        { key: CameraAlerts.UNKNOWN_KEY, steamId: null, name: '' },
        { key: CameraAlerts.UNKNOWN_KEY, steamId: null, name: '' }
    ]);
    assert.strictEqual(CameraAlerts.describePlayers(found), '2 unknown players');
    assert.strictEqual(CameraAlerts.describePlayers([found[0]]), 'An unknown player');
    const msg = require('../src/discordTools/cameraAlertSender.js').buildMessage({
        cameraId: 'CAM', cameraName: 'Frontdoor', players: [found[0]], now: 0
    });
    const text = msg.embeds[0].data.description;
    assert.doesNotMatch(text, /steamcommunity/);
    assert.match(text, /An unknown player/);
});

test('unknown players are taken to be teammates standing near the camera', () => {
    const camera = { x: -788.3, y: 8.6, z: 1045.3 };
    const team = [
        { steamId: MATE, isOnline: true, x: 1211.7 + 10, y: 3045.3 },
        { steamId: '76561198000000003', isOnline: true, x: 100, y: 100 },
        { steamId: '76561198000000004', isOnline: false, x: 1211.7, y: 3045.3 },
        { steamId: STRANGER, isOnline: true, x: 1211.7, y: 3045.3 }
    ];
    assert.strictEqual(CameraAlerts.teammatesNear(camera, team, 4000, STRANGER), 1);
    assert.strictEqual(CameraAlerts.teammatesNear(null, team, 4000, STRANGER), 0);
    const seen = [{ entityId: '1', name: '' }, { entityId: '2', name: '' }, { entityId: STRANGER.replace(/1$/, '9'), name: '' }];
    assert.strictEqual(CameraAlerts.strangers(seen, [], { teammatesNear: 1 }).length, 2);
    assert.strictEqual(CameraAlerts.strangers([seen[0]], [], { teammatesNear: 1 }).length, 0);
});

test('cooldown per player and camera, and at most one alert a minute per camera', () => {
    const settings = CameraAlerts.normalise({ cooldownMinutes: 10 });
    const sent = new Map();
    const a = { key: 'a' };
    const b = { key: 'b' };
    assert.deepStrictEqual(CameraAlerts.due('GATE', [a], settings, sent, 0), [a]);
    CameraAlerts.markSent('GATE', [a], sent, 0);
    assert.deepStrictEqual(CameraAlerts.due('GATE', [a, b], settings, sent, 30 * 1000), [], 'camera gap');
    assert.deepStrictEqual(CameraAlerts.due('GATE', [a, b], settings, sent, 2 * 60 * 1000), [b], 'a still cooling down');
    assert.deepStrictEqual(CameraAlerts.due('ROOF', [a], settings, sent, 2 * 60 * 1000), [a], 'other camera');
    assert.deepStrictEqual(CameraAlerts.due('GATE', [a], settings, sent, 10 * 60 * 1000), [a]);
});

test('player names read naturally', () => {
    assert.strictEqual(CameraAlerts.describePlayers([{ name: 'Bob' }]), 'Bob');
    assert.strictEqual(CameraAlerts.describePlayers([{ name: '' }]), 'An unknown player');
    assert.strictEqual(CameraAlerts.describePlayers([{ name: 'Bob' }, { name: 'Ann' }, { name: '' }]),
        'Bob, Ann and 1 unknown player');
});

function fakeConnection({ online = false, seen = [], fail = null, active = false } = {}) {
    const snapshots = [];
    return {
        snapshots,
        isOperational: true,
        serverId: 's-1',
        playerId: ME,
        team: { players: [{ steamId: ME, name: 'Me', isOnline: online }, { steamId: MATE, name: 'Mate', isOnline: false }] },
        log() { },
        cameraFeed: {
            active,
            starting: null,
            async snapshot(id, options) {
                snapshots.push([id, options.background]);
                if (fail) throw new Error(fail);
                return { png: Buffer.from('png'), seen };
            }
        }
    };
}

test('the watcher looks through the cameras in turn and alerts on strangers only', async () => {
    const instance = instanceWith();
    const alerts = [];
    const rp = fakeConnection({ seen: [{ steamId: STRANGER, name: 'Raider' }, { steamId: MATE, name: 'Mate' }] });
    let now = 0;
    const watcher = new CameraWatcher(rp, { getInstance: () => instance, onAlert: async (a) => alerts.push(a), now: () => now });

    await watcher.tick();
    await watcher.tick();
    assert.deepStrictEqual(rp.snapshots, [['GATE', true], ['ROOF', true]]);
    assert.strictEqual(alerts.length, 2);
    assert.strictEqual(alerts[0].cameraName, 'Front gate');
    assert.deepStrictEqual(alerts[0].players.map(p => p.name), ['Raider']);

    now = 60 * 1000;
    await watcher.tick();
    assert.strictEqual(alerts.length, 2, 'cooldown: no second alert for the same player');
    assert.strictEqual(watcher.describe().state, 'watching');
});

test('the watcher waits while off, while the player is online and while a camera is open', async () => {
    const off = new CameraWatcher(fakeConnection(), { getInstance: () => instanceWith(['GATE'], { enabled: false }), onAlert() { } });
    assert.strictEqual(await off.tick(), CameraWatcher.MS.off);
    assert.strictEqual(off.describe().state, 'off');

    const online = fakeConnection({ online: true });
    const w1 = new CameraWatcher(online, { getInstance: () => instanceWith(), onAlert() { } });
    assert.strictEqual(await w1.tick(), CameraWatcher.MS.online);
    assert.strictEqual(online.snapshots.length, 0);

    const busy = fakeConnection({ active: true });
    const w2 = new CameraWatcher(busy, { getInstance: () => instanceWith(), onAlert() { } });
    assert.strictEqual(await w2.tick(), CameraWatcher.MS.busy);
    assert.strictEqual(busy.snapshots.length, 0);

    const none = new CameraWatcher(fakeConnection(), { getInstance: () => instanceWith([]), onAlert() { } });
    await none.tick();
    assert.strictEqual(none.describe().state, 'no_cameras');
});

test('a camera that fails is skipped for a while; player_online pauses', async () => {
    const rp = fakeConnection({ fail: 'Camera not found.' });
    const watcher = new CameraWatcher(rp, { getInstance: () => instanceWith(['GATE']), onAlert() { } });
    await watcher.tick();
    await watcher.tick();
    assert.strictEqual(rp.snapshots.length, 1);
    assert.strictEqual(watcher.describe().state, 'cameras_failing');

    const blocked = fakeConnection({ fail: 'The camera is unavailable while you are online in game.' });
    const w = new CameraWatcher(blocked, { getInstance: () => instanceWith(['GATE']), onAlert() { } });
    assert.strictEqual(await w.tick(), CameraWatcher.MS.online);
    assert.strictEqual(w.describe().state, 'paused_online');
});

test('the sender posts in #activity, sends DMs, falls back for closed DMs and fires the HA event', async () => {
    const posted = [];
    const fallbacks = [];
    const ha = [];
    const client = { getInstance: () => instanceWith(), log() { } };
    const alert = {
        cameraId: 'GATE', cameraName: 'Front gate', png: Buffer.from('png'),
        players: [{ key: STRANGER, steamId: STRANGER, name: 'Raider' }],
        settings: CameraAlerts.normalise({ enabled: true, dmUserIds: ['111111111', '222222222'] })
    };
    const dms = [];
    const result = await CameraAlertSender.send(client, 'g', 's-1', alert, {
        now: 1700000000000,
        sendToChannel: async (content) => posted.push(content),
        fetchUser: async (id) => {
            if (id === '222222222') throw new Error('Cannot send messages to this user');
            return { send: async (content) => dms.push([id, content]) };
        },
        postFallback: async (id, text) => fallbacks.push([id, text]),
        publishHa: (attrs, png) => ha.push([attrs, png]),
        noteAlert: () => { }
    });
    assert.deepStrictEqual(result, { channel: true, dms: 1 });
    const embed = posted[0].embeds[0].toJSON();
    assert.match(embed.description, /\*\*Raider\*\* is on camera \*\*Front gate \(GATE\)\*\*/);
    assert.strictEqual(embed.image.url, 'attachment://camera-alert.png');
    assert.strictEqual(posted[0].files.length, 1);
    assert.strictEqual(dms[0][0], '111111111');
    assert.match(fallbacks[0][1], /Raider spotted on camera Front gate/);
    assert.deepStrictEqual(ha[0][0], { camera_id: 'GATE', camera_name: 'Front gate', players: 'Raider', steam_ids: STRANGER, count: 1 });
});

test('a background snapshot gives way when someone opens a camera', async () => {
    const calls = [];
    const rp = {
        isOperational: true,
        async subscribeToCameraAsync(id) {
            calls.push(id);
            return { cameraSubscribeInfo: { width: 320, height: 180, controlFlags: 0, version: 1 } };
        },
        async unsubscribeFromCameraAsync() { return {}; }
    };
    const feed = new CameraFeed(rp);
    const pending = feed.snapshot('ROOF', { background: true });
    while (!feed.active || feed.listeners.size === 0) await new Promise(r => setImmediate(r));
    assert.strictEqual(feed.describe().viewers, 0, 'background snapshots are not viewers');

    const info = await feed.start('GATE', () => { });
    assert.strictEqual(info.cameraId, 'GATE');
    await assert.rejects(pending, /taken over/);
    assert.deepStrictEqual(calls, ['ROOF', 'GATE']);
    await feed.close(false);
});

test('a snapshot reports every player entity it saw', async () => {
    const data = JSON.parse(Fs.readFileSync(Path.join(__dirname, 'fixtures', 'camera', 'cam01-frames.json'), 'utf8'));
    const frames = data.Frames.map(f => ({
        sampleOffset: f.SampleOffset, sampleCount: f.SampleCount, rayData: Buffer.from(f.RayDataBase64, 'base64'),
        verticalFov: 65, timeOfDay: 12, entities: []
    }));
    frames[0].entities = [
        { entityId: { toString: () => STRANGER }, type: 2, name: '', position: { x: 0, y: 0, z: 5 } },
        { entityId: 5, type: 1, name: '' }
    ];
    frames[1].entities = [{ entityId: { toString: () => STRANGER }, type: 2, name: 'Raider', position: { x: 0, y: 0, z: 5 } }];
    const rp = {
        isOperational: true,
        async subscribeToCameraAsync() { return { cameraSubscribeInfo: { width: 320, height: 180, controlFlags: 0, version: 1 } }; },
        async unsubscribeFromCameraAsync() { return {}; }
    };
    const feed = new CameraFeed(rp);
    const pending = feed.snapshot('CAM01', { scale: 1, background: true });
    while (!feed.active || feed.listeners.size === 0) await new Promise(r => setImmediate(r));
    for (const f of frames) feed.onRays(f);
    const shot = await pending;
    assert.deepStrictEqual(shot.seen, [{ entityId: STRANGER, name: 'Raider' }]);
    assert.deepStrictEqual(shot.cameraPosition, frames[0].cameraPosition || null);
});

test('the #camera-alerts panel shows the settings and its controls change them', () => {
    const Panel = require('../src/discordTools/cameraAlertPanel.js');
    const instance = instanceWith(['GATE', 'ROOF'], null);
    const data = () => ({
        serverTitle: 'Test server',
        settings: CameraAlerts.get(instance, 's-1'),
        cameras: [{ id: 'GATE', name: 'Front gate', kind: 'static' }, { id: 'ROOF', name: '', kind: 'ptz' }],
        state: 'watching', lastAlert: null
    });
    const json = (p) => JSON.stringify(p.components.map(c => c.toJSON()));

    let shown = json(Panel.build(data()));
    assert.match(shown, /Alerts off/);
    assert.match(shown, /CameraAlertCameras/);
    assert.match(shown, /Same player again after 10 min/);

    assert.deepStrictEqual(Panel.apply(instance, 's-1', { id: Panel.IDS.toggle }), { changed: true });
    Panel.apply(instance, 's-1', { id: Panel.IDS.dm, userId: '123456789' });
    Panel.apply(instance, 's-1', { id: Panel.IDS.cameras, values: ['ROOF'] });
    Panel.apply(instance, 's-1', { id: Panel.IDS.cooldown, values: ['30'] });
    Panel.apply(instance, 's-1', { id: Panel.IDS.channel });
    assert.deepStrictEqual(CameraAlerts.get(instance, 's-1'), {
        enabled: true, channel: false, dmUserIds: ['123456789'], cameras: ['ROOF'], cooldownMinutes: 30
    });
    shown = json(Panel.build(data()));
    assert.match(shown, /Alerts on/);
    assert.match(shown, /🟢 Watching/);
    assert.match(shown, /<@123456789>/);

    Panel.apply(instance, 's-1', { id: Panel.IDS.cameras, values: [Panel.ALL, 'ROOF'] });
    assert.deepStrictEqual(CameraAlerts.get(instance, 's-1').cameras, []);
    Panel.apply(instance, 's-1', { id: Panel.IDS.dm, userId: '123456789' });
    assert.deepStrictEqual(CameraAlerts.get(instance, 's-1').dmUserIds, []);

    assert.deepStrictEqual(Panel.apply(instance, 's-1', { id: Panel.IDS.addModal, fields: { id: 'SHED1', name: 'Shed' } }), { changed: true });
    assert.ok(instance.serverList['s-1'].cameras.SHED1);
    assert.ok(Panel.apply(instance, 's-1', { id: Panel.IDS.addModal, fields: { id: 'bad id!' } }).error);

    assert.match(json(Panel.build(null)), /Connect to a Rust server first/);
    assert.strictEqual(Panel.isPanelId('CameraAlertToggle'), true);
    assert.strictEqual(Panel.isPanelId('ServerConnect'), false);
});

test('memory log: every 10 minutes, sooner when the process is large', () => {
    const MemoryLog = require('../src/util/memoryLog.js');
    MemoryLog.reset();
    const lines = [];
    const log = (text, level) => lines.push(level);
    const small = { rss: 300 * 1048576, heapUsed: 1, heapTotal: 1, external: 1 };
    const big = { rss: 900 * 1048576, heapUsed: 1, heapTotal: 1, external: 1 };
    const t0 = 10 * 60 * 60 * 1000;
    assert.ok(MemoryLog.maybeLog(log, t0, small));
    assert.strictEqual(MemoryLog.maybeLog(log, t0 + 60 * 1000, small), null);
    assert.ok(MemoryLog.maybeLog(log, t0 + 60 * 1000, big));
    assert.strictEqual(MemoryLog.maybeLog(log, t0 + 2 * 60 * 1000, big), null);
    assert.ok(MemoryLog.maybeLog(log, t0 + 7 * 60 * 1000, big));
    assert.deepStrictEqual(lines, ['info', 'warn', 'warn']);
});

test('background camera checks skip the picture until an alert needs it', async () => {
    const data = JSON.parse(Fs.readFileSync(Path.join(__dirname, 'fixtures', 'camera', 'cam01-frames.json'), 'utf8'));
    const frames = data.Frames.map(f => ({
        sampleOffset: f.SampleOffset, sampleCount: f.SampleCount, rayData: Buffer.from(f.RayDataBase64, 'base64'),
        distance: f.Distance, verticalFov: 65, timeOfDay: 12, entities: []
    }));
    const rp = {
        isOperational: true,
        async subscribeToCameraAsync() { return { cameraSubscribeInfo: { width: 320, height: 180, controlFlags: 0, version: 1 } }; },
        async unsubscribeFromCameraAsync() { return {}; }
    };
    const feed = new CameraFeed(rp);
    const pending = feed.snapshot('CAM01', { background: true, picture: false });
    while (!feed.active || feed.listeners.size === 0) await new Promise(r => setImmediate(r));
    for (const f of frames) feed.onRays(f);
    const shot = await pending;
    assert.strictEqual(shot.png, null);
    const png = await shot.render();
    assert.ok(Buffer.isBuffer(png) && png.length > 100);
    assert.strictEqual(png.subarray(1, 4).toString(), 'PNG');
    await feed.close(false);
});

test('frames after an unsubscribe are counted and the camera is asked again to stop', async () => {
    let unsubscribes = 0;
    const rp = {
        isOperational: true,
        async subscribeToCameraAsync() { return { cameraSubscribeInfo: { width: 320, height: 180, controlFlags: 0, version: 1 } }; },
        async unsubscribeFromCameraAsync() { unsubscribes += 1; return {}; }
    };
    const feed = new CameraFeed(rp);
    feed.onRays({ entities: [] });
    feed.onRays({ entities: [] });
    assert.strictEqual(feed.strayFrames, 2);
    assert.strictEqual(unsubscribes, 1, 'at most one extra unsubscribe per 30 s');
    assert.strictEqual(feed.framesIn, 2);
});
