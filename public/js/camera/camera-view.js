/*
    Rust+ Premium camera view (AppCameraView): the entities a camera sees.

    With Rust+ Premium on the paired Steam account, a camera subscribed with version 2 also streams
    AppCameraView next to the rays: one per render, mostly deltas (entities that appeared or changed,
    ids that left), with a full snapshot when viewing starts and every 10 seconds. Without Premium the
    server grants version 1 and sends rays only.

    Facts and the projection follow HandyS11/RustPlusApi (MIT, src/RustPlusApi.Camera/CameraScene.cs
    and CameraProjection.cs, checked against its live recording): entity positions are world space,
    entity rotations are degrees, the camera rotation is radians applied z, then x, then y.

    Plain ES module with no browser APIs, so the add-on (Node) and the WebUI share it.
*/

export const POSES = ['standing', 'ducked', 'sleeping', 'wounded', 'mounted', 'swimming'];
export const GRADES = ['twig', 'wood', 'stone', 'metal', 'armored'];

/* Long ids arrive as numbers, strings or protobufjs Longs: use a string key. */
export function idKey(id) {
    if (id === null || id === undefined) return '';
    if (typeof id === 'object' && 'low' in id && 'high' in id) {
        return (BigInt(id.high >>> 0) << 32n | BigInt(id.low >>> 0)).toString();
    }
    return String(id);
}

function vec(v) {
    return v ? { x: +v.x || 0, y: +v.y || 0, z: +v.z || 0 } : { x: 0, y: 0, z: 0 };
}

/* One entity in a compact, JSON-friendly form. */
export function toEntity(e) {
    const out = {
        id: idKey(e.entityId),
        prefabId: e.prefabId >>> 0,
        position: vec(e.position),
        rotation: vec(e.rotation),
        scale: e.scale === undefined || e.scale === null || e.scale === 0 ? 1 : +e.scale
    };
    if (e.name) out.name = e.name;
    if (e.flags) out.flags = e.flags | 0;
    if (e.grade !== undefined && e.grade !== null) out.grade = e.grade | 0;
    if (e.player) {
        out.player = {
            pose: POSES[e.player.pose | 0] || 'standing',
            held: e.player.held ? e.player.held.prefabId >>> 0 : 0
        };
    }
    if (e.aim) out.aim = vec(e.aim);
    return out;
}

/* Folds the stream of views into the set of entities in view now. */
export class CameraScene {
    constructor(maxEntities = 4000) {
        this.maxEntities = maxEntities;
        this.entities = new Map();
        this.hasSnapshot = false;
        this.latest = null;
    }

    clear() {
        this.entities.clear();
        this.hasSnapshot = false;
        this.latest = null;
    }

    apply(view) {
        if (!view) return;
        if (view.allEntities) {
            this.entities.clear();
            this.hasSnapshot = true;
        }
        for (const id of view.removedEntities || []) this.entities.delete(idKey(id));
        for (const raw of view.visibleEntities || []) {
            const e = toEntity(raw);
            if (!this.entities.has(e.id) && this.entities.size >= this.maxEntities) continue;
            this.entities.set(e.id, e);
        }
        this.latest = {
            verticalFov: +view.verticalFov || 0,
            cameraPosition: vec(view.cameraPosition),
            cameraRotation: vec(view.cameraRotation),
            hour: view.hour === undefined || view.hour === null ? null : +view.hour
        };
    }

    list() {
        return [...this.entities.values()];
    }
}

/* Camera rotation (Euler radians, z then x then y) as a row-major 3x3 matrix. */
function rotation(euler) {
    const cx = Math.cos(euler.x), sx = Math.sin(euler.x);
    const cy = Math.cos(euler.y), sy = Math.sin(euler.y);
    const cz = Math.cos(euler.z), sz = Math.sin(euler.z);
    return [
        cy * cz + sy * sx * sz, sy * sx * cz - cy * sz, sy * cx,
        cx * sz, cx * cz, -sx,
        cy * sx * sz - sy * cz, sy * sz + cy * sx * cz, cy * cx
    ];
}

/* World point to the camera frame (x right, y up, z forward, metres). */
export function worldToCamera(point, cameraPosition, cameraRotation) {
    const r = rotation(cameraRotation);
    const dx = point.x - cameraPosition.x, dy = point.y - cameraPosition.y, dz = point.z - cameraPosition.z;
    return {
        x: r[0] * dx + r[3] * dy + r[6] * dz,
        y: r[1] * dx + r[4] * dy + r[7] * dz,
        z: r[2] * dx + r[5] * dy + r[8] * dz
    };
}

/* World point to an image pixel (rows from the top), or null when it is behind the camera. */
export function projectWorld(point, pose, width, height) {
    if (!pose) return null;
    const c = worldToCamera(point, pose.cameraPosition, pose.cameraRotation);
    if (!(c.z > 0)) return null;
    const worldHeight = 2 * Math.tan(Math.PI / 360 * (pose.verticalFov || 65));
    const across = c.x / (c.z * worldHeight * width / height);
    const up = c.y / (c.z * worldHeight);
    return { x: across * width + width / 2, y: height - 1 - (up * height + height / 2), depth: c.z };
}

/* The camera's right, up and forward directions in world space. */
export function cameraAxes(cameraRotation) {
    const r = rotation(cameraRotation);
    return {
        right: { x: r[0], y: r[3], z: r[6] },
        up: { x: r[1], y: r[4], z: r[7] },
        forward: { x: r[2], y: r[5], z: r[8] }
    };
}

/* Camera-frame point (x right, y up, z forward) to world space. */
export function cameraToWorld(point, cameraPosition, cameraRotation) {
    const r = rotation(cameraRotation);
    return {
        x: cameraPosition.x + r[0] * point.x + r[1] * point.y + r[2] * point.z,
        y: cameraPosition.y + r[3] * point.x + r[4] * point.y + r[5] * point.z,
        z: cameraPosition.z + r[6] * point.x + r[7] * point.y + r[8] * point.z
    };
}
