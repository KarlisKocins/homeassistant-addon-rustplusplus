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
    Bounded waits for slow side work (Discord messages, card pictures) inside the polling loop.
    A Discord request that never answers must not hold up the next update round, so the poll waits
    at most `ms` for it and carries on. The work itself keeps running; `busy` remembers it so the
    same work is not started again on top of it.
*/

const busy = new Map();     /* key -> { step, since } */

/*
    Runs `task(trace)` and resolves to { done: true, value } when it settles within `ms`, or to
    { done: false, step } when it is still running. `trace.step` names the part of the task that
    is running, so a timeout can say where it hangs. While an earlier run with the same `key` is
    still running, the task is not started again: resolves to { done: false, skipped: true, step }.
*/
async function run(key, ms, task) {
    const earlier = busy.get(key);
    if (earlier) return { done: false, skipped: true, step: earlier.trace.step, since: earlier.since };

    const trace = { step: 'start' };
    const entry = { trace, since: Date.now() };
    busy.set(key, entry);
    const work = Promise.resolve()
        .then(() => task(trace))
        .then(value => ({ done: true, value }), error => ({ done: true, error }))
        .finally(() => { if (busy.get(key) === entry) busy.delete(key); });

    let timer = null;
    const late = new Promise(resolve => {
        timer = setTimeout(() => resolve({ done: false, step: trace.step, since: entry.since }), ms);
    });
    try {
        const result = await Promise.race([work, late]);
        if (result.done && result.error) throw result.error;
        return result;
    }
    finally {
        clearTimeout(timer);
    }
}

function isBusy(key) {
    return busy.has(key);
}

function _reset() {
    busy.clear();
}

module.exports = { run, isBusy, _reset };
