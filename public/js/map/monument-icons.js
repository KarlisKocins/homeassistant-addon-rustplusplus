/*
    Monument icons for the WebUI map and the Discord map image.

    Flat white pictograms on a coloured disc: red for monuments, green for safe zones, blue for
    monuments out at sea and grey for train tunnels. Drawn for this add-on (no third-party art).
    The WebUI draws them straight from these SVG strings; the Discord map uses the PNG copies in
    src/resources/images/monuments/, made by scripts/render-monument-icons.js.
*/

const TONES = {
    red: ['#c4402f', '#7d2016'],
    green: ['#3d8b3d', '#1d4d1d'],
    blue: ['#2f6fa8', '#173a5c'],
    grey: ['#5f6872', '#2c3238']
};

/* Stroke-only shapes */
const line = (d, w = 4) =>
    `<path d="${d}" fill="none" stroke="#fff" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
/* Filled shapes */
const fill = (d) => `<path d="${d}" fill="#fff"/>`;
/* Cut-outs drawn in the disc colour */
const cut = (d) => `<path d="${d}" fill="currentColor"/>`;
const letter = (t, x = 32, y = 52, size = 13) =>
    `<text x="${x}" y="${y}" fill="#fff" font-family="Arial, Helvetica, sans-serif" font-weight="700" ` +
    `font-size="${size}" text-anchor="middle">${t}</text>`;

const rocks = fill('M14 44 L21 31 L28 34 L34 24 L43 30 L50 44 Z') + cut('M30 36 L34 30 L38 36 Z');
const trainFront = fill('M22 15 H42 Q47 15 47 20 V41 Q47 45 43 45 H21 Q17 45 17 41 V20 Q17 15 22 15 Z') +
    cut('M21 20 H43 V29 H21 Z') + cut('M22 36 a2.5 2.5 0 1 0 5 0 a2.5 2.5 0 1 0 -5 0 Z') +
    cut('M37 36 a2.5 2.5 0 1 0 5 0 a2.5 2.5 0 1 0 -5 0 Z') + line('M22 47 L17 53 M42 47 L47 53', 3);
const fish = fill('M13 32 Q24 20 38 26 L47 20 L45 32 L47 44 L38 38 Q24 44 13 32 Z') +
    cut('M20 30 a2 2 0 1 0 4 0 a2 2 0 1 0 -4 0 Z');
const barn = fill('M14 30 L32 16 L50 30 V50 H14 Z') + cut('M24 34 H40 V50 H24 Z') +
    line('M24 34 L40 50 M40 34 L24 50', 2.5);
const rig = (big) => fill(big ? 'M14 30 H50 V35 H14 Z' : 'M18 32 H46 V37 H18 Z') +
    line(big ? 'M19 35 L17 52 M45 35 L47 52 M27 35 L27 52 M37 35 L37 52' : 'M23 37 L21 52 M41 37 L43 52', 3.5) +
    line(big ? 'M24 30 L30 12 L36 30 M26 24 H34' : 'M28 32 L32 16 L36 32', 3) +
    (big ? fill('M38 22 H48 V30 H38 Z') : '') + line('M10 52 H54', 3);

export const MONUMENT_ICONS = {
    airfield: {
        tone: 'red', name: 'Airfield',
        body: fill('M32 11 C34.5 11 35.5 14 35.5 18 V27 L51 34.5 V39 L35.5 35 V44 L41 48.5 V52 L32 49.5 L23 52 V48.5 L28.5 44 V35 L13 39 V34.5 L28.5 27 V18 C28.5 14 29.5 11 32 11 Z')
    },
    arctic_base: {
        tone: 'red', name: 'Arctic Research Base',
        body: line('M32 13 V51 M15.5 22.5 L48.5 41.5 M15.5 41.5 L48.5 22.5') +
            line('M27 16 L32 21 L37 16 M27 48 L32 43 L37 48', 3)
    },
    bandit_camp: {
        tone: 'green', name: 'Bandit Camp',
        body: fill('M32 14 L52 48 H12 Z') + cut('M32 30 L40 48 H24 Z') + line('M32 14 L32 9', 3) +
            fill('M32 8 L40 11 L32 14 Z')
    },
    cabins: {
        tone: 'red', name: 'Abandoned Cabins',
        body: fill('M12 32 L32 15 L52 32 H47 V49 H17 V32 Z') + cut('M27 37 H37 V49 H27 Z') + fill('M40 17 H45 V26 L40 22 Z')
    },
    dome: {
        tone: 'red', name: 'The Dome',
        body: fill('M13 46 A19 19 0 0 1 51 46 Z') +
            `<path d="M17 37 H47 M21 30 H43 M32 27 V46 M24 46 Q24 32 32 27 Q40 32 40 46" fill="none" stroke="currentColor" stroke-width="2.6"/>` +
            line('M10 49 H54', 3)
    },
    excavator: {
        tone: 'red', name: 'Giant Excavator Pit',
        body: line('M27 30 m-12 0 a12 12 0 1 0 24 0 a12 12 0 1 0 -24 0', 4) +
            line('M27 18 V42 M15 30 H39 M18.5 21.5 L35.5 38.5 M35.5 21.5 L18.5 38.5', 2.5) +
            line('M33 36 L46 48', 5) + fill('M38 46 H54 V52 H38 Z')
    },
    ferry_terminal: {
        tone: 'red', name: 'Ferry Terminal',
        body: fill('M12 36 H52 L46 47 H18 Z') + fill('M20 27 H42 V34 H20 Z') + fill('M26 19 H34 V26 H26 Z') +
            line('M12 52 Q17 49 22 52 T32 52 T42 52 T52 52', 2.5)
    },
    fishing_village: { tone: 'green', name: 'Fishing Village', body: fish },
    large_fishing_village: {
        tone: 'green', name: 'Large Fishing Village',
        body: fish + line('M14 50 Q19 47 24 50 T34 50 T44 50 T54 50', 2.5) + line('M14 15 Q19 12 24 15 T34 15 T44 15', 2.5)
    },
    gas_station: {
        tone: 'red', name: 'Gas Station',
        body: fill('M17 14 H35 Q37 14 37 16 V50 H15 V16 Q15 14 17 14 Z') + cut('M19 18 H33 V28 H19 Z') +
            line('M37 24 H42 Q45 24 45 27 V42 Q45 46 48 46 Q51 46 51 42 V22 L46 17', 3)
    },
    harbor: {
        tone: 'red', name: 'Harbor',
        body: line('M32 21 V51 M23 27 H41 M15 38 Q16 51 32 51 Q48 51 49 38', 4) +
            line('M32 15 m-4 0 a4 4 0 1 0 8 0 a4 4 0 1 0 -8 0', 3.5) + fill('M11 41 L15 34 L19 41 Z') + fill('M45 41 L49 34 L53 41 Z')
    },
    hqm_quarry: { tone: 'red', name: 'HQM Quarry', body: rocks + letter('HQM', 32, 19, 10) },
    junkyard: {
        tone: 'red', name: 'Junkyard',
        body: line('M22 13 V25 Q22 37 32 37 Q42 37 42 25 V13', 6) + `<path d="M19 13 H25 M39 13 H45" stroke="currentColor" stroke-width="3"/>` +
            fill('M14 42 H50 V47 H14 Z') + fill('M18 48 H46 V53 H18 Z')
    },
    large_barn: { tone: 'green', name: 'Large Barn', body: barn },
    large_oil_rig: { tone: 'blue', name: 'Large Oil Rig', body: rig(true) },
    launch_site: {
        tone: 'red', name: 'Launch Site',
        body: fill('M32 10 C39 16 41 25 41 35 V44 H23 V35 C23 25 25 16 32 10 Z') +
            cut('M32 24 m-3.5 0 a3.5 3.5 0 1 0 7 0 a3.5 3.5 0 1 0 -7 0 Z') +
            fill('M23 34 L16 46 L23 44 Z') + fill('M41 34 L48 46 L41 44 Z') + fill('M27 47 L32 55 L37 47 Z')
    },
    lighthouse: {
        tone: 'red', name: 'Lighthouse',
        body: fill('M27 22 H37 L40 50 H24 Z') + fill('M25 16 H39 V21 H25 Z') + fill('M29 11 H35 V16 H29 Z') +
            cut('M26.5 31 H37.5 V35 H26 Z') + line('M20 14 L13 11 M20 19 L12 19 M44 14 L51 11 M44 19 L52 19', 2.5) + line('M14 51 H50', 3)
    },
    military_base: {
        tone: 'red', name: 'Abandoned Military Base',
        body: fill('M32 12 L37.3 25.6 L51.5 26.3 L40.5 35.4 L44.1 49.4 L32 41.5 L19.9 49.4 L23.5 35.4 L12.5 26.3 L26.7 25.6 Z')
    },
    military_tunnels: {
        tone: 'red', name: 'Military Tunnels',
        body: fill('M14 49 V32 A18 18 0 0 1 50 32 V49 H42 V33 A10 10 0 0 0 22 33 V49 Z') + line('M27 49 V42 M37 49 V42', 2.5)
    },
    mining_outpost: {
        tone: 'red', name: 'Mining Outpost',
        body: line('M18 50 L42 22', 5) + fill('M24 13 Q40 10 52 24 Q42 18 34 19 Q30 15 24 13 Z')
    },
    missile_silo: {
        tone: 'red', name: 'Missile Silo',
        body: fill('M32 9 C36 13 37 19 37 25 V42 H27 V25 C27 19 28 13 32 9 Z') + fill('M27 34 L21 43 H27 Z') + fill('M37 34 L43 43 H37 Z') +
            line('M14 46 H50 M18 46 V52 M46 46 V52', 3.5)
    },
    monument: {
        tone: 'red', name: 'Monument',
        body: fill('M32 12 C24 12 19 18 19 25 C19 35 32 50 32 50 C32 50 45 35 45 25 C45 18 40 12 32 12 Z') +
            cut('M32 25 m-5 0 a5 5 0 1 0 10 0 a5 5 0 1 0 -10 0 Z')
    },
    outpost: {
        tone: 'green', name: 'Outpost',
        body: fill('M32 11 L49 17 V30 C49 41 41 49 32 53 C23 49 15 41 15 30 V17 Z') + `<path d="M24 31 L30 37 L41 25" fill="none" stroke="currentColor" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>`
    },
    power_plant: {
        tone: 'red', name: 'Power Plant',
        body: fill('M14 50 Q18 38 15 26 H29 Q26 38 30 50 Z') + fill('M33 50 Q37 38 34 26 H48 Q45 38 49 50 Z') +
            '<circle cx="22" cy="20" r="4" fill="#fff"/><circle cx="28" cy="14" r="3" fill="#fff"/><circle cx="41" cy="20" r="4" fill="#fff"/><circle cx="47" cy="14" r="3" fill="#fff"/>'
    },
    quarry: { tone: 'red', name: 'Quarry', body: rocks },
    ranch: {
        tone: 'green', name: 'Ranch',
        body: line('M21 46 V30 A11 11 0 0 1 43 30 V46', 7) + `<path d="M21 34 V36 M21 41 V43 M43 34 V36 M43 41 V43 M27 22 L29 23 M37 22 L35 23" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/>`
    },
    satellite_dish: {
        tone: 'red', name: 'Satellite Dish',
        body: fill('M14 22 A20 20 0 0 0 42 50 Z') + line('M28 36 L42 22', 3) + fill('M39 19 a4 4 0 1 0 6 6 a4 4 0 1 0 -6 -6 Z') +
            line('M30 46 L36 53 H22', 3.5)
    },
    sewer_branch: {
        tone: 'red', name: 'Sewer Branch',
        body: fill('M12 18 H38 V32 H12 Z') + fill('M38 15 H43 V35 H38 Z') + `<path d="M17 18 V32 M24 18 V32 M31 18 V32" stroke="currentColor" stroke-width="2"/>` +
            line('M47 25 Q52 30 50 38', 3) + fill('M44 44 Q47 39 50 44 A3 3 0 1 1 44 44 Z') + fill('M36 46 Q39 41 42 46 A3 3 0 1 1 36 46 Z')
    },
    small_oil_rig: { tone: 'blue', name: 'Small Oil Rig', body: rig(false) },
    stone_quarry: { tone: 'red', name: 'Stone Quarry', body: rocks + letter('S', 32, 20, 12) },
    sulfur_quarry: {
        tone: 'red', name: 'Sulfur Quarry',
        body: fill('M14 44 L21 31 L28 34 L34 24 L43 30 L50 44 Z') + '<path d="M30 36 L34 30 L38 36 Z" fill="#e8d44d"/>' + '<path d="M20 40 L23 35 L26 40 Z" fill="#e8d44d"/>' +
            '<circle cx="32" cy="15" r="4.5" fill="#e8d44d"/>'
    },
    supermarket: {
        tone: 'red', name: 'Abandoned Supermarket',
        body: line('M11 17 H17 L22 39 H45 L49 23 H19', 4) + fill('M21 25 H47 L44 36 H23 Z') +
            fill('M22 46 a3.5 3.5 0 1 0 7 0 a3.5 3.5 0 1 0 -7 0 Z') + fill('M38 46 a3.5 3.5 0 1 0 7 0 a3.5 3.5 0 1 0 -7 0 Z')
    },
    train_tunnel: {
        tone: 'grey', name: 'Train Tunnel',
        body: fill('M13 50 V30 A19 19 0 0 1 51 30 V50 H45 V31 A13 13 0 0 0 19 31 V50 Z') +
            line('M27 34 L25 50 M37 34 L39 50', 2.5) + line('M25 40 H39 M24.5 46 H39.5', 2)
    },
    train_yard: { tone: 'red', name: 'Train Yard', body: trainFront },
    underwater_lab: {
        tone: 'blue', name: 'Underwater Lab',
        body: fill('M27 12 H37 V16 H35 V26 L46 46 Q48 51 43 51 H21 Q16 51 18 46 L29 26 V16 H27 Z') +
            cut('M24.5 40 H39.5 L43 47 H21 Z') + fill('M47 16 a3 3 0 1 0 0.1 0 Z') + fill('M44 26 a2 2 0 1 0 0.1 0 Z')
    },
    water_treatment: {
        tone: 'red', name: 'Water Treatment Plant',
        body: fill('M32 11 C32 11 18 28 18 37 A14 14 0 0 0 46 37 C46 28 32 11 32 11 Z') +
            `<path d="M25 37 A7 7 0 0 0 32 44" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/>`
    },
    water_well: {
        tone: 'red', name: 'Water Well',
        body: fill('M12 26 L32 13 L52 26 Z') + line('M19 26 V40 M45 26 V40', 3.5) + fill('M15 40 H49 V52 H15 Z') +
            line('M32 26 V33', 2) + fill('M28 33 H36 V38 H28 Z')
    }
};

/* Rust+ monument token (or prefab path) -> icon key. First match wins, so order matters. */
const RULES = [
    [/train_tunnel|tunnel_entrance/, 'train_tunnel'],
    [/underwater|moonpool/, 'underwater_lab'],
    [/large_oil_rig|oil_rig_large|largeoilrig/, 'large_oil_rig'],
    [/oil_rig|oilrig/, 'small_oil_rig'],
    [/launch_?site/, 'launch_site'],
    [/airfield/, 'airfield'],
    [/arctic/, 'arctic_base'],
    [/bandit/, 'bandit_camp'],
    [/dome/, 'dome'],
    [/excavator/, 'excavator'],
    [/gas_?station|oxum/, 'gas_station'],
    [/harbou?r/, 'harbor'],
    [/junkyard/, 'junkyard'],
    [/lighthouse/, 'lighthouse'],
    [/abandoned_?military_?base|military_base/, 'military_base'],
    [/military_tunnel/, 'military_tunnels'],
    [/missile_silo/, 'missile_silo'],
    [/mining_outpost|warehouse/, 'mining_outpost'],
    [/sulfur/, 'sulfur_quarry'],
    [/hqm/, 'hqm_quarry'],
    [/stone/, 'stone_quarry'],
    [/quarry/, 'quarry'],
    [/outpost|compound/, 'outpost'],
    [/power_?plant/, 'power_plant'],
    [/stables_b|barn/, 'large_barn'],
    [/stables?_a|stables?$|ranch/, 'ranch'],
    [/sewer/, 'sewer_branch'],
    [/supermarket/, 'supermarket'],
    [/satellite/, 'satellite_dish'],
    [/train_?yard/, 'train_yard'],
    [/water_treatment/, 'water_treatment'],
    [/water_well/, 'water_well'],
    [/large_fishing/, 'large_fishing_village'],
    [/fishing/, 'fishing_village'],
    [/ferry/, 'ferry_terminal'],
    [/swamp|cabin/, 'cabins']
];

export function iconKeyForToken(token) {
    let t = String(token || '').toLowerCase();
    if (t.includes('/')) t = t.split('/').pop().replace(/\.prefab$/, '');
    t = t.replace(/[\s-]+/g, '_').replace(/_(display|monument)_name$/, '');
    for (const [re, key] of RULES) if (re.test(t)) return key;
    return 'monument';
}

export function monumentSvg(key, size = 64) {
    const icon = MONUMENT_ICONS[key] || MONUMENT_ICONS.monument;
    const [bg, rim] = TONES[icon.tone];
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64" color="${bg}">` +
        `<circle cx="32" cy="32" r="29.5" fill="${bg}" stroke="${rim}" stroke-width="3"/>${icon.body}</svg>`;
}
