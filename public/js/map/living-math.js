/*
    Pure helpers for the "living" map (no DOM, testable with node --test):
    - pins glide between two Rust+ updates instead of jumping every poll;
    - a heading wedge shows which way a teammate is moving;
    - a teammate who dies fades out instead of switching state at once;
    - the map darkens at in-game night.
*/

/* Never stretch a glide over more than this, even if updates are slow or one was missed. */
export const MAX_GLIDE_MS = 12000;
/* A jump longer than this (world units) is a respawn or teleport: no glide. */
export const TELEPORT_DISTANCE = 400;
/* Below this distance the player is standing still: keep the previous heading. */
export const MIN_HEADING_DISTANCE = 3;
export const DEATH_FADE_MS = 1500;
export const NIGHT_ALPHA = 0.38;

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

/*
    The next motion record for a player after an update put them at (x, y) at time now.
    previous is the record from the last update (or undefined). The glide starts where the pin is
    drawn now, so a late update never makes it jump back.
*/
export function nextMotion(previous, x, y, now, options = {}) {
    const reduceMotion = Boolean(options.reduceMotion);
    if (!previous) {
        return { fromX: x, fromY: y, toX: x, toY: y, start: now, duration: 0, heading: null, lastUpdate: now };
    }

    const here = positionAt(previous, now);
    const dx = x - previous.toX;
    const dy = y - previous.toY;
    const distance = Math.hypot(dx, dy);
    const heading = distance >= MIN_HEADING_DISTANCE ? Math.atan2(dy, dx) : previous.heading;

    const interval = now - previous.lastUpdate;
    const teleport = Math.hypot(x - here.x, y - here.y) > TELEPORT_DISTANCE;
    const duration = reduceMotion || teleport || distance === 0 ? 0 : clamp(interval, 0, MAX_GLIDE_MS);

    return {
        fromX: duration === 0 ? x : here.x,
        fromY: duration === 0 ? y : here.y,
        toX: x,
        toY: y,
        start: now,
        duration: duration,
        heading: heading,
        lastUpdate: now
    };
}

/* Where the pin is at time now, and whether the glide has finished. */
export function positionAt(motion, now) {
    if (!motion.duration || now >= motion.start + motion.duration) {
        return { x: motion.toX, y: motion.toY, done: true };
    }
    const t = clamp((now - motion.start) / motion.duration, 0, 1);
    return {
        x: motion.fromX + (motion.toX - motion.fromX) * t,
        y: motion.fromY + (motion.toY - motion.fromY) * t,
        done: false
    };
}

/* Opacity of a pin: 1 while alive, fading to 0.45 over DEATH_FADE_MS after death. */
export function deathAlpha(deadSince, now, reduceMotion = false) {
    if (!deadSince) return 1;
    if (reduceMotion) return 0.45;
    const t = clamp((now - deadSince) / DEATH_FADE_MS, 0, 1);
    return 1 - 0.55 * t;
}

/*
    Darkness of the night overlay (0 to NIGHT_ALPHA) for an in-game time of day.
    time, sunrise and sunset are hours (0-24) as Rust+ reports them. The overlay fades in over the
    hour after sunset and out over the hour before sunrise.
*/
export function nightAlpha(time) {
    if (!time || !Number.isFinite(time.time) || !Number.isFinite(time.sunrise) || !Number.isFinite(time.sunset)) {
        return 0;
    }
    const hour = ((time.time % 24) + 24) % 24;
    const { sunrise, sunset } = time;
    if (sunrise >= sunset) return 0; /* Unusual server settings: do not guess. */

    if (hour >= sunrise && hour <= sunset) return 0;
    if (hour > sunset && hour < sunset + 1) return NIGHT_ALPHA * (hour - sunset);
    if (hour < sunrise && hour > sunrise - 1) return NIGHT_ALPHA * (sunrise - hour);
    return NIGHT_ALPHA;
}
