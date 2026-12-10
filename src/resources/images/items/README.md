# Rust item icons

The in-game icons of the four upkeep resources, shown on the Tool Cupboard upkeep card in Discord
and in the WebUI. They are Facepunch's own item icons from Rust, unchanged except for being
cropped and scaled to 128 px. Rust and its assets belong to Facepunch Studios; this add-on is
unofficial and not endorsed by Facepunch.

| File | Item | Item id |
|------|------|---------|
| `stones.png` | Stones | -2099697608 |
| `metal.fragments.png` | Metal Fragments | 69511070 |
| `metal.refined.png` | High Quality Metal | 317398316 |
| `wood.png` | Wood | -151838493 |

These copies were taken from the item renders on a Rust wiki page against its dark background and
made transparent again, so their edges are tuned for dark backgrounds. Icons exported from the
game files can replace them under the same names.

## Other items

Icons of all other items are not in the repository. `src/util/itemIcons.js` downloads each one the
first time it is needed, on the machine the add-on runs on, from a Rust wiki that serves Facepunch's
180 px item renders by shortname, and keeps it in `icons/` (`/data/icons` in Home Assistant).
