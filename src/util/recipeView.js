/*
    What the recipe cards (discordTools/recipeCard.js) show for /craft, /recycle, /research and a
    storage monitor's Recycle button: lists of { itemId, shortname, name, quantity, chance, blueprint }
    for the inputs and the outputs. Pure functions over the RustLabs data the commands already use.
*/

/* `lookup(itemId)` gives { shortname, name } or undefined. */
function entry(lookup, itemId, extra = {}) {
    const info = lookup(`${itemId}`) || {};
    return { itemId: `${itemId}`, shortname: info.shortname || null, name: info.name || `${itemId}`, ...extra };
}

/* craftDetails = [itemId, { name }, { ingredients: [{ id, quantity }], ... }] */
function craft(lookup, craftDetails, quantity) {
    return {
        inputs: craftDetails[2].ingredients.map(i => entry(lookup, i.id, { quantity: i.quantity * quantity })),
        outputs: [entry(lookup, craftDetails[0], { quantity })],
        joiner: '+'
    };
}

/*
    What one recycler gives for `quantity` of an item, like the game's recycler window: items that
    always come out with their total, items that come out by chance with their chance.
    recycleDetails = [itemId, { name }, { recycler: { yield: [{ id, probability, quantity }] }, ... }]
*/
function recycle(lookup, recycleDetails, quantity, recyclerType) {
    const yields = ((recycleDetails[2][recyclerType] || {}).yield) || [];
    return {
        inputs: [entry(lookup, recycleDetails[0], { quantity })],
        outputs: yields.map(y => y.probability !== 1 ?
            entry(lookup, y.id, { quantity: y.quantity, chance: y.probability }) :
            entry(lookup, y.id, { quantity: y.quantity * quantity })),
        joiner: null
    };
}

/* researchDetails = [itemId, { name }, { researchTable: scrap | null, workbench: ... }] */
function research(lookup, researchDetails, scrapId) {
    const inputs = [entry(lookup, researchDetails[0], { quantity: 0 })];
    if (researchDetails[2].researchTable !== null) {
        inputs.push(entry(lookup, scrapId, { quantity: researchDetails[2].researchTable }));
    }
    return {
        inputs,
        outputs: [entry(lookup, researchDetails[0], { quantity: 0, blueprint: true })],
        joiner: '+'
    };
}

/* The result of recycling a box: [{ itemId, quantity }] as outputs only. */
function recycled(lookup, items) {
    return {
        inputs: [],
        outputs: items.map(i => entry(lookup, i.itemId, { quantity: i.quantity })),
        joiner: null
    };
}

module.exports = { craft, recycle, research, recycled };
