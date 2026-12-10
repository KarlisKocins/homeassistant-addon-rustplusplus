/*
    Storage monitor box like the in-game loot window (node --test): src/util/storageView.js,
    src/discordTools/storageCard.js and the icon cache in src/util/itemIcons.js.
*/

const { test } = require('node:test');
const assert = require('node:assert');
const Fs = require('fs');
const Os = require('os');
const Path = require('path');

const StorageView = require('../src/util/storageView.js');
const StorageCard = require('../src/discordTools/storageCard.js');
const ItemIcons = require('../src/util/itemIcons.js');

const C4 = -1252059217;
const ROCKET = -742865266;
const SCRAP = -932201673;
const ITEMS = {
    [C4]: { shortname: 'explosive.timed', name: 'Timed Explosive Charge' },
    [ROCKET]: { shortname: 'ammo.rocket.basic', name: 'Rocket' },
    [SCRAP]: { shortname: 'scrap', name: 'Scrap' }
};
const lookup = (id) => ITEMS[id];
const stack = (itemId, quantity, bp = false) => ({ itemId, quantity, itemIsBlueprint: bp });

test('totals add up stacks and keep blueprints apart', () => {
    const totals = StorageView.totals([stack(C4, 5), stack(C4, 3), stack(C4, 1, true)]);
    assert.deepStrictEqual(totals, { [`${C4}`]: 8, [`${C4}:bp`]: 1 });
});

test('recordChange keeps the last change until the box changes again', () => {
    const key = 'g:s:1';
    StorageView.forget(key);
    assert.deepStrictEqual(StorageView.recordChange(key, [stack(C4, 8)], 100), { changes: {}, changedAt: null });
    const first = StorageView.recordChange(key, [stack(C4, 6), stack(ROCKET, 2)], 200);
    assert.deepStrictEqual(first, { changes: { [`${C4}`]: -2, [`${ROCKET}`]: 2 }, changedAt: 200 });
    /* Same contents again: the badges stay. */
    assert.deepStrictEqual(StorageView.recordChange(key, [stack(ROCKET, 2), stack(C4, 6)], 300), first);
    assert.strictEqual(StorageView.lastChange(key), 200);
});

test('cardData puts a change on the first stack only and lists items taken out entirely', () => {
    const tracked = { changes: { [`${C4}`]: 4, [`${SCRAP}`]: -300 }, changedAt: 50 };
    const data = StorageView.cardData({ capacity: 12, items: [stack(C4, 10), stack(C4, 4), stack(ROCKET, 3)] },
        lookup, tracked);
    assert.strictEqual(data.used, 3);
    assert.deepStrictEqual(data.slots.map(s => s.change), [4, 0, 0]);
    assert.strictEqual(data.slots[0].shortname, 'explosive.timed');
    assert.deepStrictEqual(data.removed, [{ itemId: `${SCRAP}`, shortname: 'scrap', name: 'Scrap', blueprint: false,
        change: -300 }]);
    assert.strictEqual(StorageView.cardData({ capacity: 0, items: [] }, lookup), null);
});

test('cardData caps the slots and counts the rest', () => {
    const items = Array.from({ length: 60 }, () => stack(SCRAP, 1));
    const data = StorageView.cardData({ capacity: 60, items }, lookup);
    assert.strictEqual(data.slots.length, StorageView.MAX_SLOTS);
    assert.strictEqual(data.more, 12);
});

test('slotCount shortens like the game', () => {
    assert.strictEqual(StorageView.slotCount(3400), '3,400');
    assert.strictEqual(StorageView.slotCount(18000), '18k');
    assert.strictEqual(StorageView.slotCount(123456), '123k');
});

test('the card draws a PNG, with a name where an icon is missing', async () => {
    const data = StorageView.cardData({ capacity: 48, items: [stack(C4, 6), stack(ROCKET, 12), stack(C4, 1, true)] },
        lookup, { changes: { [`${C4}`]: -2, [`${SCRAP}`]: -300 }, changedAt: 1 });
    const icons = { 'explosive.timed': null, 'ammo.rocket.basic': null, scrap: null };
    const buffer = await StorageCard.render(data, icons);
    assert.ok(ItemIcons.isPng(buffer));
    /* 4 cells used: 1 row of items plus one empty row. */
    assert.strictEqual(StorageCard.rowCount(data), 2);
});

test('only shortnames from items.json are fetched', () => {
    assert.strictEqual(ItemIcons.isValidShortname('explosive.timed'), true);
    assert.strictEqual(ItemIcons.isValidShortname('../etc/passwd'), false);
    assert.strictEqual(ItemIcons.isValidShortname('not.an.item'), false);
    assert.strictEqual(ItemIcons.isValidShortname('https://example.com/x'), false);
});

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
function response(body, status = 200) {
    return { ok: status === 200, status, headers: { get: () => String(body.length) },
        arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.length) };
}

test('an icon is downloaded once, cached, and not retried soon after a failure', async () => {
    const dir = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'icons-'));
    const urls = [];
    ItemIcons._configure({ cacheDir: dir, fetch: async (url) => {
        urls.push(url);
        return url.includes('explosive.timed') ? response(PNG) : response(Buffer.from('<html>'), 200);
    } });

    /* Bundled icons are served from the add-on without a download. */
    assert.match(await ItemIcons.iconPath('stones'), /resources[/\\]images[/\\]items[/\\]stones\.png$/);

    const [a, b] = await Promise.all([ItemIcons.iconPath('explosive.timed'), ItemIcons.iconPath('explosive.timed')]);
    assert.strictEqual(a, Path.join(dir, 'explosive.timed.png'));
    assert.strictEqual(b, a);
    assert.strictEqual(await ItemIcons.iconPath('explosive.timed'), a);
    assert.deepStrictEqual(urls, [`${ItemIcons.SOURCE}explosive.timed.png`]);

    /* Not a PNG: no file, and no second try right away. */
    assert.strictEqual(await ItemIcons.iconPath('ammo.rocket.basic'), null);
    assert.strictEqual(await ItemIcons.iconPath('ammo.rocket.basic'), null);
    assert.strictEqual(urls.filter(u => u.includes('rocket')).length, 1);
    assert.strictEqual(Fs.existsSync(Path.join(dir, 'ammo.rocket.basic.png')), false);

    assert.strictEqual(await ItemIcons.iconPath('../x'), null);
    Fs.rmSync(dir, { recursive: true, force: true });
});
