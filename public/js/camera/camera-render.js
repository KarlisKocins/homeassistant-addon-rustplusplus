/*
    HD render of a Rust+ camera image (public/js/camera/camera-rays.js). Rust+ sends a 320x180
    depth image per camera: distance, how squarely each surface faces the camera, and a material
    (terrain, water, rock, wood, metal, player...). The Rust+ app and RustPlusDesktop's free view
    paint that as flat colour blocks. This renderer treats it as the depth buffer it is:

    - unpainted pixels are filled from painted neighbours, so the picture is whole from the first frame,
    - natural material colours, lit by the surface alignment plus a light from normals rebuilt from depth,
    - ambient occlusion in creases, distance haze and a sky gradient that follows the in-game time,
    - an edge-aware upscale: smooth inside a surface, crisp at silhouettes, with soft outlines.

    Pure functions with no DOM, so the WebUI (canvas) and the add-on (Discord PNG) share it.
    The projection of entity labels follows HandyS11/RustPlusApi CameraProjection.cs (MIT).
*/

import { SKY, UNPAINTED } from './camera-rays.js';

const SKY_MAT = 255;

/* Base colours (linear-ish 0..1) per material: default, terrain, water, rock, stones, wood, metal, player. */
const MATERIAL_COLOURS = [
    [0.64, 0.62, 0.58],
    [0.47, 0.50, 0.33],
    [0.20, 0.42, 0.58],
    [0.56, 0.54, 0.50],
    [0.68, 0.66, 0.62],
    [0.66, 0.48, 0.30],
    [0.56, 0.50, 0.46],
    [0.95, 0.32, 0.22]
];

function mix(a, b, t) {
    return a + (b - a) * t;
}

function clamp01(v) {
    return v < 0 ? 0 : (v > 1 ? 1 : v);
}

/* 0 at midnight, 1 at noon, smooth through dawn and dusk (sunrise ~6, sunset ~19). */
export function daylight(timeOfDay) {
    if (typeof timeOfDay !== 'number' || !Number.isFinite(timeOfDay)) return 1;
    const t = ((timeOfDay % 24) + 24) % 24;
    if (t >= 7 && t <= 18) return 1;
    if (t <= 5 || t >= 20.5) return 0;
    if (t < 7) return (t - 5) / 2;
    return 1 - (t - 18) / 2.5;
}

function skyColours(day) {
    const night = { top: [0.03, 0.05, 0.12], horizon: [0.12, 0.16, 0.26] };
    const noon = { top: [0.36, 0.58, 0.86], horizon: [0.80, 0.88, 0.95] };
    const dusk = { top: [0.30, 0.34, 0.56], horizon: [0.96, 0.66, 0.44] };
    const pick = (k, i) => {
        if (day >= 1) return noon[k][i];
        if (day <= 0) return night[k][i];
        /* dawn/dusk: through the warm colour in the middle */
        return day < 0.5 ? mix(night[k][i], dusk[k][i], day * 2) : mix(dusk[k][i], noon[k][i], (day - 0.5) * 2);
    };
    return {
        top: [pick('top', 0), pick('top', 1), pick('top', 2)],
        horizon: [pick('horizon', 0), pick('horizon', 1), pick('horizon', 2)]
    };
}

/* Fills unpainted pixels from the nearest painted ones (a few dilation passes, then sky). */
function fillHoles(rays, width, height) {
    let src = Int32Array.from(rays);
    let holes = 0;
    for (let i = 0; i < src.length; i++) if (src[i] === UNPAINTED) holes++;
    let pass = 0;
    while (holes > 0 && pass < 12) {
        const dst = Int32Array.from(src);
        holes = 0;
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const i = y * width + x;
                if (src[i] !== UNPAINTED) continue;
                let found = UNPAINTED;
                if (x > 0 && src[i - 1] !== UNPAINTED) found = src[i - 1];
                else if (x < width - 1 && src[i + 1] !== UNPAINTED) found = src[i + 1];
                else if (y > 0 && src[i - width] !== UNPAINTED) found = src[i - width];
                else if (y < height - 1 && src[i + width] !== UNPAINTED) found = src[i + width];
                if (found === UNPAINTED) holes++;
                else dst[i] = found;
            }
        }
        src = dst;
        pass++;
    }
    if (holes > 0) for (let i = 0; i < src.length; i++) if (src[i] === UNPAINTED) src[i] = SKY;
    return src;
}

/*
    image: a CameraImage. options:
    - scale: output size multiplier (default 3),
    - timeOfDay: in-game hour 0..24 from the frame, for the sky and light,
    - verticalFov: degrees (default 65), for normals rebuilt from depth,
    - classic: true for the flat Rust+ app colours, only upscaled.
    Returns { width, height, data } with data an RGBA Uint8ClampedArray.
*/
export function renderHd(image, options = {}) {
    const scale = Math.max(1, Math.min(6, Math.round(options.scale || 3)));
    const w = image.width;
    const h = image.height;
    const n = w * h;
    const rays = fillHoles(image.rays, w, h);
    const day = daylight(options.timeOfDay);
    const sky = skyColours(day);
    const vfov = (options.verticalFov > 1 && options.verticalFov < 179 ? options.verticalFov : 65) * Math.PI / 180;

    const mat = new Uint8Array(n);
    const dist = new Float32Array(n);
    const align = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        const r = rays[i];
        if (r === SKY) {
            mat[i] = SKY_MAT;
            dist[i] = 1023;
            align[i] = 0;
        }
        else {
            mat[i] = (r & 255) % 8;
            dist[i] = Math.max(0.5, r >> 16);
            align[i] = ((r >> 8) & 63) / 63;
        }
    }

    /* Distances are whole units, so flat floors step in visible bands. Smooth them within each
       surface (5x5, same material, no depth jumps) before rebuilding normals and occlusion. */
    const smooth = new Float32Array(n);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = y * w + x;
            if (mat[i] === SKY_MAT) { smooth[i] = dist[i]; continue; }
            const limit = Math.max(4, dist[i] * 0.08);
            let total = 0, count = 0;
            for (let dy = -2; dy <= 2; dy++) {
                const yy = y + dy;
                if (yy < 0 || yy >= h) continue;
                for (let dx = -2; dx <= 2; dx++) {
                    const xx = x + dx;
                    if (xx < 0 || xx >= w) continue;
                    const j = yy * w + xx;
                    if (mat[j] !== mat[i] || Math.abs(dist[j] - dist[i]) > limit) continue;
                    total += dist[j];
                    count++;
                }
            }
            smooth[i] = total / count;
        }
    }

    /* Camera-space positions: the ray through pixel (x, y) scaled by its distance. */
    const tanY = Math.tan(vfov / 2);
    const tanX = tanY * w / h;
    const px = new Float32Array(n);
    const py = new Float32Array(n);
    const pz = new Float32Array(n);
    for (let y = 0; y < h; y++) {
        const vy = (1 - 2 * (y + 0.5) / h) * tanY;
        for (let x = 0; x < w; x++) {
            const i = y * w + x;
            const vx = (2 * (x + 0.5) / w - 1) * tanX;
            const len = Math.sqrt(vx * vx + vy * vy + 1);
            const d = smooth[i];
            px[i] = vx / len * d;
            py[i] = vy / len * d;
            pz[i] = d / len;
        }
    }

    const sameSurface = (a, b) => mat[a] === mat[b] && mat[a] !== SKY_MAT &&
        Math.abs(dist[a] - dist[b]) < Math.max(4, dist[a] * 0.06);

    /* Light from above, slightly left and towards the camera (camera space). */
    const lx = -0.35, ly = 0.80, lz = -0.48;
    const colour = new Float32Array(n * 3);
    const edge = new Float32Array(n);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = y * w + x;
            const o = i * 3;
            if (mat[i] === SKY_MAT) {
                const t = Math.pow(y / Math.max(1, h - 1), 0.8);
                colour[o] = mix(sky.top[0], sky.horizon[0], t);
                colour[o + 1] = mix(sky.top[1], sky.horizon[1], t);
                colour[o + 2] = mix(sky.top[2], sky.horizon[2], t);
                continue;
            }

            const base = MATERIAL_COLOURS[mat[i]];
            if (options.classic) {
                colour[o] = base[0] * align[i];
                colour[o + 1] = base[1] * align[i];
                colour[o + 2] = base[2] * align[i];
                continue;
            }

            /* Normal from the depth of same-surface neighbours (central differences when possible). */
            const l = x > 0 && sameSurface(i, i - 1) ? i - 1 : i;
            const r = x < w - 1 && sameSurface(i, i + 1) ? i + 1 : i;
            const u = y > 0 && sameSurface(i, i - w) ? i - w : i;
            const d = y < h - 1 && sameSurface(i, i + w) ? i + w : i;
            let nx = 0, ny = 0, nz = -1;
            if (l !== r && u !== d) {
                const ax = px[r] - px[l], ay = py[r] - py[l], az = pz[r] - pz[l];
                const bx = px[u] - px[d], by = py[u] - py[d], bz = pz[u] - pz[d];
                nx = ay * bz - az * by;
                ny = az * bx - ax * bz;
                nz = ax * by - ay * bx;
                const nl = Math.hypot(nx, ny, nz) || 1;
                nx /= nl; ny /= nl; nz /= nl;
                if (nz > 0) { nx = -nx; ny = -ny; nz = -nz; }
            }
            /* Close up, distances are too coarse (a few whole units) for normals: fade the light to neutral. */
            const trust = clamp01((smooth[i] - 14) / 40);
            const sun = mix(0.5, Math.max(0, nx * lx + ny * ly + nz * lz), trust);

            /* Ambient occlusion: how many neighbours in a 5x5 window sit in front of this pixel. */
            let occl = 0, count = 0;
            for (let dy = -2; dy <= 2; dy++) {
                const yy = y + dy;
                if (yy < 0 || yy >= h) continue;
                for (let dx = -2; dx <= 2; dx++) {
                    const xx = x + dx;
                    if (xx < 0 || xx >= w || (dx === 0 && dy === 0)) continue;
                    const j = yy * w + xx;
                    if (mat[j] === SKY_MAT) { count++; continue; }
                    const diff = smooth[i] - smooth[j];
                    if (diff > 1.5) occl += Math.min(1, (diff - 1.5) / (3 + smooth[i] * 0.06));
                    count++;
                }
            }
            const ao = 1 - 0.45 * trust * (count ? occl / count : 0);

            const dayLight = mix(0.45, 1, day);
            const light = (0.32 + 0.50 * Math.pow(align[i], 0.85) + 0.36 * sun) * ao * dayLight;
            /* Distance haze towards the horizon colour. */
            const haze = clamp01(Math.pow(dist[i] / 1023, 1.4) * 0.75);
            for (let c = 0; c < 3; c++) {
                const lit = base[c] * light;
                colour[o + c] = mix(lit, sky.horizon[c] * mix(0.8, 1, day), haze);
            }

            /* Outline where the surface breaks: another material or a jump in depth. */
            let e = 0;
            for (let k = 0; k < 4; k++) {
                const j = k === 0 ? (x > 0 ? i - 1 : -1) : k === 1 ? (x < w - 1 ? i + 1 : -1) :
                    k === 2 ? (y > 0 ? i - w : -1) : (y < h - 1 ? i + w : -1);
                if (j < 0) continue;
                if (mat[j] === SKY_MAT) { e = Math.max(e, 0.6); continue; }
                const jump = Math.abs(dist[i] - dist[j]) / Math.max(6, Math.min(dist[i], dist[j]) * 0.15);
                if (mat[j] !== mat[i]) e = Math.max(e, 0.45);
                if (jump > 1) e = Math.max(e, Math.min(1, jump * 0.5));
            }
            /* Only the nearer side of a depth edge draws the line. */
            edge[i] = e * clamp01(1 - dist[i] / 900);
        }
    }

    const ow = w * scale;
    const oh = h * scale;
    const out = new Uint8ClampedArray(ow * oh * 4);
    const GAMMA = new Uint8ClampedArray(1025);
    for (let k = 0; k <= 1024; k++) GAMMA[k] = Math.round(255 * Math.pow(k / 1024, 1 / 1.15));
    const gamma = (v) => GAMMA[v <= 0 ? 0 : (v >= 1 ? 1024 : (v * 1024) | 0)];
    const vigX = new Float32Array(ow);
    for (let ox = 0; ox < ow; ox++) { const v = (ox / ow) * 2 - 1; vigX[ox] = v * v; }

    for (let oy = 0; oy < oh; oy++) {
        const sy = (oy + 0.5) / scale - 0.5;
        const y0 = Math.max(0, Math.min(h - 1, Math.floor(sy)));
        const y1 = Math.min(h - 1, y0 + 1);
        const fy = clamp01(sy - y0);
        const ny = fy < 0.5 ? y0 : y1;
        const vy = (oy / oh) * 2 - 1;
        const vy2 = vy * vy;
        for (let ox = 0; ox < ow; ox++) {
            const sx = (ox + 0.5) / scale - 0.5;
            const x0 = Math.max(0, Math.min(w - 1, Math.floor(sx)));
            const x1 = Math.min(w - 1, x0 + 1);
            const fx = clamp01(sx - x0);
            const nearest = ny * w + (fx < 0.5 ? x0 : x1);

            let r = 0, g = 0, b = 0, sum = 0, edgeSum = 0;
            const dn = dist[nearest];
            const mn = mat[nearest];
            const tol = Math.max(4, dn * 0.06);
            for (let k = 0; k < 4; k++) {
                const j = (k < 2 ? y0 : y1) * w + ((k & 1) ? x1 : x0);
                const wk = ((k & 1) ? fx : 1 - fx) * (k < 2 ? 1 - fy : fy);
                edgeSum += edge[j] * wk;
                const same = mat[j] === mn && (mn === SKY_MAT || Math.abs(dist[j] - dn) < tol);
                if (!same) continue;
                r += colour[j * 3] * wk;
                g += colour[j * 3 + 1] * wk;
                b += colour[j * 3 + 2] * wk;
                sum += wk;
            }
            if (sum <= 0) {
                r = colour[nearest * 3]; g = colour[nearest * 3 + 1]; b = colour[nearest * 3 + 2]; sum = 1;
            }
            const outline = options.classic ? 1 : 1 - 0.5 * clamp01(edgeSum);

            /* Soft vignette. */
            const vt = (vigX[ox] + vy2) / 2;
            const vig = options.classic ? 1 : 1 - 0.18 * vt * vt;

            const o = (oy * ow + ox) * 4;
            out[o] = gamma(r / sum * outline * vig);
            out[o + 1] = gamma(g / sum * outline * vig);
            out[o + 2] = gamma(b / sum * outline * vig);
            out[o + 3] = 255;
        }
    }

    return { width: ow, height: oh, data: out };
}

/*
    Projects a camera-space point (AppCameraRays entity position: x right, y up, z forward) onto
    the camera image, in source pixels with row 0 at the top. Null when it is behind the camera.
*/
export function projectEntity(position, verticalFov, width, height) {
    if (!position || !(position.z > 0)) return null;
    const worldHeight = 2 * Math.tan(Math.PI / 360 * (verticalFov || 65));
    const across = position.x / (position.z * worldHeight * width / height);
    const up = position.y / (position.z * worldHeight);
    return {
        x: across * width + width / 2,
        y: height - 1 - (up * height + height / 2)
    };
}
