/*
    Tool Cupboard upkeep card data and the Discord card image (node --test):
    src/util/upkeepView.js and src/discordTools/upkeepCard.js.
*/

const { test } = require('node:test');
const assert = require('node:assert');
const Fs = require('fs');
const Path = require('path');

const Upkeep = require('../src/util/upkeep.js');
const UpkeepView = require('../src/util/upkeepView.js');
const UpkeepCard = require('../src/discordTools/upkeepCard.js');

const WOOD = -151838493;
const STONE = -2099697608;
const FRAGS = 69511070;
const HQM = 317398316;
const H = 3600;

const items = (a) => [
    { itemId: STONE, quantity: a.stone, itemIsBlueprint: false },
    { itemId: FRAGS, quantity: a.frags, itemIsBlueprint: false },
    { itemId: HQM, quantity: a.hqm, itemIsBlueprint: false },
    { itemId: WOOD, quantity: a.wood, itemIsBlueprint: false }
].filter(e => e.quantity > 0);

/* A base using 230 stone, 127 frags, 1 HQM and 7 wood an hour, seen every 30 minutes for 6 h. */
function tc(t0 = 1_000_000) {
    const rate = { stone: 230, frags: 127, hqm: 1, wood: 7 };
    const amounts = { stone: 6000, frags: 2700, hqm: 30, wood: 220 };
    let history = [];
    let now = t0;
    let expiry = 0;
    for (let i = 0; i <= 12; i++) {
        const runway = Math.min(...Object.keys(rate).map(k => amounts[k] / rate[k])) * H;
        expiry = Math.round(now + runway);
        history = Upkeep.addSnapshot(history, now, expiry, items(amounts));
        for (const k of Object.keys(rate)) amounts[k] -= rate[k] / 2;
        now += H / 2;
    }
    now -= H / 2;
    for (const k of Object.keys(rate)) amounts[k] += rate[k] / 2;
    return { entity: { upkeepHistory: history }, state: { items: items(amounts), expiry, capacity: 24 }, now };
}

test('cardData lists the four resources in the game order with cost per day and time left', () => {
    const { entity, state, now } = tc();
    const data = UpkeepView.cardData(entity, state, now);
    assert.deepStrictEqual(data.items.map(i => i.shortname), ['stones', 'metal.fragments', 'metal.refined', 'wood']);
    assert.strictEqual(data.ratesKnown, true);
    assert.strictEqual(data.decaying, false);
    const perDay = Object.fromEntries(data.items.map(i => [i.shortname, i.perDay]));
    assert.ok(Math.abs(perDay.stones - 230 * 24) <= 24, `stones ${perDay.stones}`);
    assert.ok(Math.abs(perDay['metal.fragments'] - 127 * 24) <= 24, `frags ${perDay['metal.fragments']}`);
    /* Frags last 2700/127 h, the least of all, so they run out first. */
    assert.strictEqual(data.limiting, 'metal.fragments');
    const frags = data.items.find(i => i.shortname === 'metal.fragments');
    assert.ok(Math.abs(frags.hoursLeft - (state.expiry - now) / H) < 0.5);
});

test('cardData: no rates before two hours, null when the TC cannot be read, decaying at expiry 0', () => {
    const state = { items: items({ stone: 100, frags: 0, hqm: 0, wood: 50 }), expiry: 2000, capacity: 24 };
    const learning = UpkeepView.cardData({ upkeepHistory: [] }, state, 1000);
    assert.strictEqual(learning.ratesKnown, false);
    assert.strictEqual(learning.items[0].amount, 100);
    assert.strictEqual(learning.items[0].perDay, null);
    assert.strictEqual(UpkeepView.cardData({}, null, 1000), null);
    assert.strictEqual(UpkeepView.cardData({}, { items: [], expiry: 0, capacity: 0 }, 1000), null);
    assert.strictEqual(UpkeepView.cardData({}, { ...state, expiry: 0 }, 1000).decaying, true);
});

test('protectedFor and count format like the game', () => {
    assert.strictEqual(UpkeepView.protectedFor(55728), '0d 15h 28m 48s');
    assert.strictEqual(UpkeepView.protectedFor(2 * 86400 + 61), '2d 0h 1m 1s');
    assert.strictEqual(UpkeepView.protectedFor(-5), '0d 0h 0m 0s');
    assert.strictEqual(UpkeepView.count(5522), '5,522');
    assert.strictEqual(UpkeepView.count(1234567), '1,234,567');
    assert.strictEqual(UpkeepView.count(15), '15');
});

test('every card item has its icon', () => {
    for (const item of UpkeepView.CARD_ITEMS) {
        const file = Path.join(__dirname, '..', 'src', 'resources', 'images', 'items', `${item.shortname}.png`);
        assert.ok(Fs.existsSync(file), file);
    }
});

test('the Discord card renders a PNG of the card size', async () => {
    const { entity, state, now } = tc();
    const labels = {
        title: 'Cost per 24 hours', contents: 'In the cupboard', protectedFor: 'Protected for {time}',
        lasts: 'lasts {time}', inCupboard: 'in TC {count}', firstOut: 'FIRST OUT', decaying: 'Decaying', learning: 'Learning'
    };
    for (const data of [UpkeepView.cardData(entity, state, now),
        UpkeepView.cardData({ upkeepHistory: [] }, { ...state, expiry: 0 }, now)]) {
        const png = await UpkeepCard.render(data, labels, now);
        assert.deepStrictEqual([...png.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
        assert.strictEqual(png.readUInt32BE(16), UpkeepCard.WIDTH);
        assert.strictEqual(png.readUInt32BE(20), UpkeepCard.HEIGHT);
    }
});
