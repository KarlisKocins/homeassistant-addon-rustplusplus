/*
    Renders the monument icons in public/js/map/monument-icons.js to PNG for the Discord map image
    (Jimp cannot read SVG). Run it after changing an icon and commit the PNGs:

        node scripts/render-monument-icons.js

    Needs Playwright with Chromium (not a dependency of the add-on).
*/

const Fs = require('node:fs');
const Path = require('node:path');
const { pathToFileURL } = require('node:url');

const SIZE = 128;
const OUT = Path.join(__dirname, '..', 'src', 'resources', 'images', 'monuments');

(async () => {
    const { chromium } = require('playwright');
    const { MONUMENT_ICONS, monumentSvg } = await import(
        pathToFileURL(Path.join(__dirname, '..', 'public', 'js', 'map', 'monument-icons.js')).href);

    Fs.mkdirSync(OUT, { recursive: true });
    const browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: SIZE, height: SIZE } });
    for (const key of Object.keys(MONUMENT_ICONS)) {
        await page.setContent(`<html><body style="margin:0;background:transparent">${monumentSvg(key, SIZE)}</body></html>`);
        await page.locator('svg').screenshot({ path: Path.join(OUT, `${key}.png`), omitBackground: true });
    }
    await browser.close();
    console.log(`Wrote ${Object.keys(MONUMENT_ICONS).length} icons to ${OUT}`);
})();
