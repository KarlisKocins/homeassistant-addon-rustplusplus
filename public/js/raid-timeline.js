/*
    Raids card (dashboard): the open raid incident and the finished ones, from Smart Alarms in
    "Raid incident" mode, with what happened in order and a Replay button that plays the team's
    movements on the map for the incident's time window. Built with textContent only.
*/

const CARD_ID = 'raidTimelineCard';
const REFRESH_MS = 30_000;
/* Replay a little before the first and after the last trigger. */
export const REPLAY_PAD_S = 120;

const EVENT_ICONS = {
    trigger: '🚨', responder: '🙋', death: '💀', loss: '📦', lost: '💥', snooze: '🔕', group: '🔌'
};

export function formatDuration(ms) {
    const minutes = Math.max(0, Math.round(ms / 60000));
    if (minutes < 60) return `${minutes}m`;
    return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function itemsText(items, names = {}) {
    return Object.entries(items || {})
        .sort((a, b) => b[1] - a[1])
        .map(([id, quantity]) => `−${Number(quantity).toLocaleString('en-US')} ${names[id] || id}`)
        .join(', ');
}

export function eventText(event, names = {}) {
    const icon = EVENT_ICONS[event.type] || '•';
    const items = event.items ? `: ${itemsText(event.items, names)}` : '';
    return `${icon} ${event.text || event.type}${items}`;
}

/* The replay window in unix seconds for an incident (ms timestamps). */
export function replayWindow(incident, now = Date.now()) {
    const start = Math.floor(incident.startedAt / 1000) - REPLAY_PAD_S;
    const endMs = incident.endedAt || incident.lastTrigger || now;
    const end = Math.min(Math.floor(now / 1000), Math.floor(endMs / 1000) + REPLAY_PAD_S);
    return { from: start, to: Math.max(end, start + 60) };
}

function t(key) {
    return window.rustplusUI?.languageManager?.get(key) || key;
}

function url(path) {
    return (window.RPP_BASE || '') + path;
}

function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function time(ms) {
    return new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

async function replay(guildId, serverId, incident, button) {
    const { from, to } = replayWindow(incident);
    button.disabled = true;
    const label = button.textContent;
    button.textContent = t('raids.loading');
    try {
        const response = await fetch(url(`/api/statistics/replay/${encodeURIComponent(guildId)}` +
            `?from=${from}&to=${to}&serverId=${encodeURIComponent(serverId)}`));
        const data = await response.json();
        const positions = Object.values(data || {}).reduce((n, p) => n + (p.positions || []).length, 0);
        if (!response.ok || positions === 0) {
            button.textContent = t('raids.noPositions');
            setTimeout(() => { button.textContent = label; button.disabled = false; }, 2500);
            return;
        }
        if (window.rustplusUI) window.rustplusUI.setReplayMode(true, data);
    }
    catch (e) {
        console.error('[Raids] replay failed', e);
    }
    button.textContent = label;
    button.disabled = false;
}

function renderIncident(guildId, serverId, incident, names, open) {
    const item = element('details', `raid-item${open ? ' raid-open' : ''}`);
    if (open) item.open = true;

    const summary = element('summary', 'raid-summary');
    const triggers = (incident.alarms || []).reduce((n, a) => n + (a.triggers || 0), 0);
    summary.append(
        element('span', 'raid-badge', open ? t('raids.live') : '✓'),
        element('span', 'raid-when', time(incident.startedAt)),
        element('span', 'raid-what', (incident.alarms || []).map(a => a.name).join(', ')),
        element('span', 'raid-meta', `×${triggers} · ${formatDuration((incident.lastTrigger || incident.endedAt) - incident.startedAt)}`));
    item.append(summary);

    const facts = element('div', 'raid-facts');
    if ((incident.responders || []).length > 0) facts.append(element('div', null, `🙋 ${incident.responders.join(', ')}`));
    if ((incident.deaths || []).length > 0) {
        facts.append(element('div', null, `💀 ${incident.deaths.map(d => d.location ? `${d.name} (${d.location})` : d.name).join(', ')}`));
    }
    for (const loss of incident.lost || []) {
        facts.append(element('div', 'raid-loss', `📦 ${loss.name}${loss.gone ? ` (${t('raids.destroyed')})` : ''}: ${itemsText(loss.items, names)}`));
    }
    if (facts.childNodes.length > 0) item.append(facts);

    const list = element('ol', 'raid-events');
    for (const event of incident.events || []) {
        const row = element('li');
        row.append(element('time', null, new Date(event.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })),
            element('span', null, eventText(event, names)));
        list.append(row);
    }
    item.append(list);

    const button = element('button', 'raid-replay', t('raids.replay'));
    button.type = 'button';
    button.addEventListener('click', () => replay(guildId, serverId, incident, button));
    item.append(button);
    return item;
}

function render(card, guildId, data) {
    const body = card.querySelector('.dash-body');
    const count = card.querySelector('.eyebrow');
    body.replaceChildren();
    const history = data.history || [];
    count.textContent = data.active ? t('raids.inProgress') : history.length > 0 ? `${history.length}` : '';
    card.classList.toggle('raid-live', Boolean(data.active));

    if (!data.active && history.length === 0) {
        const picture = element('img', 'raid-empty-img');
        picture.src = url('/img/raids_empty.png');
        picture.alt = '';
        picture.width = 120;
        picture.height = 120;
        body.append(picture, element('p', 'raid-empty', t('raids.none')));
        return;
    }
    if (data.active) body.append(renderIncident(guildId, data.serverId, data.active, data.itemNames, true));
    for (const incident of history) body.append(renderIncident(guildId, data.serverId, incident, data.itemNames, false));
}

async function refresh(card) {
    const guildId = window.rustplusUI ? window.rustplusUI.currentGuildId : null;
    if (!guildId) {
        card.hidden = true;
        return;
    }
    try {
        const response = await fetch(url(`/api/incidents/${encodeURIComponent(guildId)}`));
        if (response.status === 401) return;
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        card.hidden = false;
        /* Keep the open/closed state of the rows the user expanded. */
        const expanded = [...card.querySelectorAll('details[open] .raid-when')].map(n => n.textContent);
        render(card, guildId, data);
        for (const node of card.querySelectorAll('details .raid-when')) {
            if (expanded.includes(node.textContent)) node.closest('details').open = true;
        }
    }
    catch (e) {
        console.warn('[Raids] could not load incidents', e);
    }
}

function init() {
    const card = document.getElementById(CARD_ID);
    if (!card) return;
    let lastGuild = null;
    refresh(card);
    setInterval(() => refresh(card), REFRESH_MS);
    window.addEventListener('languageChanged', () => refresh(card));
    /* Load right away when the selected server changes. */
    setInterval(() => {
        const guildId = window.rustplusUI ? window.rustplusUI.currentGuildId : null;
        if (guildId !== lastGuild) {
            lastGuild = guildId;
            refresh(card);
        }
    }, 1000);
}

if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
}
