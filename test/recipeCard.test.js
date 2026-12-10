/*
    Recipe cards for /craft, /recycle, /research and the storage monitor Recycle button (node --test):
    src/util/recipeView.js and src/discordTools/recipeCard.js.
*/

const { test } = require('node:test');
const assert = require('node:assert');

const RecipeView = require('../src/util/recipeView.js');
const RecipeCard = require('../src/discordTools/recipeCard.js');
const ItemIcons = require('../src/util/itemIcons.js');

const ITEMS = {
    1: { shortname: 'metalpipe', name: 'Metal Pipe' },
    2: { shortname: 'gunpowder', name: 'Gun Powder' },
    3: { shortname: 'ammo.rocket.basic', name: 'Rocket' },
    4: { shortname: 'gears', name: 'Gears' },
    5: { shortname: 'scrap', name: 'Scrap' },
    6: { shortname: 'techparts', name: 'Tech Trash' }
};
const lookup = (id) => ITEMS[id];

test('craft multiplies the ingredients and outputs the item', () => {
    const data = RecipeView.craft(lookup, [3, { name: 'Rocket' }, {
        ingredients: [{ id: 1, quantity: 2 }, { id: 2, quantity: 10 }]
    }], 4);
    assert.deepStrictEqual(data.inputs.map(i => [i.shortname, i.quantity]), [['metalpipe', 8], ['gunpowder', 40]]);
    assert.deepStrictEqual(data.outputs.map(i => [i.shortname, i.quantity]), [['ammo.rocket.basic', 4]]);
});

test('recycle multiplies sure yields and keeps chances per recycle', () => {
    const data = RecipeView.recycle(lookup, [4, { name: 'Gears' }, {
        recycler: { yield: [{ id: 5, probability: 1, quantity: 10 }, { id: 6, probability: 0.4, quantity: 1 }] }
    }], 10, 'recycler');
    assert.deepStrictEqual(data.inputs.map(i => i.quantity), [10]);
    assert.deepStrictEqual(data.outputs.map(o => [o.shortname, o.quantity, o.chance]),
        [['scrap', 100, undefined], ['techparts', 1, 0.4]]);
    assert.deepStrictEqual(RecipeView.recycle(lookup, [4, {}, {}], 1, 'shredder').outputs, []);
});

test('research shows the item, its scrap and the blueprint', () => {
    const data = RecipeView.research(lookup, [3, { name: 'Rocket' }, { researchTable: 125, workbench: null }], 5);
    assert.deepStrictEqual(data.inputs.map(i => [i.shortname, i.quantity]), [['ammo.rocket.basic', 0], ['scrap', 125]]);
    assert.strictEqual(data.outputs[0].blueprint, true);
});

test('unknown items keep their id as the name', () => {
    const data = RecipeView.recycled(lookup, [{ itemId: 999, quantity: 3 }]);
    assert.deepStrictEqual(data.outputs[0], { itemId: '999', shortname: null, name: '999', quantity: 3 });
});

test('amounts read like the game', () => {
    assert.strictEqual(RecipeCard.amountText({ quantity: 40 }), 'x40');
    assert.strictEqual(RecipeCard.amountText({ quantity: 1, chance: 0.4 }), '40%');
    assert.strictEqual(RecipeCard.amountText({ quantity: 0, blueprint: true }), '');
});

test('the layout wraps long recipes into an input row and output rows', () => {
    const tile = { name: 'x', quantity: 1 };
    assert.strictEqual(RecipeCard.layout([tile, tile], [tile]).length, 1);
    const rows = RecipeCard.layout([tile, tile], Array(8).fill(tile));
    assert.deepStrictEqual(rows.map(r => [r.entries.length, r.outputs.length]), [[2, 0], [0, 6], [0, 2]]);
    assert.strictEqual(rows[1].arrowFirst, true);
    assert.deepStrictEqual(RecipeCard.layout([], Array(8).fill(tile)).map(r => r.outputs.length), [6, 2]);
});

test('the card draws a PNG without icons too', async () => {
    const data = RecipeView.recycle(lookup, [4, {}, {
        recycler: { yield: [{ id: 5, probability: 1, quantity: 10 }, { id: 6, probability: 0.4, quantity: 1 }] }
    }], 2, 'recycler');
    const buffer = await RecipeCard.render({ ...data,
        inputs: data.inputs.map(e => ({ ...e, icon: null })), outputs: data.outputs.map(e => ({ ...e, icon: null })) });
    assert.ok(ItemIcons.isPng(buffer));
});
