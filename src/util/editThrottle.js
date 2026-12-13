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
    At most one Discord edit per key per gap. A call inside the gap is not lost: one catch-up call
    runs when the gap ends (later calls in the same gap share it).
*/

function create(gapMs, deps = {}) {
    const now = deps.now || (() => Date.now());
    const setTimer = deps.setTimeout || ((fn, ms) => {
        const timer = setTimeout(fn, ms);
        if (timer.unref) timer.unref();
        return timer;
    });
    const lastStart = new Map();   /* key -> time of the last edit */
    const pending = new Set();     /* keys with a catch-up call waiting */

    return {
        /* Milliseconds until an edit of `key` may run; 0 when it may run now. */
        wait(key) {
            const last = lastStart.get(key);
            return last === undefined ? 0 : Math.max(0, last + gapMs - now());
        },
        /* An edit of `key` starts now. */
        started(key) {
            lastStart.set(key, now());
        },
        /* Run `fn` once after `ms`, unless a catch-up for `key` is already waiting. */
        later(key, ms, fn) {
            if (pending.has(key)) return false;
            pending.add(key);
            setTimer(() => {
                pending.delete(key);
                fn();
            }, ms);
            return true;
        }
    };
}

module.exports = { create };
