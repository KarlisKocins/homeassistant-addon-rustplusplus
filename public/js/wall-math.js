/*
    Pure helpers for the wall display (?mode=wall); no DOM, tested with node --test.
*/

/* Rust+ reports the in-game time as hours (0-24). */
const wrapHours = (h) => ((h % 24) + 24) % 24;

/*
    In-game hours per real millisecond, measured from recent samples ({ at: realMs, time: hours })
    taken in the same phase (day or night run at different speeds on many servers). null until
    there are at least 20 real seconds of samples.
*/
export function gameRate(samples) {
    if (!Array.isArray(samples) || samples.length < 2) return null;
    const first = samples[0];
    const last = samples[samples.length - 1];
    const realMs = last.at - first.at;
    if (realMs < 20000) return null;
    let gameHours = last.time - first.time;
    if (gameHours < -12) gameHours += 24; /* Passed midnight. */
    if (gameHours <= 0) return null;
    const rate = gameHours / realMs;
    /* Anything faster than a full day per real minute is a time skip, not a clock. */
    return rate > 24 / 60000 ? null : rate;
}

/* Keep the samples of the current phase only, at most `max`. */
export function addTimeSample(samples, sample, isDay, max = 40) {
    const list = Array.isArray(samples) && samples.phase === isDay ? samples.slice() : [];
    const previous = list[list.length - 1];
    /* A big jump (skip, server restart) restarts the measurement. */
    if (previous) {
        let delta = sample.time - previous.time;
        if (delta < -12) delta += 24;
        if (delta < 0 || delta > 2) list.length = 0;
    }
    list.push(sample);
    while (list.length > max) list.shift();
    list.phase = isDay;
    return list;
}

/* Real milliseconds until the next sunset (by day) or sunrise (by night), or null. */
export function untilPhaseChange(time, rate) {
    if (!time || !rate || !Number.isFinite(time.time) || !Number.isFinite(time.sunrise) || !Number.isFinite(time.sunset)) {
        return null;
    }
    const now = wrapHours(time.time);
    const target = time.isDay ? time.sunset : time.sunrise;
    const hours = wrapHours(target - now);
    return hours / rate;
}

/* Alarms that went off since the previous update (none on the first update). */
export function newAlarmTriggers(previous, next) {
    if (!Array.isArray(previous) || !Array.isArray(next)) return [];
    const before = new Map(previous.map(a => [a.entityId, a.lastTrigger || 0]));
    return next.filter(a => a.lastTrigger && before.has(a.entityId) && a.lastTrigger > before.get(a.entityId));
}

/* 2d 4h, 3h 12m, 45m, <1m. */
export function formatDuration(seconds) {
    if (!Number.isFinite(seconds)) return '—';
    if (seconds < 60) return '<1m';
    const days = Math.floor(seconds / 86400);
    const hours = Math.floor((seconds % 86400) / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${minutes}m`;
    return `${minutes}m`;
}

/* Colour level of a Tool Cupboard tile: unknown, decaying, danger (<6 h), warn (<24 h) or ok. */
export function runwayLevel(tc, nowSeconds) {
    if (!tc || !tc.reachable) return 'unknown';
    if (tc.decaying) return 'decaying';
    const left = tc.expiry - nowSeconds;
    if (left < 6 * 3600) return 'danger';
    if (left < 24 * 3600) return 'warn';
    return 'ok';
}

/* Burn-in protection: a slow 8-step loop of small offsets (pixels). */
export function burnInOffset(step, radius = 4) {
    const angle = (((step % 8) + 8) % 8) * Math.PI / 4;
    return { x: Math.round(Math.cos(angle) * radius), y: Math.round(Math.sin(angle) * radius) };
}

/* A signature of what matters on the wall; the screen wakes up from dimming when it changes. */
export function wallSignature(data) {
    if (!data) return '';
    const players = (data.team?.players || []).map(p => `${p.steamId}:${p.isOnline ? 1 : 0}${p.isAlive ? 1 : 0}`);
    const alarms = (data.base?.alarms || []).map(a => `${a.entityId}:${a.lastTrigger || 0}`);
    return `${players.join(',')}|${alarms.join(',')}|${data.time?.isDay ? 'd' : 'n'}`;
}
