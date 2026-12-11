/* Day/night helpers for Smart Switch auto modes, with per-switch offsets.
   All times are in-game hours (0-24). Offsets are negative for earlier, positive for later.
   A switch has a "turn on" and a "turn off" offset, so it can e.g. come on 15 minutes early and
   stay on 15 minutes longer. The old single dayNightOffset moved both and is still read as a fallback. */

const MAX_OFFSET_MINUTES = 120;

function wrapHours(hours) {
    return ((hours % 24) + 24) % 24;
}

/* Real-time minutes, clamped to +-MAX_OFFSET_MINUTES. Anything that is not a number becomes 0. */
function clampOffsetMinutes(value) {
    const minutes = Math.round(Number(value));
    if (!Number.isFinite(minutes)) return 0;
    return Math.max(-MAX_OFFSET_MINUTES, Math.min(MAX_OFFSET_MINUTES, minutes));
}

/* Convert a real-time offset in minutes to in-game hours, using the server's day length in real minutes. */
function offsetMinutesToGameHours(offsetMinutes, dayLengthMinutes) {
    if (!(dayLengthMinutes > 0)) return 0;
    return (offsetMinutes / dayLengthMinutes) * 24;
}

/* The switch's on/off offsets in real minutes. Switches saved before they were split only have dayNightOffset. */
function switchOffsets(entity) {
    const legacy = clampOffsetMinutes(entity && entity.dayNightOffset);
    const pick = (value) => (value === undefined || value === null) ? legacy : clampOffsetMinutes(value);
    return { on: pick(entity && entity.dayNightOnOffset), off: pick(entity && entity.dayNightOffOffset) };
}

/* Turn a switch's on/off offsets into sunrise/sunset offsets in in-game hours.
   Mode 1 is on during the day (on at sunrise, off at sunset); modes 2 and 9 are on at night. */
function windowOffsets(mode, entity, dayLengthMinutes) {
    const { on, off } = switchOffsets(entity);
    const onH = offsetMinutesToGameHours(on, dayLengthMinutes);
    const offH = offsetMinutesToGameHours(off, dayLengthMinutes);
    return mode === 1 ? { rise: onH, set: offH } : { rise: offH, set: onH };
}

/* offset is either one number (moves sunrise and sunset alike) or { rise, set } in in-game hours. */
function isDayAt(time, sunrise, sunset, offset = 0) {
    const riseH = typeof offset === 'object' && offset !== null ? (Number(offset.rise) || 0) : (Number(offset) || 0);
    const setH = typeof offset === 'object' && offset !== null ? (Number(offset.set) || 0) : riseH;

    /* A window that covers the whole 24 hours (sunrise 0, sunset 24) would otherwise wrap to an empty one. */
    const baseLength = sunset - sunrise >= 24 ? 24 : wrapHours(sunset - sunrise);
    const length = baseLength + setH - riseH;
    if (length >= 24) return true;
    if (length <= 0) return false;

    return wrapHours(time - (sunrise + riseH)) < length;
}

/* prev and next are { time, sunrise, sunset }: the clock before and after the latest poll. */
function turnedDay(prev, next, offset = 0) {
    return !isDayAt(prev.time, prev.sunrise, prev.sunset, offset) &&
        isDayAt(next.time, next.sunrise, next.sunset, offset);
}

function turnedNight(prev, next, offset = 0) {
    return isDayAt(prev.time, prev.sunrise, prev.sunset, offset) &&
        !isDayAt(next.time, next.sunrise, next.sunset, offset);
}

/* Save new on/off offsets on a switch. null/undefined or not-a-number leaves that offset as it was.
   The legacy dayNightOffset is dropped once both are stored separately. */
function setSwitchOffsets(entity, onValue, offValue) {
    const current = switchOffsets(entity);
    const valid = (v) => v !== undefined && v !== null && Number.isFinite(Number(v));
    entity.dayNightOnOffset = valid(onValue) ? clampOffsetMinutes(onValue) : current.on;
    entity.dayNightOffOffset = valid(offValue) ? clampOffsetMinutes(offValue) : current.off;
    delete entity.dayNightOffset;
}

/* Short label for panels, e.g. "on -15m, off +15m". Empty when both are 0. */
function formatOffsets(entity) {
    const { on, off } = switchOffsets(entity);
    if (on === 0 && off === 0) return '';
    const fmt = (m) => `${m > 0 ? '+' : ''}${m}m`;
    if (on === off) return fmt(on);
    return `on ${fmt(on)}, off ${fmt(off)}`;
}

module.exports = {
    MAX_OFFSET_MINUTES,
    clampOffsetMinutes,
    offsetMinutesToGameHours,
    switchOffsets,
    windowOffsets,
    formatOffsets,
    setSwitchOffsets,
    isDayAt,
    turnedDay,
    turnedNight
};
