/*
    The Tool Cupboard upkeep card for Discord: a PNG drawn like the game's own TC panel.

        Cost per 24 hours
        [stones] [frags] [HQM] [wood]
         x5,522   x3,045  x15   x173
        Protected for 0d 15h 28m 48s

    The resource that runs out first is drawn in amber. While the cost is still being learned the
    counts show what is in the cupboard instead, with a note. Data comes from util/upkeepView.js.
*/

const Path = require('path');
const { Jimp, loadFont, measureText } = require('jimp');
const { SANS_16_WHITE, SANS_32_WHITE } = require('jimp/fonts');

const UpkeepView = require('../util/upkeepView.js');

const WIDTH = 600;
const HEIGHT = 272;
const ICON = 92;
const ITEM_DIR = Path.join(__dirname, '..', 'resources', 'images', 'items');

const COLOR = {
    background: 0x22221fff,
    title: [207, 202, 189],
    count: [216, 211, 198],
    limiting: [240, 178, 50],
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

/*
    PNG buffer for one TC. `data` is UpkeepView.cardData(...); `labels` holds the translated
    texts: { title, contents, protectedFor (with {time}), decaying, learning }.
*/
async function render(data, labels, now = Math.floor(Date.now() / 1000)) {
    const { small, large, icons } = await loadAssets();
    const image = new Jimp({ width: WIDTH, height: HEIGHT, color: COLOR.background });

    text(image, large, data.ratesKnown ? labels.title : labels.contents, WIDTH / 2, 14, COLOR.title);

    const column = WIDTH / UpkeepView.CARD_ITEMS.length;
    data.items.forEach((item, index) => {
        const cx = column * index + column / 2;
        image.composite(icons[item.shortname], Math.round(cx - ICON / 2), 62);

        let value;
        if (data.ratesKnown) value = item.perDay === null ? '?' : `x${UpkeepView.count(item.perDay)}`;
        else value = `x${UpkeepView.count(item.amount)}`;
        const color = item.shortname === data.limiting ? COLOR.limiting : COLOR.count;
        text(image, large, value, cx, 160, color);
    });

    if (!data.ratesKnown) text(image, small, labels.learning, WIDTH / 2, 198, COLOR.note);

    const runway = data.expiry ? data.expiry - now : 0;
    if (data.decaying || runway <= 0) {
        text(image, large, labels.decaying, WIDTH / 2, 222, COLOR.decaying);
    }
    else {
        const color = runway < 6 * 3600 ? COLOR.low : COLOR.protected;
        text(image, large, labels.protectedFor.replace('{time}', UpkeepView.protectedFor(runway)), WIDTH / 2, 222, color);
    }

    return image.getBuffer('image/png');
}

module.exports = { render, WIDTH, HEIGHT };
