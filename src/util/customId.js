/*
    Compact ids for Discord component custom_ids.

    A custom_id is `${prefix}${payload}` and Discord caps the whole string at 100 characters. The
    payload used to be JSON, e.g. StorageMonitorToolCupboardEveryone{"serverId":"relay-<uuid>",
    "entityId":"87390302"}, which runs past the cap with a relay server key.

    encode() writes a short form instead:  ~s=<server>;e=<entityId>
      - keys are shortened (serverId s, entityId e, groupId g, trackerId t, page p)
      - values are URI-encoded, so ; = % never appear raw inside a value
      - a number is written as #<n> so it decodes back to a number
      - the server key is shortened when needed:
          relay-<lowercase uuid>  ->  $<22 base64url chars>   (exact, reversible)
          longer than 31 chars    ->  ^<12 hex of sha256>     (resolved against the instance)
    With the longest prefix (34) and a 10-digit entity id a payload stays under 50 characters.

    decode() reads both the short form and the old JSON form, so buttons on messages sent by an
    older version keep working.
*/

const Crypto = require('crypto');

const SHORT_KEYS = { serverId: 's', entityId: 'e', groupId: 'g', trackerId: 't', page: 'p' };
const LONG_KEYS = Object.fromEntries(Object.entries(SHORT_KEYS).map(([k, v]) => [v, k]));

const MARKER = '~';
const RELAY_RE = /^relay-([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{12})$/;
const MAX_PLAIN_SERVER = 31;
const HASH_LENGTH = 12;

function serverHash(serverId) {
    return Crypto.createHash('sha256').update(`${serverId}`).digest('hex').slice(0, HASH_LENGTH);
}

function encodeServer(serverId) {
    const id = `${serverId}`;
    const relay = RELAY_RE.exec(id);
    if (relay) return `$${Buffer.from(relay.slice(1).join(''), 'hex').toString('base64url')}`;
    if (id.length <= MAX_PLAIN_SERVER) return encodeURIComponent(id);
    return `^${serverHash(id)}`;
}

function findServerByHash(instance, hash) {
    const keys = new Set([
        ...Object.keys((instance && instance.serverList) || {}),
        ...Object.keys((instance && instance.serverListLite) || {})
    ]);
    for (const key of keys) {
        if (serverHash(key) === hash) return key;
    }
    return null;
}

function decodeServer(token, instance) {
    if (token.startsWith('$')) {
        const hex = Buffer.from(token.slice(1), 'base64url').toString('hex');
        return `relay-${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-` +
            `${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
    if (token.startsWith('^')) {
        const hash = token.slice(1);
        return findServerByHash(instance, hash) || `^${hash}`;
    }
    return decodeURIComponent(token);
}

function encodeValue(value) {
    if (typeof value === 'number') return `#${value}`;
    return encodeURIComponent(`${value}`);
}

function decodeValue(token) {
    if (token.startsWith('#')) return Number(token.slice(1));
    return decodeURIComponent(token);
}

/* ids: a flat object of strings/numbers, e.g. { serverId, entityId }. */
function encode(ids) {
    const parts = [];
    for (const [key, value] of Object.entries(ids)) {
        if (value === undefined || value === null) continue;
        const short = SHORT_KEYS[key] || encodeURIComponent(key);
        const encoded = key === 'serverId' ? encodeServer(value) : encodeValue(value);
        parts.push(`${short}=${encoded}`);
    }
    return `${MARKER}${parts.join(';')}`;
}

/* payload: the custom_id with its prefix removed. instance resolves hashed server keys. */
function decode(payload, instance = null) {
    const text = `${payload}`;
    if (text.startsWith('{')) return JSON.parse(text);
    if (!text.startsWith(MARKER)) throw new Error(`Unrecognised custom id payload: ${text}`);

    const ids = {};
    const body = text.slice(MARKER.length);
    if (body === '') return ids;
    for (const part of body.split(';')) {
        const eq = part.indexOf('=');
        if (eq < 0) continue;
        const shortKey = part.slice(0, eq);
        const token = part.slice(eq + 1);
        const key = LONG_KEYS[shortKey] || decodeURIComponent(shortKey);
        ids[key] = key === 'serverId' ? decodeServer(token, instance) : decodeValue(token);
    }
    return ids;
}

module.exports = { encode, decode, serverHash };
