/*
    Cameras: live view of a Rust+ CCTV camera, PTZ camera, auto turret or drone.

    Frames arrive over the websocket (cameraStart / cameraFrame / cameraInput / cameraStop, see
    src/webserver/WebServer.js setupCameraSocket) as the raw compressed ray data. They are decoded
    here (js/camera/camera-rays.js) and drawn by the HD renderer (js/camera/camera-render.js),
    or flat like the Rust+ app with "Classic".

    Controls follow RustPlusDesktop's camera window: drag on the picture to look (PTZ, turret,
    drone), held buttons and keys repeat every 100 ms, zoom for PTZ, fire and reload for turrets,
    WASD plus Space/Ctrl for drones. Built with textContent only.
*/

import { CameraImage } from './camera/camera-rays.js';
import { renderHd, projectEntity } from './camera/camera-render.js';
import { projectWorld, cameraToWorld, GRADES } from './camera/camera-view.js';
import { renderCameraAlerts } from './camera-alerts.js';

const BUTTONS = {
    NONE: 0, FORWARD: 2, BACKWARD: 4, LEFT: 8, RIGHT: 16, JUMP: 32, DUCK: 64, SPRINT: 128,
    FIRE_PRIMARY: 1024, RELOAD: 8192
};

const KIND_LABEL = { static: 'CCTV', ptz: 'PTZ camera', turret: 'Auto turret', drone: 'Drone' };
const LOOK_SPEED = 0.5;       /* mouse drag, as RustPlusDesktop */
const KEY_LOOK = 6;           /* arrow keys, per 100 ms tick */
const TICK_MS = 100;

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
}

function base() {
    return window.RPP_BASE || '';
}

export class CameraModalManager {
    constructor(app) {
        this.app = app;
        this.modal = document.getElementById('cameraModal');
        if (!this.modal) return;
        this.button = document.getElementById('camerasNavBtn');
        this.list = document.getElementById('camera-list');
        this.monuments = document.getElementById('camera-monuments');
        this.alertsBox = document.getElementById('camera-alerts');
        this.form = document.getElementById('camera-add-form');
        this.idInput = document.getElementById('camera-add-id');
        this.nameInput = document.getElementById('camera-add-name');
        this.canvas = document.getElementById('camera-canvas');
        this.ctx = this.canvas.getContext('2d');
        this.labels = document.getElementById('camera-labels');
        this.stage = document.getElementById('camera-stage');
        this.empty = document.getElementById('camera-empty');
        this.title = document.getElementById('camera-title');
        this.badge = document.getElementById('camera-kind');
        this.status = document.getElementById('camera-status');
        this.progress = document.getElementById('camera-progress');
        this.crosshair = document.getElementById('camera-crosshair');
        this.controls = document.getElementById('camera-controls');
        this.modeBtn = document.getElementById('camera-mode-btn');
        this.fpsSelect = document.getElementById('camera-fps');
        this.premiumBtn = document.getElementById('camera-premium-btn');
        this.world3dBtn = document.getElementById('camera-3d-btn');
        this.mode3d = localStorage.getItem('rpp_camera_3d') === '1';
        this.world = null;             /* World3D, loaded on first use */
        this.worldLoading = null;
        this.areaLoading = false;
        this.lastDepthAt = 0;
        this.premium = false;
        this.view = null;              /* Rust+ Premium entity view: { pose, entities } */

        this.image = null;
        this.info = null;
        this.lastFrame = null;
        this.entities = [];
        this.dirty = false;
        this.lastRender = 0;
        this.renderTimes = [];
        this.held = new Map();         /* source -> { buttons, dx, dy } */
        this.tickTimer = null;
        this.classic = localStorage.getItem('rpp_camera_classic') === '1';
        this.fps = parseInt(localStorage.getItem('rpp_camera_fps'), 10) || 8;
        if (this.fpsSelect) this.fpsSelect.value = String(this.fps);
        this.updateModeButton();

        this.button?.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.open();
        });
        this.modal.querySelector('.close-modal')?.addEventListener('click', () => this.close());
        this.modal.addEventListener('click', (e) => {
            if (e.target === this.modal) this.close();
        });
        this.form?.addEventListener('submit', (e) => {
            e.preventDefault();
            this.addCamera();
        });
        this.modeBtn?.addEventListener('click', () => {
            this.classic = !this.classic;
            localStorage.setItem('rpp_camera_classic', this.classic ? '1' : '0');
            this.updateModeButton();
            this.dirty = true;
        });
        this.fpsSelect?.addEventListener('change', () => {
            this.fps = parseInt(this.fpsSelect.value, 10) || 8;
            localStorage.setItem('rpp_camera_fps', String(this.fps));
        });
        this.premiumBtn?.addEventListener('click', () => this.togglePremium());
        this.world3dBtn?.addEventListener('click', () => this.set3d(!this.mode3d));
        this.world3dBtn?.classList.toggle('is-on', this.mode3d);
        document.getElementById('camera-save-btn')?.addEventListener('click', () => this.savePicture());
        document.getElementById('camera-full-btn')?.addEventListener('click', () => {
            if (document.fullscreenElement) document.exitFullscreen();
            else this.stage.requestFullscreen?.();
        });
        document.getElementById('camera-stop-btn')?.addEventListener('click', () => this.stopCamera());

        this.setupPointer();
        this.onKeyDown = (e) => this.handleKey(e, true);
        this.onKeyUp = (e) => this.handleKey(e, false);

        this.socketBound = false;
        this.loop = this.loop.bind(this);
    }

    get socket() {
        return this.app.socket;
    }

    bindSocket() {
        if (this.socketBound || !this.socket) return;
        this.socketBound = true;
        this.socket.on('cameraFrame', (frame) => this.onFrame(frame));
        this.socket.on('cameraInfo', (info) => this.setInfo(info));
        this.socket.on('cameraView', (view) => {
            this.view = view;
            this.dirty = true;
        });
        this.socket.on('cameraClosed', (data) => {
            this.setStatus(data && data.message ? data.message : 'The camera closed.', 'error');
            this.endSession();
        });
        this.socket.on('disconnect', () => {
            if (this.info) this.setStatus('Connection to the add-on lost.', 'error');
            this.endSession();
        });
    }

    open() {
        if (!this.app.currentGuildId) {
            this.app.notificationManager?.show?.('Select a server first.');
        }
        this.bindSocket();
        this.modal.classList.add('open');
        window.addEventListener('keydown', this.onKeyDown);
        window.addEventListener('keyup', this.onKeyUp);
        this.loadList();
        requestAnimationFrame(this.loop);
    }

    close() {
        this.stopCamera();
        this.modal.classList.remove('open');
        window.removeEventListener('keydown', this.onKeyDown);
        window.removeEventListener('keyup', this.onKeyUp);
    }

    get isOpen() {
        return this.modal.classList.contains('open');
    }

    setStatus(text, kind = '') {
        this.status.textContent = text || '';
        this.status.className = `camera-status${kind ? ` is-${kind}` : ''}`;
    }

    updateModeButton() {
        if (!this.modeBtn) return;
        this.modeBtn.textContent = this.classic ? 'Classic' : 'HD';
        this.modeBtn.title = this.classic ?
            'Flat colours like the Rust+ app. Click for the HD render.' :
            'HD render: lighting from depth, haze and smooth upscaling. Click for the classic Rust+ look.';
        this.modeBtn.classList.toggle('is-on', !this.classic);
    }

    /* ----- camera list ----- */

    async loadList() {
        const guildId = this.app.currentGuildId;
        this.list.replaceChildren();
        if (!guildId) {
            this.list.appendChild(el('div', 'camera-list-empty', 'Select a server first.'));
            return;
        }
        try {
            const response = await fetch(`${base()}/api/cameras/${encodeURIComponent(guildId)}`);
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || response.statusText);
            this.renderList(data);
            if (this.alertsBox) renderCameraAlerts(this.alertsBox, guildId, data, () => this.loadList());
            this.premium = Boolean(data.premium);
            this.updatePremiumButton();
            if (!data.connected) this.setStatus('The bot is not connected to the Rust server.', 'error');
        } catch (e) {
            this.list.appendChild(el('div', 'camera-list-empty', `Could not load cameras: ${e.message}`));
        }
    }

    renderList(data) {
        this.list.replaceChildren();
        if (data.cameras.length === 0) {
            this.list.appendChild(el('div', 'camera-list-empty',
                'No cameras yet. Add the ID you gave a CCTV camera, PTZ camera, auto turret or drone in game.'));
        }
        for (const cam of data.cameras) {
            const row = el('div', 'camera-row');
            if (this.info && this.info.cameraId === cam.id) row.classList.add('is-active');
            const open = el('button', 'camera-row-open');
            open.type = 'button';
            open.appendChild(el('span', 'camera-row-name', cam.name || cam.id));
            open.appendChild(el('span', 'camera-row-meta',
                [cam.name ? cam.id : null, cam.kind ? KIND_LABEL[cam.kind] : null].filter(Boolean).join(' · ') || 'Not opened yet'));
            open.addEventListener('click', () => this.startCamera(cam.id));
            const del = el('button', 'camera-row-delete', '×');
            del.type = 'button';
            del.title = 'Remove from the list';
            del.addEventListener('click', () => this.removeCamera(cam.id));
            row.append(open, del);
            this.list.appendChild(row);
        }

        this.monuments.replaceChildren();
        for (const m of data.monuments) {
            const group = el('div', 'camera-monument');
            group.appendChild(el('span', 'camera-monument-name', m.monument));
            for (const code of m.codes) {
                const chip = el('button', 'camera-chip', code);
                chip.type = 'button';
                chip.addEventListener('click', () => this.startCamera(code));
                group.appendChild(chip);
            }
            this.monuments.appendChild(group);
        }
    }

    async addCamera() {
        const guildId = this.app.currentGuildId;
        const cameraId = this.idInput.value.trim();
        if (!guildId || !cameraId) return;
        try {
            const response = await fetch(`${base()}/api/cameras/${encodeURIComponent(guildId)}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ cameraId: cameraId, name: this.nameInput.value })
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.error || response.statusText);
            this.idInput.value = '';
            this.nameInput.value = '';
            await this.loadList();
            this.startCamera(cameraId);
        } catch (e) {
            this.setStatus(e.message, 'error');
        }
    }

    updatePremiumButton() {
        if (!this.premiumBtn) return;
        this.premiumBtn.classList.toggle('is-on', this.premium);
        this.premiumBtn.title = this.premium
            ? 'Asking for the Rust+ Premium view: objects and players in view (needs Premium on the paired account)'
            : 'Off: rays only. Turn on if the paired Steam account has Rust+ Premium';
    }

    async togglePremium() {
        const guildId = this.app.currentGuildId;
        if (!guildId) return;
        try {
            const response = await fetch(`${base()}/api/cameras/${encodeURIComponent(guildId)}/premium`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ enabled: !this.premium })
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.error || response.statusText);
            this.premium = Boolean(data.premium);
            this.updatePremiumButton();
            /* Resubscribe so the server sees the new view version. */
            if (this.info) this.startCamera(this.info.cameraId, true);
        } catch (e) {
            this.setStatus(e.message, 'error');
        }
    }

    /* ----- 3D view ----- */

    async set3d(on) {
        this.mode3d = on;
        localStorage.setItem('rpp_camera_3d', on ? '1' : '0');
        this.world3dBtn?.classList.toggle('is-on', on);
        if (on && !this.world) {
            this.worldLoading ??= import('./camera/world3d.js').then(({ World3D }) => {
                this.world = new World3D(this.stage);
                return this.world;
            }).catch((e) => {
                this.setStatus(`3D view could not start: ${e.message}`, 'error');
                this.mode3d = false;
                this.world3dBtn?.classList.remove('is-on');
            });
            await this.worldLoading;
        }
        if (this.world) this.world.canvas.hidden = !this.mode3d;
        this.canvas.hidden = this.mode3d || !this.info;
        this.dirty = true;
    }

    /* The camera pose of the newest frame (Rust world space), or null before the server sends one. */
    pose() {
        const f = this.lastFrame;
        if (!f || !f.cameraPosition) return null;
        return {
            cameraPosition: f.cameraPosition,
            cameraRotation: f.cameraRotation || { x: 0, y: 0, z: 0 },
            verticalFov: f.verticalFov
        };
    }

    async loadArea(position) {
        const guildId = this.app.currentGuildId;
        if (!guildId || this.areaLoading) return;
        this.areaLoading = true;
        try {
            const q = `x=${position.x.toFixed(1)}&z=${position.z.toFixed(1)}`;
            const root = `${base()}/api/world3d/${encodeURIComponent(guildId)}`;
            const [terrain, objects] = await Promise.all([
                fetch(`${root}/terrain?${q}&r=260&step=2`).then(r => r.json().then(d => (r.ok ? d : Promise.reject(new Error(d.error || r.statusText))))),
                fetch(`${root}/objects?${q}&r=260`).then(r => r.json().then(d => (r.ok ? d : Promise.reject(new Error(d.error || r.statusText)))))
            ]);
            this.world.setArea(position, terrain, objects);
            this.dirty = true;
        } catch (e) {
            this.setStatus(`3D map: ${e.message}`, 'error');
            /* Do not ask again for every frame. */
            this.world.area = { x: position.x, z: position.z };
        } finally {
            this.areaLoading = false;
        }
    }

    render3d(frame) {
        const world = this.world;
        const pose = this.pose();
        const box = this.stage.getBoundingClientRect();
        const width = Math.floor(box.width), height = Math.floor(Math.min(box.height, box.width * 9 / 16));
        if (world.canvas.width !== Math.floor(width * world.renderer.getPixelRatio())) world.resize(width, height);
        this.labels.replaceChildren();
        if (!pose) {
            this.setStatus('Waiting for the camera position…');
            return;
        }
        if (world.needsArea(pose.cameraPosition)) this.loadArea(pose.cameraPosition);
        world.setTime(frame.timeOfDay);
        world.setPose(pose);
        const now = performance.now();
        if (now - this.lastDepthAt > 1000) {
            this.lastDepthAt = now;
            world.setRays(this.image, pose, this.info && this.info.farPlane);
        }
        /* Players: the Premium view has world positions; the camera frame has camera-relative ones. */
        const players = [];
        if (this.view && Array.isArray(this.view.entities)) {
            for (const e of this.view.entities) {
                if (e.player && e.position) players.push({ name: e.name, position: e.position, heading: e.rotation && e.rotation.y });
            }
        }
        else {
            for (const e of this.entities) {
                if (!e.position || !e.name) continue;
                players.push({ name: e.name, position: cameraToWorld(e.position, pose.cameraPosition, pose.cameraRotation) });
            }
        }
        world.setPlayers(players);
        world.render();
    }

    async removeCamera(cameraId) {
        const guildId = this.app.currentGuildId;
        await fetch(`${base()}/api/cameras/${encodeURIComponent(guildId)}/${encodeURIComponent(cameraId)}/delete`, { method: 'POST' });
        this.loadList();
    }

    /* ----- session ----- */

    startCamera(cameraId, force = false) {
        const guildId = this.app.currentGuildId;
        if (!guildId || !this.socket) return;
        this.releaseAll();
        this.endSession();
        this.setStatus(`Opening ${cameraId}…`);
        this.title.textContent = cameraId;
        this.socket.emit('cameraStart', { guildId: guildId, cameraId: cameraId, force: force }, (reply) => {
            if (!reply || reply.error) {
                const message = reply ? reply.error : 'No answer from the add-on.';
                if (reply && reply.busy && window.confirm(`${message}\n\nSwitch everyone to ${cameraId}?`)) {
                    this.startCamera(cameraId, true);
                    return;
                }
                this.setStatus(message, 'error');
                return;
            }
            this.setInfo(reply.info);
            this.setStatus('Waiting for the picture…');
            this.loadList();
        });
    }

    setInfo(info) {
        if (!info) return;
        const fresh = !this.info || this.info.cameraId !== info.cameraId ||
            !this.image || this.image.width !== info.width || this.image.height !== info.height;
        this.info = info;
        if (fresh) {
            this.image = new CameraImage(info.width, info.height);
            this.lastFrame = null;
            this.entities = [];
        }
        this.title.textContent = info.cameraId;
        this.badge.textContent = KIND_LABEL[info.kind] || 'Camera';
        if (info.premium && info.premium.granted) this.badge.textContent += ' · Premium';
        this.badge.hidden = false;
        if (info.premium && info.premium.requested && !info.premium.granted) {
            this.setStatus('Premium view not granted: the paired Steam account has no Rust+ Premium. Showing rays only.');
        }
        this.empty.hidden = true;
        this.canvas.hidden = false;
        this.configureControls(info);
        if (this.mode3d) this.set3d(true);
    }

    stopCamera() {
        if (this.info && this.socket) this.socket.emit('cameraStop');
        this.releaseAll();
        this.endSession();
        this.setStatus('');
    }

    endSession() {
        this.info = null;
        this.badge.hidden = true;
        this.controls.replaceChildren();
        this.crosshair.hidden = true;
        this.progress.style.width = '0';
        this.stopTicking();
        this.held.clear();
        this.view = null;
    }

    onFrame(frame) {
        if (!this.image || !this.info) return;
        if (!this.image.addFrame(frame)) return;
        this.lastFrame = frame;
        this.entities = Array.isArray(frame.entities) ? frame.entities : [];
        this.dirty = true;
        const coverage = this.image.coverage;
        this.progress.style.width = coverage >= 1 ? '0' : `${Math.round(coverage * 100)}%`;
        if (this.status.textContent.startsWith('Waiting')) this.setStatus('');
    }

    loop(now) {
        if (!this.isOpen) return;
        requestAnimationFrame(this.loop);
        if (!this.dirty || !this.image || now - this.lastRender < 1000 / this.fps) return;
        this.dirty = false;
        this.lastRender = now;
        const frame = this.lastFrame || {};
        if (this.mode3d && this.world) {
            this.render3d(frame);
            return;
        }
        const out = renderHd(this.image, {
            scale: 3,
            classic: this.classic,
            timeOfDay: frame.timeOfDay,
            verticalFov: frame.verticalFov
        });
        if (this.canvas.width !== out.width || this.canvas.height !== out.height) {
            this.canvas.width = out.width;
            this.canvas.height = out.height;
        }
        this.ctx.putImageData(new ImageData(out.data, out.width, out.height), 0, 0);
        this.drawLabels(frame);
    }

    drawLabels(frame) {
        this.labels.replaceChildren();
        if (!this.image) return;
        /* Place the label layer exactly over the picture (the canvas is letterboxed in the stage). */
        const stageBox = this.stage.getBoundingClientRect();
        const box = this.canvas.getBoundingClientRect();
        Object.assign(this.labels.style, {
            left: `${box.left - stageBox.left}px`,
            top: `${box.top - stageBox.top}px`,
            width: `${box.width}px`,
            height: `${box.height}px`
        });
        if (this.view && this.view.pose) {
            this.drawViewEntities();
            return;
        }
        for (const e of this.entities) {
            if (!e.name || !e.position) continue;
            const p = projectEntity(e.position, frame.verticalFov, this.image.width, this.image.height);
            if (!p || p.x < 0 || p.x >= this.image.width || p.y < 0 || p.y >= this.image.height) continue;
            const label = el('span', 'camera-label', e.name);
            label.style.left = `${(p.x / this.image.width) * 100}%`;
            label.style.top = `${(p.y / this.image.height) * 100}%`;
            this.labels.appendChild(label);
        }
    }

    /* Premium view: a name tag on each player, a small marker on everything else in view. */
    drawViewEntities() {
        const { width, height } = this.image;
        let markers = 0;
        for (const e of this.view.entities) {
            if (!e.position) continue;
            const isPlayer = Boolean(e.player);
            const anchor = isPlayer ? { x: e.position.x, y: e.position.y + 1.9, z: e.position.z } : e.position;
            const p = projectWorld(anchor, this.view.pose, width, height);
            if (!p || p.x < 0 || p.x >= width || p.y < 0 || p.y >= height) continue;
            if (!isPlayer && ++markers > 300) continue;
            const node = isPlayer
                ? el('span', 'camera-label is-player',
                    [e.name || 'Player', e.player.pose !== 'standing' ? e.player.pose : null].filter(Boolean).join(' · '))
                : el('span', `camera-marker${e.grade !== undefined && e.grade !== null ? ` grade-${GRADES[e.grade] || 'x'}` : ''}`);
            if (!isPlayer) node.title = `Prefab ${e.prefabId}${e.grade !== undefined && e.grade !== null ? `, ${GRADES[e.grade]}` : ''}`;
            node.style.left = `${(p.x / width) * 100}%`;
            node.style.top = `${(p.y / height) * 100}%`;
            this.labels.appendChild(node);
        }
    }

    savePicture() {
        if (!this.info) return;
        const source = this.mode3d && this.world ? this.world.canvas : this.canvas;
        source.toBlob((blob) => {
            if (!blob) return;
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = `${this.info.cameraId}-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        }, 'image/png');
    }

    /* ----- controls ----- */

    flags() {
        const f = this.info ? this.info.controlFlags : 0;
        return {
            movement: Boolean(f & 1),
            look: Boolean(f & 2),
            vertical: Boolean(f & 4),
            fire: Boolean(f & 8),
            reload: Boolean(f & 16),
            crosshair: Boolean(f & 32)
        };
    }

    configureControls(info) {
        const f = this.flags();
        this.controls.replaceChildren();
        this.crosshair.hidden = !f.crosshair;
        this.stage.classList.toggle('can-look', f.look);

        const hold = (label, buttons, title) => {
            const b = el('button', 'camera-ctl', label);
            b.type = 'button';
            if (title) b.title = title;
            const down = (e) => {
                e.preventDefault();
                b.setPointerCapture?.(e.pointerId);
                this.hold(`btn-${label}`, { buttons: buttons });
            };
            const up = () => this.release(`btn-${label}`);
            b.addEventListener('pointerdown', down);
            b.addEventListener('pointerup', up);
            b.addEventListener('pointercancel', up);
            b.addEventListener('lostpointercapture', up);
            this.controls.appendChild(b);
        };
        const press = (label, buttons, title) => {
            const b = el('button', 'camera-ctl', label);
            b.type = 'button';
            if (title) b.title = title;
            b.addEventListener('click', () => this.pressOnce(buttons));
            this.controls.appendChild(b);
        };

        if (info.kind === 'ptz') press('Zoom', BUTTONS.FIRE_PRIMARY, 'Next zoom level (4 levels, then back out)');
        if (info.kind === 'turret') {
            hold('Fire', BUTTONS.FIRE_PRIMARY, 'Hold to fire');
            if (f.reload) press('Reload', BUTTONS.RELOAD, 'Reload (R)');
        }
        if (f.movement) {
            hold('◀', BUTTONS.LEFT, 'Left (A)');
            hold('▲', BUTTONS.FORWARD, 'Forward (W)');
            hold('▼', BUTTONS.BACKWARD, 'Back (S)');
            hold('▶', BUTTONS.RIGHT, 'Right (D)');
        }
        if (f.vertical) {
            hold('Up', BUTTONS.SPRINT, 'Climb (Space)');
            hold('Down', BUTTONS.DUCK, 'Descend (Ctrl)');
        }
        if (f.look || f.movement) {
            this.controls.appendChild(el('span', 'camera-ctl-hint',
                [f.look ? 'Drag the picture or use the arrow keys to look' : null,
                    f.movement ? 'WASD to fly' : null].filter(Boolean).join(' · ')));
        }
        if (!f.look && !f.movement && info.kind === 'static') {
            this.controls.appendChild(el('span', 'camera-ctl-hint', 'Fixed camera: no controls.'));
        }
    }

    send(buttons, dx, dy) {
        if (!this.info || !this.socket) return;
        this.socket.emit('cameraInput', { buttons: buttons, dx: dx, dy: dy });
    }

    pressOnce(buttons) {
        this.send(buttons, 0, 0);
        setTimeout(() => this.send(BUTTONS.NONE, 0, 0), 120);
    }

    hold(source, input) {
        this.held.set(source, input);
        this.tick();
        if (!this.tickTimer) this.tickTimer = setInterval(() => this.tick(), TICK_MS);
    }

    release(source) {
        if (!this.held.delete(source)) return;
        if (this.held.size === 0) {
            this.stopTicking();
            this.send(BUTTONS.NONE, 0, 0);
        }
    }

    releaseAll() {
        if (this.held.size > 0) this.send(BUTTONS.NONE, 0, 0);
        this.held.clear();
        this.stopTicking();
    }

    stopTicking() {
        if (this.tickTimer) clearInterval(this.tickTimer);
        this.tickTimer = null;
    }

    /* Held inputs repeat every 100 ms: the server only acts while a stream of inputs arrives. */
    tick() {
        let buttons = 0, dx = 0, dy = 0;
        for (const input of this.held.values()) {
            buttons |= input.buttons || 0;
            dx += input.dx || 0;
            dy += input.dy || 0;
        }
        this.send(buttons, dx, dy);
    }

    setupPointer() {
        let dragging = false;
        let lastX = 0, lastY = 0;
        let pendX = 0, pendY = 0;
        let flushTimer = null;
        const flush = () => {
            flushTimer = null;
            if (pendX === 0 && pendY === 0) return;
            let buttons = 0;
            for (const input of this.held.values()) buttons |= input.buttons || 0;
            this.send(buttons, pendX * LOOK_SPEED, -pendY * LOOK_SPEED);
            pendX = 0;
            pendY = 0;
        };
        this.stage.addEventListener('pointerdown', (e) => {
            if (!this.info || !this.flags().look || e.target.closest('button')) return;
            dragging = true;
            lastX = e.clientX;
            lastY = e.clientY;
            this.stage.setPointerCapture?.(e.pointerId);
        });
        this.stage.addEventListener('pointermove', (e) => {
            if (!dragging) return;
            pendX += e.clientX - lastX;
            pendY += e.clientY - lastY;
            lastX = e.clientX;
            lastY = e.clientY;
            /* At most one look input per 50 ms. */
            if (!flushTimer) flushTimer = setTimeout(flush, 50);
        });
        const end = () => {
            dragging = false;
        };
        this.stage.addEventListener('pointerup', end);
        this.stage.addEventListener('pointercancel', end);
    }

    handleKey(e, down) {
        if (!this.info || !this.isOpen) return;
        if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
        const f = this.flags();
        const map = {};
        if (f.movement) {
            map.KeyW = { buttons: BUTTONS.FORWARD };
            map.KeyS = { buttons: BUTTONS.BACKWARD };
            map.KeyA = { buttons: BUTTONS.LEFT };
            map.KeyD = { buttons: BUTTONS.RIGHT };
        }
        if (f.vertical) {
            map.Space = { buttons: BUTTONS.SPRINT };
            map.ControlLeft = { buttons: BUTTONS.DUCK };
        }
        if (f.look) {
            map.ArrowLeft = { dx: -KEY_LOOK };
            map.ArrowRight = { dx: KEY_LOOK };
            map.ArrowUp = { dy: KEY_LOOK };
            map.ArrowDown = { dy: -KEY_LOOK };
        }
        if (this.info.kind === 'turret') {
            map.KeyF = { buttons: BUTTONS.FIRE_PRIMARY };
            if (down && e.code === 'KeyR' && !e.repeat) {
                this.pressOnce(BUTTONS.RELOAD);
                e.preventDefault();
                return;
            }
        }
        if (this.info.kind === 'ptz' && down && e.code === 'KeyZ' && !e.repeat) {
            this.pressOnce(BUTTONS.FIRE_PRIMARY);
            e.preventDefault();
            return;
        }
        const input = map[e.code];
        if (!input) return;
        e.preventDefault();
        if (down) {
            if (!e.repeat) this.hold(`key-${e.code}`, input);
        }
        else {
            this.release(`key-${e.code}`);
        }
    }
}
