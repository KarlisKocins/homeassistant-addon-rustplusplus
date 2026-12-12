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
    Memory use in the add-on log: every 10 minutes, and at once (at most every 5 minutes) when the
    process grows past 800 MB. In Dec 2026 the add-on was killed with exit code 137 about every
    50 minutes; this line shows whether memory was the reason next time.
*/

const EVERY_MS = 10 * 60 * 1000;
const WARN_EVERY_MS = 5 * 60 * 1000;
const WARN_RSS_MB = 800;

let lastAt = 0;
let lastWarnAt = 0;

function snapshot(usage = process.memoryUsage()) {
    const mb = (n) => Math.round((n || 0) / 1048576);
    return {
        rss: mb(usage.rss), heapUsed: mb(usage.heapUsed), heapTotal: mb(usage.heapTotal),
        external: mb(usage.external), arrayBuffers: mb(usage.arrayBuffers)
    };
}

function count(value) {
    if (!value) return 0;
    if (value instanceof Map || value instanceof Set) return value.size;
    if (Array.isArray(value)) return value.length;
    if (typeof value === 'object') return Object.keys(value).length;
    return 0;
}

/*
    Sizes of the places that could hold on to memory, to find a slow leak from the log alone
    (Dec 2026: about 4 MB a minute of Buffers). Every probe is optional and never throws.
*/
function probes(rustplus) {
    const out = {};
    const take = (name, fn) => {
        try {
            const v = fn();
            if (v !== undefined && v !== null) out[name] = v;
        }
        catch (e) { /* a probe must never break polling */ }
    };
    /* Only an index.js that is already running: requiring it here would start the bot. */
    let Client = null;
    try {
        const cached = require.cache[require.resolve('../../index.js')];
        Client = cached ? cached.exports : null;
    }
    catch (e) { /* tests */ }
    const bot = Client && Client.client;
    take('pollBusyS', () => rustplus && rustplus.pollInFlight ? Math.round((Date.now() - (rustplus.pollStartedAt || 0)) / 1000) : undefined);
    take('pollStep', () => rustplus && rustplus.pollInFlight ? rustplus.pollStep : undefined);
    take('pollStalls', () => rustplus && rustplus.pollStalls);
    take('seqCallbacks', () => rustplus && Object.keys(rustplus.seqCallbacks || {}).length);
    take('relayBuffered', () => rustplus && rustplus.websocket && rustplus.websocket.bufferedAmount);
    take('cameraListeners', () => rustplus && rustplus.cameraFeed && rustplus.cameraFeed.listeners.size);
    take('relayMsgs', () => rustplus && rustplus.messagesIn);
    take('relayKB', () => rustplus && rustplus.bytesIn !== undefined ? Math.round(rustplus.bytesIn / 1024) : undefined);
    take('cameraFrames', () => rustplus && rustplus.cameraFeed && rustplus.cameraFeed.framesIn);
    take('strayFrames', () => rustplus && rustplus.cameraFeed && rustplus.cameraFeed.strayFrames);
    take('strayUnsubs', () => rustplus && rustplus.cameraFeed && rustplus.cameraFeed.strayUnsubscribes);
    take('treeCells', () => rustplus && rustplus.cameraFeed && rustplus.cameraFeed.knownTreeCells.size);
    take('rustplus', () => bot && count(bot.rustplusInstances));
    take('rustplusLite', () => bot && count(bot.rustplusLiteInstances));
    take('maps', () => bot && count(bot.rustplusMaps));
    take('mqttQueue', () => Client && Client.ha && Client.ha.mqttClient && count(Client.ha.mqttClient.queue));
    take('mqttOutgoing', () => Client && Client.ha && Client.ha.mqttClient && count(Client.ha.mqttClient.outgoing));
    take('mqttPayloads', () => Client && Client.ha && count(Client.ha.lastPayloads));
    take('webClients', () => bot && bot.webServer && bot.webServer.io && bot.webServer.io.engine.clientsCount);
    take('handles', () => typeof process._getActiveHandles === 'function' ? process._getActiveHandles().length : undefined);
    take('timers', () => typeof process.getActiveResourcesInfo === 'function'
        ? process.getActiveResourcesInfo().filter(r => r === 'Timeout').length : undefined);
    return out;
}

/*
    With node --expose-gc (run.sh): a full garbage collection right after the line is measured, and
    what is left. If memory drops back, it was garbage V8 had not collected yet, not a leak.
*/
function afterGc(gc) {
    if (typeof gc !== 'function') return '';
    try {
        const started = Date.now();
        gc();
        const m = snapshot(process.memoryUsage());
        return ` After full GC (${Date.now() - started} ms): rss ${m.rss} MB, heap ${m.heapUsed}/${m.heapTotal} MB, ` +
            `external ${m.external} MB (buffers ${m.arrayBuffers} MB).`;
    }
    catch (e) {
        return '';
    }
}

/* log(text, level). Returns the line logged, or null. */
function maybeLog(log, now = Date.now(), usage = process.memoryUsage(), rustplus = null, gc = global.gc) {
    const m = snapshot(usage);
    const high = m.rss >= WARN_RSS_MB;
    if (high ? now - lastWarnAt < WARN_EVERY_MS : now - lastAt < EVERY_MS) return null;
    lastAt = now;
    if (high) lastWarnAt = now;
    const p = probes(rustplus);
    const extra = Object.entries(p).map(([k, v]) => `${k} ${v}`).join(', ');
    const text = `Memory: rss ${m.rss} MB, heap ${m.heapUsed}/${m.heapTotal} MB, external ${m.external} MB ` +
        `(buffers ${m.arrayBuffers} MB)${extra ? `; ${extra}` : ''}.${afterGc(gc)}`;
    log(text, high ? 'warn' : 'info');
    return text;
}

function reset() {
    lastAt = 0;
    lastWarnAt = 0;
}

module.exports = { maybeLog, snapshot, probes, reset, WARN_RSS_MB };
