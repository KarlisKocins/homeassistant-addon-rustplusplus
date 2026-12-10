/*
    Tool Cupboard upkeep card, like the game's own TC panel: cost per 24 hours of stones, metal
    fragments, high quality metal and wood with their icons, each in its own colour (the first to
    run out framed in gold, the rest dimmed), how long each lasts, and a live
    "Protected for 0d 15h 28m 48s". The data is UpkeepView.cardData from the add-on
    (src/util/upkeepView.js). Built with textContent only.
*/

const ICON_DIR = () => `${window.RPP_BASE || ''}/images/items`;

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
}

export function itemIconUrl(shortname) {
    return `${ICON_DIR()}/${encodeURIComponent(shortname)}.png`;
}

/* 5522 to "5,522". */
export function formatCount(n) {
    return Math.round(Number(n) || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/* 55728 to "0d 15h 28m 48s", like the game. */
export function formatProtected(seconds) {
    const s = Math.max(0, Math.floor(seconds));
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    return `${d}d ${h}h ${m}m ${s % 60}s`;
}

/* 15.47 hours to "15h 28m", 50 to "2d 2h". */
export function formatHours(hours) {
    const minutes = Math.max(0, Math.round(hours * 60));
    const d = Math.floor(minutes / 1440);
    const h = Math.floor((minutes % 1440) / 60);
    const m = minutes % 60;
    if (d > 0) return `${d}d ${h}h`;
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

/* Text and level ('ok' | 'low' | 'decaying') of the protection line at `now` (unix seconds). */
export function protectionLine(upkeep, now) {
    const left = upkeep && upkeep.expiry ? upkeep.expiry - now : 0;
    if (!upkeep || upkeep.decaying || left <= 0) return { text: 'Decaying', level: 'decaying' };
    return { text: `Protected for ${formatProtected(left)}`, level: left < 6 * 3600 ? 'low' : 'ok' };
}

function icon(shortname, name) {
    const img = el('img', 'upkeep-icon');
    img.src = itemIconUrl(shortname);
    img.alt = name;
    img.title = name;
    img.loading = 'lazy';
    return img;
}

/* The card element for one TC. Call tickUpkeepCards(root) every second to keep the time live. */
export function renderUpkeepCard(upkeep) {
    const card = el('div', 'upkeep-card');
    const head = el('div', 'upkeep-head');
    head.append(
        el('span', 'upkeep-title', upkeep.ratesKnown ? 'Used per 24 hours' : 'In the cupboard'),
        el('span', 'upkeep-note', upkeep.ratesKnown ? 'what the TC actually used, can be below the in-game cost' :
            'learning the upkeep cost, about 2 hours')
    );

    const items = el('div', `upkeep-items${upkeep.ratesKnown && upkeep.limiting ? ' has-limiting' : ''}`);
    for (const item of upkeep.items) {
        const limiting = upkeep.ratesKnown && item.shortname === upkeep.limiting;
        const cell = el('div', `upkeep-item${limiting ? ' limiting' : ''}`);
        if (item.color) cell.style.setProperty('--material', item.color);
        if (limiting) cell.append(el('span', 'upkeep-badge', 'First out'));
        let value = `×${formatCount(item.amount)}`;
        let sub = '';
        if (upkeep.ratesKnown) {
            value = item.perDay === null ? '?' : `×${formatCount(item.perDay)}`;
            sub = item.perDay > 0 && item.hoursLeft !== null ? `lasts ${formatHours(item.hoursLeft)}` :
                item.perDay === 0 ? 'not used yet' : '';
        }
        cell.append(icon(item.shortname, item.name), el('div', 'upkeep-count', value));
        if (sub) cell.append(el('div', 'upkeep-sub', sub));
        items.append(cell);
    }

    const line = el('div', 'upkeep-protected');
    line.dataset.expiry = String(upkeep.expiry || 0);
    line.dataset.decaying = upkeep.decaying ? '1' : '0';
    const until = el('span', 'upkeep-until',
        upkeep.expiry && !upkeep.decaying ? `until ${new Date(upkeep.expiry * 1000).toLocaleString([], {
            weekday: 'short', hour: '2-digit', minute: '2-digit'
        })}` : '');
    const row = el('div', 'upkeep-protected-row');
    row.append(line, until);

    card.append(head, items, row);
    tickUpkeepCards(card);
    return card;
}

/* Updates every "Protected for" line under `root`. */
export function tickUpkeepCards(root, now = Math.floor(Date.now() / 1000)) {
    if (!root) return;
    for (const line of root.querySelectorAll('.upkeep-protected')) {
        const upkeep = { expiry: Number(line.dataset.expiry) || 0, decaying: line.dataset.decaying === '1' };
        const { text, level } = protectionLine(upkeep, now);
        line.textContent = text;
        line.className = `upkeep-protected ${level}`;
    }
}

/* "Contents" strip: the upkeep resources in the cupboard, icon and amount. */
export function renderUpkeepContents(upkeep) {
    const strip = el('div', 'upkeep-contents');
    for (const item of upkeep.items) {
        const slot = el('div', 'upkeep-slot');
        if (item.color) slot.style.setProperty('--material', item.color);
        slot.append(icon(item.shortname, item.name), el('span', null, formatCount(item.amount)));
        strip.append(slot);
    }
    return strip;
}
