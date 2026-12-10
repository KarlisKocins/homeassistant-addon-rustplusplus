/*
    Wall display mode: open the WebUI with ?mode=wall on an old tablet or phone.

    - The map (auto-fitted) on the left, a column of big tiles on the right: in-game clock with a
      real-time countdown to night or day, squad, Tool Cupboard runways and the last alarm.
    - A Smart Alarm floods the screen red and stays until tapped. It beeps too once sound was
      enabled with a tap (browsers block sound until the page is touched).
    - Holds a Screen Wake Lock where the browser allows it (HTTPS, e.g. through HA ingress).
    - Moves the layout a few pixels every minute against burn-in, and dims after ?dim=<minutes>
      (default 10, 0 = never) without changes; any change, alarm or tap wakes it.
*/

import { RustPlusWebUI } from '../app.js';
import {
    addTimeSample, gameRate, untilPhaseChange, newAlarmTriggers, formatDuration, runwayLevel,
    burnInOffset, wallSignature
} from './wall-math.js';
import { itemIconUrl, formatCount } from './upkeep-card.js';

const Methods = class {
    isWallMode() {
        return new URLSearchParams(window.location.search).get('mode') === 'wall';
    }

    setupWallMode() {
        if (!this.isWallMode()) return;

        const params = new URLSearchParams(window.location.search);
        const dimMinutes = params.has('dim') ? Math.max(0, parseInt(params.get('dim'), 10) || 0) : 10;
        this.wall = {
            samples: [],
            previousAlarms: null,
            latched: [],
            signature: '',
            lastChange: Date.now(),
            dimAfterMs: dimMinutes * 60000,
            audio: null,
            step: 0,
            wakeLock: null
        };

        document.body.classList.add('wall-mode');
        const content = document.querySelector('.content');
        const panel = document.createElement('aside');
        panel.id = 'wallPanel';
        panel.className = 'wall-panel';
        panel.innerHTML = `
            <div class="wall-top">
                <div class="wall-server" id="wallServer">—</div>
                <button type="button" class="wall-exit" id="wallExit" title="Leave wall display" aria-label="Leave wall display">✕</button>
            </div>
            <section class="wall-clock">
                <div class="wall-time" id="wallTime">—</div>
                <div class="wall-phase" id="wallPhase"></div>
            </section>
            <section><h3>Squad</h3><div class="wall-squad" id="wallSquad"></div></section>
            <section><h3>Tool Cupboards</h3><div class="wall-tcs" id="wallTcs"></div></section>
            <section><h3>Last alarm</h3><div class="wall-last-alarm" id="wallLastAlarm">—</div></section>
            <div class="wall-foot">
                <button type="button" class="wall-sound" id="wallSound">🔇 Tap to enable alarm sound</button>
                <span class="wall-lock" id="wallLock"></span>
            </div>`;
        content.appendChild(panel);

        const overlay = document.createElement('div');
        overlay.id = 'wallAlarm';
        overlay.className = 'wall-alarm';
        overlay.setAttribute('role', 'alert');
        overlay.hidden = true;
        document.body.appendChild(overlay);
        overlay.addEventListener('click', () => {
            this.wall.latched = [];
            overlay.hidden = true;
        });

        document.getElementById('wallExit').addEventListener('click', () => {
            const url = new URL(window.location.href);
            url.searchParams.delete('mode');
            url.searchParams.delete('dim');
            window.location.href = url.toString();
        });
        document.getElementById('wallSound').addEventListener('click', () => this.enableWallSound());

        /* Any touch wakes a dimmed screen. */
        document.addEventListener('pointerdown', () => this.wakeWall(), true);

        this.requestWallWakeLock();
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden) this.requestWallWakeLock();
        });

        setInterval(() => this.tickWall(), 1000);
        setInterval(() => {
            this.wall.step += 1;
            const offset = burnInOffset(this.wall.step);
            document.querySelector('.container').style.transform = `translate(${offset.x}px, ${offset.y}px)`;
        }, 60000);

        /* The map column changed size: fit the whole map again. */
        setTimeout(() => {
            this.handleResize();
            this.resetView();
        }, 50);
        window.addEventListener('resize', () => setTimeout(() => this.resetView(), 0));
    }

    async requestWallWakeLock() {
        const status = document.getElementById('wallLock');
        if (!('wakeLock' in navigator)) {
            if (status) status.textContent = window.isSecureContext ?
                'Screen may sleep (no Wake Lock in this browser)' :
                'Screen may sleep: open over HTTPS (HA ingress) or use kiosk mode';
            return;
        }
        try {
            if (this.wall.wakeLock && !this.wall.wakeLock.released) return;
            this.wall.wakeLock = await navigator.wakeLock.request('screen');
            if (status) status.textContent = 'Screen stays on';
        }
        catch (e) {
            if (status) status.textContent = 'Screen may sleep (Wake Lock refused)';
        }
    }

    enableWallSound() {
        const AudioContext = window.AudioContext || window.webkitAudioContext;
        if (!AudioContext) return;
        if (!this.wall.audio) this.wall.audio = new AudioContext();
        this.wall.audio.resume();
        const button = document.getElementById('wallSound');
        button.textContent = '🔊 Alarm sound on';
        button.classList.add('on');
        this.playWallBeep(1);
    }

    playWallBeep(count = 3) {
        const audio = this.wall?.audio;
        if (!audio || audio.state !== 'running') return;
        for (let i = 0; i < count; i++) {
            const start = audio.currentTime + i * 0.45;
            const oscillator = audio.createOscillator();
            const gain = audio.createGain();
            oscillator.type = 'square';
            oscillator.frequency.value = 880;
            gain.gain.setValueAtTime(0.0001, start);
            gain.gain.exponentialRampToValueAtTime(0.25, start + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.3);
            oscillator.connect(gain).connect(audio.destination);
            oscillator.start(start);
            oscillator.stop(start + 0.32);
        }
    }

    wakeWall() {
        if (!this.wall) return;
        this.wall.lastChange = Date.now();
        document.body.classList.remove('wall-dim');
    }

    tickWall() {
        if (!this.wall) return;
        const time = this.serverData?.time;
        const timeEl = document.getElementById('wallTime');
        const phaseEl = document.getElementById('wallPhase');
        if (time && Number.isFinite(time.time)) {
            /* Advance the clock between updates with the measured speed. */
            const rate = gameRate(this.wall.samples);
            const last = this.wall.samples[this.wall.samples.length - 1];
            const shown = rate && last ? { ...time, time: (time.time + rate * (Date.now() - last.at)) % 24 } : time;
            timeEl.textContent = `${time.isDay ? '☀️' : '🌙'} ${this.formatGameTime(shown.time)}`;
            const ms = untilPhaseChange(shown, rate);
            phaseEl.textContent = ms === null ? (time.isDay ? 'Day' : 'Night') :
                `${time.isDay ? 'Night' : 'Day'} in ${formatDuration(ms / 1000)} (real time)`;
        }

        if (this.wall.dimAfterMs > 0 && this.wall.latched.length === 0 &&
            Date.now() - this.wall.lastChange > this.wall.dimAfterMs) {
            document.body.classList.add('wall-dim');
        }
    }

    /* Called from updateUI on every serverUpdate. */
    updateWall() {
        if (!this.wall || !this.serverData) return;
        const data = this.serverData;
        const now = Date.now();
        const nowSeconds = Math.floor(now / 1000);
        const esc = (text) => this.escapeHtml(text === undefined || text === null ? '' : `${text}`);

        if (data.time && Number.isFinite(data.time.time)) {
            this.wall.samples = addTimeSample(this.wall.samples, { at: now, time: data.time.time }, Boolean(data.time.isDay));
        }

        const signature = wallSignature(data);
        if (signature !== this.wall.signature) {
            this.wall.signature = signature;
            this.wakeWall();
        }

        document.getElementById('wallServer').textContent = data.serverName || data.info?.name || '—';

        /* Squad */
        const players = [...(data.team?.players || [])].sort((a, b) =>
            (b.isOnline - a.isOnline) || (b.isAlive - a.isAlive) || `${a.name}`.localeCompare(`${b.name}`));
        document.getElementById('wallSquad').innerHTML = players.map(p => {
            const state = !p.isOnline ? 'offline' : !p.isAlive ? 'dead' : 'alive';
            let detail = 'Offline';
            if (state === 'dead') detail = 'Dead';
            if (state === 'alive') {
                const alive = p.spawnTime ? ` · alive ${formatDuration(nowSeconds - p.spawnTime)}` : '';
                detail = `${esc(this.worldToGrid(p.x, p.y))}${alive}`;
            }
            const avatar = this.playerAvatars[p.steamId];
            const face = avatar ? `<img src="${esc(avatar.src)}" alt="">` : esc((p.name || '?').slice(0, 2).toUpperCase());
            return `<div class="wall-player ${state}">
                <div class="wall-face" style="border-color:${esc(this.getPlayerColor(p.steamId))}">${face}</div>
                <div><div class="wall-name">${esc(p.name || p.steamId)}</div><div class="wall-detail">${detail}</div></div>
            </div>`;
        }).join('') || '<div class="wall-empty">No team data</div>';

        /* Tool Cupboards */
        const tcs = data.base?.toolCupboards || [];
        document.getElementById('wallTcs').innerHTML = tcs.map(tc => {
            const level = runwayLevel(tc, nowSeconds);
            let value = '?';
            if (level === 'decaying') value = 'Decaying';
            else if (level !== 'unknown') value = formatDuration(tc.expiry - nowSeconds);
            const perDay = Array.isArray(tc.perDay) && tc.perDay.length > 0 ?
                `<div class="wall-upkeep">${tc.perDay.map(item => `<span class="${item.first ? 'first' : ''}"
                    style="color:${/^#[0-9a-f]{6}$/i.test(item.color || '') ? item.color : 'inherit'}"><img
                    src="${esc(itemIconUrl(item.shortname))}" alt="${esc(item.name)}"
                    title="${esc(item.name)}${item.first ? ' (runs out first)' : ''}">${esc(formatCount(item.perDay))}</span>`).join('')}
                    <em>used/day</em></div>` : '';
            return `<div class="wall-tc ${level}">
                <div class="wall-name">${esc(tc.name)}${tc.location ? ` <span>${esc(tc.location)}</span>` : ''}</div>
                <div class="wall-runway">${esc(value)}</div>
                ${perDay}
            </div>`;
        }).join('') || '<div class="wall-empty">No Tool Cupboard monitors</div>';

        /* Alarms: the last one, and a latched flood for new triggers. */
        const alarms = data.base?.alarms || [];
        const lastAlarm = alarms.filter(a => a.lastTrigger).sort((a, b) => b.lastTrigger - a.lastTrigger)[0];
        document.getElementById('wallLastAlarm').innerHTML = lastAlarm ?
            `${esc(lastAlarm.name)}${lastAlarm.location ? ` · ${esc(lastAlarm.location)}` : ''}
             <span>${esc(formatDuration(nowSeconds - lastAlarm.lastTrigger))} ago</span>` : 'None yet';

        const triggered = newAlarmTriggers(this.wall.previousAlarms, alarms);
        this.wall.previousAlarms = alarms;
        if (triggered.length > 0) {
            for (const alarm of triggered) {
                this.wall.latched = this.wall.latched.filter(a => a.entityId !== alarm.entityId);
                this.wall.latched.push(alarm);
            }
            const overlay = document.getElementById('wallAlarm');
            overlay.innerHTML = `<div class="wall-alarm-title">🚨 ALARM</div>` +
                this.wall.latched.map(a => `<div class="wall-alarm-name">${esc(a.name)}${a.location ? ` · ${esc(a.location)}` : ''}
                    <span>${new Date(a.lastTrigger * 1000).toLocaleTimeString()}</span></div>`).join('') +
                '<div class="wall-alarm-hint">Tap to dismiss</div>';
            overlay.hidden = false;
            this.wakeWall();
            this.playWallBeep(3);
        }
    }
};

const descriptors = Object.getOwnPropertyDescriptors(Methods.prototype);
delete descriptors.constructor;
Object.defineProperties(RustPlusWebUI.prototype, descriptors);
