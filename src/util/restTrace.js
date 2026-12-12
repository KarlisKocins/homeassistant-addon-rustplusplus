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
            push(`#${id} ${method} ${path} -> ${response && response.status} in ${Date.now() - started} ms`);
            return response;
        }
        catch (e) {
            push(`#${id} ${method} ${path} failed after ${Date.now() - started} ms: ${e && e.name} ${e && e.message}`);
            throw e;
        }
    };
}

/* The last `count` lines, oldest first, optionally only those that contain `filter`. */
function recent(count = 15, filter = null) {
    const list = filter ? lines.filter(line => line.includes(filter)) : lines;
    return list.slice(-count);
}

function _reset() {
    lines.length = 0;
}

module.exports = { attach, push, recent, tracedRequest, _reset, MAX_LINES };
