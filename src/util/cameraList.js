/*
    Saved cameras per server (instance.serverList[serverId].cameras): the camera IDs the team
    set in game, with an optional name and what kind of device each turned out to be. Used by
    the WebUI camera window and the /camera command. Monument CCTV codes come from
    src/staticFiles/cctv.json (only the fixed ones; dynamic codes need the in-game digits).
*/

const CameraFeed = require('../structures/CameraFeed.js');

const MAX_CAMERAS = 50;
const MAX_NAME = 40;

function cleanName(name) {
    if (typeof name !== 'string') return '';
    return name.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, MAX_NAME);
}

function serverEntry(instance, serverId) {
    const server = instance && instance.serverList ? instance.serverList[serverId] : null;
    if (!server) return null;
    if (!server.cameras || typeof server.cameras !== 'object' || Array.isArray(server.cameras)) server.cameras = {};
    return server;
}

/* [{ id, name, kind, lastUsed }] newest first. */
function list(instance, serverId) {
    const server = serverEntry(instance, serverId);
    if (!server) return [];
    return Object.entries(server.cameras)
        .map(([id, c]) => ({ id, name: c.name || '', kind: c.kind || null, lastUsed: c.lastUsed || 0 }))
        .sort((a, b) => (b.lastUsed - a.lastUsed) || a.id.localeCompare(b.id));
}

/* Adds or updates a camera. Returns false when the id is not valid or the list is full. */
function save(instance, serverId, cameraId, fields = {}) {
    const server = serverEntry(instance, serverId);
    const id = CameraFeed.cleanCameraId(cameraId);
    if (!server || !id) return false;
    const existing = Object.prototype.hasOwnProperty.call(server.cameras, id) ? server.cameras[id] : null;
    if (!existing && Object.keys(server.cameras).length >= MAX_CAMERAS) {
        /* Make room by dropping the camera used longest ago that has no name. */
        const oldest = list(instance, serverId).filter(c => !c.name).pop();
        if (!oldest) return false;
        delete server.cameras[oldest.id];
    }
    const entry = existing || {};
    if (fields.name !== undefined) entry.name = cleanName(fields.name);
    if (fields.kind) entry.kind = String(fields.kind);
    if (fields.used) entry.lastUsed = Date.now();
    server.cameras[id] = entry;
    return true;
}

function remove(instance, serverId, cameraId) {
    const server = serverEntry(instance, serverId);
    if (!server || typeof cameraId !== 'string' ||
        !Object.prototype.hasOwnProperty.call(server.cameras, cameraId)) return false;
    delete server.cameras[cameraId];
    return true;
}

/* Fixed monument CCTV codes: [{ monument, codes }]. */
function monumentCodes(cctv) {
    const out = [];
    for (const [monument, entry] of Object.entries(cctv || {})) {
        if (!entry || entry.dynamic || !Array.isArray(entry.codes)) continue;
        out.push({ monument: monument, codes: entry.codes.filter(c => CameraFeed.cleanCameraId(c)) });
    }
    return out.filter(m => m.codes.length > 0);
}

/* Whether cameras on this server ask for the Rust+ Premium entity view (view version 2). */
function premium(instance, serverId) {
    const server = instance && instance.serverList ? instance.serverList[serverId] : null;
    return Boolean(server && server.cameraPremium === true);
}

function setPremium(instance, serverId, enabled) {
    const server = instance && instance.serverList ? instance.serverList[serverId] : null;
    if (!server) return false;
    server.cameraPremium = Boolean(enabled);
    return true;
}

module.exports = { list, save, remove, monumentCodes, cleanName, premium, setPremium, MAX_CAMERAS };
