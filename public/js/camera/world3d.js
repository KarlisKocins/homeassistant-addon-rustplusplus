/*
    3D camera view (three.js): the camera's surroundings rebuilt from the server's map file, seen
    from the camera's real position, with the live camera data on top.

    - Terrain, ground colours, water, roads and rocks come from the map file (src/util/levelWorld.js,
      /api/world3d/...). Trees grow where the map's forest layer is, grass where its grass layer is.
    - Bases and deployables come from the live rays: every pixel that hit wood, metal or a building
      surface becomes a point in the world, joined into shaded surfaces. Rust+ does not say which
      building piece was hit, so this is the shape the camera sees, not the game's models.
    - Players from the camera frame (or the Premium view) get a figure and a name tag.
    - Models are our own (fallback-models.js); no game assets.

    Rust uses a left-handed world (x east, y up, z north); three.js is right-handed, so z is flipped.
*/

import * as THREE from 'three';
import { nature, player as playerModel, nameLabel } from './fallback-models.js';
import { cameraAxes, cameraToWorld } from './camera-view.js';
import { SKY } from './camera-rays.js';

const T = (x, y, z) => new THREE.Vector3(x, y, -z);

/* Ray materials drawn from the rays (terrain, water and players come from elsewhere). */
const DEPTH_MATERIALS = new Map([
    [0, new THREE.Color(0x8f8b84)],   /* default: building surfaces, deployables */
    [3, new THREE.Color(0x85817a)],   /* rock: cliffs and boulders keep their real shape */
    [4, new THREE.Color(0x9a958c)],   /* stones */
    [5, new THREE.Color(0x9a6a3e)],   /* wood */
    [6, new THREE.Color(0x7d7a76)]    /* metal */
]);

function rng(seed) {
    let s = seed >>> 0;
    return () => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 4294967296;
    };
}

function base64Floats(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Float32Array(bytes.buffer);
}

function base64Bytes(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
}

function skyDome() {
    const material = new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
        uniforms: { day: { value: 1 } },
        vertexShader: 'varying vec3 p; void main(){ p = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
        fragmentShader: `uniform float day; varying vec3 p;
            float h(vec2 v){return fract(sin(dot(v,vec2(127.1,311.7)))*43758.5);}
            float n(vec2 v){vec2 i=floor(v),f=fract(v);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+1.),f.x),f.y);}
            void main(){ float y = max(p.y,0.);
              vec3 c = mix(vec3(0.78,0.86,0.92), vec3(0.32,0.55,0.85), pow(y,0.6));
              vec3 night = mix(vec3(0.05,0.07,0.12), vec3(0.01,0.02,0.05), y);
              vec2 uv = p.xz/(p.y+0.15)*2.; float cl = 0.; float a=.5;
              for(int i=0;i<5;i++){cl+=n(uv)*a; uv*=2.03; a*=.5;}
              cl = smoothstep(0.55,0.8,cl)*smoothstep(0.02,0.2,p.y);
              vec3 col = mix(c, vec3(1.), cl*0.85);
              gl_FragColor = vec4(mix(night, col, day),1.); }`
    });
    return new THREE.Mesh(new THREE.SphereGeometry(900, 32, 16), material);
}

export class World3D {
    constructor(container) {
        this.container = container;
        this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
        this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
        this.renderer.shadowMap.enabled = true;
        this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
        this.renderer.outputColorSpace = THREE.SRGBColorSpace;
        this.canvas = this.renderer.domElement;
        this.canvas.className = 'camera-world3d';
        container.appendChild(this.canvas);

        this.scene = new THREE.Scene();
        this.fogColour = new THREE.Color(0xc4d4dc);
        this.scene.fog = new THREE.Fog(this.fogColour, 120, 520);
        this.sky = skyDome();
        this.scene.add(this.sky);
        this.hemi = new THREE.HemisphereLight(0xcfe0ff, 0x4a4030, 0.9);
        this.scene.add(this.hemi);
        this.sun = new THREE.DirectionalLight(0xfff0d8, 2.4);
        this.sun.castShadow = true;
        this.sun.shadow.mapSize.set(2048, 2048);
        Object.assign(this.sun.shadow.camera, { left: -90, right: 90, top: 90, bottom: -90, near: 1, far: 600 });
        this.sun.shadow.bias = -0.0005;
        this.scene.add(this.sun, this.sun.target);

        this.camera = new THREE.PerspectiveCamera(65, 16 / 9, 0.2, 1200);
        this.terrain = new THREE.Group();
        this.depth = new THREE.Group();
        this.players = new THREE.Group();
        this.scene.add(this.terrain, this.depth, this.players);

        this.setTime(12);
        this.area = null;           /* { x, z } centre of the loaded map area (Rust world) */
        this.heightAt = () => 0;
        this.playerModels = new Map();
    }

    dispose() {
        this.renderer.dispose();
        this.canvas.remove();
    }

    resize(width, height) {
        if (!width || !height) return;
        this.renderer.setSize(width, height, false);
        this.camera.aspect = width / height;
        this.camera.updateProjectionMatrix();
    }

    needsArea(position) {
        return !this.area || Math.hypot(position.x - this.area.x, position.z - this.area.z) > 120;
    }

    /* Builds terrain, water, roads, rocks, trees and grass from /api/world3d data. */
    setArea(centre, terrain, objects) {
        this.area = { x: centre.x, z: centre.z };
        for (const child of [...this.terrain.children]) {
            this.terrain.remove(child);
            child.traverse?.((o) => { o.geometry?.dispose?.(); });
        }
        const n = terrain.n, step = terrain.step;
        const heights = base64Floats(terrain.heights);
        const water = base64Floats(terrain.water);
        const colours = base64Bytes(terrain.colours);
        const grass = terrain.grass ? base64Bytes(terrain.grass) : new Uint8Array(n * n);
        const forest = terrain.forest ? base64Bytes(terrain.forest) : new Uint8Array(n * n);
        const ox = terrain.originX, oz = terrain.originZ;

        this.heightAt = (x, z) => {
            const fx = (x - ox) / step, fz = (z - oz) / step;
            const i = Math.max(0, Math.min(n - 2, Math.floor(fx))), j = Math.max(0, Math.min(n - 2, Math.floor(fz)));
            const u = Math.max(0, Math.min(1, fx - i)), v = Math.max(0, Math.min(1, fz - j));
            const a = heights[j * n + i], b = heights[j * n + i + 1], c = heights[(j + 1) * n + i], d = heights[(j + 1) * n + i + 1];
            return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
        };

        /* Ground */
        const positions = new Float32Array(n * n * 3);
        const cols = new Float32Array(n * n * 3);
        const tmp = new THREE.Color();
        for (let j = 0; j < n; j++) {
            for (let i = 0; i < n; i++) {
                const k = j * n + i;
                const p = T(ox + i * step, heights[k], oz + j * step);
                positions.set([p.x, p.y, p.z], k * 3);
                tmp.setRGB(colours[k * 3] / 255, colours[k * 3 + 1] / 255, colours[k * 3 + 2] / 255, THREE.SRGBColorSpace);
                /* Lift the splat colours a little towards Rust's saturated summer palette. */
                tmp.offsetHSL(0, 0.12, 0.02);
                const noise = (Math.sin(i * 12.9898 + j * 78.233) * 43758.5453 % 1) * 0.04;
                cols.set([tmp.r + noise, tmp.g + noise, tmp.b + noise], k * 3);
            }
        }
        const index = [];
        for (let j = 0; j < n - 1; j++) {
            for (let i = 0; i < n - 1; i++) {
                const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
                index.push(a, b, c, b, d, c);
            }
        }
        const ground = new THREE.BufferGeometry();
        ground.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        ground.setAttribute('color', new THREE.BufferAttribute(cols, 3));
        ground.setIndex(index);
        ground.computeVertexNormals();
        const groundMesh = new THREE.Mesh(ground, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, side: THREE.DoubleSide }));
        groundMesh.receiveShadow = true;
        this.terrain.add(groundMesh);

        /* Water: the water layer where it is above the ground. */
        const wpos = new Float32Array(n * n * 3);
        let wet = 0;
        for (let k = 0; k < n * n; k++) {
            const i = k % n, j = Math.floor(k / n);
            const level = water[k] > heights[k] - 0.05 && water[k] > -400 ? water[k] : heights[k] - 2;
            if (water[k] > heights[k]) wet++;
            const p = T(ox + i * step, level, oz + j * step);
            wpos.set([p.x, p.y, p.z], k * 3);
        }
        if (wet > 0) {
            const wg = new THREE.BufferGeometry();
            wg.setAttribute('position', new THREE.BufferAttribute(wpos, 3));
            wg.setIndex(index);
            wg.computeVertexNormals();
            this.terrain.add(new THREE.Mesh(wg, new THREE.MeshStandardMaterial({
                color: 0x3d6274, roughness: 0.12, metalness: 0.1, transparent: true, opacity: 0.86
            })));
        }

        /* Roads: ribbons along the road paths, just above the ground. */
        const roadMat = new THREE.MeshStandardMaterial({ color: 0x8a8274, roughness: 1, polygonOffset: true, polygonOffsetFactor: -2 });
        for (const path of objects.paths || []) {
            if (path.kind !== 'road' || path.nodes.length < 2) continue;
            const half = Math.max(2, (path.width || 8) / 2);
            const verts = [], idx = [];
            path.nodes.forEach((node, i) => {
                const prev = path.nodes[Math.max(0, i - 1)], next = path.nodes[Math.min(path.nodes.length - 1, i + 1)];
                let dx = next[0] - prev[0], dz = next[2] - prev[2];
                const len = Math.hypot(dx, dz) || 1;
                dx /= len; dz /= len;
                for (const side of [-1, 1]) {
                    const x = node[0] - dz * half * side, z = node[2] + dx * half * side;
                    const p = T(x, this.heightAt(x, z) + 0.12, z);
                    verts.push(p.x, p.y, p.z);
                }
                if (i > 0) {
                    const a = (i - 1) * 2;
                    idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
                }
            });
            const g = new THREE.BufferGeometry();
            g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
            g.setIndex(idx);
            g.computeVertexNormals();
            const mesh = new THREE.Mesh(g, roadMat);
            mesh.material.side = THREE.DoubleSide;
            mesh.receiveShadow = true;
            this.terrain.add(mesh);
        }

        /* Rocks and decor from the map's prefabs (ids are not named, so all are drawn as rocks). */
        let seed = 1;
        for (const prefab of objects.prefabs || []) {
            if (prefab.category !== 'Decor') continue;
            const [x, y, z] = prefab.position;
            const s = Math.max(0.4, Math.min(6, (prefab.scale[0] + prefab.scale[1] + prefab.scale[2]) / 3));
            const rock = nature.rock(seed++, 2.5 * s);
            rock.position.copy(T(x, y, z));
            rock.rotation.y = -prefab.rotation[1] * Math.PI / 180;
            this.terrain.add(rock);
        }

        /* Trees on the forest layer, grass tufts on the grass layer: placed the same way every time. */
        const r = rng((Math.round(centre.x) * 73856093) ^ (Math.round(centre.z) * 19349663));
        let trees = 0;
        for (let j = 0; j < n && trees < 900; j += 2) {
            for (let i = 0; i < n && trees < 900; i += 2) {
                const k = j * n + i;
                if (water[k] > heights[k] || forest[k] < 40) continue;
                if (r() > forest[k] / 255 * 0.22) continue;
                const x = ox + (i + r()) * step, z = oz + (j + r()) * step;
                const kind = r();
                const tree = kind < 0.6 ? nature.pine(seed++) : kind < 0.9 ? nature.birch(seed++) : nature.dead(seed++);
                tree.position.copy(T(x, this.heightAt(x, z) - 0.2, z));
                tree.rotation.y = r() * 6.28;
                this.terrain.add(tree);
                trees++;
            }
        }
        const tuft = new THREE.ConeGeometry(0.12, 0.6, 3);
        tuft.translate(0, 0.3, 0);
        const tufts = new THREE.InstancedMesh(tuft, new THREE.MeshStandardMaterial({ color: 0x7fae45, roughness: 1, flatShading: true }), 12000);
        const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
        let count = 0;
        for (let tries = 0; tries < 60000 && count < 12000; tries++) {
            const x = centre.x + (r() - 0.5) * 160, z = centre.z + (r() - 0.5) * 160;
            const fi = Math.round((x - ox) / step), fj = Math.round((z - oz) / step);
            if (fi < 0 || fj < 0 || fi >= n || fj >= n) continue;
            const k = fj * n + fi;
            if (water[k] > heights[k] - 0.1 || r() * 255 > grass[k]) continue;
            e.set((r() - 0.5) * 0.5, r() * 6, (r() - 0.5) * 0.5);
            q.setFromEuler(e);
            const sc = 0.6 + r();
            m4.compose(T(x, this.heightAt(x, z) - 0.05, z), q, new THREE.Vector3(sc, sc, sc));
            tufts.setMatrixAt(count++, m4);
        }
        tufts.count = count;
        this.terrain.add(tufts);
    }

    /* Camera pose: Rust world position, rotation (Euler radians), vertical field of view. */
    setPose(pose) {
        if (!pose || !pose.cameraPosition) return;
        const { forward, up } = cameraAxes(pose.cameraRotation || { x: 0, y: 0, z: 0 });
        const p = pose.cameraPosition;
        this.camera.position.copy(T(p.x, p.y, p.z));
        this.camera.up.copy(T(up.x, up.y, up.z));
        this.camera.lookAt(T(p.x + forward.x, p.y + forward.y, p.z + forward.z));
        if (pose.verticalFov > 1 && pose.verticalFov < 179) this.camera.fov = pose.verticalFov;
        this.camera.updateProjectionMatrix();
        this.pose = pose;
        this.sun.target.position.copy(this.camera.position);
        this.sun.position.copy(this.camera.position).add(this.sunDirection.clone().multiplyScalar(250));
    }

    /* In-game hour (0-24): sun height, light and sky. */
    setTime(hour) {
        const h = Number.isFinite(hour) ? hour : 12;
        const angle = (h - 6) / 12 * Math.PI;
        const height = Math.sin(angle);
        const day = Math.max(0, Math.min(1, height * 2.5 + 0.35));
        this.sunDirection = new THREE.Vector3(Math.cos(angle) * 0.8, Math.max(0.15, height), 0.45).normalize();
        this.sun.intensity = 0.2 + 2.3 * day;
        this.hemi.intensity = 0.45 + 0.5 * day;
        this.sky.material.uniforms.day.value = day;
        this.fogColour.setRGB(0.12 + 0.65 * day, 0.14 + 0.69 * day, 0.2 + 0.66 * day);
        this.scene.fog.color.copy(this.fogColour);
    }

    /*
        Rebuilds the base/deployable surfaces from the camera picture: neighbouring pixels on the
        same material and at similar depth are joined into triangles.
    */
    setRays(image, pose, farPlane) {
        for (const child of [...this.depth.children]) {
            this.depth.remove(child);
            child.geometry.dispose();
        }
        if (!image || !pose || !pose.cameraPosition) return;
        const w = image.width, h = image.height, stride = 2;
        const cols = Math.floor((w - 1) / stride) + 1, rows = Math.floor((h - 1) / stride) + 1;
        const unit = (farPlane > 0 ? farPlane : 250) / 1023;
        const tanY = Math.tan((pose.verticalFov || 65) * Math.PI / 360), tanX = tanY * w / h;
        /* Distances come in whole steps (about 0.25 m): average them within each surface first,
           so flat walls and rocks do not turn into stairs. */
        const smoothAt = (x, y) => {
            const i = y * w + x, ray = image.rays[i], m = (ray & 255) % 8, d0 = ray >> 16;
            const limit = Math.max(3, d0 * 0.04);
            let total = 0, count = 0;
            for (let dy = -3; dy <= 3; dy++) {
                const yy = y + dy;
                if (yy < 0 || yy >= h) continue;
                for (let dx = -3; dx <= 3; dx++) {
                    const xx = x + dx;
                    if (xx < 0 || xx >= w) continue;
                    const r = image.rays[yy * w + xx];
                    if (r === SKY || r < 0 || (r & 255) % 8 !== m || Math.abs((r >> 16) - d0) > limit) continue;
                    total += r >> 16;
                    count++;
                }
            }
            return total / count;
        };
        const pts = new Float32Array(cols * rows * 3);
        const mat = new Int16Array(cols * rows).fill(-1);
        const dist = new Float32Array(cols * rows);
        for (let gy = 0; gy < rows; gy++) {
            for (let gx = 0; gx < cols; gx++) {
                const x = gx * stride, y = gy * stride, ray = image.rays[y * w + x];
                if (ray === SKY || ray < 0) continue;
                const m = (ray & 255) % 8;
                if (!DEPTH_MATERIALS.has(m)) continue;
                const d = smoothAt(x, y) * unit;
                if (d < 0.3 || d > 160) continue;
                const vx = (2 * (x + 0.5) / w - 1) * tanX, vy = (1 - 2 * (y + 0.5) / h) * tanY;
                const len = Math.hypot(vx, vy, 1);
                const wp = cameraToWorld({ x: vx / len * d, y: vy / len * d, z: d / len }, pose.cameraPosition, pose.cameraRotation);
                const g = gy * cols + gx;
                const t = T(wp.x, wp.y, wp.z);
                pts.set([t.x, t.y, t.z], g * 3);
                mat[g] = m;
                dist[g] = d;
            }
        }
        const positions = [], colours = [];
        const joinable = (a, b) => mat[a] >= 0 && mat[a] === mat[b] &&
            Math.abs(dist[a] - dist[b]) < Math.max(0.6, dist[a] * 0.05);
        const push = (a) => {
            positions.push(pts[a * 3], pts[a * 3 + 1], pts[a * 3 + 2]);
            const c = DEPTH_MATERIALS.get(mat[a]);
            colours.push(c.r, c.g, c.b);
        };
        for (let gy = 0; gy < rows - 1; gy++) {
            for (let gx = 0; gx < cols - 1; gx++) {
                const a = gy * cols + gx, b = a + 1, c = a + cols, d = c + 1;
                if (joinable(a, b) && joinable(a, c)) { push(a); push(c); push(b); }
                if (joinable(b, d) && joinable(c, d)) { push(b); push(c); push(d); }
            }
        }
        if (positions.length === 0) return;
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
        g.setAttribute('color', new THREE.Float32BufferAttribute(colours, 3));
        g.computeVertexNormals();
        const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({
            vertexColors: true, roughness: 0.85, flatShading: true, side: THREE.DoubleSide
        }));
        mesh.castShadow = mesh.receiveShadow = true;
        this.depth.add(mesh);
    }

    /* Players: [{ name, position (world), heading degrees, teammate }]. */
    setPlayers(list) {
        const seen = new Set();
        for (const p of list) {
            const key = p.name || `${Math.round(p.position.x)},${Math.round(p.position.z)}`;
            seen.add(key);
            let model = this.playerModels.get(key);
            if (!model) {
                model = playerModel({ shirt: 0x3f5a7a });
                if (p.name) {
                    const label = nameLabel(p.name, '#7fd4ff');
                    label.position.set(0, 2.25, 0);
                    model.add(label);
                }
                this.players.add(model);
                this.playerModels.set(key, model);
            }
            const ground = this.heightAt(p.position.x, p.position.z);
            model.position.copy(T(p.position.x, Math.max(p.position.y - 0.1, ground), p.position.z));
            if (Number.isFinite(p.heading)) model.rotation.y = -p.heading * Math.PI / 180;
        }
        for (const [key, model] of this.playerModels) {
            if (seen.has(key)) continue;
            this.players.remove(model);
            this.playerModels.delete(key);
        }
    }

    render() {
        this.renderer.render(this.scene, this.camera);
    }
}
