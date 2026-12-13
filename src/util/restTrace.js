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
    The last Discord REST debug lines, kept in memory, to show what a Discord request that never
    finishes was waiting on (Dec 2026: editing the Tool Cupboard message hung for 25+ minutes
    without an error or a rate limit log).
*/

const MAX_LINES = 60;
const lines = [];
/* url -> 429 answers in a row. Dec 2026: Discord answered every edit of one message with 429 and
   a ~1 s Retry-After, and discord.js retried it every second without end. */
const tooMany = new Map();

function push(text) {
    const time = new Date().toISOString().slice(11, 19);
    lines.push(`${time} ${String(text).replace(/\s*\n\s*/g, ' | ').slice(0, 300)}`);
    if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES);
}

/* Listens to discord.js REST events. Never throws. */
function attach(rest) {
    if (!rest || typeof rest.on !== 'function' || rest.restTraceAttached) return;
    rest.restTraceAttached = true;
    /* Only 'debug': a 'response' listener makes discord.js clone every response body. */
    rest.on('debug', (info) => push(info));
}

/* Discord's reason for a 429 (JSON code and message, scope, global flag), from a copy of the body. */
const lastReasons = new Map();
async function noteReason(id, response) {
    try {
        if (typeof response.clone !== 'function') return;
        const text = (await response.clone().text()).slice(0, 300);
        const headers = response.headers;
        const scope = headers && typeof headers.get === 'function' ? headers.get('x-ratelimit-scope') : null;
        const reason = `#${id} 429 body ${text}${scope ? ` scope ${scope}` : ''}`;
        push(reason);
        if (!lastReasons.has(reason.replace(/^#\d+ /, ''))) {
            lastReasons.set(reason.replace(/^#\d+ /, ''), Date.now());
            if (lastReasons.size > 20) lastReasons.delete(lastReasons.keys().next().value);
            if (typeof module.exports.onNewReason === 'function') module.exports.onNewReason(reason);
        }
    }
    catch (e) { /* trace only */ }
}

/* Wraps discord.js's makeRequest(url, init) so each HTTP request leaves a start and an end line. */
function tracedRequest(makeRequest) {
    let next = 0;
    return async function (url, init = {}) {
        const id = ++next;
        const method = init.method || 'GET';
        const path = String(url).replace(/^https?:\/\/[^/]+\/api\/v\d+/, '');
        const started = Date.now();
        push(`#${id} ${method} ${path} start`);
        try {
            const response = await makeRequest(url, init);
            const status = response && response.status;
            push(`#${id} ${method} ${path} -> ${status} in ${Date.now() - started} ms`);
            if (status === 429) await noteReason(id, response);
            const key = String(url);
            if (status === 429) {
                const count = (tooMany.get(key) || 0) + 1;
                tooMany.delete(key);    /* re-insert: the map stays ordered by last use */
                tooMany.set(key, count);
                if (tooMany.size > 200) tooMany.delete(tooMany.keys().next().value);
            }
            else {
                tooMany.delete(key);
            }
            return response;
        }
        catch (e) {
            push(`#${id} ${method} ${path} failed after ${Date.now() - started} ms: ${e && e.name} ${e && e.message}`);
            throw e;
        }
    };
}

/* How many 429 answers in a row the last requests to `url` got. */
function consecutive429(url) {
    return tooMany.get(String(url)) || 0;
}

/* The last `count` lines, oldest first, optionally only those that contain `filter`. */
function recent(count = 15, filter = null) {
    const list = filter ? lines.filter(line => line.includes(filter)) : lines;
    return list.slice(-count);
}

function _reset() {
    lines.length = 0;
    tooMany.clear();
    lastReasons.clear();
}

module.exports = { attach, push, recent, tracedRequest, consecutive429, _reset, MAX_LINES };
