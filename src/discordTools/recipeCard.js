/*
    Recipe cards for Discord, drawn with Rust's item icons in the style of the loot window:

        /craft      [pipe x8] + [gun powder x40] + [explosives x40]  ->  [rocket x4]
        /recycle    [gears x10]  ->  [scrap x100] [metal fragments x130]
        /research   [rocket launcher] + [scrap x500]  ->  [rocket launcher BP]

    Each tile has the icon, the amount at the bottom right (or a chance like "40%"), and the item's
    name under it. When everything fits in one row it is drawn as "inputs -> outputs"; otherwise the
    inputs and the outputs get a row each, with the arrow at the start of the second row.

    Icons come from util/itemIcons.js; a tile without one shows the name in the tile.
*/

const { Jimp, loadFont, measureText } = require('jimp');
const { SANS_16_WHITE, SANS_32_WHITE } = require('jimp/fonts');
const { text, textRight, fill } = require('./cardDraw.js');

const StorageView = require('../util/storageView.js');

const TILE = 84;
const ICON = 64;
const STEP = 112;
const PAD = 16;
const OP = 28;
const PER_ROW = 6;
const LABEL = 40;

const COLOR = {
    background: 0x26261fff,
    tile: [58, 58, 51],
    output: [66, 72, 52],
    count: [255, 255, 255],
    name: [200, 196, 184],
    op: [150, 150, 140],
    blueprint: [90, 176, 255],
    chance: [240, 197, 65]
};

let fonts = null;
function loadFonts() {
    if (!fonts) {
        fonts = Promise.all([loadFont(SANS_16_WHITE), loadFont(SANS_32_WHITE)])
            .then(([small, large]) => ({ small, large }))
            .catch(e => { fonts = null; throw e; });
    }
    return fonts;
}

const iconCache = new Map();
function loadIcon(path) {
    if (!path) return Promise.resolve(null);
    if (!iconCache.has(path)) {
        iconCache.set(path, Jimp.read(path).then(icon => {
            icon.resize({ w: ICON, h: ICON });
            return icon;
        }).catch(() => null));
    }
    return iconCache.get(path);
}

/* At most two lines of the name, cut to the tile's width. */
function nameLines(font, name, width) {
    const lines = [];
    let line = '';
    for (const word of String(name).split(/\s+/)) {
        const next = line ? `${line} ${word}` : word;
        if (measureText(font, next) <= width) line = next;
        else {
            if (line) lines.push(line);
            line = word;
        }
    }
    if (line) lines.push(line);
    if (lines.length > 2) {
        lines.length = 2;
        while (lines[1].length > 1 && measureText(font, `${lines[1]}...`) > width) lines[1] = lines[1].slice(0, -1);
        lines[1] += '...';
    }
    return lines;
}

/* The amount shown in a tile: "x40", a chance like "40%", or nothing for a blueprint. */
function amountText(entry) {
    if (entry.chance !== undefined && entry.chance !== null && entry.chance < 1) {
        return `${Math.round(entry.chance * 100)}%`;
    }
    if (!entry.quantity) return '';
    return `x${StorageView.slotCount(entry.quantity)}`;
}

/* Rows of entries: one row "inputs -> outputs" when they fit, else a row for each (outputs wrapped). */
function layout(inputs, outputs) {
    if (inputs.length + outputs.length <= PER_ROW) return [{ entries: inputs, outputs }];
    if (inputs.length === 0) {
        const rows = [];
        for (let i = 0; i < outputs.length; i += PER_ROW) rows.push({ entries: [], outputs: outputs.slice(i, i + PER_ROW) });
        return rows;
    }
    const rows = [];
    for (let i = 0; i < inputs.length; i += PER_ROW) rows.push({ entries: inputs.slice(i, i + PER_ROW), outputs: [] });
    for (let i = 0; i < outputs.length; i += PER_ROW) {
        rows.push({ entries: [], outputs: outputs.slice(i, i + PER_ROW), arrowFirst: i === 0, indent: i > 0 });
    }
    return rows;
}

function rowWidth(row) {
    const tiles = row.entries.length + row.outputs.length;
    const arrow = row.outputs.length > 0 && (row.entries.length > 0 || row.arrowFirst || row.indent) ? OP : 0;
    return tiles * STEP + arrow;
}

async function drawTile(image, fontsSet, entry, x, y, output) {
    const { small } = fontsSet;
    fill(image, x, y, TILE, TILE, output ? COLOR.output : COLOR.tile);
    const icon = await loadIcon(entry.icon);
    if (icon) {
        image.composite(icon, Math.round(x + (TILE - ICON) / 2), Math.round(y + (TILE - ICON) / 2) - 4);
    }
    else {
        nameLines(small, entry.name, TILE - 8).forEach((line, i) =>
            text(image, small, line, x + TILE / 2, y + 18 + i * 18, COLOR.name));
    }
    if (entry.blueprint) text(image, small, 'BP', x + 16, y + 4, COLOR.blueprint);
    const amount = amountText(entry);
    if (amount) {
        const chance = amount.endsWith('%');
        textRight(image, small, amount, x + TILE - 5, y + TILE - 22, chance ? COLOR.chance : COLOR.count);
    }
    nameLines(small, entry.name, STEP - 6).forEach((line, i) =>
        text(image, small, line, x + TILE / 2, y + TILE + 4 + i * 17, COLOR.name));
}

/* A right-pointing arrow centred on (cx, cy). */
function arrow(image, cx, cy) {
    fill(image, cx - 12, cy - 2, 14, 5, COLOR.op);
    for (let i = 0; i < 9; i++) fill(image, cx + 2 + i, cy - 8 + i, 1, 17 - 2 * i, COLOR.op);
}

/*
    PNG buffer. `inputs` and `outputs` are lists of { name, icon (file path or null), quantity,
    chance (0-1, optional), blueprint (optional) }. `joiner` goes between inputs ("+" by default).
*/
async function render({ inputs, outputs, joiner = '+' }) {
    const fontsSet = await loadFonts();
    const { large } = fontsSet;
    const rows = layout(inputs, outputs);
    const width = Math.max(...rows.map(rowWidth)) + PAD * 2 - (STEP - TILE);
    const rowHeight = TILE + LABEL;
    const height = PAD * 2 + rows.length * rowHeight + (rows.length - 1) * 10;
    const image = new Jimp({ width: Math.max(width, 200), height, color: COLOR.background });

    for (const [r, row] of rows.entries()) {
        const y = PAD + r * (rowHeight + 10);
        let x = PAD;
        if (row.arrowFirst) {
            arrow(image, x + OP / 2 - 6, y + TILE / 2);
            x += OP;
        }
        else if (row.indent) x += OP;
        for (const [i, entry] of row.entries.entries()) {
            await drawTile(image, fontsSet, entry, x, y, false);
            x += STEP;
            if (i < row.entries.length - 1 && joiner) {
                text(image, large, joiner, x - (STEP - TILE) / 2, y + TILE / 2 - 18, COLOR.op);
            }
        }
        if (row.entries.length > 0 && row.outputs.length > 0) {
            arrow(image, x, y + TILE / 2);
            x += OP;
        }
        for (const entry of row.outputs) {
            await drawTile(image, fontsSet, entry, x, y, true);
            x += STEP;
        }
    }
    return image.getBuffer('image/png');
}

module.exports = { render, layout, amountText };
