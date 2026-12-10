/*
    The Tool Cupboard upkeep card for Discord: a PNG drawn like the game's own TC panel.

        Used per 24 hours
        [stones] [frags] [HQM] [wood]
         x5,522   x3,045  x15   x173
         in TC 5,330 ...
         lasts 23h ...
        Protected for 0d 15h 28m 48s

    Each resource has a tile in its own colour (UpkeepView.CARD_ITEMS). The one that runs out first
    gets a gold frame and a "FIRST OUT" tab, and the others are dimmed a little. While the cost is still being learned the
    counts show what is in the cupboard instead, with a note. Data comes from util/upkeepView.js.
*/

const Path = require('path');
const { Jimp, loadFont, measureText } = require('jimp');
const { SANS_16_WHITE, SANS_32_WHITE } = require('jimp/fonts');

const UpkeepView = require('../util/upkeepView.js');

const WIDTH = 600;
const HEIGHT = 318;
const ICON = 84;
const ITEM_DIR = Path.join(__dirname, '..', 'resources', 'images', 'items');

const COLOR = {
    background: 0x22221fff,
    title: [207, 202, 189],
    count: [216, 211, 198],
    limiting: [240, 178, 50],
    tile: [18, 19, 17],
    badgeText: [20, 18, 10],
    note: [139, 143, 134],
    protected: [155, 197, 61],
    low: [240, 178, 50],
    decaying: [229, 83, 75]
};

let assets = null;

function loadAssets() {
    if (!assets) {
        assets = (async () => {
            const [small, large] = await Promise.all([loadFont(SANS_16_WHITE), loadFont(SANS_32_WHITE)]);
            const icons = {};
            for (const item of UpkeepView.CARD_ITEMS) {
                const icon = await Jimp.read(Path.join(ITEM_DIR, `${item.shortname}.png`));
                icon.resize({ w: ICON, h: ICON });
                icons[item.shortname] = icon;
            }
            return { small, large, icons };
        })().catch(e => {
            assets = null;
            throw e;
        });
    }
    return assets;
}

/* White bitmap-font text, tinted, centred on `cx`. */
function text(image, font, value, cx, y, rgb) {
    const width = measureText(font, value);
    const layer = new Jimp({ width: width + 4, height: font.common.lineHeight + 4, color: 0x00000000 });
    layer.print({ font, x: 2, y: 2, text: value });
    layer.scan(0, 0, layer.width, layer.height, function (x, y, idx) {
        const data = this.bitmap.data;
        data[idx] = data[idx] * rgb[0] / 255;
        data[idx + 1] = data[idx + 1] * rgb[1] / 255;
        data[idx + 2] = data[idx + 2] * rgb[2] / 255;
    });
    image.composite(layer, Math.round(cx - width / 2) - 2, y - 2);
}

function rgbOf(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/* Paints a rectangle with `rgb` at `alpha` (0-1) over what is there. */
function fill(image, x, y, w, h, rgb, alpha = 1) {
    image.scan(Math.round(x), Math.round(y), Math.round(w), Math.round(h), function (px, py, idx) {
        const data = this.bitmap.data;
        for (let c = 0; c < 3; c++) data[idx + c] = Math.round(data[idx + c] * (1 - alpha) + rgb[c] * alpha);
    });
}

function frame(image, x, y, w, h, rgb, thickness) {
    fill(image, x, y, w, thickness, rgb);
    fill(image, x, y + h - thickness, w, thickness, rgb);
    fill(image, x, y, thickness, h, rgb);
    fill(image, x + w - thickness, y, thickness, h, rgb);
}

/* 15.47 to "15h 28m", 50 to "2d 2h". */
function hoursText(hours) {
    const minutes = Math.max(0, Math.round(hours * 60));
    const d = Math.floor(minutes / 1440);
    const h = Math.floor((minutes % 1440) / 60);
    if (d > 0) return `${d}d ${h}h`;
    return minutes % 60 > 0 ? `${h}h ${minutes % 60}m` : `${h}h`;
}

/*
    PNG buffer for one TC. `data` is UpkeepView.cardData(...); `labels` holds the translated
    texts: { title, contents, protectedFor and lasts (with {time}), inCupboard (with {count}), firstOut,
    decaying, learning }.
*/
async function render(data, labels, now = Math.floor(Date.now() / 1000)) {
    const { small, large, icons } = await loadAssets();
    const image = new Jimp({ width: WIDTH, height: HEIGHT, color: COLOR.background });

    text(image, large, data.ratesKnown ? labels.title : labels.contents, WIDTH / 2, 10, COLOR.title);

    const column = WIDTH / UpkeepView.CARD_ITEMS.length;
    const tileTop = 66;
    const tileHeight = 184;
    data.items.forEach((item, index) => {
        const x = column * index + 8;
        const w = column - 16;
        const cx = x + w / 2;
        const rgb = rgbOf(item.color);
        const first = data.ratesKnown && item.shortname === data.limiting;

        /* Tile: dark, washed with the material colour, with a colour bar along the bottom. */
        fill(image, x, tileTop, w, tileHeight, COLOR.tile);
        fill(image, x, tileTop, w, tileHeight, rgb, first ? 0.16 : 0.08);
        fill(image, x, tileTop + tileHeight - 6, w, 6, rgb, first ? 1 : 0.75);
        image.composite(icons[item.shortname], Math.round(cx - ICON / 2), tileTop + 14);

        let value;
        if (data.ratesKnown) value = item.perDay === null ? '?' : `x${UpkeepView.count(item.perDay)}`;
        else value = `x${UpkeepView.count(item.amount)}`;
        text(image, large, value, cx, tileTop + 94, rgb);

        if (data.ratesKnown) {
            text(image, small, labels.inCupboard.replace('{count}', UpkeepView.count(item.amount)), cx, tileTop + 130,
                COLOR.count);
            if (item.perDay > 0 && item.hoursLeft !== null) {
                text(image, small, labels.lasts.replace('{time}', hoursText(item.hoursLeft)), cx, tileTop + 148,
                    first ? COLOR.limiting : COLOR.note);
            }
            else if (item.perDay === 0 && labels.notUsed) {
                text(image, small, labels.notUsed, cx, tileTop + 148, COLOR.note);
            }
        }

        if (first) {
            frame(image, x - 3, tileTop - 3, w + 6, tileHeight + 6, COLOR.limiting, 3);
            const label = labels.firstOut;
            const tabWidth = measureText(small, label) + 14;
            fill(image, cx - tabWidth / 2, tileTop - 12, tabWidth, 22, COLOR.limiting);
            text(image, small, label, cx, tileTop - 10, COLOR.badgeText);
        }
    });

    /* Dim the others a little so the first-out tile stands out. */
    if (data.ratesKnown && data.limiting) {
        data.items.forEach((item, index) => {
            if (item.shortname === data.limiting) return;
            fill(image, column * index + 8, tileTop, column - 16, tileHeight, COLOR.tile, 0.22);
        });
    }

    if (!data.ratesKnown) text(image, small, labels.learning, WIDTH / 2, tileTop + tileHeight + 6, COLOR.note);
    else if (labels.usedNote) text(image, small, labels.usedNote, WIDTH / 2, tileTop + tileHeight + 6, COLOR.note);

    const runway = data.expiry ? data.expiry - now : 0;
    if (data.decaying || runway <= 0) {
        text(image, large, labels.decaying, WIDTH / 2, HEIGHT - 44, COLOR.decaying);
    }
    else {
        const color = runway < 6 * 3600 ? COLOR.low : COLOR.protected;
        text(image, large, labels.protectedFor.replace('{time}', UpkeepView.protectedFor(runway)), WIDTH / 2,
            HEIGHT - 44, color);
    }

    return image.getBuffer('image/png');
}

module.exports = { render, WIDTH, HEIGHT };
