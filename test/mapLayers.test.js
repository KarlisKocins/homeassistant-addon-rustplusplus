const { test } = require('node:test');
const assert = require('node:assert');
const Path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(Path.join(__dirname, '..', 'public', 'js', 'map', 'map-layers.js')).href);

test('building-blocked zones: known monuments get a radius, offshore and tunnels none', async () => {
    const { buildingBlockedZones } = await load();
    const zones = buildingBlockedZones([
        { token: 'launchsite', x: 1000, y: 1000 },
        { token: 'gas_station', x: 200, y: 300 },
        { token: 'oil_rig_small', x: 50, y: 50 },
        { token: 'train_tunnel_display_name', x: 10, y: 10 },
        { token: 'gas_station', x: NaN, y: 1 },
        null
    ]);
    assert.deepStrictEqual(zones.map(z => [z.key, z.radius]), [['launch_site', 250], ['gas_station', 50]]);
    assert.deepStrictEqual(buildingBlockedZones(undefined), []);
});

test('heat bins count points per square and drop points outside the map', async () => {
    const { heatBins, heatStrength } = await load();
    const result = heatBins([
        { x: 10, y: 10 }, { x: 40, y: 49 }, { x: 60, y: 10 }, { x: -1, y: 5 }, { x: 5000, y: 5 }, { x: 'a', y: 1 }
    ], 4000, 50);
    assert.strictEqual(result.max, 2);
    const byCentre = Object.fromEntries(result.bins.map(b => [`${b.x},${b.y}`, b.count]));
    assert.deepStrictEqual(byCentre, { '25,25': 2, '75,25': 1 });
    assert.strictEqual(heatStrength(2, 2), 1);
    assert.strictEqual(heatStrength(0, 2), 0);
    assert.strictEqual(heatBins([{ x: 1, y: 1 }], 0).bins.length, 0);
});

test('heat colours stay in range', async () => {
    const { heatColour } = await load();
    for (const kind of ['activity', 'deaths']) {
        for (const s of [-1, 0, 0.5, 1, 2]) {
            for (const c of heatColour(kind, s)) assert.ok(c >= 0 && c <= 255);
        }
    }
});
