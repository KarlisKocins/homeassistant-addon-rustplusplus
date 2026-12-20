/*
    Extra 2D map layers, shared by the WebUI (browser) and the Discord map (src/structures/Map.js
    imports this file). They use only data the bot already has, so they add no Rust+ requests:

      - Building-blocked zones around monuments. Rust+ sends each monument's position but not
        its size, so the radii below are our own rough estimates in metres. The map labels them
        "approx." for that reason.
      - Heat bins: positions (team activity) or deaths counted per square of the world.
*/

import { iconKeyForToken } from './monument-icons.js';

/* Approximate building-blocked radius in metres, by monument icon key. Offshore and underground
   monuments (oil rigs, underwater labs, tunnels) are left out: nobody can build there anyway. */
export const BLOCKED_RADIUS_M = {
    launch_site: 250,
    airfield: 200,
    military_tunnels: 160,
    power_plant: 150,
    train_yard: 150,
    water_treatment: 150,
    excavator: 150,
    arctic_base: 120,
    missile_silo: 130,
    outpost: 130,
    bandit_camp: 120,
    harbor: 130,
    junkyard: 120,
    ferry_terminal: 120,
    sewer_branch: 90,
    satellite_dish: 90,
    dome: 80,
    large_fishing_village: 70,
    ranch: 70,
    military_base: 70,
    cabins: 70,
    large_barn: 60,
    fishing_village: 50,
    gas_station: 50,
    lighthouse: 45,
    supermarket: 45,
    mining_outpost: 45,
    sulfur_quarry: 45,
    hqm_quarry: 45,
    stone_quarry: 45,
    quarry: 45,
    water_well: 40
};

/* [{ x, y, radius, key }] in world metres, for the monuments Rust+ sent (getMap). */
export function buildingBlockedZones(monuments) {
    const zones = [];
    for (const monument of Array.isArray(monuments) ? monuments : []) {
        if (!monument || !Number.isFinite(monument.x) || !Number.isFinite(monument.y)) continue;
        const key = iconKeyForToken(monument.token);
        const radius = BLOCKED_RADIUS_M[key];
        if (!radius) continue;
        zones.push({ x: monument.x, y: monument.y, radius: radius, key: key });
    }
    return zones;
}

/* Counts points per square of cellMetres. Returns [{ x, y, count }] with the square's centre in
   world metres, and max, the highest count (for colour scaling). Points outside the map are
   dropped. */
export function heatBins(points, mapSize, cellMetres = 50) {
    const size = Number(mapSize);
    const cell = Number(cellMetres) > 0 ? Number(cellMetres) : 50;
    const counts = new Map();
    let max = 0;
    if (!(size > 0)) return { bins: [], max: 0, cell: cell };
    for (const point of Array.isArray(points) ? points : []) {
        const x = Number(point && point.x);
        const y = Number(point && point.y);
        if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > size || y > size) continue;
        const key = `${Math.floor(x / cell)}:${Math.floor(y / cell)}`;
        const count = (counts.get(key) || 0) + 1;
        counts.set(key, count);
        if (count > max) max = count;
    }
    const bins = [];
    for (const [key, count] of counts) {
        const [i, j] = key.split(':').map(Number);
        bins.push({ x: (i + 0.5) * cell, y: (j + 0.5) * cell, count: count });
    }
    return { bins: bins, max: max, cell: cell };
}

/* 0..1 strength of a bin, on a square-root scale so one busy spot does not hide the rest. */
export function heatStrength(count, max) {
    if (!(max > 0) || !(count > 0)) return 0;
    return Math.min(1, Math.sqrt(count / max));
}

/* Colours as [r, g, b]: activity runs blue to cyan to green, deaths yellow to red. */
export function heatColour(kind, strength) {
    const s = Math.max(0, Math.min(1, strength));
    if (kind === 'deaths') return [255, Math.round(220 - 200 * s), Math.round(60 - 60 * s)];
    return [Math.round(40 - 20 * s), Math.round(120 + 135 * s), Math.round(255 - 135 * s)];
}
