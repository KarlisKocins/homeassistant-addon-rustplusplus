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
    Memory use in the add-on log: every 30 minutes, and at once (at most every 5 minutes) when the
    process grows past 800 MB. In Dec 2026 the add-on was killed with exit code 137 about every
    50 minutes; this line shows whether memory was the reason next time.
*/

const EVERY_MS = 30 * 60 * 1000;
const WARN_EVERY_MS = 5 * 60 * 1000;
const WARN_RSS_MB = 800;

let lastAt = 0;
let lastWarnAt = 0;

function snapshot(usage = process.memoryUsage()) {
    const mb = (n) => Math.round((n || 0) / 1048576);
    return { rss: mb(usage.rss), heapUsed: mb(usage.heapUsed), heapTotal: mb(usage.heapTotal), external: mb(usage.external) };
}

/* log(text, level). Returns the line logged, or null. */
function maybeLog(log, now = Date.now(), usage = process.memoryUsage()) {
    const m = snapshot(usage);
    const high = m.rss >= WARN_RSS_MB;
    if (high ? now - lastWarnAt < WARN_EVERY_MS : now - lastAt < EVERY_MS) return null;
    lastAt = now;
    if (high) lastWarnAt = now;
    const text = `Memory: rss ${m.rss} MB, heap ${m.heapUsed}/${m.heapTotal} MB, external ${m.external} MB.`;
    log(text, high ? 'warn' : 'info');
    return text;
}

function reset() {
    lastAt = 0;
    lastWarnAt = 0;
}

module.exports = { maybeLog, snapshot, reset, WARN_RSS_MB };
