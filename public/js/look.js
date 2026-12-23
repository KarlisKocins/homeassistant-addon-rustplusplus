/*
    The two looks of the WebUI and the colours of the new one.

    - Look: 'new' or 'classic', per browser. The first script in index.html reads it before the page is
      drawn and loads look/look.css for the new look; changing it reloads the page.
    - Colours of the new look: 'game' follows the in-game time (day, golden, night); 'day' and 'night'
      keep one of them. The mood is data-mood on <html>.
*/

const LOOK_KEY = 'rpp_look';
const COLOURS_KEY = 'rpp_colours';
const MOOD_KEY = 'rpp_mood';
export const COLOURS = ['game', 'day', 'night'];

/* Real hours around sunrise and sunset, in in-game hours */
const AFTER_SUNRISE = 1;
const BEFORE_SUNSET = 1.5;

/* The mood for the game clock ({ time, sunrise, sunset } in hours); null when it is not known. */
export function moodForTime(clock) {
    if (!clock || !Number.isFinite(clock.time)) return null;
    const sunrise = Number.isFinite(clock.sunrise) ? clock.sunrise : 7;
    const sunset = Number.isFinite(clock.sunset) ? clock.sunset : 20;
    if (clock.time < sunrise || clock.time >= sunset) return 'night';
    if (clock.time < sunrise + AFTER_SUNRISE || clock.time >= sunset - BEFORE_SUNSET) return 'golden';
    return 'day';
}

export function nextColours(current) {
    return COLOURS[(COLOURS.indexOf(current) + 1) % COLOURS.length];
}

function stored(key) {
    try { return localStorage.getItem(key); }
    catch { return null; }
}

function store(key, value) {
    try { localStorage.setItem(key, value); }
    catch { /* private window: the choice lasts until the page is closed */ }
}

const root = typeof document === 'undefined' ? null : document.documentElement;
let clock = null;

export function isNewLook() {
    return Boolean(root) && root.dataset.look === 'new';
}

export function currentColours() {
    const saved = stored(COLOURS_KEY);
    return COLOURS.includes(saved) ? saved : 'game';
}

function applyMood() {
    if (!isNewLook()) return;
    const colours = currentColours();
    const mood = colours === 'game' ? (moodForTime(clock) || stored(MOOD_KEY) || 'golden') : colours;
    root.dataset.colours = colours;
    if (root.dataset.mood !== mood) root.dataset.mood = mood;
    /* style.css has a light theme; the day colours build on it */
    root.dataset.theme = mood === 'day' ? 'light' : 'dark';
    store(MOOD_KEY, mood);
    for (const button of document.querySelectorAll('[data-colours-choice]')) {
        button.setAttribute('aria-pressed', String(button.dataset.coloursChoice === colours));
    }
}

/* Called with the game clock on every server update */
export function updateMood(time) {
    clock = time || null;
    applyMood();
}

export function setColours(colours) {
    store(COLOURS_KEY, colours);
    applyMood();
}

export function setLook(look) {
    if ((look === 'new') === isNewLook()) return;
    store(LOOK_KEY, look);
    window.location.reload();
}

function init() {
    for (const button of document.querySelectorAll('[data-look-choice]')) {
        button.setAttribute('aria-pressed', String((button.dataset.lookChoice === 'new') === isNewLook()));
        button.addEventListener('click', () => setLook(button.dataset.lookChoice));
    }
    for (const button of document.querySelectorAll('[data-colours-choice]')) {
        button.addEventListener('click', () => setColours(button.dataset.coloursChoice));
    }
    document.getElementById('tryLookBtn')?.addEventListener('click', () => setLook('new'));
    applyMood();
}

if (root) init();
