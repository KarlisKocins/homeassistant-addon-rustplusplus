/*
    Oil Rig locked crate countdown for a Smart Alarm in "rig" mode (pure part).

    The Oil Rig broadcasts on an RF frequency when someone starts hacking its locked crate; an RF
    Receiver on that frequency wired to a Smart Alarm triggers it. The crate then unlocks after about
    15 minutes. A trigger while a countdown runs is the same event and is ignored.

    State is kept on the alarm (alarm.rig = { startedAt, unlockAt, sent: [] }) so it survives a restart.
*/

const CRATE_MS = 15 * 60 * 1000;
/* Reminders before the unlock, and the unlock itself (0). In minutes. */
const REMINDERS = [5, 1, 0];

function running(alarm, now) {
    return Boolean(alarm && alarm.rig && alarm.rig.unlockAt && now < alarm.rig.unlockAt);
}

/* Start a countdown. Returns false when one is already running. */
function start(alarm, now) {
    if (running(alarm, now)) return false;
    alarm.rig = { startedAt: now, unlockAt: now + CRATE_MS, sent: [] };
    return true;
}

/* Reminders that are due now (each once). Returns minutes-left values, e.g. [5] or [0]. */
function due(alarm, now) {
    if (!alarm || !alarm.rig || !alarm.rig.unlockAt) return [];
    const result = [];
    for (const minutes of REMINDERS) {
        if (alarm.rig.sent.includes(minutes)) continue;
        if (now >= alarm.rig.unlockAt - minutes * 60000) {
            alarm.rig.sent.push(minutes);
            /* Only the latest reminder is worth saying if several are due at once (after a restart). */
            result.length = 0;
            result.push(minutes);
        }
    }
    return result;
}

/* Seconds left until the crate unlocks, or null when no countdown runs. */
function secondsLeft(alarm, now) {
    if (!running(alarm, now)) return null;
    return Math.ceil((alarm.rig.unlockAt - now) / 1000);
}

module.exports = { CRATE_MS, REMINDERS, running, start, due, secondsLeft };
