/*
    "Player alerts" box in the Cameras window: alerts when a camera sees a player outside the team
    (server side: src/structures/CameraWatcher.js, settings: src/util/cameraAlerts.js).
*/

const STATE_TEXT = {
    off: 'Off.',
    not_connected: 'Waiting for the Rust server connection.',
    no_cameras: 'No cameras to watch: save a camera first.',
    paused_online: 'Paused: Rust+ blocks cameras while you are in game. Resumes when you log off.',
    busy: 'Paused while a camera is open here or in Discord.',
    cameras_failing: 'The watched cameras do not answer. Check their IDs.',
    watching: 'Watching.'
};

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
}

function base() {
    return window.RPP_BASE || '';
}

let membersCache = null;
async function loadMembers(guildId) {
    if (membersCache && membersCache.guildId === guildId) return membersCache.members;
    const response = await fetch(`${base()}/api/accounts/${encodeURIComponent(guildId)}/members`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || response.statusText);
    membersCache = { guildId, members: data.members || [] };
    return membersCache.members;
}

async function save(guildId, changes) {
    const response = await fetch(`${base()}/api/cameras/${encodeURIComponent(guildId)}/alerts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(changes)
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || response.statusText);
    return data.alerts;
}

function checkbox(label, checked, onChange) {
    const wrap = el('label', 'camera-alerts-check');
    const input = el('input');
    input.type = 'checkbox';
    input.checked = Boolean(checked);
    input.addEventListener('change', () => onChange(input.checked, input));
    wrap.append(input, document.createTextNode(` ${label}`));
    return wrap;
}

/* Draws the box. data: the /api/cameras answer. reload(): loads the window again. */
export function renderCameraAlerts(container, guildId, data, reload) {
    container.replaceChildren();
    const alerts = data.alerts || {};
    const message = el('div', 'camera-alerts-message');
    const update = async (changes, input) => {
        if (input) input.disabled = true;
        message.textContent = 'Saving...';
        try {
            await save(guildId, changes);
            message.textContent = 'Saved.';
            reload();
        } catch (e) {
            message.textContent = `Could not save: ${e.message}`;
            if (input) input.disabled = false;
        }
    };

    container.append(el('p', 'camera-alerts-help',
        'Get the camera picture when a camera sees a player outside your team. Rust+ shows cameras only ' +
        'while you are offline in game, so alerts work while you are away.'));

    container.append(checkbox('Alerts on', alerts.enabled, (on, input) => update({ enabled: on }, input)));
    if (alerts.enabled) {
        container.append(el('div', `camera-alerts-state is-${alerts.state || 'off'}`,
            STATE_TEXT[alerts.state] || alerts.state || ''));
    }
    container.append(checkbox('Post in the #camera-alerts channel', alerts.channel !== false, (on, input) => update({ channel: on }, input)));

    /* Cameras: none ticked means all saved cameras. */
    const chosen = new Set(alerts.cameras || []);
    const camerasBox = el('fieldset', 'camera-alerts-cameras');
    camerasBox.append(el('legend', null, chosen.size === 0 ? 'Cameras (all saved cameras)' : 'Cameras'));
    for (const cam of data.cameras || []) {
        camerasBox.append(checkbox(cam.name ? `${cam.name} (${cam.id})` : cam.id, chosen.has(cam.id), (on, input) => {
            const next = new Set(chosen);
            if (on) next.add(cam.id); else next.delete(cam.id);
            update({ cameras: [...next] }, input);
        }));
    }
    if ((data.cameras || []).length === 0) camerasBox.append(el('div', 'camera-alerts-help', 'No saved cameras yet.'));
    container.append(camerasBox);

    /* Direct messages */
    const dmBox = el('fieldset', 'camera-alerts-dm');
    dmBox.append(el('legend', null, 'Also send as a Discord DM to'));
    const dmIds = new Set(alerts.dmUserIds || []);
    const dmList = el('div', null, 'Loading members...');
    dmBox.append(dmList);
    container.append(dmBox);
    loadMembers(guildId).then((members) => {
        dmList.replaceChildren();
        for (const member of members) {
            dmList.append(checkbox(member.name, dmIds.has(member.id), (on, input) => {
                const next = new Set(dmIds);
                if (on) next.add(member.id); else next.delete(member.id);
                update({ dmUserIds: [...next] }, input);
            }));
        }
        if (members.length === 0) dmList.textContent = 'No members found.';
    }).catch((e) => { dmList.textContent = e.message; });

    /* Cooldown */
    const cooldown = el('label', 'camera-alerts-cooldown', 'Same player on the same camera again after ');
    const minutes = el('input');
    minutes.type = 'number';
    minutes.min = '1';
    minutes.max = '240';
    minutes.value = String(alerts.cooldownMinutes || 10);
    minutes.addEventListener('change', () => update({ cooldownMinutes: Number(minutes.value) }, minutes));
    cooldown.append(minutes, document.createTextNode(' min'));
    container.append(cooldown, message);
}
