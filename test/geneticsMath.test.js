/*
    Genetics lab rules and solver (public/js/genetics-math.js, an ES module) with node --test.
*/

const { test } = require('node:test');
const assert = require('node:assert');
const Path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(Path.join(__dirname, '..', 'public', 'js', 'genetics-math.js')).href);

test('gene text is cleaned up and invalid clones are reported', async () => {
    const G = await load();
    assert.strictEqual(G.parseGenes('gg-yy yh'), 'GGYYYH');
    assert.strictEqual(G.parseGenes('GGYYY'), null);
    assert.strictEqual(G.parseGenes('GGYYYZ'), null);
    const { clones, invalid } = G.parseCloneList('GGYYYH\nxxwwhh, ggyyyh\nnope\nGYGYGY YGYGYG');
    assert.deepStrictEqual(clones, ['GGYYYH', 'XXWWHH', 'GYGYGY', 'YGYGYG']);
    assert.deepStrictEqual(invalid, ['nope']);
    assert.strictEqual(G.parseTarget('ggg yy*'), 'GGGYY?');
    assert.strictEqual(G.parseTarget(''), '');
    assert.strictEqual(G.parseTarget('GGG'), null);
});

test('red genes outweigh one green gene but not two', async () => {
    const G = await load();
    /* Slot 0: W (1.0) vs G (0.6) -> W. Slot 1: G+G (1.2) vs W (1.0) -> G. */
    const { outcomes } = G.crossbreed(['WGGGGG', 'GGGGGG', 'GWGGGG'], null);
    assert.strictEqual(outcomes.length, 1);
    assert.strictEqual(outcomes[0].genes, 'GGGGGG');

    const single = G.crossbreed(['WYYYYY', 'GYYYYY'], null);
    assert.strictEqual(single.outcomes[0].genes, 'WYYYYY');
});

test('ties split the chance evenly', async () => {
    const G = await load();
    const { outcomes, slots } = G.crossbreed(['GGGGGG', 'YGGGGG'], null);
    assert.strictEqual(slots[0].tie, true);
    assert.deepStrictEqual(outcomes.map(o => [o.genes, o.chance]), [['GGGGGG', 0.5], ['YGGGGG', 0.5]]);
});

test('the centre keeps a gene that weighs at least the winning total', async () => {
    const G = await load();
    /* One neighbour: every slot total is 0.6, so the centre's red genes (1.0) stay
       and its green genes (0.6) tie the total and also stay. */
    const kept = G.crossbreed(['GGGYYY'], 'XWHHHH');
    assert.strictEqual(kept.outcomes[0].genes, 'XWHHHH');
    /* Two matching neighbours (1.2) beat any centre gene. */
    const replaced = G.crossbreed(['GGGYYY', 'GGGYYY'], 'XWHHHH');
    assert.strictEqual(replaced.outcomes[0].genes, 'GGGYYY');
});

test('solver finds a guaranteed GGGYYY from three clones', async () => {
    const G = await load();
    const clones = ['GGXYYY', 'XGGYYY', 'GXGYYY', 'WWWWWW'];
    const { results } = G.solve(clones, { target: 'GGGYYY', maxNeighbours: 3 });
    assert.ok(results.length > 0);
    const best = results[0];
    assert.strictEqual(best.hit, 1);
    assert.strictEqual(best.outcomes[0].genes, 'GGGYYY');
    assert.strictEqual(best.neighbours.length, 3);
});

test('best mode ranks by expected score and skips copies of owned clones', async () => {
    const G = await load();
    const { results } = G.solve(['GGGYYX', 'GGGYYX', 'XGGYYY', 'GGXYYY'], { maxNeighbours: 4 });
    assert.ok(results.length > 0);
    for (let i = 1; i < results.length; i++) {
        assert.ok(results[i - 1].expected >= results[i].expected - 1e-9);
    }
    assert.ok(!results.some(r => r.outcomes.length === 1 && r.outcomes[0].genes === 'GGGYYX'));
    assert.ok(results.every(r => r.expected > G.scoreGenes('GGGYYX')), 'only results that beat the best owned clone');
});

test('two generations can beat one by breeding an intermediate first', async () => {
    const G = await load();
    const clones = ['GYGYHG', 'WYWGYG', 'XGHHYG', 'GYHHYX', 'HYGGGY'];
    const one = G.solve(clones, { maxNeighbours: 3, generations: 1 });
    const two = G.solve(clones, { maxNeighbours: 3, generations: 2 });
    const best = two.results[0];
    assert.strictEqual(one.results.length, 0, 'one generation cannot beat the best owned clone (HYGGGY)');
    assert.ok(best.expected > G.scoreGenes('HYGGGY'));
    assert.strictEqual(best.generation, 2);
    assert.strictEqual(best.steps.length, 1);
    const step = best.steps[0];
    /* The intermediate really comes out of its own planter. */
    assert.strictEqual(G.crossbreed(step.neighbours, step.center).outcomes[0].genes, step.genes);
    assert.ok([...best.neighbours, best.center].includes(step.genes));
});

test('planter layout puts parents around the centre', async () => {
    const G = await load();
    const cells = G.planterLayout(['GGGGGG', 'YYYYYY', 'HHHHHH'], null);
    assert.strictEqual(cells.length, 9);
    assert.strictEqual(cells[4].role, 'center');
    assert.deepStrictEqual([1, 3, 5].map(i => cells[i].genes), ['GGGGGG', 'YYYYYY', 'HHHHHH']);
    assert.strictEqual(cells[0], null);
});

test('goal presets count genes in any order', async () => {
    const G = await load();
    const clones = ['GGXYYY', 'XGGYYY', 'GXGYYY', 'YYYHWW'];
    const { results } = G.solve(clones, { counts: G.GOAL_PRESETS['3G3Y'], maxNeighbours: 3 });
    assert.ok(results.length > 0);
    assert.strictEqual(results[0].hit, 1);
    assert.ok(G.meetsCounts(results[0].outcomes[0].genes, { G: 3, Y: 3 }));
    assert.strictEqual(results[0].ownedUsed, 3);
    assert.strictEqual(results[0].plants, 4, 'three parents and the centre');
});

test('three generations list helper planters deepest first', async () => {
    const G = await load();
    const clones = ['GYGYHG', 'WYWGYG', 'XGHHYG', 'GYHHYX', 'HYGGGY'];
    const two = G.solve(clones, { maxNeighbours: 3, generations: 2 });
    const three = G.solve(clones, { maxNeighbours: 3, generations: 3 });
    assert.ok(three.results[0].expected >= two.results[0].expected);
    for (const r of three.results) {
        assert.strictEqual(r.generation, r.steps.length ? 1 + Math.max(...r.steps.map(s => s.generation)) : 1);
        const made = new Set(clones);
        for (const st of r.steps) {
            for (const g of [...st.neighbours, st.center].filter(Boolean)) assert.ok(made.has(g), `${g} is owned or made earlier`);
            assert.strictEqual(G.crossbreed(st.neighbours, st.center).outcomes[0].genes, st.genes);
            made.add(st.genes);
        }
        for (const g of [...r.neighbours, r.center].filter(Boolean)) assert.ok(made.has(g));
    }
});
