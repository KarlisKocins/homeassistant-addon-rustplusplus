/*
    Monument icons (public/js/map/monument-icons.js, an ES module) used by the WebUI and Discord maps.
*/

const { test } = require('node:test');
const assert = require('node:assert');
const Fs = require('node:fs');
const Path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = Path.join(__dirname, '..');
const load = () => import(pathToFileURL(Path.join(ROOT, 'public', 'js', 'map', 'monument-icons.js')).href);

/* Tokens the Discord map knows (monumentInfo in src/structures/Map.js) */
function discordTokens() {
    const src = Fs.readFileSync(Path.join(ROOT, 'src', 'structures', 'Map.js'), 'utf8');
    const block = src.slice(src.indexOf('this._monumentInfo = {'), src.indexOf('this.resetImageAndMeta();'));
    return [...block.matchAll(/^ {12}(\w+): \{/gm)].map(m => m[1]);
}

/* Tokens the WebUI knows (monumentNames in public/app.js) */
function webTokens() {
    const src = Fs.readFileSync(Path.join(ROOT, 'public', 'app.js'), 'utf8');
    const block = src.slice(src.indexOf('this.monumentNames = {'));
    return [...block.slice(0, block.indexOf('};')).matchAll(/^ {12}'(\w+)': \{/gm)].map(m => m[1]);
}

test('every monument token the maps know gets its own icon, not the fallback pin', async () => {
    const { iconKeyForToken } = await load();
    const tokens = [...discordTokens(), ...webTokens()];
    assert.ok(tokens.length > 100, `found ${tokens.length} tokens`);
    const fallback = tokens.filter(t => iconKeyForToken(t) === 'monument');
    assert.deepStrictEqual(fallback, []);
});

test('tokens that share words map to the right icon', async () => {
    const { iconKeyForToken } = await load();
    const cases = {
        outpost: 'outpost',
        mining_outpost_display_name: 'mining_outpost',
        AbandonedMilitaryBase: 'military_base',
        military_tunnels_display_name: 'military_tunnels',
        large_fishing_village_display_name: 'large_fishing_village',
        fishing_village_display_name: 'fishing_village',
        large_oil_rig: 'large_oil_rig',
        oil_rig_small: 'small_oil_rig',
        mining_quarry_sulfur_display_name: 'sulfur_quarry',
        mining_quarry_hqm_display_name: 'hqm_quarry',
        mining_quarry_stone_display_name: 'stone_quarry',
        stables_a: 'ranch',
        stables_b: 'large_barn',
        train_tunnel_link_display_name: 'train_tunnel',
        train_yard_display_name: 'train_yard',
        'assets/bundled/prefabs/autospawn/monument/underwater_lab/underwater_lab_c.prefab': 'underwater_lab',
        'Water Treatment Plant': 'water_treatment',
        swamp_c: 'cabins',
        something_new: 'monument',
        '': 'monument'
    };
    for (const [token, key] of Object.entries(cases)) assert.strictEqual(iconKeyForToken(token), key, token);
});

test('every icon has a PNG for the Discord map, and there are no stale PNGs', async () => {
    const { MONUMENT_ICONS } = await load();
    const dir = Path.join(ROOT, 'src', 'resources', 'images', 'monuments');
    const pngs = Fs.readdirSync(dir).filter(f => f.endsWith('.png')).map(f => f.slice(0, -4)).sort();
    assert.deepStrictEqual(pngs, Object.keys(MONUMENT_ICONS).sort());
});

test('icons are self-contained SVG on a disc', async () => {
    const { MONUMENT_ICONS, monumentSvg } = await load();
    for (const key of Object.keys(MONUMENT_ICONS)) {
        const svg = monumentSvg(key, 40);
        assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="40" height="40"/);
        assert.match(svg, /<circle cx="32" cy="32"/);
        assert.doesNotMatch(svg, /href|<image|url\(/, `${key} pulls in nothing external`);
        assert.ok(MONUMENT_ICONS[key].name, `${key} has a name`);
    }
    assert.strictEqual(monumentSvg('no_such_icon'), monumentSvg('monument'));
});
