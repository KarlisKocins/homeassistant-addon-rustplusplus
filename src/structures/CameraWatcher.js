/*
    Copyright (C) 2026 rustplusplus contributors

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

    This program is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.

    You should have received a copy of the GNU General Public License
    along with this program.  If not, see <https://www.gnu.org/licenses/>.

    https://github.com/alexemanuelol/rustplusplus

*/

/*
    Camera player alerts: while camera alerts are on and the paired player is offline, takes a picture
    from each watched camera in turn (CameraFeed.snapshot, in the background) and calls onAlert when
    a camera sees players who are not in the team. Settings and the pure rules: util/cameraAlerts.js.

    Rust+ allows one camera per connection, so the cameras are looked at one after another. Anyone who
    opens a camera (WebUI, /camera) takes over at once; the watcher waits until the camera is free.
*/

const CameraAlerts = require('../util/cameraAlerts.js');
const CameraList = require('../util/cameraList.js');

const MS = {
    /* Between two camera checks. Each check streams the camera for a few seconds and decodes it;
       back to back (every 3 s, as in 3.23-3.24.1) that kept a Raspberry Pi busy all the time. */
    gap: 20000,
    off: 30000,             /* alerts off, or no cameras: check settings again */
    notConnected: 15000,
    online: 60000,          /* the paired player is in game */
    busy: 15000,            /* someone is watching a camera */
    cameraBackoff: 10 * 60 * 1000,
    error: 10000
};

class CameraWatcher {
    /*
        rustplus: the connection (cameraFeed, team, playerId, serverId, isOperational, log).
        deps: getInstance(), onAlert({ cameraId, cameraName, players, png, settings }),
              now(), sleep(ms) (tests replace them).
    */
    constructor(rustplus, deps) {
        this.rustplus = rustplus;
        this.deps = deps;
        this.running = false;
        this.index = 0;
        this.sent = new Map();
        this.backoff = new Map();       /* cameraId -> ms until it is tried again */
        this.reported = new Set();      /* camera errors already logged */
        this.state = 'off';
        this.lastScan = null;           /* { cameraId, at, players } */
        this.wakeUp = null;
    }

    now() {
        return this.deps.now ? this.deps.now() : Date.now();
    }

    log(text, level = 'info') {
        if (this.rustplus && typeof this.rustplus.log === 'function') this.rustplus.log('CAMERA ALERTS', text, level);
    }

    start() {
        if (this.running) return;
        this.running = true;
        this.loop().catch((e) => this.log(`Stopped: ${e.message}`, 'error'));
    }

    stop() {
        this.running = false;
        if (this.wakeUp) this.wakeUp();
    }

    /* Settings changed: look again now instead of after the current wait. */
    poke() {
        if (this.wakeUp) this.wakeUp();
    }

    sleep(ms) {
        if (this.deps.sleep) return this.deps.sleep(ms);
        return new Promise((resolve) => {
            const timer = setTimeout(done, ms);
            if (timer.unref) timer.unref();
            function done() {
                clearTimeout(timer);
                resolve();
            }
            this.wakeUp = () => {
                this.wakeUp = null;
                done();
            };
        });
    }

    async loop() {
        while (this.running) {
            let wait = MS.error;
            try {
                wait = await this.tick();
            }
            catch (e) {
                this.log(`Camera check failed: ${e.message}`, 'warn');
            }
            if (!this.running) break;
            await this.sleep(wait);
        }
    }

    teamPlayers() {
        const team = this.rustplus ? this.rustplus.team : null;
        if (!team || !Array.isArray(team.players)) return [];
        return team.players.map(p => ({
            steamId: `${p.steamId}`, name: p.name || '', isOnline: Boolean(p.isOnline), x: p.x, y: p.y
        }));
    }

    /* One step: look through one camera. Returns how long to wait before the next step. */
    async tick() {
        const rustplus = this.rustplus;
        if (rustplus && typeof rustplus.isCurrentInstance === 'function' && !rustplus.isCurrentInstance()) {
            this.stop();
            return MS.off;
        }
        if (!rustplus || !rustplus.isOperational || !rustplus.cameraFeed) {
            this.state = 'not_connected';
            return MS.notConnected;
        }
        const instance = this.deps.getInstance();
        const settings = CameraAlerts.get(instance, rustplus.serverId);
        if (!settings.enabled) {
            this.state = 'off';
            return MS.off;
        }
        const cameras = CameraAlerts.watchList(settings, CameraList.list(instance, rustplus.serverId));
        if (cameras.length === 0) {
            this.state = 'no_cameras';
            return MS.off;
        }
        const team = this.teamPlayers();
        if (team.some(p => p.steamId === `${rustplus.playerId}` && p.isOnline)) {
            this.state = 'paused_online';
            return MS.online;
        }
        if (rustplus.cameraFeed.active || rustplus.cameraFeed.starting) {
            this.state = 'busy';
            return MS.busy;
        }

        const now = this.now();
        const ready = cameras.filter(id => !(this.backoff.get(id) > now));
        if (ready.length === 0) {
            this.state = 'cameras_failing';
            return MS.off;
        }
        const cameraId = ready[this.index % ready.length];
        this.index = (this.index + 1) % Math.max(1, ready.length);
        this.state = 'watching';

        let shot;
        try {
            shot = await rustplus.cameraFeed.snapshot(cameraId, { premium: false, background: true, picture: false });
        }
        catch (e) {
            const message = e && e.message ? e.message : `${e}`;
            if (/while you are online/i.test(message)) {
                this.state = 'paused_online';
                return MS.online;
            }
            if (/taken over|being watched|Camera closed/i.test(message)) return MS.busy;
            this.backoff.set(cameraId, now + MS.cameraBackoff);
            if (!this.reported.has(cameraId)) {
                this.reported.add(cameraId);
                this.log(`Camera ${cameraId} skipped for 10 minutes: ${message}`, 'warn');
            }
            return MS.gap;
        }
        this.reported.delete(cameraId);

        const mapSize = rustplus.info ? rustplus.info.mapSize : null;
        const near = CameraAlerts.teammatesNear(shot.cameraPosition, team, mapSize, rustplus.playerId);
        const strangers = CameraAlerts.strangers(shot.seen, team, { teammatesNear: near });
        this.lastScan = { cameraId, at: this.now(), players: strangers.length };
        const due = CameraAlerts.due(cameraId, strangers, settings, this.sent, this.now());
        if (due.length > 0) {
            CameraAlerts.markSent(cameraId, due, this.sent, this.now());
            let png = shot.png || null;
            if (!png && typeof shot.render === 'function') {
                try {
                    png = await shot.render();
                }
                catch (e) {
                    this.log(`Could not draw the camera picture: ${e.message}`, 'warn');
                }
            }
            const saved = CameraList.list(instance, rustplus.serverId).find(c => c.id === cameraId);
            try {
                await this.deps.onAlert({
                    cameraId,
                    cameraName: saved && saved.name ? saved.name : '',
                    players: due,
                    png,
                    settings
                });
            }
            catch (e) {
                this.log(`Could not send the camera alert: ${e.message}`, 'error');
            }
        }
        return MS.gap;
    }

    describe() {
        return { state: this.state, lastScan: this.lastScan };
    }
}

CameraWatcher.MS = MS;

module.exports = CameraWatcher;
