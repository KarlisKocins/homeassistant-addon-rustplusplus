/*
    Tool Cupboard upkeep runway and top-up maths (node --test).
*/

const { test } = require('node:test');
const assert = require('node:assert');

const Upkeep = require('../src/util/upkeep.js');

const WOOD = '-151838493';
const STONE = '-2099697608';
const FRAGS = '69511070';
const HQM = '317398316';
const H = 3600;

const items = (wood, stone, frags, hqm = 0) => [
    { itemId: Number(WOOD), quantity: wood, itemIsBlueprint: false },
    { itemId: Number(STONE), quantity: stone, itemIsBlueprint: false },
    { itemId: Number(FRAGS), quantity: frags, itemIsBlueprint: false },
    { itemId: Number(HQM), quantity: hqm, itemIsBlueprint: false }
].filter(e => e.quantity > 0);

/* A base that uses 100 wood, 200 stone and 50 frags an hour, simulated every 30 minutes. */
function simulate(hours, start = { wood: 5000, stone: 6000, frags: 600 }, t0 = 1_000_000) {
    let history = [];
    let amounts = { ...start };
    let now = t0;
    for (let i = 0; i <= hours * 2; i++) {
        const runway = Math.min(amounts.wood / 100, amounts.stone / 200, amounts.frags / 50) * H;
        history = Upkeep.addSnapshot(history, now, Math.round(now + runway), items(amounts.wood, amounts.stone, amounts.frags));
        now += H / 2;
        amounts = { wood: amounts.wood - 50, stone: amounts.stone - 100, frags: amounts.frags - 25 };
    }
    now -= H / 2;
    amounts = { wood: amounts.wood + 50, stone: amounts.stone + 100, frags: amounts.frags + 25 };
    const runway = Math.min(amounts.wood / 100, amounts.stone / 200, amounts.frags / 50) * H;
    return { history, now, amounts, expiry: Math.round(now + runway) };
}

test('amounts count only upkeep resources and skip blueprints', () => {
    const amounts = Upkeep.amountsOf([
        { itemId: Number(WOOD), quantity: 1000 },
        { itemId: Number(WOOD), quantity: 500 },
        { itemId: Number(FRAGS), quantity: 1, itemIsBlueprint: true },
        { itemId: 123, quantity: 9 }
    ]);
    assert.deepStrictEqual(amounts, { [WOOD]: 1500, [STONE]: 0, [FRAGS]: 0, [HQM]: 0 });
});

test('snapshots are at least 10 minutes apart and old ones are dropped', () => {
    let history = Upkeep.addSnapshot([], 0, 100, items(1, 1, 1));
    history = Upkeep.addSnapshot(history, 300, 100, items(1, 1, 1));
    assert.strictEqual(history.length, 1);
    history = Upkeep.addSnapshot(history, 600, 100, items(1, 1, 1));
    assert.strictEqual(history.length, 2);
    history = Upkeep.addSnapshot(history, 600 + 25 * H, 100, items(1, 1, 1));
    assert.strictEqual(history.length, 1, 'snapshots older than 24 hours are gone');
});

test('rates are unknown for the first two hours', () => {
    const run = simulate(1);
    const summary = Upkeep.summarize(run.history, run.now, run.expiry, items(run.amounts.wood, run.amounts.stone, run.amounts.frags));
    assert.strictEqual(summary.ratesKnown, false);
    assert.strictEqual(summary.limiting, null);
    assert.strictEqual(Upkeep.topUp(summary, 24), null);
});

test('rates, limiting resource and top-up from a steady base', () => {
    const run = simulate(4);
    const summary = Upkeep.summarize(run.history, run.now, run.expiry, items(run.amounts.wood, run.amounts.stone, run.amounts.frags));
    assert.strictEqual(summary.ratesKnown, true);
    assert.deepStrictEqual(summary.perDay, { [WOOD]: 2400, [STONE]: 4800, [FRAGS]: 1200, [HQM]: 0 });
    assert.strictEqual(summary.limiting, FRAGS, 'frags run out first');

    const need = Upkeep.topUp(summary, 72);
    assert.deepStrictEqual(Object.keys(need).sort(), [FRAGS, STONE, WOOD].sort());
    assert.strictEqual(need[FRAGS], 3600 - run.amounts.frags);
    assert.strictEqual(need[WOOD], 7200 - run.amounts.wood);
});

test('taking resources out of the TC does not inflate the rate beyond the runway bound', () => {
    const run = simulate(4);
    /* Someone takes 3000 wood out between the last two snapshots. */
    const last = run.history[run.history.length - 1];
    last.amounts[WOOD] -= 3000;
    const summary = Upkeep.summarize(run.history, run.now, run.expiry, items(last.amounts[WOOD], run.amounts.stone, run.amounts.frags));
    /* Without the bound this would be well over 400 an hour. */
    const woodPerHour = summary.perDay[WOOD] / 24;
    assert.ok(woodPerHour <= last.amounts[WOOD] / ((run.expiry - run.now) / H) + 1, `wood ${woodPerHour}/h is bounded`);
});

test('alert levels fire once each and re-arm after a refill', () => {
    let state = Upkeep.alertLevel(30 * H, 1, null);
    assert.deepStrictEqual(state, { alert: null, level: null });
    state = Upkeep.alertLevel(23 * H, 1, state.level);
    assert.deepStrictEqual(state, { alert: 24, level: 24 });
    state = Upkeep.alertLevel(20 * H, 1, state.level);
    assert.strictEqual(state.alert, null, 'no repeat');
    state = Upkeep.alertLevel(5 * H, 1, state.level);
    assert.deepStrictEqual(state, { alert: 6, level: 6 });
    state = Upkeep.alertLevel(7 * H, 1, state.level);
    assert.deepStrictEqual(state, { alert: null, level: 6 }, 'small refill keeps the level');
    state = Upkeep.alertLevel(20 * H, 1, state.level);
    assert.deepStrictEqual(state, { alert: null, level: 24 }, 'refill to 20h re-arms the 6h alert');
    state = Upkeep.alertLevel(5 * H, 1, state.level);
    assert.strictEqual(state.alert, 6);
    state = Upkeep.alertLevel(40 * H, 1, state.level);
    assert.deepStrictEqual(state, { alert: null, level: null });
    assert.deepStrictEqual(Upkeep.alertLevel(0, 0, 24), { alert: null, level: 24 }, 'decaying is handled elsewhere');
});

test('parseDuration', () => {
    assert.strictEqual(Upkeep.parseDuration('3d'), 72);
    assert.strictEqual(Upkeep.parseDuration('36h'), 36);
    assert.strictEqual(Upkeep.parseDuration('2'), 48);
    assert.strictEqual(Upkeep.parseDuration(' 1 D '), 24);
    assert.strictEqual(Upkeep.parseDuration('15d'), null);
    assert.strictEqual(Upkeep.parseDuration('0'), null);
    assert.strictEqual(Upkeep.parseDuration('abc'), null);
});

test('!upkeep lines: runway, first resource out and top-up', () => {
    const en = require('../src/languages/en.json');
    const UpkeepReport = require('../src/util/upkeepReport.js');
    const run = simulate(4);
    const tcItems = items(run.amounts.wood, run.amounts.stone, run.amounts.frags);
    const instance = {
        serverList: {
            s: {
                storageMonitors: {
                    7: { name: 'Main', type: 'toolCupboard', reachable: true, upkeepHistory: run.history },
                    8: { name: 'Box', type: 'largeWoodBox', reachable: true },
                    9: { name: 'Old', type: 'toolCupboard', reachable: false }
                }
            }
        }
    };
    const client = {
        getInstance: () => instance,
        intlGet: (g, key, vars = {}) => en[key].replace(/\{(\w+)\}/g, (m, n) => `${vars[n]}`),
        items: { getName: (id) => ({ [WOOD]: 'Wood', [STONE]: 'Stones', [FRAGS]: 'Metal Fragments' }[id]) }
    };
    const rustplus = { guildId: 'g', serverId: 's', storageMonitors: { 7: { items: tcItems, expiry: run.expiry, capacity: 24 } } };

    const plain = UpkeepReport.inGameLines(client, rustplus, null, run.now);
    assert.strictEqual(plain.length, 1, 'only reachable Tool Cupboards');
    assert.match(plain[0], /^Main: 8h left, Metal Fragments runs out first$/);

    const topUp = UpkeepReport.inGameLines(client, rustplus, 72, run.now);
    assert.match(topUp[0], /For 3d add \+\d+ Wood, \+\d+ Stones, \+\d+ Metal Fragments$/);

    rustplus.storageMonitors[7].expiry = 0;
    assert.deepStrictEqual(UpkeepReport.inGameLines(client, rustplus, null, run.now), ['Main: DECAYING']);
});
