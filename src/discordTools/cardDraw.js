/*
    Small drawing helpers shared by the PNG cards (upkeepCard.js, storageCard.js): tinted bitmap
    text, filled and framed rectangles.
*/

const { Jimp, measureText } = require('jimp');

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

/* Like text(), but right-aligned to `right`, with a dark shadow so it reads over an icon. */
function textRight(image, font, value, right, y, rgb, shadow = [0, 0, 0]) {
    const width = measureText(font, value);
    text(image, font, value, right - width / 2 + 1, y + 1, shadow);
    text(image, font, value, right - width / 2, y, rgb);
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

module.exports = { text, textRight, rgbOf, fill, frame, measureText };
