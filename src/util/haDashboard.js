/*
    A ready-made Home Assistant dashboard ("Rust++", in the sidebar) built from the entities this
    add-on publishes over MQTT.

    Entity ids are whatever Home Assistant made of them (and the user may have renamed them), so
    they are read from HA's entity registry by unique id over the Core WebSocket API, which the
    add-on reaches through the Supervisor (needs `homeassistant_api: true` in config.yaml).

    buildDashboard and toYaml are pure. fetchEntities and install talk to Home Assistant.
*/

const DASHBOARD_URL_PATH = 'rust-plus';
const DASHBOARD_TITLE = 'Rust++';
const SUPERVISOR_WS_URL = 'ws://supervisor/core/websocket';

/* Unique id suffixes of the per-server entities (see HomeAssistant.liveDiscoveryConfigs). */
const ROLES = [
    /* Longest suffixes first: _next_day_night also ends in _night, _max_players in _players. */
    ['ingameTime', /_ingame_time$/],
    ['nextDayNight', /_next_day_night$/],
    ['night', /_night$/],
    ['wipeStarted', /_wipe_started$/],
    ['teamOnline', /_team_online$/],
    ['connected', /_connected$/],
    ['basePower', /_base_power$/],
    ['raid', /_raid$/],
    ['teamEvent', /_team_event$/],
    ['teamMessage', /_team_message$/],
    ['teamChat', /_team_chat$/],
    ['map', /_map$/],
    ['maxPlayers', /_max_players$/],
    ['players', /_players$/],
    ['queued', /_queued$/],
    ['teammate', /_team_\d+$/],
    ['toolCupboard', /_protected_until$/]
];

function roleOf(entry) {
    const uniqueId = entry.unique_id || '';
    const domain = (entry.entity_id || '').split('.')[0];
    for (const [role, pattern] of ROLES) {
        if (pattern.test(uniqueId)) return role;
    }
    if (domain === 'switch') return 'switch';
    if (domain === 'binary_sensor') return 'alarm';
    if (domain === 'sensor') return 'storage';
    return null;
}

/*
    Our entities from the registry, grouped per Rust server (HA device). `entries` are entity
    registry entries ({ entity_id, unique_id, platform, device_id, disabled_by }), `devices`
    device registry entries ({ id, name, name_by_user, identifiers }).
    Returns [{ name, entities: { role: [entity_id, ...] } }], servers sorted by name.
*/
function groupEntities(entries, devices = []) {
    const deviceNames = {};
    const serverDevices = new Set();
    for (const device of devices) {
        deviceNames[device.id] = device.name_by_user || device.name;
        const ids = (device.identifiers || []).map(pair => Array.isArray(pair) ? pair[1] : pair);
        if (ids.some(id => typeof id === 'string' && id.startsWith('rustplus_') && !id.startsWith('rustplus_account_'))) {
            serverDevices.add(device.id);
        }
    }

    const servers = {};
    for (const entry of entries) {
        if (entry.platform !== 'mqtt' || entry.disabled_by) continue;
        if (!(entry.unique_id || '').startsWith('rustplus_') || entry.unique_id.startsWith('rustplus_account_')) continue;
        if (devices.length > 0 && !serverDevices.has(entry.device_id)) continue;
        const role = roleOf(entry);
        if (!role) continue;
        const key = entry.device_id || 'rust';
        if (!servers[key]) servers[key] = { name: deviceNames[key] || 'Rust server', entities: {}, names: {} };
        (servers[key].entities[role] = servers[key].entities[role] || []).push(entry.entity_id);
        /* The entity's own name without the device (server) name in front, for the tile. */
        const name = entry.name || entry.original_name;
        if (name) servers[key].names[entry.entity_id] = name;
    }
    for (const server of Object.values(servers)) {
        for (const list of Object.values(server.entities)) list.sort();
    }
    return Object.values(servers).sort((a, b) => a.name.localeCompare(b.name));
}

function slugify(text) {
    return `${text}`.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'server';
}

function tiles(list = [], names = {}) {
    return list.map(entity => names[entity] ?
        { type: 'tile', entity: entity, name: names[entity] } : { type: 'tile', entity: entity });
}

function section(heading, icon, cards) {
    if (cards.length === 0) return null;
    return { type: 'grid', cards: [{ type: 'heading', heading: heading, icon: icon }, ...cards] };
}

/* One "sections" view per Rust server. */
function serverView(server, usedPaths) {
    const e = server.entities;
    const n = server.names || {};
    const first = role => (e[role] || [])[0];

    const status = [
        ...tiles([first('connected'), first('basePower'), first('ingameTime'), first('night'), first('nextDayNight')].filter(Boolean), n),
        ...tiles([first('players'), first('queued'), first('teamOnline'), first('wipeStarted')].filter(Boolean), n)
    ];

    const events = [first('raid'), first('teamEvent'), first('teamMessage')].filter(Boolean);
    const activity = events.length > 0 ? [{ type: 'logbook', target: { entity_id: events }, hours_to_show: 24 }] : [];

    const mapCard = first('map') ? [{ type: 'picture-entity', entity: first('map'), show_name: false, show_state: false }] : [];

    let path = slugify(server.name);
    while (usedPaths.has(path)) path = `${path}-2`;
    usedPaths.add(path);

    return {
        title: server.name,
        path: path,
        icon: 'mdi:home-group',
        type: 'sections',
        max_columns: 3,
        sections: [
            section('Server', 'mdi:server', status),
            section('Team', 'mdi:account-group', tiles(e.teammate, n)),
            section('Tool Cupboards', 'mdi:shield-home', tiles(e.toolCupboard, n)),
            section('Raids and team activity', 'mdi:alarm-light', activity),
            section('Map', 'mdi:map', mapCard),
            section('Smart Switches', 'mdi:toggle-switch', tiles(e.switch, n)),
            section('Smart Alarms', 'mdi:alarm-bell', tiles(e.alarm, n)),
            section('Storage Monitors', 'mdi:package-variant-closed', tiles(e.storage, n))
        ].filter(Boolean)
    };
}

/* The whole Lovelace config. With no entities yet, one view that says what to do. */
function buildDashboard(servers) {
    const usedPaths = new Set();
    const views = servers.map(server => serverView(server, usedPaths));
    if (views.length === 0) {
        views.push({
            title: DASHBOARD_TITLE,
            path: 'rust',
            type: 'sections',
            sections: [{
                type: 'grid',
                cards: [{
                    type: 'markdown',
                    content: 'No Rust++ entities yet. Connect the bot to a Rust server with MQTT discovery on, ' +
                        'then press **Create dashboard** again in the Rust++ WebUI.'
                }]
            }]
        });
    }
    return { title: DASHBOARD_TITLE, views: views };
}

/* Minimal YAML for the "raw configuration editor" (objects, arrays, strings, numbers, booleans). */
function yamlScalar(value) {
    if (value === null || value === undefined) return 'null';
    if (typeof value === 'boolean' || typeof value === 'number') return String(value);
    const text = String(value);
    if (text === '' || /^[\s]|[\s]$|[:#\-?{}[\],&*!|>'"%@`]|^(true|false|yes|no|on|off|null|~|\d[\d.e+-]*)$/i.test(text)) {
        return JSON.stringify(text);
    }
    return text;
}

function toYaml(value, indent = 0) {
    const pad = ' '.repeat(indent);
    if (Array.isArray(value)) {
        if (value.length === 0) return `${pad}[]\n`;
        return value.map(item => {
            if (item !== null && typeof item === 'object' && Object.keys(item).length > 0) {
                const inner = toYaml(item, indent + 2);
                return `${pad}- ${inner.slice(indent + 2)}`;
            }
            return `${pad}- ${yamlScalar(item)}\n`;
        }).join('');
    }
    if (value !== null && typeof value === 'object') {
        const keys = Object.keys(value);
        if (keys.length === 0) return `${pad}{}\n`;
        return keys.map(key => {
            const item = value[key];
            if (item !== null && typeof item === 'object' &&
                (Array.isArray(item) ? item.length > 0 : Object.keys(item).length > 0)) {
                return `${pad}${yamlScalar(key)}:\n${toYaml(item, indent + 2)}`;
            }
            const scalar = Array.isArray(item) ? '[]' : (item !== null && typeof item === 'object' ? '{}' : yamlScalar(item));
            return `${pad}${yamlScalar(key)}: ${scalar}\n`;
        }).join('');
    }
    return `${pad}${yamlScalar(value)}\n`;
}

/* ------------------------------------------------------------ Home Assistant WebSocket */

/*
    Run `commands` ([{ type, ...fields }]) over one authenticated connection, in order.
    Resolves to their results. `WebSocketImpl` is for tests.
*/
function wsCall(commands, { token = process.env.SUPERVISOR_TOKEN, url = SUPERVISOR_WS_URL, WebSocketImpl = null,
    timeoutMs = 15000 } = {}) {
    return new Promise((resolve, reject) => {
        if (!token) {
            reject(Object.assign(new Error('Home Assistant API is not available (not running as a Home Assistant add-on).'),
                { code: 'noApi' }));
            return;
        }
        const WS = WebSocketImpl || require('ws');
        const socket = new WS(url);
        const results = [];
        let next = 0;
        let id = 1;
        const timer = setTimeout(() => finish(new Error('Home Assistant did not answer in time.')), timeoutMs);

        function finish(error) {
            clearTimeout(timer);
            try { socket.close(); } catch (e) { /* already closed */ }
            if (error) reject(error);
            else resolve(results);
        }

        function sendNext() {
            if (next >= commands.length) {
                finish(null);
                return;
            }
            socket.send(JSON.stringify({ id: id++, ...commands[next] }));
        }

        socket.on('message', data => {
            let message;
            try {
                message = JSON.parse(data.toString());
            }
            catch (e) {
                return;
            }
            if (message.type === 'auth_required') {
                socket.send(JSON.stringify({ type: 'auth', access_token: token }));
            }
            else if (message.type === 'auth_ok') {
                sendNext();
            }
            else if (message.type === 'auth_invalid') {
                finish(Object.assign(new Error('Home Assistant refused the add-on\'s token.'), { code: 'noApi' }));
            }
            else if (message.type === 'result') {
                if (!message.success) {
                    const command = commands[next] || {};
                    if (command.allowError) {
                        results.push(null);
                    }
                    else {
                        finish(new Error(`${command.type}: ${message.error ? message.error.message : 'failed'}`));
                        return;
                    }
                }
                else {
                    results.push(message.result);
                }
                next += 1;
                sendNext();
            }
        });
        socket.on('error', error => finish(Object.assign(new Error(`Home Assistant API: ${error.message}`), { code: 'noApi' })));
        socket.on('close', () => {
            if (next < commands.length) finish(Object.assign(new Error('Home Assistant closed the connection.'), { code: 'noApi' }));
        });
    });
}

async function fetchServers(options = {}) {
    const [entries, devices] = await wsCall([
        { type: 'config/entity_registry/list' },
        { type: 'config/device_registry/list' }
    ], options);
    return groupEntities(entries || [], devices || []);
}

/* Build from the registry and save it as the "Rust++" sidebar dashboard (created when missing). */
async function install(options = {}) {
    const servers = await fetchServers(options);
    const config = buildDashboard(servers);
    const [dashboards] = await wsCall([{ type: 'lovelace/dashboards/list' }], options);
    const exists = (dashboards || []).some(d => d.url_path === DASHBOARD_URL_PATH);
    const commands = [];
    if (!exists) {
        commands.push({
            type: 'lovelace/dashboards/create',
            url_path: DASHBOARD_URL_PATH,
            title: DASHBOARD_TITLE,
            icon: 'mdi:robot-industrial',
            show_in_sidebar: true,
            require_admin: false,
            mode: 'storage'
        });
    }
    commands.push({ type: 'lovelace/config/save', url_path: DASHBOARD_URL_PATH, config: config });
    await wsCall(commands, options);
    return { created: !exists, urlPath: DASHBOARD_URL_PATH, servers: servers.length, config: config };
}

module.exports = {
    DASHBOARD_URL_PATH, DASHBOARD_TITLE, roleOf, groupEntities, buildDashboard, toYaml, wsCall, fetchServers, install
};
