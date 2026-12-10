/*
    A storage monitor's box for Discord, drawn like the game's loot window: a grid of slots, each
    with the item's icon and amount at the bottom right, "BP" on blueprints, and a green +N / red -N
    in the corner of what changed since the box last changed. Items taken out entirely show as faded
    slots with their -N. Empty slots fill the row; the grid ends one row after the last item.

    Data comes from util/storageView.js, icons from util/itemIcons.js. A slot whose icon can't be
    had shows the item's name instead.
*/

const { Jimp, loadFont, measureText } = require('jimp');
const { SANS_16_WHITE } = require('jimp/fonts');
const { text, textRight, fill, frame } = require('./cardDraw.js');

const StorageView = require('../util/storageView.js');

const COLUMNS = 6;
const SLOT = 92;
const GAP = 6;
const PAD = 12;
const ICON = 70;
const WIDTH = PAD * 2 + COLUMNS * SLOT + (COLUMNS - 1) * GAP;

const COLOR = {
    background: 0x26261fff,
    slot: [58, 58, 51],
    empty: [44, 45, 40],
    count: [255, 255, 255],
    blueprint: [90, 176, 255],
    up: [139, 212, 93],
    down: [255, 107, 91],
    name: [200, 196, 184],
    more: [160, 160, 150]
};

let font = null;
function loadFontOnce() {
    if (!font) font = loadFont(SANS_16_WHITE).catch(e => { font = null; throw e; });
    return font;
}

const iconCache = new Map();
async function loadIcon(path) {
    if (!path) return null;
    if (!iconCache.has(path)) {
        iconCache.set(path, Jimp.read(path).then(icon => {
            icon.resize({ w: ICON, h: ICON });
            return icon;
        }).catch(() => null));
    }
    return iconCache.get(path);
}

/* The item name, cut into at most three short lines, for a slot without an icon. */
function nameLines(small, name) {
    const lines = [];
    let line = '';
    for (const word of String(name).split(/\s+/)) {
        const next = line ? `${line} ${word}` : word;
        if (measureText(small, next) <= SLOT - 10) line = next;
        else {
            if (line) lines.push(line);
            line = word;
        }
    }
    if (line) lines.push(line);
    return lines.slice(0, 3);
}

/* Rows to draw: the used slots and the faded ones, plus one empty row, never more than the box has. */
function rowCount(data) {
    const boxRows = Math.ceil(Math.min(data.capacity, StorageView.MAX_SLOTS) / COLUMNS);
    const filled = data.slots.length + data.removed.length;
    const needed = Math.ceil(filled / COLUMNS) + 1;
    return Math.max(1, Math.min(Math.max(boxRows, Math.ceil(filled / COLUMNS)), needed));
}

function changeText(change) {
    return `${change > 0 ? '+' : '-'}${StorageView.slotCount(Math.abs(change))}`;
}

/*
    PNG buffer of one box. `data` is StorageView.cardData(...), `icons` maps shortname to an icon
    path (or null), `labels` holds { blueprint, more } (more with {count}).
*/
async function render(data, icons, labels = { blueprint: 'BP', more: '+{count} more' }) {
    const small = await loadFontOnce();
    const rows = rowCount(data);
    const moreLine = data.more > 0 ? 26 : 0;
    const height = PAD * 2 + rows * SLOT + (rows - 1) * GAP + moreLine;
    const image = new Jimp({ width: WIDTH, height: height, color: COLOR.background });

    const cells = [
        ...data.slots.map(slot => ({ ...slot, faded: false })),
        ...data.removed.map(slot => ({ ...slot, quantity: 0, faded: true }))
    ];

    for (let index = 0; index < rows * COLUMNS; index++) {
        const x = PAD + (index % COLUMNS) * (SLOT + GAP);
        const y = PAD + Math.floor(index / COLUMNS) * (SLOT + GAP);
        const cell = cells[index];
        if (!cell) {
            fill(image, x, y, SLOT, SLOT, COLOR.empty);
            continue;
        }
        fill(image, x, y, SLOT, SLOT, COLOR.slot);

        const icon = await loadIcon(cell.shortname ? icons[cell.shortname] : null);
        if (icon) {
            const layer = icon.clone();
            if (cell.faded) layer.opacity(0.35);
            image.composite(layer, Math.round(x + (SLOT - ICON) / 2), Math.round(y + (SLOT - ICON) / 2) - 4);
        }
        else {
            const lines = nameLines(small, cell.name);
            lines.forEach((line, i) => text(image, small, line, x + SLOT / 2, y + 24 + i * 18, COLOR.name));
        }

        if (cell.blueprint) text(image, small, labels.blueprint, x + 16, y + 4, COLOR.blueprint);
        if (!cell.faded && !cell.blueprint) {
            textRight(image, small, `x${StorageView.slotCount(cell.quantity)}`, x + SLOT - 5, y + SLOT - 22,
                COLOR.count);
        }
        if (cell.change) {
            const label = changeText(cell.change);
            const color = cell.change > 0 ? COLOR.up : COLOR.down;
            const left = cell.blueprint ? x + 34 : x + 4;
            text(image, small, label, left + measureText(small, label) / 2, y + 4, color);
            if (cell.faded) frame(image, x, y, SLOT, SLOT, COLOR.down, 2);
        }
    }

    if (data.more > 0) {
        text(image, small, labels.more.replace('{count}', data.more), WIDTH / 2, height - PAD - 20, COLOR.more);
    }

    return image.getBuffer('image/png');
}

module.exports = { render, WIDTH, COLUMNS, rowCount };
