/*
    Smart Alarm modes (chosen per alarm on its card in #alarms):

    - alarm:    as before: a notification in #activity (with @everyone if set), the voice siren and an
                in-game message. Home Assistant sees a 10-second ON pulse.
    - incident: a raid incident. The first trigger posts an alert card and opens a thread that
                collects what happens next; after 30 quiet minutes it posts a summary.
    - state:    the alarm is a power sensor. Home Assistant follows its power (ON while powered),
                and Discord says when it turns on and off. For power-loss and wire-cut set-ups.
    - rig:      an RF Receiver on the Oil Rig frequency: a trigger starts the locked crate countdown.
*/

const MODES = ['alarm', 'incident', 'state', 'rig'];
const SNOOZE_MS = 15 * 60 * 1000;

function modeOf(alarm) {
    return alarm && MODES.includes(alarm.mode) ? alarm.mode : 'alarm';
}

function isSnoozed(alarm, now = Date.now()) {
    return Boolean(alarm && alarm.snoozedUntil && alarm.snoozedUntil > now);
}

/* Home Assistant binary_sensor device class for an alarm in this mode. */
function haDeviceClass(alarm) {
    return modeOf(alarm) === 'state' ? 'power' : 'safety';
}

/* Picture for the alarm's cards: the mode's own picture, unless a custom one was chosen with /alarm. */
const MODE_IMAGES = { state: 'smart_alarm_power.png', rig: 'smart_alarm_rig.png' };
function imageFor(alarm) {
    const image = alarm && alarm.image ? alarm.image : 'smart_alarm.png';
    if (image !== 'smart_alarm.png') return image;
    return MODE_IMAGES[modeOf(alarm)] || image;
}

module.exports = { MODES, SNOOZE_MS, modeOf, isSnoozed, haDeviceClass, imageFor };
