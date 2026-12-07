/*
    Living map helpers (public/js/map/living-math.js, an ES module) with node --test.
*/

const { test } = require('node:test');
const assert = require('node:assert');
const Path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(Path.join(__dirname, '..', 'public', 'js', 'map', 'living-math.js')).href);

test('a pin glides between updates and finishes at the new position', async () => {
    const L = await load();
    let m = L.nextMotion(undefined, 100, 100, 0);
    assert.deepStrictEqual(L.positionAt(m, 0), { x: 100, y: 100, done: true });

    m = L.nextMotion(m, 200, 100, 10000);
    assert.strictEqual(m.duration, 10000, 'glide lasts one update interval');
    assert.deepStrictEqual(L.positionAt(m, 15000), { x: 150, y: 100, done: false });
    assert.deepStrictEqual(L.positionAt(m, 20000), { x: 200, y: 100, done: true });
    assert.strictEqual(m.heading, 0, 'moving east');
});

test('a late update starts from where the pin is drawn, never jumping back', async () => {
    const L = await load();
    let m = L.nextMotion(undefined, 0, 0, 0);
    m = L.nextMotion(m, 100, 0, 10000);
    /* The next update arrives half-way through the glide. */
    m = L.nextMotion(m, 100, 100, 15000);
    assert.strictEqual(m.fromX, 50);
    assert.strictEqual(m.fromY, 0);
    assert.ok(Math.abs(m.heading - Math.PI / 2) < 1e-9, 'moving north');
});

test('glides are capped, and teleports, standing still and reduced motion snap', async () => {
    const L = await load();
    let m = L.nextMotion(undefined, 0, 0, 0);
    m = L.nextMotion(m, 10, 0, 60000);
    assert.strictEqual(m.duration, L.MAX_GLIDE_MS);

    const respawn = L.nextMotion(m, 3000, 3000, 70000);
    assert.strictEqual(respawn.duration, 0);
    assert.strictEqual(respawn.fromX, 3000);

    const still = L.nextMotion(respawn, 3000, 3000, 80000);
    assert.strictEqual(still.duration, 0);
    assert.strictEqual(still.heading, respawn.heading, 'keeps the last heading');

    const reduced = L.nextMotion(still, 3050, 3000, 90000, { reduceMotion: true });
    assert.strictEqual(reduced.duration, 0);
});

test('death fade and night tint', async () => {
    const L = await load();
    assert.strictEqual(L.deathAlpha(null, 5), 1);
    assert.strictEqual(L.deathAlpha(1000, 1000), 1);
    assert.ok(Math.abs(L.deathAlpha(1000, 1000 + L.DEATH_FADE_MS) - 0.45) < 1e-9);
    assert.strictEqual(L.deathAlpha(1000, 1001, true), 0.45);

    const t = (time) => ({ time, sunrise: 7.5, sunset: 19.5 });
    assert.strictEqual(L.nightAlpha(t(12)), 0);
    assert.strictEqual(L.nightAlpha(t(2)), L.NIGHT_ALPHA);
    assert.ok(Math.abs(L.nightAlpha(t(20)) - L.NIGHT_ALPHA / 2) < 1e-9, 'dusk');
    assert.ok(Math.abs(L.nightAlpha(t(7)) - L.NIGHT_ALPHA / 2) < 1e-9, 'dawn');
    assert.strictEqual(L.nightAlpha(null), 0);
    assert.strictEqual(L.nightAlpha({ time: 3 }), 0);
});
