/*
    A storage monitor's box drawn like the game's loot window, the same as the Discord card
    (src/discordTools/storageCard.js): one slot per stack with the item's icon and amount, "BP" on
    blueprints, and a green +N / red -N on what changed since the box last changed. Items taken out
    entirely show as faded slots. The data is StorageView.cardData from the add-on
    (src/util/storageView.js). Built with textContent only.
*/

import { itemIconUrl } from './upkeep-card.js';

const COLUMNS = 6;

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
}

/* 18000 to "18k", 3400 to "3,400", like StorageView.slotCount. */
export function slotCount(n) {
    if (n >= 100000) return `${Math.floor(n / 1000)}k`;
    if (n >= 10000 && n % 1000 === 0) return `${n / 1000}k`;
    return Math.round(Number(n) || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function changeText(change) {
    return `${change > 0 ? '+' : '-'}${slotCount(Math.abs(change))}`;
}

function slot(cell, faded) {
    const node = el('div', `storage-slot${faded ? ' faded' : ''}${cell.blueprint ? ' bp' : ''}`);
    node.title = `${cell.name}${cell.blueprint ? ' (blueprint)' : ''}${faded ? '' : ` x${cell.quantity}`}`;
    if (cell.shortname) {
        const img = el('img', 'storage-icon');
        img.src = itemIconUrl(cell.shortname);
        img.alt = cell.name;
        img.loading = 'lazy';
        img.onerror = () => { img.replaceWith(el('span', 'storage-name', cell.name)); };
        node.append(img);
    }
    else {
        node.append(el('span', 'storage-name', cell.name));
    }
    if (cell.blueprint) node.append(el('span', 'storage-bp', 'BP'));
    if (!faded && !cell.blueprint) node.append(el('span', 'storage-count', `x${slotCount(cell.quantity)}`));
    if (cell.change) node.append(el('span', `storage-change ${cell.change > 0 ? 'up' : 'down'}`, changeText(cell.change)));
    return node;
}

/* The grid: used slots, faded ones, then empty slots to the end of the row plus one empty row. */
export function renderStorageGrid(storage) {
    const grid = el('div', 'storage-grid');
    const cells = [...storage.slots.map(c => slot(c, false)), ...storage.removed.map(c => slot(c, true))];
    const boxSlots = Math.min(storage.capacity, 48);
    const target = Math.min(Math.max(boxSlots, cells.length), (Math.ceil(cells.length / COLUMNS) + 1) * COLUMNS);
    while (cells.length < Math.max(target, COLUMNS)) cells.push(el('div', 'storage-slot empty'));
    grid.append(...cells);
    const wrap = el('div', 'storage-card');
    wrap.append(grid);
    if (storage.more > 0) wrap.append(el('div', 'storage-more', `+${storage.more} more stacks`));
    if (storage.changedAt) {
        wrap.append(el('div', 'storage-changed', `Changed ${new Date(storage.changedAt * 1000).toLocaleTimeString()}`));
    }
    return wrap;
}
