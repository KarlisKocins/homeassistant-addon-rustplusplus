/*
    3D large planter for the Genetics Lab (three.js, loaded on demand).

    Shows a large planter with a plant in each used slot, gene labels above each
    plant, and glowing seeds that fly from the parent plants into the centre slot
    by slot, coloured by the gene that wins. Click a plant to read its genes.

    Real Rust models are used when they are present in public/models/genetics/
    (see the README there): planters/large.glb and plants/<plant>.glb, glTF with
    optional Draco compression. Any model that is missing is drawn from simple
    primitives instead, so the lab works without them.
*/

import { GENE_INFO } from './genetics-math.js';

const CELL = 0.93;          /* metres between plant slots */
const SOIL_Y = 0.42;
const FLOW_PERIOD = 6;      /* seconds for one pass over the six gene slots */

const PLANT_STYLE = {
    hemp: { kind: 'leafy', leaf: 0x4f8f3a },
    'blue-berry': { kind: 'bush', leaf: 0x3f7a3a, fruit: 0x3c5fd2 },
    'red-berry': { kind: 'bush', leaf: 0x3f7a3a, fruit: 0xcd232d },
    'yellow-berry': { kind: 'bush', leaf: 0x3f7a3a, fruit: 0xeec028 },
    'green-berry': { kind: 'bush', leaf: 0x3f7a3a, fruit: 0x60b234 },
    'white-berry': { kind: 'bush', leaf: 0x3f7a3a, fruit: 0xf0f0ea },
    corn: { kind: 'stalk', leaf: 0x6f9a3a, fruit: 0xe9c24a },
    wheat: { kind: 'stalk', leaf: 0xa8a050, fruit: 0xd8b860 },
    sunflower: { kind: 'flower', leaf: 0x4f8a35, fruit: 0xf1c21b, center: 0x5a3a1a },
    rose: { kind: 'flower', leaf: 0x3e6e30, fruit: 0xc81e3a, center: 0x8a1020, small: true },
    orchid: { kind: 'flower', leaf: 0x3e7a3a, fruit: 0xd88ad8, center: 0xf5f0c8, small: true },
    pumpkin: { kind: 'ground', leaf: 0x4b8a32, fruit: 0xe07a1f },
    potato: { kind: 'ground', leaf: 0x56903a, fruit: 0x9c7a4a, small: true }
};

/* Rough grown height in metres, used to size the real models. */
const PLANT_HEIGHT = {
    hemp: 1.9, corn: 2.2, wheat: 1.2, sunflower: 1.8, rose: 0.8, orchid: 0.7,
    pumpkin: 0.6, potato: 0.6,
    'blue-berry': 1, 'red-berry': 1, 'yellow-berry': 1, 'green-berry': 1, 'white-berry': 1
};

/* Rust ships one berry bush mesh and colours the berries in a shader. */
const BERRY_TINT = {
    'blue-berry': 0x3c5fd2, 'red-berry': 0xcd232d, 'yellow-berry': 0xeec028,
    'green-berry': 0x60b234, 'white-berry': 0xf0f0ea
};

export class PlanterView {
    static async create(host, options = {}) {
        const THREE = await import('three');
        const view = new PlanterView(THREE, options);
        view.attach(host);
        view.loadModels();
        return view;
    }

    /* Loads the real planter and plant models in the background. Missing files are fine. */
    async loadModels() {
        let loader;
        try {
            const [{ GLTFLoader }, { DRACOLoader }] = await Promise.all([
                import('three/addons/loaders/GLTFLoader.js'),
                import('three/addons/loaders/DRACOLoader.js')
            ]);
            loader = new GLTFLoader();
            this.draco = new DRACOLoader();
            this.draco.setDecoderPath(new URL('../vendor/three/draco/', import.meta.url).href);
            loader.setDRACOLoader(this.draco);
        } catch (err) {
            console.warn('[Genetics Lab] glTF loader unavailable:', err);
            return;
        }
        this.gltf = loader;
        this.modelCache = new Map();
        const planter = await this.loadModel('planters/large.glb');
        if (planter && !this.disposed) this.usePlanterModel(planter);
        if (this.scenario) this.show(this.scenario);
    }

    /** Resolves to a model's scene, or null when the file is missing or broken. */
    loadModel(path) {
        if (!this.gltf) return Promise.resolve(null);
        if (!this.modelCache.has(path)) {
            const url = new URL(`../models/genetics/${path}`, import.meta.url).href;
            this.modelCache.set(path, this.gltf.loadAsync(url).then(g => {
                g.scene.traverse(o => { o.userData.shared = true; });
                return g.scene;
            }).catch(() => null));
        }
        return this.modelCache.get(path);
    }

    usePlanterModel(model) {
        const T = this.T;
        /* Centre the planter on the origin with its base on the ground and the soil
           matching the slot grid (Rust's large planter is 3 m square, soil at ~0.4 m). */
        const box = new T.Box3().setFromObject(model);
        const size = box.getSize(new T.Vector3());
        const width = Math.max(size.x, size.z);
        /* Rust models are in metres; only rescale a file that clearly is not. */
        if (width < 2 || width > 4.5) {
            model.scale.setScalar((CELL * 3 + 0.25) / width);
            box.setFromObject(model);
        }
        const centre = box.getCenter(new T.Vector3());
        model.position.set(-centre.x, -box.min.y, -centre.z);
        model.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
        this.planterGroup.visible = false;
        this.scene.add(model);
        this.planterModel = model;
    }

    constructor(THREE, options) {
        this.T = THREE;
        this.onPick = options.onPick || (() => {});
        const T = THREE;

        this.renderer = new T.WebGLRenderer({ antialias: true, alpha: true });
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        this.renderer.shadowMap.enabled = true;
        this.renderer.shadowMap.type = T.PCFShadowMap;
        this.canvas = this.renderer.domElement;

        this.scene = new T.Scene();
        this.camera = new T.PerspectiveCamera(38, 1, 0.1, 100);
        this.orbit = { yaw: 0.6, pitch: 0.85, dist: 5.6, auto: true };

        this.scene.add(new T.HemisphereLight(0xdfe8ff, 0x3a2a1a, 1.4));
        const sun = new T.DirectionalLight(0xfff1dc, 2.2);
        sun.position.set(3, 6, 2.5);
        sun.castShadow = true;
        sun.shadow.mapSize.set(1024, 1024);
        Object.assign(sun.shadow.camera, { left: -3, right: 3, top: 3, bottom: -3 });
        this.scene.add(sun);

        this.buildPlanter();
        this.plants = new T.Group();
        this.flow = new T.Group();
        this.scene.add(this.plants, this.flow);

        this.timer = new T.Timer();
        this.raycaster = new T.Raycaster();
        this.pointer = new T.Vector2();
        this.bindInput();
        this.resizeObserver = new ResizeObserver(() => this.resize());
        this.renderer.setAnimationLoop(() => this.tick());
    }

    attach(host) {
        host.textContent = '';
        host.appendChild(this.canvas);
        this.host = host;
        this.resizeObserver.disconnect();
        this.resizeObserver.observe(host);
        this.resize();
    }

    resize() {
        if (!this.host) return;
        const w = this.host.clientWidth || 600;
        const h = this.host.clientHeight || 360;
        this.renderer.setSize(w, h, false);
        this.camera.aspect = w / h;
        this.camera.updateProjectionMatrix();
    }

    mat(color, extra = {}) {
        return new this.T.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0, ...extra });
    }

    buildPlanter() {
        const T = this.T;
        const group = new T.Group();
        this.planterGroup = group;
        const markers = new T.Group();
        const wood = this.mat(0x7a5532);
        const woodDark = this.mat(0x5c3f24);
        const size = CELL * 3 + 0.25;
        const wall = 0.12;
        const height = 0.48;

        /* Four plank walls with a darker cap. */
        for (const [w, d, x, z] of [
            [size, wall, 0, size / 2 - wall / 2], [size, wall, 0, -size / 2 + wall / 2],
            [wall, size, size / 2 - wall / 2, 0], [wall, size, -size / 2 + wall / 2, 0]
        ]) {
            const plank = new T.Mesh(new T.BoxGeometry(w, height, d), wood);
            plank.position.set(x, height / 2, z);
            plank.castShadow = plank.receiveShadow = true;
            group.add(plank);
            const cap = new T.Mesh(new T.BoxGeometry(w + 0.02, 0.04, d + 0.02), woodDark);
            cap.position.set(x, height + 0.02, z);
            group.add(cap);
        }
        /* Corner posts. */
        for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
            const post = new T.Mesh(new T.BoxGeometry(0.16, height + 0.08, 0.16), woodDark);
            post.position.set(sx * (size / 2 - 0.06), (height + 0.08) / 2, sz * (size / 2 - 0.06));
            post.castShadow = true;
            group.add(post);
        }
        const soil = new T.Mesh(new T.BoxGeometry(size - wall * 2, 0.05, size - wall * 2), this.mat(0x3b2a1e, { roughness: 1 }));
        soil.position.y = SOIL_Y;
        soil.receiveShadow = true;
        group.add(soil);

        /* Slot markers: a faint ring per slot, the centre one brighter. */
        this.slotRings = [];
        for (let i = 0; i < 9; i++) {
            const ring = new T.Mesh(new T.RingGeometry(0.3, 0.34, 40),
                new T.MeshBasicMaterial({ color: i === 4 ? 0xe5533b : 0xffffff, transparent: true, opacity: i === 4 ? 0.75 : 0.18 }));
            ring.rotation.x = -Math.PI / 2;
            const { x, z } = slotPosition(i);
            ring.position.set(x, SOIL_Y + 0.03, z);
            markers.add(ring);
            this.slotRings.push(ring);
            /* Slot number painted on the soil, matching "slot N" in the steps. */
            const c = document.createElement('canvas');
            c.width = c.height = 64;
            const ctx = c.getContext('2d');
            ctx.fillStyle = i === 4 ? '#e5533b' : 'rgba(255,255,255,0.55)';
            ctx.font = 'bold 44px Inter, system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(String(i + 1), 32, 34);
            const tex = new T.CanvasTexture(c);
            tex.colorSpace = T.SRGBColorSpace;
            const num = new T.Mesh(new T.PlaneGeometry(0.16, 0.16), new T.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
            num.rotation.x = -Math.PI / 2;
            num.position.set(x - 0.3, SOIL_Y + 0.031, z + 0.3);
            markers.add(num);
        }

        const ground = new T.Mesh(new T.CircleGeometry(4.5, 48), new T.ShadowMaterial({ opacity: 0.28 }));
        ground.rotation.x = -Math.PI / 2;
        ground.receiveShadow = true;
        this.scene.add(group, markers, ground);
    }

    /** Shows a breeding layout: { cells[9], slots[6], result, plant }. */
    show(scene) {
        this.clear(this.plants);
        this.clear(this.flow);
        this.flights = [];
        this.scenario = scene;
        this.onPick(null);
        if (!scene) return;
        const style = PLANT_STYLE[scene.plant] || PLANT_STYLE.hemp;
        const token = (this.showToken = (this.showToken || 0) + 1);
        const modelPromise = this.loadModel(`plants/${BERRY_TINT[scene.plant] ? 'berry' : scene.plant}.glb`);
        modelPromise.then(model => {
            if (model && token === this.showToken) this.swapInPlantModel(model, scene.plant);
        });
        scene.cells.forEach((cell, i) => {
            if (!cell) return;
            const isCenter = cell.role === 'center';
            const genes = isCenter ? scene.result : cell.genes;
            const plant = this.makePlant(style, isCenter);
            const { x, z } = slotPosition(i);
            plant.position.set(x, SOIL_Y + 0.025, z);
            plant.rotation.y = (i * 1.7) % (Math.PI * 2);
            plant.userData = { index: i, role: cell.role, genes: cell.genes, result: scene.result, grow: isCenter ? 0 : 1 };
            plant.scale.setScalar(isCenter ? 0.2 : 1);
            this.plants.add(plant);
            const label = this.makeLabel(genes, isCenter);
            const top = Math.max(1.1, (PLANT_HEIGHT[scene.plant] || 1) + 0.25);
            label.position.set(x, top + (isCenter ? 0.35 : 0), z);
            label.userData = { index: i, isLabel: true };
            this.plants.add(label);
        });
        this.buildFlights(scene);
        this.flowStart = this.timer.getElapsed();
    }

    /* Replaces the primitive plants with copies of the real model, scaled to the same height. */
    swapInPlantModel(model, plantKey) {
        const T = this.T;
        const box = new T.Box3().setFromObject(model);
        const size = box.getSize(new T.Vector3());
        const target = PLANT_HEIGHT[plantKey] || 1;
        /* Real Rust plants come in metres; only rescale one that is far off its usual height. */
        const scale = size.y > target * 0.4 && size.y < target * 2.5 ? 1 : target / Math.max(size.y, 0.01);
        const tint = BERRY_TINT[plantKey];
        const berryMaterial = tint ? this.berryMaterial(model, plantKey, tint) : null;
        for (const holder of this.plants.children) {
            if (holder.userData.isLabel || holder.userData.index === undefined) continue;
            const copy = model.clone(true);
            copy.scale.setScalar(scale);
            const b = new T.Box3().setFromObject(copy);
            const c = b.getCenter(new T.Vector3());
            copy.position.set(-c.x, -b.min.y, -c.z);
            copy.traverse(o => {
                if (!o.isMesh) return;
                o.castShadow = true;
                o.receiveShadow = true;
                if (berryMaterial) o.material = berryMaterial;
                /* Leaves are alpha-cut cards: without a cutoff their transparent parts show black. */
                if (o.material.map && !o.material.userData.cutout) {
                    o.material = o.material.clone();
                    o.material.alphaTest = 0.45;
                    o.material.side = T.DoubleSide;
                    o.material.userData.cutout = true;
                }
                if (holder.userData.role === 'center') {
                    o.material = o.material.clone();
                    o.material.emissive?.setHex(0x0c1f0a);
                }
            });
            this.clear(holder);
            holder.add(copy);
        }
        /* Lift the gene labels above the real plant and frame the taller scene. */
        const top = SOIL_Y + size.y * scale + 0.2;
        for (const obj of this.plants.children) {
            if (!obj.userData.isLabel) continue;
            obj.position.y = top + (obj.userData.index === 4 ? 0.35 : 0);
        }
        this.lookY = Math.max(0.55, (size.y * scale) / 2);
        this.orbit.dist = Math.max(this.orbit.dist, 5.6 + size.y * scale * 0.9);
    }

    /*
     * Rust has one berry bush mesh whose berries are pale grey in the texture (the game colours
     * them in a shader). Paint the pale, unsaturated texels in the variety's colour, keeping
     * their shading; leaves (green) and stems and dry leaves (brown) are saturated and stay.
     */
    berryMaterial(model, plantKey, tint) {
        this.berryMaterials ||= new Map();
        if (this.berryMaterials.has(plantKey)) return this.berryMaterials.get(plantKey);
        let source = null;
        model.traverse(o => { if (!source && o.isMesh && o.material?.map?.image) source = o.material; });
        if (!source) return null;
        const img = source.map.image;
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0);
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const px = data.data;
        const tr = (tint >> 16) & 255, tg = (tint >> 8) & 255, tb = tint & 255;
        for (let i = 0; i < px.length; i += 4) {
            const r = px[i], g = px[i + 1], b = px[i + 2];
            const hi = Math.max(r, g, b), lo = Math.min(r, g, b);
            if (px[i + 3] > 0 && hi > 105 && hi - lo < 38) {
                const light = Math.min(1.25, (hi / 255) * 1.3);
                px[i] = Math.min(255, tr * light);
                px[i + 1] = Math.min(255, tg * light);
                px[i + 2] = Math.min(255, tb * light);
            }
        }
        ctx.putImageData(data, 0, 0);
        const material = source.clone();
        material.map = new this.T.CanvasTexture(canvas);
        material.map.colorSpace = source.map.colorSpace;
        material.map.flipY = source.map.flipY;
        material.map.wrapS = source.map.wrapS;
        material.map.wrapT = source.map.wrapT;
        this.berryMaterials.set(plantKey, material);
        return material;
    }

    makePlant(style, isCenter) {
        const T = this.T;
        const g = new T.Group();
        const leafMat = this.mat(style.leaf, { roughness: 0.7, emissive: isCenter ? 0x112a10 : 0x000000 });
        const fruitMat = style.fruit ? this.mat(style.fruit, { roughness: 0.45 }) : null;
        const stemMat = this.mat(0x4a6b2a);
        const add = (mesh, x, y, z) => { mesh.position.set(x, y, z); mesh.castShadow = true; g.add(mesh); return mesh; };
        const rnd = mulberry(isCenter ? 99 : Math.floor(Math.random() * 1e6));

        if (style.kind === 'stalk' || style.kind === 'flower') {
            const h = style.small ? 0.7 : style.kind === 'stalk' ? 1.15 : 1.05;
            add(new T.Mesh(new T.CylinderGeometry(0.025, 0.035, h, 8), stemMat), 0, h / 2, 0);
            for (let k = 0; k < 5; k++) {
                const leaf = add(new T.Mesh(new T.SphereGeometry(0.16, 10, 6), leafMat), 0, 0.2 + k * h * 0.15, 0);
                leaf.scale.set(1.6, 0.18, 0.5);
                leaf.rotation.y = k * 2.3;
                leaf.position.x = Math.cos(k * 2.3) * 0.12;
                leaf.position.z = -Math.sin(k * 2.3) * 0.12;
                leaf.rotation.z = 0.35;
            }
            if (style.kind === 'stalk') {
                const ear = add(new T.Mesh(new T.CapsuleGeometry(0.06, 0.22, 4, 10), fruitMat), 0.05, h * 0.72, 0);
                ear.rotation.z = 0.25;
            } else {
                const head = add(new T.Mesh(new T.CylinderGeometry(style.small ? 0.08 : 0.16, style.small ? 0.06 : 0.14, 0.05, 20), this.mat(style.center)), 0, h, 0.03);
                head.rotation.x = 1.1;
                const petals = style.small ? 6 : 14;
                for (let k = 0; k < petals; k++) {
                    const a = (k / petals) * Math.PI * 2;
                    const r = style.small ? 0.11 : 0.22;
                    const petal = new T.Mesh(new T.SphereGeometry(style.small ? 0.06 : 0.08, 8, 6), fruitMat);
                    petal.scale.set(1, 0.3, 0.5);
                    petal.position.set(Math.cos(a) * r, Math.sin(a) * r, 0);
                    petal.rotation.z = a;
                    head.add(petal);
                }
            }
        } else if (style.kind === 'bush') {
            for (let k = 0; k < 7; k++) {
                const r = 0.16 + rnd() * 0.08;
                add(new T.Mesh(new T.IcosahedronGeometry(r, 1), leafMat), (rnd() - 0.5) * 0.35, 0.18 + rnd() * 0.3, (rnd() - 0.5) * 0.35);
            }
            for (let k = 0; k < 14; k++) {
                const a = rnd() * Math.PI * 2;
                add(new T.Mesh(new T.SphereGeometry(0.035, 8, 6), fruitMat), Math.cos(a) * 0.3, 0.2 + rnd() * 0.35, Math.sin(a) * 0.3);
            }
        } else if (style.kind === 'ground') {
            for (let k = 0; k < 6; k++) {
                const leaf = add(new T.Mesh(new T.SphereGeometry(0.17, 10, 6), leafMat), 0, 0.12, 0);
                leaf.scale.set(1.5, 0.22, 0.8);
                const a = (k / 6) * Math.PI * 2;
                leaf.position.x = Math.cos(a) * 0.17;
                leaf.position.z = Math.sin(a) * 0.17;
                leaf.rotation.y = -a;
                leaf.rotation.z = 0.3;
            }
            const fruit = add(new T.Mesh(new T.SphereGeometry(style.small ? 0.09 : 0.16, 16, 12), fruitMat), 0.12, style.small ? 0.06 : 0.12, 0.05);
            fruit.scale.y = style.small ? 0.8 : 0.72;
        } else {
            /* Hemp: a tall stem with fans of thin serrated-looking leaves. */
            add(new T.Mesh(new T.CylinderGeometry(0.025, 0.04, 1.0, 8), stemMat), 0, 0.5, 0);
            for (let tier = 0; tier < 4; tier++) {
                const y = 0.3 + tier * 0.2;
                for (let k = 0; k < 7; k++) {
                    const a = (k / 7) * Math.PI * 2 + tier * 0.6;
                    const len = 0.28 - tier * 0.04;
                    const leaf = new T.Mesh(new T.ConeGeometry(0.035, len, 4), leafMat);
                    leaf.position.set(Math.cos(a) * len * 0.5, y, Math.sin(a) * len * 0.5);
                    leaf.rotation.set(0, -a, -Math.PI / 2 + 0.35);
                    leaf.castShadow = true;
                    g.add(leaf);
                }
            }
        }
        return g;
    }

    makeLabel(genes, highlight) {
        const T = this.T;
        const tile = 64, gap = 8, pad = 12;
        const canvas = document.createElement('canvas');
        canvas.width = pad * 2 + tile * 6 + gap * 5;
        canvas.height = tile + pad * 2;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = highlight ? 'rgba(229,83,59,0.92)' : 'rgba(12,13,16,0.78)';
        roundRect(ctx, 0, 0, canvas.width, canvas.height, 22);
        ctx.fill();
        [...(genes || '??????')].forEach((g, i) => {
            const x = pad + i * (tile + gap);
            ctx.fillStyle = GENE_INFO[g]?.color || '#666b75';
            ctx.beginPath();
            ctx.arc(x + tile / 2, pad + tile / 2, tile / 2, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#ffffff';
            ctx.font = 'bold 44px Inter, system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(g, x + tile / 2, pad + tile / 2 + 2);
        });
        const texture = new T.CanvasTexture(canvas);
        texture.colorSpace = T.SRGBColorSpace;
        texture.anisotropy = 4;
        const sprite = new T.Sprite(new T.SpriteMaterial({ map: texture, depthTest: false, transparent: true }));
        const w = highlight ? 0.85 : 0.66;
        sprite.scale.set(w, (w * canvas.height) / canvas.width, 1);
        sprite.renderOrder = 10;
        return sprite;
    }

    /* For each gene slot, a seed flies from every parent whose gene won that slot. */
    buildFlights(scene) {
        const T = this.T;
        const centre = slotPosition(4);
        const end = new T.Vector3(centre.x, SOIL_Y + 0.9, centre.z);
        scene.slots.forEach((slot, s) => {
            const winner = scene.result[s];
            scene.cells.forEach((cell, i) => {
                if (!cell || cell.role === 'center' || cell.genes[s] !== winner) return;
                const p = slotPosition(i);
                const start = new T.Vector3(p.x, SOIL_Y + 0.9, p.z);
                const mid = start.clone().lerp(end, 0.5);
                mid.y += 0.9;
                const curve = new T.QuadraticBezierCurve3(start, mid, end);
                const color = new T.Color(GENE_INFO[winner]?.color || '#ffffff');
                const seed = new T.Mesh(new T.SphereGeometry(0.06, 12, 8), new T.MeshBasicMaterial({ color, transparent: true }));
                const glow = new T.Mesh(new T.SphereGeometry(0.12, 12, 8),
                    new T.MeshBasicMaterial({ color, transparent: true, opacity: 0.25, depthWrite: false }));
                seed.add(glow);
                seed.visible = false;
                this.flow.add(seed);
                this.flights.push({ seed, curve, slot: s });
            });
        });
    }

    tick() {
        this.timer.update();
        const dt = Math.min(this.timer.getDelta(), 0.1);
        const t = this.timer.getElapsed();
        const flowT = t - (this.flowStart || 0);
        if (this.orbit.auto) this.orbit.yaw += dt * 0.18;
        const { yaw, pitch, dist } = this.orbit;
        this.camera.position.set(Math.sin(yaw) * Math.cos(pitch) * dist, Math.sin(pitch) * dist + 0.3, Math.cos(yaw) * Math.cos(pitch) * dist);
        this.camera.lookAt(0, this.lookY || 0.55, 0);

        /* Seeds: slot s flies during its sixth of the cycle. */
        const phase = (flowT % FLOW_PERIOD) / FLOW_PERIOD * 6;
        for (const f of this.flights || []) {
            const local = phase - f.slot;
            if (local >= 0 && local < 1) {
                const k = easeInOut(local);
                f.seed.visible = true;
                f.seed.position.copy(f.curve.getPoint(k));
                f.seed.material.opacity = local > 0.85 ? (1 - local) / 0.15 : 1;
            } else {
                f.seed.visible = false;
            }
        }

        /* The centre plant grows over the first cycle, then sways gently with the others. */
        for (const obj of this.plants.children) {
            const d = obj.userData;
            if (d.isLabel || d.index === undefined) continue;
            if (d.role === 'center') {
                d.grow = Math.min(1, d.grow + dt / FLOW_PERIOD);
                obj.scale.setScalar(0.2 + 0.85 * easeInOut(d.grow));
            }
            obj.rotation.z = Math.sin(t * 1.3 + d.index) * 0.025;
        }
        for (let i = 0; i < 9; i++) {
            if (i === 4) this.slotRings[i].material.opacity = 0.55 + Math.sin(t * 3) * 0.25;
        }
        this.renderer.render(this.scene, this.camera);
    }

    bindInput() {
        const c = this.canvas;
        let drag = null;
        c.style.touchAction = 'none';
        c.addEventListener('pointerdown', e => {
            drag = { x: e.clientX, y: e.clientY, yaw: this.orbit.yaw, pitch: this.orbit.pitch, moved: false };
            c.setPointerCapture(e.pointerId);
        });
        c.addEventListener('pointermove', e => {
            if (!drag) return;
            const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
            if (Math.abs(dx) + Math.abs(dy) > 4) { drag.moved = true; this.orbit.auto = false; }
            this.orbit.yaw = drag.yaw - dx * 0.008;
            this.orbit.pitch = Math.min(1.35, Math.max(0.15, drag.pitch + dy * 0.006));
        });
        c.addEventListener('pointerup', e => {
            if (drag && !drag.moved) this.pick(e);
            drag = null;
        });
        c.addEventListener('wheel', e => {
            e.preventDefault();
            this.orbit.dist = Math.min(14, Math.max(3.2, this.orbit.dist * (1 + Math.sign(e.deltaY) * 0.08)));
        }, { passive: false });
    }

    pick(e) {
        const rect = this.canvas.getBoundingClientRect();
        this.pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
        this.raycaster.setFromCamera(this.pointer, this.camera);
        const hits = this.raycaster.intersectObjects(this.plants.children, true);
        for (const hit of hits) {
            let o = hit.object;
            while (o && o.parent !== this.plants) o = o.parent;
            const d = o?.userData;
            if (d && d.index !== undefined) {
                const cell = this.scenario?.cells[d.index];
                if (!cell) continue;
                this.onPick(cell.role === 'center'
                    ? { index: d.index, role: 'center', genes: this.scenario.result }
                    : { index: d.index, role: 'parent', genes: cell.genes });
                return;
            }
        }
        this.onPick(null);
    }

    clear(group) {
        for (const child of [...group.children]) {
            group.remove(child);
            child.traverse(o => {
                /* Loaded models are shared between plants and kept in the cache. */
                if (o.userData.shared) return;
                o.geometry?.dispose();
                const m = o.material;
                if (m) { m.map?.dispose(); m.dispose(); }
            });
        }
    }

    dispose() {
        this.disposed = true;
        this.draco?.dispose();
        this.renderer.setAnimationLoop(null);
        this.resizeObserver.disconnect();
        this.clear(this.plants);
        this.clear(this.flow);
        this.scene.traverse(o => { o.geometry?.dispose(); o.material?.dispose?.(); });
        this.renderer.dispose();
        this.canvas.remove();
    }
}

/* Large planter cell i (row by row, 0-8) in metres; 4 is the centre. */
export function slotPosition(i) {
    return { x: ((i % 3) - 1) * CELL, z: (Math.floor(i / 3) - 1) * CELL };
}

function easeInOut(x) {
    return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
}

function mulberry(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
}
