/*
    Fallback 3D models for the camera world view (three.js).

    Our own low-poly stand-ins for Rust's building pieces, deployables, trees,
    ores and players. Used for any model that is not in the local models folder
    (see DOCS.md, "Camera 3D models"). Everything here is drawn from primitives
    and canvas textures made in code: no game assets.

    Sizes follow Rust's building grid: a foundation is 3 x 3 m, a wall 3 m high.
*/

import * as THREE from 'three';

const textureCache = new Map();

function canvasTexture(key, size, draw) {
    if (textureCache.has(key)) return textureCache.get(key);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    draw(ctx, size);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.anisotropy = 4;
    textureCache.set(key, texture);
    return texture;
}

/* Small deterministic random so textures look the same every load. */
function rng(seed) {
    let s = seed >>> 0;
    return () => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 4294967296;
    };
}

function noiseFill(ctx, size, base, spread, seed) {
    const r = rng(seed);
    const img = ctx.getImageData(0, 0, size, size);
    for (let i = 0; i < img.data.length; i += 4) {
        const n = (r() - 0.5) * spread;
        img.data[i] = Math.max(0, Math.min(255, base[0] + n));
        img.data[i + 1] = Math.max(0, Math.min(255, base[1] + n));
        img.data[i + 2] = Math.max(0, Math.min(255, base[2] + n));
        img.data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
}

const TEXTURES = {
    twig: () => canvasTexture('twig', 256, (ctx, s) => {
        ctx.fillStyle = 'rgba(0,0,0,0)';
        ctx.clearRect(0, 0, s, s);
        ctx.strokeStyle = '#b89a62';
        ctx.lineWidth = 10;
        ctx.strokeRect(8, 8, s - 16, s - 16);
        ctx.beginPath();
        ctx.moveTo(8, 8); ctx.lineTo(s - 8, s - 8);
        ctx.moveTo(s - 8, 8); ctx.lineTo(8, s - 8);
        ctx.stroke();
    }),
    wood: () => canvasTexture('wood', 256, (ctx, s) => {
        noiseFill(ctx, s, [128, 88, 52], 26, 11);
        const r = rng(12);
        for (let y = 0; y < s; y += 32) {
            ctx.fillStyle = 'rgba(40,24,10,0.55)';
            ctx.fillRect(0, y, s, 3);
            ctx.fillStyle = `rgba(255,220,170,${0.05 + r() * 0.08})`;
            ctx.fillRect(0, y + 3, s, 29);
            for (let k = 0; k < 6; k++) {
                ctx.fillStyle = 'rgba(60,36,16,0.25)';
                ctx.fillRect(r() * s, y + 6 + r() * 22, 30 + r() * 60, 1);
            }
        }
    }),
    stone: () => canvasTexture('stone', 256, (ctx, s) => {
        noiseFill(ctx, s, [138, 134, 126], 30, 21);
        const r = rng(22);
        ctx.strokeStyle = 'rgba(50,48,44,0.7)';
        ctx.lineWidth = 3;
        for (let row = 0, y = 0; y < s; row++, y += 42) {
            ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(s, y); ctx.stroke();
            const off = row % 2 ? 0 : 40;
            for (let x = off; x < s; x += 60 + r() * 30) {
                ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y + 42); ctx.stroke();
            }
        }
    }),
    metal: () => canvasTexture('metal', 256, (ctx, s) => {
        noiseFill(ctx, s, [96, 92, 86], 18, 31);
        const r = rng(32);
        for (let k = 0; k < 40; k++) {
            ctx.fillStyle = `rgba(${150 + r() * 40},${70 + r() * 30},30,${0.15 + r() * 0.25})`;
            ctx.beginPath();
            ctx.ellipse(r() * s, r() * s, 6 + r() * 24, 3 + r() * 12, r() * 3, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.strokeStyle = 'rgba(30,30,30,0.8)';
        ctx.lineWidth = 4;
        ctx.strokeRect(2, 2, s / 2 - 4, s - 4);
        ctx.strokeRect(s / 2 + 2, 2, s / 2 - 4, s - 4);
        ctx.fillStyle = 'rgba(200,200,200,0.6)';
        for (let y = 14; y < s; y += 40) {
            for (const x of [10, s / 2 - 10, s / 2 + 10, s - 10]) {
                ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2); ctx.fill();
            }
        }
    }),
    armored: () => canvasTexture('armored', 256, (ctx, s) => {
        noiseFill(ctx, s, [70, 72, 74], 12, 41);
        ctx.strokeStyle = 'rgba(20,20,22,0.9)';
        ctx.lineWidth = 6;
        for (let y = 0; y < s; y += 64) {
            for (let x = (y / 64) % 2 ? 32 : 0; x < s; x += 64) ctx.strokeRect(x, y, 64, 64);
        }
    })
};

const materialCache = new Map();

export function gradeMaterial(grade) {
    if (materialCache.has(grade)) return materialCache.get(grade);
    const map = (TEXTURES[grade] || TEXTURES.wood)();
    const material = new THREE.MeshStandardMaterial({
        map,
        roughness: grade === 'metal' || grade === 'armored' ? 0.55 : 0.9,
        metalness: grade === 'metal' || grade === 'armored' ? 0.35 : 0,
        transparent: grade === 'twig',
        alphaTest: grade === 'twig' ? 0.5 : 0,
        side: grade === 'twig' ? THREE.DoubleSide : THREE.FrontSide
    });
    materialCache.set(grade, material);
    return material;
}

function flat(color, extra = {}) {
    return new THREE.MeshStandardMaterial({ color, roughness: 0.85, flatShading: true, ...extra });
}

function box(w, h, d, material, x = 0, y = 0, z = 0) {
    const geometry = new THREE.BoxGeometry(w, h, d);
    /* Scale UVs to metres so textures keep the same size on every piece. */
    const uv = geometry.attributes.uv;
    const pos = geometry.attributes.position;
    const nrm = geometry.attributes.normal;
    for (let i = 0; i < uv.count; i++) {
        const nx = Math.abs(nrm.getX(i)), ny = Math.abs(nrm.getY(i));
        const u = nx > 0.5 ? pos.getZ(i) : pos.getX(i);
        const v = ny > 0.5 ? pos.getZ(i) : pos.getY(i);
        uv.setXY(i, u / 3, v / 3);
    }
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = mesh.receiveShadow = true;
    return mesh;
}

function group(...children) {
    const g = new THREE.Group();
    for (const c of children) g.add(c);
    return g;
}

const T = 0.2;   /* wall thickness */

/* Building pieces: origin at the piece's base centre, wall facing +z. */
export const building = {
    foundation: (grade) => box(3, 1, 3, gradeMaterial(grade), 0, 0.5, 0),
    floor: (grade) => box(3, 0.1, 3, gradeMaterial(grade), 0, 0.05, 0),
    wall: (grade) => box(3, 3, T, gradeMaterial(grade), 0, 1.5, 0),
    'wall.half': (grade) => box(3, 1.5, T, gradeMaterial(grade), 0, 0.75, 0),
    'wall.low': (grade) => box(3, 1, T, gradeMaterial(grade), 0, 0.5, 0),
    'wall.doorway': (grade) => {
        const m = gradeMaterial(grade);
        return group(box(0.9, 3, T, m, -1.05, 1.5, 0), box(0.9, 3, T, m, 1.05, 1.5, 0), box(1.2, 0.6, T, m, 0, 2.7, 0));
    },
    'wall.window': (grade) => {
        const m = gradeMaterial(grade);
        return group(box(3, 1.1, T, m, 0, 0.55, 0), box(3, 0.8, T, m, 0, 2.6, 0),
            box(1.05, 1.1, T, m, -0.975, 1.65, 0), box(1.05, 1.1, T, m, 0.975, 1.65, 0));
    },
    'wall.frame': (grade) => {
        const m = gradeMaterial(grade);
        return group(box(0.3, 3, T, m, -1.35, 1.5, 0), box(0.3, 3, T, m, 1.35, 1.5, 0), box(3, 0.3, T, m, 0, 2.85, 0));
    },
    roof: (grade) => {
        const m = gradeMaterial(grade);
        const slab = box(3, 0.15, 3.35, m, 0, 0, 0);
        slab.rotation.x = -Math.atan2(1.5, 3);
        slab.position.set(0, 0.75, 0);
        return group(slab);
    },
    'stairs.l': (grade) => {
        const m = gradeMaterial(grade);
        const g = new THREE.Group();
        for (let i = 0; i < 6; i++) g.add(box(1.4, 0.25, 0.5, m, -0.75, 0.25 * i + 0.125, 1.25 - i * 0.5));
        for (let i = 0; i < 6; i++) g.add(box(1.4, 0.25, 0.5, m, 0.75, 1.5 + 0.25 * i + 0.125, -1.25 + i * 0.5));
        return g;
    }
};

export const doors = {
    'door.hinged': (grade = 'metal') => {
        const m = grade === 'wood' ? gradeMaterial('wood') : gradeMaterial(grade);
        const door = box(1.15, 2.35, 0.08, m, 0, 1.175, 0);
        const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.18, 8), flat(0x2a2a2a, { metalness: 0.6 }));
        handle.rotation.z = Math.PI / 2;
        handle.position.set(0.42, 1.1, 0.08);
        return group(door, handle);
    },
    'wall.external.high': (grade = 'wood') => {
        const g = new THREE.Group();
        if (grade === 'wood') {
            const m = flat(0x7b5a39);
            for (let i = 0; i < 10; i++) {
                const log = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.18, 6, 7), m);
                log.position.set(-2.7 + i * 0.6, 3, 0);
                const tip = new THREE.Mesh(new THREE.ConeGeometry(0.17, 0.5, 7), m);
                tip.position.set(-2.7 + i * 0.6, 6.25, 0);
                log.castShadow = tip.castShadow = true;
                g.add(log, tip);
            }
        }
        else {
            g.add(box(6, 6, 0.6, gradeMaterial('stone'), 0, 3, 0));
        }
        return g;
    }
};

export const deployables = {
    'cupboard.tool': () => {
        const wood = gradeMaterial('wood');
        return group(box(0.9, 1.6, 0.5, wood, 0, 0.8, 0), box(0.7, 0.4, 0.04, flat(0x1d3f2a), 0, 1.25, 0.27));
    },
    'box.wooden.large': () => {
        const wood = gradeMaterial('wood');
        const g = group(box(1.5, 0.75, 0.8, wood, 0, 0.375, 0));
        for (const x of [-0.7, 0.7]) g.add(box(0.06, 0.78, 0.84, flat(0x3a3a3a, { metalness: 0.5 }), x, 0.39, 0));
        return g;
    },
    autoturret: () => {
        const dark = flat(0x404448, { metalness: 0.5 });
        const head = group(box(0.5, 0.35, 0.55, dark, 0, 0, 0));
        const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.6, 8), flat(0x1a1a1a));
        barrel.rotation.x = Math.PI / 2;
        barrel.position.set(0, 0, 0.5);
        const eye = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), new THREE.MeshBasicMaterial({ color: 0x3dff6a }));
        eye.position.set(0.15, 0.1, 0.28);
        head.add(barrel, eye);
        head.position.y = 0.75;
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.2, 0.6, 8), dark);
        post.position.y = 0.3;
        post.castShadow = true;
        return group(post, head);
    },
    cctv: () => {
        const body = box(0.18, 0.15, 0.35, flat(0xd8d8d0), 0, 0, 0);
        const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.05, 10), flat(0x111111));
        lens.rotation.x = Math.PI / 2;
        lens.position.z = 0.19;
        return group(body, lens);
    },
    furnace: () => {
        const stone = gradeMaterial('stone');
        const g = group(box(1, 1.2, 1, stone, 0, 0.6, 0));
        const glow = box(0.4, 0.25, 0.05, new THREE.MeshBasicMaterial({ color: 0xff7a1a }), 0, 0.3, 0.51);
        g.add(glow);
        return g;
    },
    sleepingbag: () => box(0.8, 0.12, 2, flat(0x5d6b3a), 0, 0.06, 0)
};

/* Trees and rocks: shape varies by seed so a forest is not copy-pasted. */
export const nature = {
    pine: (seed = 1) => {
        const r = rng(seed);
        const h = 9 + r() * 6;
        const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.3, h, 6), flat(0x5a4030));
        trunk.position.y = h / 2;
        const g = group(trunk);
        const leaves = flat(new THREE.Color().setHSL(0.33 + r() * 0.04, 0.35, 0.18 + r() * 0.06));
        for (let i = 0; i < 4; i++) {
            const radius = 2.4 - i * 0.5;
            const cone = new THREE.Mesh(new THREE.ConeGeometry(radius, 3.2, 7), leaves);
            cone.position.y = h * 0.35 + i * (h * 0.17);
            cone.rotation.y = r() * Math.PI;
            cone.castShadow = true;
            g.add(cone);
        }
        trunk.castShadow = true;
        return g;
    },
    birch: (seed = 1) => {
        const r = rng(seed);
        const h = 7 + r() * 4;
        const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.2, h, 6), flat(0xdcd8cc));
        trunk.position.y = h / 2;
        trunk.castShadow = true;
        const g = group(trunk);
        const leaves = flat(new THREE.Color().setHSL(0.2 + r() * 0.05, 0.45, 0.35));
        for (let i = 0; i < 5; i++) {
            const blob = new THREE.Mesh(new THREE.IcosahedronGeometry(1.2 + r() * 0.8, 0), leaves);
            blob.position.set((r() - 0.5) * 2, h * 0.6 + r() * h * 0.4, (r() - 0.5) * 2);
            blob.castShadow = true;
            g.add(blob);
        }
        return g;
    },
    dead: (seed = 1) => {
        const r = rng(seed);
        const m = flat(0x4a3a2c);
        const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.25, 7, 5), m);
        trunk.position.y = 3.5;
        const g = group(trunk);
        for (let i = 0; i < 4; i++) {
            const branch = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.09, 2.5, 4), m);
            branch.position.set(0, 3 + i, 0);
            branch.rotation.set((r() - 0.5) * 1.6, r() * 6, 0.6 + r() * 0.6);
            g.add(branch);
        }
        return g;
    },
    rock: (seed = 1, size = 2, tint = 0x8a8680) => {
        const r = rng(seed);
        const geometry = new THREE.IcosahedronGeometry(size, 1);
        const pos = geometry.attributes.position;
        for (let i = 0; i < pos.count; i++) {
            const k = 0.75 + r() * 0.45;
            pos.setXYZ(i, pos.getX(i) * k, pos.getY(i) * k * 0.7, pos.getZ(i) * k);
        }
        geometry.computeVertexNormals();
        const mesh = new THREE.Mesh(geometry, flat(tint));
        mesh.position.y = size * 0.3;
        mesh.castShadow = mesh.receiveShadow = true;
        return group(mesh);
    },
    ore: (kind = 'stone', seed = 1) => {
        const g = nature.rock(seed, 1.1, 0x8d8a84);
        const fleck = { stone: 0xb8b4aa, metal: 0x9a6a48, sulfur: 0xd8c040 }[kind] || 0xb8b4aa;
        const r = rng(seed + 7);
        for (let i = 0; i < 7; i++) {
            const bit = new THREE.Mesh(new THREE.IcosahedronGeometry(0.18 + r() * 0.12, 0), flat(fleck, { emissive: kind === 'sulfur' ? 0x302800 : 0 }));
            const a = r() * Math.PI * 2;
            bit.position.set(Math.cos(a) * 0.9, 0.2 + r() * 0.7, Math.sin(a) * 0.9);
            g.add(bit);
        }
        return g;
    }
};

/* Player figure about 1.8 m tall, facing +z. */
export function player({ shirt = 0x3f5a7a, trousers = 0x2f3236, skin = 0xd2a27e, hazmat = false } = {}) {
    const body = flat(hazmat ? 0xd0b21c : shirt);
    const legs = flat(hazmat ? 0xd0b21c : trousers);
    const g = new THREE.Group();
    const torso = box(0.46, 0.62, 0.26, body, 0, 1.18, 0);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.13, 12, 10), hazmat ? flat(0x222222) : flat(skin));
    head.position.y = 1.64;
    head.castShadow = true;
    const legL = box(0.18, 0.85, 0.2, legs, -0.12, 0.43, 0);
    const legR = box(0.18, 0.85, 0.2, legs, 0.12, 0.43, 0);
    const armL = box(0.13, 0.62, 0.15, body, -0.31, 1.17, 0);
    const armR = box(0.13, 0.62, 0.15, body, 0.31, 1.17, 0.08);
    armR.rotation.x = -0.6;
    const gun = box(0.06, 0.1, 0.65, flat(0x222222), 0.31, 1.0, 0.42);
    g.add(torso, head, legL, legR, armL, armR, gun);
    return g;
}

/* Name label that always faces the camera. */
export function nameLabel(text, color = '#e8e8e8') {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    ctx.font = 'bold 40px sans-serif';
    const w = Math.ceil(ctx.measureText(text).width) + 36;
    canvas.width = w;
    canvas.height = 64;
    ctx.font = 'bold 40px sans-serif';
    ctx.fillStyle = 'rgba(10,12,14,0.65)';
    ctx.beginPath();
    ctx.roundRect(0, 0, w, 64, 14);
    ctx.fill();
    ctx.fillStyle = color;
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 18, 34);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest: false }));
    sprite.scale.set(w / 64 * 0.45, 0.45, 1);
    sprite.renderOrder = 10;
    return sprite;
}
