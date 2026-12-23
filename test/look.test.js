/*
    The new look of the WebUI (public/js/look.js, public/look) and the WebUI translations.
*/

const { test } = require('node:test');
const assert = require('node:assert');
const Fs = require('node:fs');
const Path = require('node:path');
const { pathToFileURL } = require('node:url');

const PUBLIC = Path.join(__dirname, '..', 'public');
const load = (file) => import(pathToFileURL(Path.join(PUBLIC, 'js', file)).href);
const read = (file) => Fs.readFileSync(Path.join(PUBLIC, file), 'utf8');

test('the mood follows the game clock and the server\'s own sunrise and sunset', async () => {
    const { moodForTime } = await load('look.js');
    const at = (time, sunrise = 7.5, sunset = 20) => moodForTime({ time, sunrise, sunset });
    assert.strictEqual(at(3), 'night');
    assert.strictEqual(at(7.4), 'night');
    assert.strictEqual(at(7.5), 'golden');
    assert.strictEqual(at(8.6), 'day');
    assert.strictEqual(at(18.4), 'day');
    assert.strictEqual(at(18.5), 'golden');
    assert.strictEqual(at(20), 'night');
    assert.strictEqual(at(9, 10), 'night', 'a server with a late sunrise');
    assert.strictEqual(moodForTime({ time: 12 }), 'day', 'without sunrise and sunset');
    assert.strictEqual(moodForTime(null), null);
    assert.strictEqual(moodForTime({}), null);
});

test('the colours button goes game time, day, night and back', async () => {
    const { nextColours } = await load('look.js');
    assert.deepStrictEqual(['game', 'day', 'night'].map(nextColours), ['day', 'night', 'game']);
    assert.strictEqual(nextColours('something else'), 'game');
});

test('the classic look does not load the new stylesheet, and style.css does not depend on it', () => {
    const html = read('index.html');
    assert.doesNotMatch(html, /^\s*<link[^>]*look\/look\.css/m, 'only written by the script when the look is on');
    assert.match(html, /rpp_look'\) === 'new' && !\/\[\?&\]mode=wall/);
    assert.doesNotMatch(read('style.css'), /RPP Icons|Sofia Sans/);
});

test('every file look.css asks for is there', () => {
    const files = [...read('look/look.css').matchAll(/url\(([^)]+)\)/g)].map(m => m[1]);
    assert.ok(files.length >= 9);
    for (const file of files) assert.ok(Fs.existsSync(Path.join(PUBLIC, 'look', file)), file);
});

test('both WebUI languages have the same texts and the same {placeholders}', async () => {
    const { translations } = await load('translations.js');
    const { en, es } = translations;
    assert.deepStrictEqual(Object.keys(es).sort(), Object.keys(en).sort());
    const holes = (text) => [...text.matchAll(/\{\w+\}/g)].map(m => m[0]).sort();
    for (const key of Object.keys(en)) {
        assert.ok(es[key] && en[key], key);
        assert.deepStrictEqual(holes(es[key]), holes(en[key]), key);
    }
});

test('every text key used in the page and in the panels exists', async () => {
    const { translations } = await load('translations.js');
    const used = new Set();
    for (const m of read('index.html').matchAll(/data-i18n(?:-title|-label|-placeholder)?="([^"]+)"/g)) used.add(m[1]);
    for (const file of ['js/panels/ui.js', 'js/raid-timeline.js', 'js/notifications.js', 'js/switches-modal.js', 'js/trackers-modal.js']) {
        for (const m of read(file).matchAll(/(?:\bt|\.get)\('([a-zA-Z]+\.[\w.]+)'/g)) used.add(m[1]);
    }
    assert.ok(used.size > 100);
    assert.deepStrictEqual([...used].filter(key => !Object.hasOwn(translations.en, key)), []);
});
