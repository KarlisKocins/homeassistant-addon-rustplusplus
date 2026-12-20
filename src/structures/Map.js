/*
    Copyright (C) 2022 Alexander Emanuelsson (alexemanuelol)

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

    This program is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.

    You should have received a copy of the GNU General Public License
    along with this program.  If not, see <https://www.gnu.org/licenses/>.

    https://github.com/alexemanuelol/rustplusplus

*/

const Fs = require('fs');
const { Jimp, loadFont } = require('jimp');
const Path = require('path');

const { pathToFileURL } = require('url');

const Client = require('../../index.js');

/* Monument icons: shared with the WebUI map (an ES module), drawn here from their PNG copies. */
const MONUMENT_ICON_SIZE = 32;
const MONUMENT_ICON_DIR = Path.join(__dirname, '..', 'resources', 'images', 'monuments');
let monumentIconsModule = null;
const monumentIconJimps = {};

function loadMonumentIconsModule() {
    monumentIconsModule ??= import(
        pathToFileURL(Path.join(__dirname, '..', '..', 'public', 'js', 'map', 'monument-icons.js')).href);
    return monumentIconsModule;
}

let mapLayersModule = null;
function loadMapLayersModule() {
    mapLayersModule ??= import(
        pathToFileURL(Path.join(__dirname, '..', '..', 'public', 'js', 'map', 'map-layers.js')).href);
    return mapLayersModule;
}

async function monumentIconJimp(key) {
    if (!monumentIconJimps[key]) {
        monumentIconJimps[key] = Jimp.read(Path.join(MONUMENT_ICON_DIR, `${key}.png`)).then(img => {
            img.resize({ w: MONUMENT_ICON_SIZE, h: MONUMENT_ICON_SIZE });
            return img;
        });
    }
    return monumentIconJimps[key];
}

class Map {
    constructor(map, rustplus) {
        this._width = map.width;
        this._height = map.height;
        Client.client.rustplusMaps[rustplus.guildId] = map.jpgImage;
        this._oceanMargin = map.oceanMargin;
        this._monuments = map.monuments;
        this._background = map.background;

        this._rustplus = rustplus;

        this._font = null;

        this._mapMarkerImageMeta = {
            map: {
                image: Path.join(__dirname, '..', '..', `maps/${this.rustplus.guildId}_map_clean.png`),
                size: null, type: null, jimp: null
            },
            player: {
                image:
                    Path.join(__dirname, '..', 'resources/images/markers/player.png'), size: 20, type: 1, jimp: null
            },
            tunnels: {
                image:
                    Path.join(__dirname, '..', 'resources/images/markers/tunnels.png'), size: 35, type: 9, jimp: null
            },
            tunnels_link: {
                image:
                    Path.join(__dirname, '..', 'resources/images/markers/tunnels_link.png'), size: 35, type: 10,
                jimp: null
            }
        }

        this._monumentInfo = {
            AbandonedMilitaryBase: {
                clean: Client.client.intlGet(rustplus.guildId, 'abandonedMilitaryBase'),
                map: Client.client.intlGet(rustplus.guildId, 'abandonedMilitaryBase').toUpperCase(),
                radius: 46
            },
            airfield_display_name: {
                clean: Client.client.intlGet(rustplus.guildId, 'airfield'),
                map: Client.client.intlGet(rustplus.guildId, 'airfield').toUpperCase(),
                radius: 120
            },
            arctic_base_a: {
                clean: Client.client.intlGet(rustplus.guildId, 'arcticResearchBase'),
                map: Client.client.intlGet(rustplus.guildId, 'arcticResearchBase').toUpperCase(),
                radius: 64
            },
            bandit_camp: {
                clean: Client.client.intlGet(rustplus.guildId, 'banditCamp'),
                map: Client.client.intlGet(rustplus.guildId, 'banditCamp').toUpperCase(),
                radius: 82
            },
            dome_monument_name: {
                clean: Client.client.intlGet(rustplus.guildId, 'theDome'),
                map: Client.client.intlGet(rustplus.guildId, 'theDome').toUpperCase(),
                radius: 50
            },
            excavator: {
                clean: Client.client.intlGet(rustplus.guildId, 'giantExcavatorPit'),
                map: Client.client.intlGet(rustplus.guildId, 'giantExcavatorPit').toUpperCase(),
                radius: 110
            },
            ferryterminal: {
                clean: Client.client.intlGet(rustplus.guildId, 'ferryTerminal'),
                map: Client.client.intlGet(rustplus.guildId, 'ferryTerminal').toUpperCase(),
                radius: 88
            },
            fishing_village_display_name: {
                clean: Client.client.intlGet(rustplus.guildId, 'fishingVillage'),
                map: Client.client.intlGet(rustplus.guildId, 'fishingVillage').toUpperCase(),
                radius: 31
            },
            gas_station: {
                clean: Client.client.intlGet(rustplus.guildId, 'oxumsGasStation'),
                map: Client.client.intlGet(rustplus.guildId, 'oxumsGasStation').toUpperCase(),
                radius: 28
            },
            harbor_2_display_name: {
                clean: Client.client.intlGet(rustplus.guildId, 'harbor'),
                map: Client.client.intlGet(rustplus.guildId, 'harbor').toUpperCase(),
                radius: 96
            },
            harbor_display_name: {
                clean: Client.client.intlGet(rustplus.guildId, 'harbor'),
                map: Client.client.intlGet(rustplus.guildId, 'harbor').toUpperCase(),
                radius: 96
            },
            junkyard_display_name: {
                clean: Client.client.intlGet(rustplus.guildId, 'junkyard'),
                map: Client.client.intlGet(rustplus.guildId, 'junkyard').toUpperCase(),
                radius: 88
            },
            large_fishing_village_display_name: {
                clean: Client.client.intlGet(rustplus.guildId, 'largeFishingVillage'),
                map: Client.client.intlGet(rustplus.guildId, 'largeFishingVillage').toUpperCase(),
                radius: 40
            },
            large_oil_rig: {
                clean: Client.client.intlGet(rustplus.guildId, 'largeOilRig'),
                map: Client.client.intlGet(rustplus.guildId, 'largeOilRig').toUpperCase(),
                radius: 40
            },
            launchsite: {
                clean: Client.client.intlGet(rustplus.guildId, 'launchSite'),
                map: Client.client.intlGet(rustplus.guildId, 'launchSite').toUpperCase(),
                radius: 250
            },
            lighthouse_display_name: {
                clean: Client.client.intlGet(rustplus.guildId, 'lighthouse'),
                map: Client.client.intlGet(rustplus.guildId, 'lighthouse').toUpperCase(),
                radius: 28
            },
            military_tunnels_display_name: {
                clean: Client.client.intlGet(rustplus.guildId, 'militaryTunnel'),
                map: Client.client.intlGet(rustplus.guildId, 'militaryTunnel').toUpperCase(),
                radius: 122
            },
            mining_outpost_display_name: {
                clean: Client.client.intlGet(rustplus.guildId, 'miningOutpost'),
                map: Client.client.intlGet(rustplus.guildId, 'miningOutpost').toUpperCase(),
                radius: 17
            },
            missile_silo_monument: {
                clean: Client.client.intlGet(rustplus.guildId, 'missileSilo'),
                map: Client.client.intlGet(rustplus.guildId, 'missileSilo').toUpperCase(),
                radius: 81
            },
            mining_quarry_hqm_display_name: {
                clean: Client.client.intlGet(rustplus.guildId, 'hqmQuarry'),
                map: Client.client.intlGet(rustplus.guildId, 'hqmQuarry').toUpperCase(),
                radius: 27
            },
            mining_quarry_stone_display_name: {
                clean: Client.client.intlGet(rustplus.guildId, 'stoneQuarry'),
                map: Client.client.intlGet(rustplus.guildId, 'stoneQuarry').toUpperCase(),
                radius: 35
            },
            mining_quarry_sulfur_display_name: {
                clean: Client.client.intlGet(rustplus.guildId, 'sulfurQuarry'),
                map: Client.client.intlGet(rustplus.guildId, 'sulfurQuarry').toUpperCase(),
                radius: 33
            },
            oil_rig_small: {
                clean: Client.client.intlGet(rustplus.guildId, 'oilRig'),
                map: Client.client.intlGet(rustplus.guildId, 'oilRig').toUpperCase(),
                radius: 32
            },
            outpost: {
                clean: Client.client.intlGet(rustplus.guildId, 'outpost'),
                map: Client.client.intlGet(rustplus.guildId, 'outpost').toUpperCase(),
                radius: 81
            },
            power_plant_display_name: {
                clean: Client.client.intlGet(rustplus.guildId, 'powerPlant'),
                map: Client.client.intlGet(rustplus.guildId, 'powerPlant').toUpperCase(),
                radius: 112
            },
            satellite_dish_display_name: {
                clean: Client.client.intlGet(rustplus.guildId, 'satelliteDish'),
                map: Client.client.intlGet(rustplus.guildId, 'satelliteDish').toUpperCase(),
                radius: 78
            },
            sewer_display_name: {
                clean: Client.client.intlGet(rustplus.guildId, 'sewerBranch'),
                map: Client.client.intlGet(rustplus.guildId, 'sewerBranch').toUpperCase(),
                radius: 87
            },
            stables_a: {
                clean: Client.client.intlGet(rustplus.guildId, 'ranch'),
                map: Client.client.intlGet(rustplus.guildId, 'ranch').toUpperCase(),
                radius: 35
            },
            stables_b: {
                clean: Client.client.intlGet(rustplus.guildId, 'largeBarn'),
                map: Client.client.intlGet(rustplus.guildId, 'largeBarn').toUpperCase(),
                radius: 35
            },
            supermarket: {
                clean: Client.client.intlGet(rustplus.guildId, 'abandonedSupermarket'),
                map: Client.client.intlGet(rustplus.guildId, 'abandonedSupermarket').toUpperCase(),
                radius: 19
            },
            swamp_c: {
                clean: Client.client.intlGet(rustplus.guildId, 'abandonedCabins'),
                map: Client.client.intlGet(rustplus.guildId, 'abandonedCabins').toUpperCase(),
                radius: 42
            },
            train_tunnel_display_name: {
                clean: '',
                map: '',
                radius: 0
            },
            train_tunnel_link_display_name: {
                clean: '',
                map: '',
                radius: 0
            },
            train_yard_display_name: {
                clean: Client.client.intlGet(rustplus.guildId, 'trainYard'),
                map: Client.client.intlGet(rustplus.guildId, 'trainYard').toUpperCase(),
                radius: 115
            },
            underwater_lab: {
                clean: Client.client.intlGet(rustplus.guildId, 'underwaterLab'),
                map: Client.client.intlGet(rustplus.guildId, 'underwaterLab').toUpperCase(),
                radius: 75
            },
            water_treatment_plant_display_name: {
                clean: Client.client.intlGet(rustplus.guildId, 'waterTreatmentPlant'),
                map: Client.client.intlGet(rustplus.guildId, 'waterTreatmentPlant').toUpperCase(),
                radius: 110
            }
        }

        this.resetImageAndMeta();
    }

    /* Getters and Setters */
    get width() { return this._width; }
    set width(width) { this._width = width; }
    get height() { return this._height; }
    set height(height) { this._height = height; }
    get oceanMargin() { return this._oceanMargin; }
    set oceanMargin(oceanMargin) { this._oceanMargin = oceanMargin; }
    get monuments() { return this._monuments; }
    set monuments(monuments) { this._monuments = monuments; }
    get background() { return this._background; }
    set background(background) { this._background = background; }
    get rustplus() { return this._rustplus; }
    set rustplus(rustplus) { this._rustplus = rustplus; }
    get font() { return this._font; }
    set font(font) { this._font = font; }
    get mapMarkerImageMeta() { return this._mapMarkerImageMeta; }
    set mapMarkerImageMeta(mapMarkerImageMeta) { this._mapMarkerImageMeta = mapMarkerImageMeta; }
    get monumentInfo() { return this._monumentInfo; }
    set monumentInfo(monumentInfo) { this._monumentInfo = monumentInfo; }

    /* Change checkers */
    isWidthChanged(map) { return ((this.width) !== (map.width)); }
    isHeightChanged(map) { return ((this.height) !== (map.height)); }
    isOceanMarginChanged(map) { return ((this.oceanMargin) !== (map.oceanMargin)); }
    isMonumentsChanged(map) { return ((JSON.stringify(this.monuments)) !== (JSON.stringify(map.monuments))); }
    isBackgroundChanged(map) { return ((this.background) !== (map.background)); }

    updateMap(map) {
        this.width = map.width;
        this.height = map.height;
        Client.client.rustplusMaps[this.rustplus.guildId] = map.jpgImage;
        this.oceanMargin = map.oceanMargin;
        this.monuments = map.monuments;
        this.background = map.background;

        this.resetImageAndMeta();
    }

    async resetImageAndMeta() {
        await this.writeMapClean();
        await this.setupFont();
        await this.setupMapMarkerImages();
    }

    async writeMapClean() {
        await Fs.writeFileSync(this.mapMarkerImageMeta.map.image, Client.client.rustplusMaps[this.rustplus.guildId]);
    }

    async setupFont() {
        if (this.rustplus.generalSettings.language === 'en') {
            this.font = await loadFont(
                Path.join(__dirname, '..', 'resources/fonts/PermanentMarker.fnt'));
        }
        else {
            this.font = await loadFont(
                Path.join(__dirname, '..', 'resources/fonts/YuGothic.fnt'));
        }
    }

    async setupMapMarkerImages() {
        for (const [marker, content] of Object.entries(this.mapMarkerImageMeta)) {
            content.jimp = await Jimp.read(content.image);
            if (marker !== 'map') {
                content.jimp.resize({ w: content.size, h: content.size });
            }
        }
    }

    async mapAppendMonuments() {
        if (this.rustplus.info === null) {
            this.rustplus.log(Client.client.intlGet(null, 'warningCap'),
                Client.client.intlGet(null, 'couldNotAppendMapMonuments'));
            return;
        }

        const { iconKeyForToken } = await loadMonumentIconsModule();

        for (let monument of this.monuments) {
            let x = monument.x * ((this.width - 2 * this.oceanMargin) / this.rustplus.info.mapSize) + this.oceanMargin;
            let n = this.height - 2 * this.oceanMargin;
            let y = this.height - (monument.y * (n / this.rustplus.info.mapSize) + this.oceanMargin);

            try {
                if (monument.token === 'DungeonBase') continue;

                const size = MONUMENT_ICON_SIZE;
                const icon = await monumentIconJimp(iconKeyForToken(monument.token));
                this.mapMarkerImageMeta.map.jimp.composite(icon, x - (size / 2), y - (size / 2));

                /* Train tunnels have no name; everything else gets its name under the icon */
                let name = (this.monumentInfo.hasOwnProperty(monument.token)) ?
                    this.monumentInfo[monument.token].map : monument.token;
                if (!name) continue;
                let comp = name.length * 5;
                this.mapMarkerImageMeta.map.jimp.print(
                    { font: this.font, x: x - comp, y: y + (size / 2), text: name });
            }
            catch (e) {
                /* Ignore */
            }
        }
    }

    async mapAppendMarkers() {
        if (this.rustplus.info === null) {
            this.rustplus.log(Client.client.intlGet(null, 'warningCap'),
                Client.client.intlGet(null, 'couldNotAppendMapMarkers'));
            return;
        }

        let mapMarkers = await this.rustplus.getMapMarkersAsync();
        if (!(await this.rustplus.isResponseValid(mapMarkers))) return;

        for (let marker of mapMarkers.mapMarkers.markers) {
            let x = marker.x * ((this.width - 2 * this.oceanMargin) / this.rustplus.info.mapSize) + this.oceanMargin;
            let n = this.height - 2 * this.oceanMargin;
            let y = this.height - (marker.y * (n / this.rustplus.info.mapSize) + this.oceanMargin);

            try {
                let markerImageMeta = this.getMarkerImageMetaByType(marker.type);
                let size = this.mapMarkerImageMeta[markerImageMeta].size;

                /* Rotate */
                this.mapMarkerImageMeta[markerImageMeta].jimp.rotate(marker.rotation);

                this.mapMarkerImageMeta.map.jimp.composite(
                    this.mapMarkerImageMeta[markerImageMeta].jimp, x - (size / 2), y - (size / 2)
                );
            }
            catch (e) {
                /* Ignore */
            }
        }
    }

    /* World metres to map image pixels. */
    toPixel(x, y) {
        const mapSize = this.rustplus.info.mapSize;
        const px = x * ((this.width - 2 * this.oceanMargin) / mapSize) + this.oceanMargin;
        const py = this.height - (y * ((this.height - 2 * this.oceanMargin) / mapSize) + this.oceanMargin);
        return { x: px, y: py, scale: (this.width - 2 * this.oceanMargin) / mapSize };
    }

    /* Blends a soft disc (alpha falling to 0 at the rim when soft) or a flat disc with an outline
       into the map image, straight on its RGBA buffer. */
    blendDisc(cx, cy, radius, [r, g, b], alpha, { soft = false, rim = null } = {}) {
        const bitmap = this.mapMarkerImageMeta.map.jimp.bitmap;
        const { width, height, data } = bitmap;
        const x0 = Math.max(0, Math.floor(cx - radius)), x1 = Math.min(width - 1, Math.ceil(cx + radius));
        const y0 = Math.max(0, Math.floor(cy - radius)), y1 = Math.min(height - 1, Math.ceil(cy + radius));
        for (let y = y0; y <= y1; y++) {
            for (let x = x0; x <= x1; x++) {
                const d = Math.hypot(x - cx, y - cy);
                if (d > radius) continue;
                let a = soft ? alpha * (1 - d / radius) : alpha;
                let colour = [r, g, b];
                if (rim && d > radius - 2) {
                    a = rim.alpha;
                    colour = rim.colour;
                }
                const i = (y * width + x) * 4;
                data[i] = Math.round(data[i] * (1 - a) + colour[0] * a);
                data[i + 1] = Math.round(data[i + 1] * (1 - a) + colour[1] * a);
                data[i + 2] = Math.round(data[i + 2] * (1 - a) + colour[2] * a);
            }
        }
    }

    /* RustPlusDesktop v13-style layers, drawn with our own code from data the bot already has:
       building-blocked zones (approximate), team activity and team deaths of the last `hours`. */
    async mapAppendLayers(hours = 24) {
        if (this.rustplus.info === null) return;
        const Layers = await loadMapLayersModule();
        const mapSize = this.rustplus.info.mapSize;

        for (const zone of Layers.buildingBlockedZones(this.monuments)) {
            const pt = this.toPixel(zone.x, zone.y);
            this.blendDisc(pt.x, pt.y, zone.radius * pt.scale, [220, 40, 40], 0.18,
                { rim: { colour: [255, 90, 90], alpha: 0.8 } });
        }

        const tracker = Client.client.statisticsTracker;
        if (!tracker) return;
        const endTime = Math.floor(Date.now() / 1000);
        const startTime = endTime - hours * 3600;
        const guildId = this.rustplus.guildId;
        const serverId = this.rustplus.serverId;

        const layers = [
            ['activity', tracker.getReplayData(guildId, serverId, startTime, endTime).filter(p => p.is_alive !== 0), 50],
            ['deaths', tracker.getDeathsFiltered(guildId, serverId, null, startTime, endTime, 10000), 75]
        ];
        for (const [kind, points, cell] of layers) {
            const { bins, max } = Layers.heatBins(points, mapSize, cell);
            for (const bin of bins) {
                const strength = Layers.heatStrength(bin.count, max);
                const pt = this.toPixel(bin.x, bin.y);
                this.blendDisc(pt.x, pt.y, Math.max(4, cell * pt.scale * 1.8), Layers.heatColour(kind, strength),
                    0.35 + 0.45 * strength, { soft: true });
            }
        }
    }

    async writeMap(markers, monuments, layersHours = 0) {
        await this.resetImageAndMeta();

        if (layersHours > 0) {
            await this.mapAppendLayers(layersHours);
        }

        if (markers) {
            await this.mapAppendMarkers();
        }
        if (monuments) {
            await this.mapAppendMonuments();
        }

        await this.mapMarkerImageMeta.map.jimp.write(
            this.mapMarkerImageMeta.map.image.replace('clean.png', 'full.png'));
    }

    getMarkerImageMetaByType(type) {
        for (const [marker, content] of Object.entries(this.mapMarkerImageMeta)) {
            if (content.type === type) {
                return marker;
            }
        }
        return null;
    }

    getMonumentsByName(monumentName) {
        let matches = [];
        for (let monument of this.monuments) {
            if (monument.token === monumentName) {
                matches.push(monument);
            }
        }
        return matches;
    }
}

module.exports = Map;
