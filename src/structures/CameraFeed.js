/*
    One live Rust+ camera per server connection: the server streams one camera subscription per
    connection, so the WebUI live view and Discord snapshots share it.

    - start(cameraId, listener) subscribes (view version 1, rays), renews the subscription every
      10 s like the Rust+ app, and passes every frame to the listeners. Another camera can only be
      opened while nobody watches the current one, unless force is set.
    - stop(listener) drops a listener; the last one out unsubscribes.
    - input(buttons, dx, dy) steers PTZ cameras, turrets and drones.
    - snapshot(cameraId) collects one full sampling cycle and renders it to an HD PNG.
    - With options.premium the subscription asks for view version 2: when the paired Steam account
      has Rust+ Premium the server also streams the entities in view (AppCameraView), folded into
      a scene (public/js/camera/camera-view.js) and passed on as 'view' events. Without Premium
      the server quietly grants version 1 and only rays arrive.

    Frames are decoded and drawn by public/js/camera/camera-rays.js and camera-render.js, shared
    with the WebUI. The camera protocol is the one of Rust build 27096015 (December 2026).
*/

const Path = require('path');
const { pathToFileURL } = require('url');

const RESUBSCRIBE_MS = 10000;
const SNAPSHOT_TIMEOUT_MS = 20000;
const MAX_TREE_CELLS = 4096;
/* Views arrive with every render (about 20 a second); listeners get the scene at most this often. */
const VIEW_EVENT_MS = 200;

const CONTROL_FLAGS = {
    NONE: 0,
    MOVEMENT: 1,
    MOUSE: 2,
    SPRINT_AND_DUCK: 4,
    FIRE: 8,
    RELOAD: 16,
    CROSSHAIR: 32
};

const BUTTONS = {
    NONE: 0,
    FORWARD: 2,
    BACKWARD: 4,
    LEFT: 8,
    RIGHT: 16,
    JUMP: 32,
    DUCK: 64,
    SPRINT: 128,
    USE: 256,
    FIRE_PRIMARY: 1024,
    FIRE_SECONDARY: 2048,
    RELOAD: 8192
};
const ALL_BUTTONS = Object.values(BUTTONS).reduce((a, b) => a | b, 0);

let modules = null;
const STRAY_UNSUBSCRIBE_MS = 30 * 1000;

function loadModules() {
    const dir = Path.join(__dirname, '..', '..', 'public', 'js', 'camera');
    modules ??= Promise.all([
        import(pathToFileURL(Path.join(dir, 'camera-rays.js')).href),
        import(pathToFileURL(Path.join(dir, 'camera-render.js')).href),
        import(pathToFileURL(Path.join(dir, 'camera-view.js')).href)
    ]).then(([rays, render, view]) => ({ ...rays, ...render, ...view }));
    return modules;
}

/* Camera ids are typed in game: letters, digits, and a few symbols, at most 32 characters. */
function cleanCameraId(cameraId) {
    if (typeof cameraId !== 'string') return null;
    const id = cameraId.trim();
    if (id.length === 0 || id.length > 32 || !/^[\w\-.#]+$/.test(id)) return null;
    if (id === '__proto__' || id === 'constructor' || id === 'prototype') return null;
    return id;
}

/* What kind of device a camera is, from the control flags of its subscribe reply. */
function deviceKind(controlFlags) {
    const f = controlFlags | 0;
    if (f & CONTROL_FLAGS.MOVEMENT) return 'drone';
    if (f & CONTROL_FLAGS.CROSSHAIR) return 'turret';
    if (f & CONTROL_FLAGS.MOUSE) return 'ptz';
    return 'static';
}

function errorText(response) {
    if (!response) return 'no response';
    if (response instanceof Error) return response.message;
    if (typeof response.error === 'string') return response.error;
    if (response.error && typeof response.error.error === 'string') return response.error.error;
    return 'unknown error';
}

/* A friendlier message for the error codes the server sends back. */
function explain(code) {
    switch (code) {
        case 'not_found': return 'No camera with that ID on this server (IDs are case-sensitive).';
        case 'player_online': return 'The camera is unavailable while you are online in game.';
        case 'no_player': return 'The camera cannot be viewed right now.';
        case 'update_app': return 'The server needs a newer camera protocol.';
        default: return code;
    }
}

class CameraFeed {
    constructor(rustplus) {
        this.rustplus = rustplus;
        this.cameraId = null;
        this.info = null;
        this.listeners = new Set();
        /* Listeners of background snapshots (camera alerts): they give way to anyone who opens a camera. */
        this.background = new WeakSet();
        this.timer = null;
        this.knownTreeCells = new Map();
        this.lastFrameAt = 0;
        this.starting = null;
        this.premium = false;
        this.scene = null;
        this.lastViewEventAt = 0;
    }

    get active() {
        return this.cameraId !== null && this.info !== null;
    }

    describe() {
        if (!this.active) return null;
        return {
            cameraId: this.cameraId,
            width: this.info.width,
            height: this.info.height,
            controlFlags: this.info.controlFlags | 0,
            farPlane: Number(this.info.farPlane) || 0,
            kind: deviceKind(this.info.controlFlags),
            version: this.info.version || 1,
            premium: { requested: this.premium, granted: (this.info.version || 1) >= 2 },
            viewers: this.viewerCount()
        };
    }

    viewerCount() {
        let n = 0;
        for (const listener of this.listeners) if (!this.background.has(listener)) n++;
        return n;
    }

    /* Ends background snapshots so a viewer can take the camera. */
    dropBackground() {
        for (const listener of [...this.listeners]) {
            if (!this.background.has(listener)) continue;
            this.listeners.delete(listener);
            try {
                listener({ type: 'closed', message: 'Camera taken over by a viewer.' });
            }
            catch (e) { }
        }
    }

    knownCells() {
        const cells = [];
        for (const [index, version] of this.knownTreeCells) {
            if (index < 2 ** 20) cells.push(index * 2 ** 32 + version);
        }
        return cells;
    }

    async subscribe(cameraId) {
        const response = await this.rustplus.subscribeToCameraAsync(cameraId, 10000, {
            version: this.premium ? 2 : 1,
            knownTreeCells: this.knownCells()
        });
        if (!response || response.error || response instanceof Error || !response.cameraSubscribeInfo) {
            throw new Error(explain(errorText(response)));
        }
        return response.cameraSubscribeInfo;
    }

    /* Returns describe() of the running camera. Throws with a readable message. */
    async start(cameraId, listener, options = {}) {
        const id = cleanCameraId(cameraId);
        if (!id) throw new Error('Enter a camera ID (letters and digits, as set in game).');
        if (!this.rustplus || !this.rustplus.isOperational) throw new Error('Not connected to the Rust server.');

        while (this.starting) await this.starting.catch(() => { });

        const premium = Boolean(options.premium);
        if (this.active && this.cameraId === id && (premium === this.premium || this.listeners.size > 0)) {
            if (listener) this.listeners.add(listener);
            return this.describe();
        }
        if (this.active && this.viewerCount() > 0 && !options.force) {
            throw new Error(`Camera ${this.cameraId} is being watched. Close it first.`);
        }

        this.starting = (async () => {
            this.dropBackground();
            await this.close(true);
            this.premium = premium;
            const info = await this.subscribe(id);
            if ((info.version || 1) >= 2) {
                const M = await loadModules();
                this.scene = new M.CameraScene();
            }
            this.cameraId = id;
            this.info = info;
            this.lastFrameAt = Date.now();
            this.timer = setInterval(() => this.renew(), RESUBSCRIBE_MS);
        })();
        try {
            await this.starting;
        }
        finally {
            this.starting = null;
        }
        if (listener) this.listeners.add(listener);
        this.emit({ type: 'info', info: this.describe() });
        return this.describe();
    }

    async renew() {
        if (!this.active) return;
        try {
            const info = await this.subscribe(this.cameraId);
            if (this.active) this.info = info;
        }
        catch (e) {
            this.emit({ type: 'error', message: e.message });
            await this.close(false);
        }
    }

    stop(listener) {
        this.listeners.delete(listener);
        if (this.listeners.size === 0) this.close(false);
    }

    /* Ends the subscription. With keepListeners false the listeners are told and dropped. */
    async close(keepListeners) {
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
        const wasActive = this.active;
        this.cameraId = null;
        this.info = null;
        this.scene = null;
        if (!keepListeners) {
            if (wasActive) this.emit({ type: 'closed' });
            this.listeners.clear();
        }
        if (wasActive && this.rustplus && this.rustplus.isOperational) {
            try {
                await this.rustplus.unsubscribeFromCameraAsync();
            }
            catch (e) { }
        }
    }

    /* The connection dropped: nothing to unsubscribe from. */
    reset() {
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
        if (this.active) this.emit({ type: 'closed', message: 'Disconnected from the Rust server.' });
        this.cameraId = null;
        this.info = null;
        this.scene = null;
        this.listeners.clear();
        this.knownTreeCells.clear();
    }

    emit(event) {
        for (const listener of [...this.listeners]) {
            try {
                listener(event);
            }
            catch (e) { }
        }
    }

    onRays(rays) {
        if (!rays) return;
        this.framesIn = (this.framesIn || 0) + 1;
        if (!this.active) {
            /* Frames after an unsubscribe: the server is still streaming a camera nobody uses.
               Count them (memory log) and ask it again to stop, at most every 30 seconds. */
            this.strayFrames = (this.strayFrames || 0) + 1;
            const now = Date.now();
            if (!this.starting && this.rustplus && this.rustplus.isOperational &&
                typeof this.rustplus.unsubscribeFromCameraAsync === 'function' &&
                now - (this.lastStrayUnsubscribeAt || 0) > STRAY_UNSUBSCRIBE_MS) {
                this.lastStrayUnsubscribeAt = now;
                this.strayUnsubscribes = (this.strayUnsubscribes || 0) + 1;
                Promise.resolve(this.rustplus.unsubscribeFromCameraAsync()).catch(() => { });
            }
            return;
        }
        this.lastFrameAt = Date.now();
        /* Once per camera: where the server says it is, to line the 3D world up with it. */
        if (this.posedCamera !== this.cameraId && rays.cameraPosition && this.rustplus && this.rustplus.log) {
            this.posedCamera = this.cameraId;
            const v = (p) => p ? `(${[p.x, p.y, p.z].map(n => Number(n || 0).toFixed(1)).join(', ')})` : 'none';
            this.rustplus.log('CAMERA', `Camera ${this.cameraId} pose: position ${v(rays.cameraPosition)}, ` +
                `rotation ${v(rays.cameraRotation)}, fov ${Number(rays.verticalFov || 0).toFixed(1)}.`);
        }
        this.emit({ type: 'frame', frame: rays });
    }

    /* Premium entity view: fold it into the scene, pass the scene on a few times a second. */
    onView(view) {
        if (!this.active || !view) return;
        if (!this.scene) return;
        this.scene.apply(view);
        const now = Date.now();
        if (now - this.lastViewEventAt < VIEW_EVENT_MS && !view.allEntities) return;
        this.lastViewEventAt = now;
        this.emit({ type: 'view', view: { pose: this.scene.latest, entities: this.scene.list() } });
    }

    onTrees(trees) {
        if (!trees || !Array.isArray(trees.cells)) return;
        for (const cell of trees.cells) {
            if (this.knownTreeCells.size >= MAX_TREE_CELLS) break;
            if (typeof cell.index === 'number') this.knownTreeCells.set(cell.index, cell.version | 0);
        }
    }

    async input(buttons, dx, dy) {
        if (!this.active) return false;
        const b = (buttons | 0) & ALL_BUTTONS;
        const clamp = (v) => Math.max(-100, Math.min(100, Number.isFinite(v) ? v : 0));
        const response = await this.rustplus.sendCameraInputAsync(b, clamp(dx), clamp(dy));
        return !(response && (response.error || response instanceof Error));
    }

    /*
        Subscribes (or reuses the running camera), waits for one full sampling cycle and renders
        it. Returns { png, info, players } where players are the names in view.
    */
    async snapshot(cameraId, options = {}) {
        const M = await loadModules();
        let image = null;
        let last = null;
        const players = new Map();
        /* Every player entity of the cycle (named or not), by Steam ID: camera alerts use it. */
        const seen = new Map();
        let resolveDone;
        const done = new Promise((resolve) => { resolveDone = resolve; });
        const listener = (event) => {
            if (event.type === 'closed' || event.type === 'error') resolveDone(event.message || 'Camera closed.');
            if (event.type !== 'frame' || !image) return;
            image.addFrame(event.frame);
            last = event.frame;
            for (const e of event.frame.entities || []) {
                if (e.name && e.position) players.set(e.name, e.position);
                if (e.type === 2 || e.type === 'Player') {
                    /* entityId is not always a Steam ID: util/cameraAlerts.js decides. */
                    const entityId = e.entityId !== undefined && e.entityId !== null ? `${e.entityId}` : '';
                    const key = entityId && entityId !== '0' ? entityId : `name:${e.name || ''}`;
                    if (!seen.has(key) || (e.name && !seen.get(key).name)) {
                        seen.set(key, { entityId: entityId && entityId !== '0' ? entityId : null, name: e.name || '' });
                    }
                }
            }
            if (image.complete) resolveDone(null);
        };

        const info = await this.start(cameraId, null, { force: false, premium: options.premium });
        image = new M.CameraImage(info.width, info.height);
        if (options.background) this.background.add(listener);
        this.listeners.add(listener);
        const timer = setTimeout(() => resolveDone(image.frames ? null : 'The camera sent no picture.'), SNAPSHOT_TIMEOUT_MS);
        let failure;
        try {
            failure = await done;
        }
        finally {
            clearTimeout(timer);
            this.stop(listener);
        }
        if (failure) throw new Error(failure);

        /* Rendering the HD picture and encoding the PNG is the costly part (a few hundred ms on a
           Raspberry Pi). options.picture false skips it: render() makes the PNG later, if needed. */
        const render = async () => {
            const out = M.renderHd(image, {
                scale: options.scale || 4,
                timeOfDay: last && last.timeOfDay,
                verticalFov: last && last.verticalFov
            });
            const { Jimp } = require('jimp');
            const picture = new Jimp({ width: out.width, height: out.height });
            picture.bitmap.data = Buffer.from(out.data.buffer, out.data.byteOffset, out.data.byteLength);
            return picture.getBuffer('image/png');
        };
        const png = options.picture === false ? null : await render();

        const labels = [];
        for (const [name, position] of players) {
            const p = M.projectEntity(position, last && last.verticalFov, info.width, info.height);
            if (p && p.x >= 0 && p.x < info.width && p.y >= 0 && p.y < info.height) labels.push(name);
        }
        return {
            png, render, info, players: labels, seen: [...seen.values()], timeOfDay: last ? last.timeOfDay : null,
            cameraPosition: last && last.cameraPosition ? last.cameraPosition : null
        };
    }
}

CameraFeed.BUTTONS = BUTTONS;
CameraFeed.CONTROL_FLAGS = CONTROL_FLAGS;
CameraFeed.cleanCameraId = cleanCameraId;
CameraFeed.deviceKind = deviceKind;
CameraFeed.loadModules = loadModules;

module.exports = CameraFeed;
