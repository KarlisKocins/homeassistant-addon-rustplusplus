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
    Messages whose edit Discord refused with 429. Dec 2026: Discord answered every message edit with
    429; trying again at every poll only added more refused requests. After a refusal the message is
    left alone for a while (2, 4, 8 ... up to 30 minutes), and a successful edit clears it.
*/

const FIRST_MS = 2 * 60 * 1000;
const MAX_MS = 30 * 60 * 1000;
const MAX_ENTRIES = 500;

const entries = new Map();   /* messageId -> { until, failures } */

function now(clock) {
    return clock ? clock() : Date.now();
}

/* Milliseconds left before the message may be edited again; 0 when it may be edited now. */
function remaining(messageId, clock = null) {
    const entry = entries.get(String(messageId));
    if (!entry) return 0;
    return Math.max(0, entry.until - now(clock));
}

/* Discord refused an edit of this message: wait before the next try. Returns the wait in ms. */
function refused(messageId, clock = null) {
    const key = String(messageId);
    const entry = entries.get(key) || { until: 0, failures: 0 };
    entry.failures += 1;
    const wait = Math.min(MAX_MS, FIRST_MS * 2 ** (entry.failures - 1));
    entry.until = now(clock) + wait;
    entries.delete(key);
    entries.set(key, entry);
    if (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value);
    return wait;
}

/* An edit of this message went through. */
function succeeded(messageId) {
    entries.delete(String(messageId));
}

function _reset() {
    entries.clear();
}

module.exports = { remaining, refused, succeeded, _reset, FIRST_MS, MAX_MS };
