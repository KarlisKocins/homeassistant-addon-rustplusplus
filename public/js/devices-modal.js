/*
    Devices: Smart Switches, Smart Alarms and Storage Monitors of the connected server.

    Lists all three kinds, adds one by entity id, renames or edits it and removes it. The add-on
    does the work (src/util/smartDevices.js), so Discord messages and Home Assistant entities stay
    in step with what is done here. Names come from Discord and the game, so everything is built
    with textContent, never innerHTML.
*/

import { renderUpkeepCard, renderUpkeepContents, tickUpkeepCards } from './upkeep-card.js';
import { renderStorageGrid } from './storage-grid.js';

const KINDS = [
    { key: 'switches', label: 'Smart Switches', single: 'Smart Switch', image: 'smart_switch.png' },
    { key: 'alarms', label: 'Smart Alarms', single: 'Smart Alarm', image: 'smart_alarm.png' },
    { key: 'storageMonitors', label: 'Storage Monitors', single: 'Storage Monitor', image: 'storage_monitor.png' }
];

const ERROR_TEXT = {
    invalidId: 'The entity id must be a whole number.',
    notConnected: 'The bot is not connected to a Rust server right now, so it cannot check the id.',
    exists: 'That device is already added.',
    notFound: 'The server did not answer for that entity id. Check the id, or pair the device in-game.',
    noServer: 'No active Rust server for this Discord server.'
};

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
}

function imageUrl(image, fallback) {
    const file = (image || fallback || '').replace('attachment://', '');
    return `${window.RPP_BASE || ''}/images/electrics/${encodeURIComponent(file)}`;
}

export class DevicesModalManager {
    constructor(app) {
        this.app = app;
        this.modal = document.getElementById('devicesModal');
        this.headerBtn = document.getElementById('devicesNavBtn');
        this.list = document.getElementById('devices-list');
        this.tabs = document.getElementById('devices-tabs');
        this.status = document.getElementById('devices-status');
        this.addForm = document.getElementById('devices-add-form');
        this.addKind = document.getElementById('devices-add-kind');
        this.addId = document.getElementById('devices-add-id');
        this.addBtn = document.getElementById('devices-add-btn');
        this.addResult = document.getElementById('devices-add-result');
        this.power = document.getElementById('devices-power');
        this.powerEditing = false;

        this.activeKind = 'switches';
        this.data = null;
        this.editing = null;
        this.loading = false;

        if (!this.modal) return;
        this.init();
    }

    init() {
        if (this.headerBtn) {
            this.headerBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                this.open();
            });
        }
        const closeBtn = this.modal.querySelector('.close-modal');
        if (closeBtn) closeBtn.addEventListener('click', () => this.close());
        this.modal.addEventListener('click', (e) => {
            if (e.target === this.modal) this.close();
        });
        if (this.addForm) {
            this.addForm.addEventListener('submit', (e) => {
                e.preventDefault();
                this.addDevice();
            });
        }
        if (this.addKind) {
            this.addKind.addEventListener('change', () => this.selectKind(this.addKind.value));
        }
    }

    get guildId() {
        return this.app.currentGuildId;
    }

    open() {
        this.modal.classList.add('open');
        this.refresh();
        clearInterval(this.ticker);
        this.ticker = setInterval(() => tickUpkeepCards(this.list), 1000);
    }

    close() {
        this.modal.classList.remove('open');
        this.editing = null;
        this.powerEditing = false;
        clearInterval(this.ticker);
        this.ticker = null;
    }

    isOpen() {
        return this.modal.classList.contains('open');
    }

    /* Called on every serverUpdate; refetches at most every 10 s, only while the modal is open and
       nothing is being edited. */
    onServerUpdate() {
        if (!this.isOpen() || this.editing || this.powerEditing || this.loading) return;
        if (Date.now() - (this.lastRefresh || 0) < 10000) return;
        this.refresh();
    }

    async refresh() {
        if (!this.guildId) {
            this.showMessage('Select a server first.');
            return;
        }
        this.loading = true;
        this.lastRefresh = Date.now();
        try {
            const response = await fetch(`${window.RPP_BASE || ''}/api/devices/${encodeURIComponent(this.guildId)}`);
            if (response.status === 401) {
                window.location.href = 'login.html';
                return;
            }
            const body = await response.json().catch(() => ({}));
            if (!response.ok) {
                this.data = null;
                this.showMessage(ERROR_TEXT[body.code] || body.error || 'Could not load devices.');
                return;
            }
            this.data = body;
            this.render();
        }
        catch (e) {
            console.error(e);
            this.showMessage('Could not load devices.');
        }
        finally {
            this.loading = false;
        }
    }

    showMessage(text) {
        this.list.replaceChildren(el('div', 'devices-empty', text));
        if (this.tabs) this.tabs.replaceChildren();
        if (this.status) this.status.textContent = '';
        if (this.power) this.power.replaceChildren();
    }

    selectKind(kind) {
        if (!KINDS.some(k => k.key === kind)) return;
        this.activeKind = kind;
        if (this.addKind && this.addKind.value !== kind) this.addKind.value = kind;
        this.editing = null;
        if (this.data) this.render();
    }

    render() {
        const data = this.data;
        if (this.status) {
            this.status.replaceChildren(
                el('span', 'devices-server', data.serverName),
                el('span', `devices-conn ${data.connected ? 'is-on' : 'is-off'}`,
                    data.connected ? '● Connected' : '● Not connected: devices can be renamed or removed, not added')
            );
        }
        if (this.addBtn) this.addBtn.disabled = !data.connected;
        this.renderPower();

        if (this.tabs) {
            this.tabs.replaceChildren(...KINDS.map(kind => {
                const tab = el('button', `devices-tab${kind.key === this.activeKind ? ' active' : ''}`);
                tab.type = 'button';
                tab.append(el('span', null, kind.label), el('span', 'devices-count', (data[kind.key] || []).length));
                tab.addEventListener('click', () => this.selectKind(kind.key));
                return tab;
            }));
        }

        const kind = KINDS.find(k => k.key === this.activeKind);
        const devices = data[kind.key] || [];
        if (devices.length === 0) {
            const empty = el('div', 'devices-empty');
            empty.append(
                el('div', null, `No ${kind.label.toLowerCase()} yet.`),
                el('div', 'devices-hint', 'Pair one in-game with the Rust+ app, or add it above by entity id.')
            );
            this.list.replaceChildren(empty);
            return;
        }
        this.list.replaceChildren(...devices.map(device => this.renderDevice(kind, device)));
    }

    /* Base power: a sensor worked out from Storage Monitors and power-state alarms (src/util/basePower.js). */
    renderPower() {
        if (!this.power) return;
        const power = this.data && this.data.basePower;
        if (!power) {
            this.power.replaceChildren();
            return;
        }
        const head = el('div', 'power-head');
        const label = el('div', 'power-label');
        label.append(el('span', 'power-title', '⚡ Base power'));
        let pill;
        if (!power.enabled) pill = el('span', 'power-pill is-idle', 'Off');
        else if (!this.data.connected) pill = el('span', 'power-pill is-idle', 'Server not connected');
        else if (power.state === 'on') pill = el('span', 'power-pill is-on', 'Powered');
        else if (power.state === 'off') pill = el('span', 'power-pill is-off', 'Power out');
        else pill = el('span', 'power-pill is-idle', 'Unknown');
        label.append(pill);
        if (power.enabled && power.since && (power.state === 'on' || power.state === 'off')) {
            label.append(el('span', 'power-since', `since ${new Date(power.since).toLocaleString()}`));
        }
        const button = el('button', 'action-btn power-btn', this.powerEditing ? 'Close' : (power.enabled ? 'Edit' : 'Set up'));
        button.type = 'button';
        button.addEventListener('click', () => {
            this.powerEditing = !this.powerEditing;
            this.renderPower();
        });
        head.append(label, button);

        const children = [head];
        if (power.enabled && !this.powerEditing) {
            const list = el('div', 'power-devices');
            if (power.devices.length === 0) {
                list.append(el('span', 'device-warn', 'No device counts yet. Use Edit to pick some.'));
            }
            const words = { powered: 'has power', unpowered: 'no power', unknown: 'not answering' };
            for (const d of power.devices) {
                list.append(el('span', `power-device is-${d.signal}`, `${d.name}: ${words[d.signal] || d.signal}`));
            }
            children.push(list);
        }
        if (this.powerEditing) children.push(this.renderPowerForm(power));
        this.power.replaceChildren(...children);
    }

    renderPowerForm(power) {
        const form = el('form', 'device-edit-form power-form');
        form.append(el('div', 'devices-hint',
            'Rust+ has no power reading, so this watches devices that need power to answer: a Storage Monitor ' +
            'reports an empty, size 0 box without power, and a Smart Alarm in "Power sensor" mode reports its ' +
            'input. Base power is out when every chosen device that answers has no power for about a minute. ' +
            'A destroyed or unpaired device, or a server that is not answering, never counts as an outage. ' +
            'Smart Switches need no power, so they cannot tell. Pick devices on the same power line.'));

        const check = (text, checked) => {
            const box = el('input');
            box.type = 'checkbox';
            box.checked = Boolean(checked);
            const wrap = el('label', 'device-check');
            wrap.append(box, el('span', null, text));
            form.append(wrap);
            return box;
        };
        const enabled = check('Turn on the base power sensor (Home Assistant, Discord #activity, here)', power.enabled);
        const everyone = check('Mention @everyone when the power goes out', power.everyone);

        const counted = new Set(power.devices.map(d => d.key));
        const boxes = [];
        if (power.candidates.length === 0) {
            form.append(el('div', 'device-warn',
                'No Storage Monitor or "Power sensor" alarm yet. Add one, then pick it here.'));
        }
        else {
            form.append(el('div', 'upkeep-contents-label', 'Devices that count'));
            for (const c of power.candidates) {
                const kind = c.kind === 'alarms' ? 'Smart Alarm' : 'Storage Monitor';
                boxes.push({ key: c.key, byDefault: c.byDefault,
                    box: check(`${c.name} (${kind}, ID ${c.entityId})`, power.custom ? counted.has(c.key) : c.byDefault) });
            }
        }

        const buttons = el('div', 'device-edit-buttons');
        const save = el('button', 'btn-save', 'Save');
        save.type = 'submit';
        buttons.append(save);
        form.append(buttons);

        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const picked = boxes.filter(b => b.box.checked).map(b => b.key);
            const isDefault = boxes.every(b => b.box.checked === b.byDefault);
            if (enabled.checked && boxes.length > 0 && picked.length === 0) {
                this.app.showToast('Pick at least one device.', 'error', 3000);
                return;
            }
            save.disabled = true;
            const ok = await this.postTo(`${window.RPP_BASE || ''}/api/base-power/${encodeURIComponent(this.guildId)}`, {
                enabled: enabled.checked, everyone: everyone.checked,
                /* Empty means "all of them", so a device added later counts too. */
                devices: isDefault ? [] : picked
            });
            save.disabled = false;
            if (ok) {
                this.app.showToast('Base power saved', 'success', 2000);
                this.powerEditing = false;
                this.refresh();
            }
        });
        return form;
    }

    renderDevice(kind, device) {
        const row = el('div', `device-row${device.reachable ? '' : ' unreachable'}`);

        const img = el('img', 'device-img');
        img.alt = '';
        img.src = imageUrl(device.image, kind.image);
        img.onerror = () => { img.onerror = null; img.src = imageUrl(kind.image); };

        const info = el('div', 'device-info');
        const title = el('div', 'device-name', device.name);
        const meta = el('div', 'device-meta');
        meta.append(el('span', 'device-id', `ID ${device.entityId}`));
        if (device.location) meta.append(el('span', null, device.location));
        if (kind.key === 'switches') meta.append(el('span', null, device.active ? 'On' : 'Off'));
        if (kind.key === 'alarms' && device.lastTrigger) {
            meta.append(el('span', null, `Last triggered ${new Date(device.lastTrigger * 1000).toLocaleString()}`));
        }
        if (kind.key === 'storageMonitors' && device.type) {
            const types = { toolCupboard: 'Tool Cupboard', vendingMachine: 'Vending Machine', largeWoodBox: 'Large Wood Box' };
            meta.append(el('span', null, types[device.type] || device.type));
        }
        if (kind.key === 'storageMonitors' && device.itemCount !== null && device.capacity) {
            meta.append(el('span', null, `${device.itemCount}/${device.capacity} slots`));
        }
        if (!device.reachable) meta.append(el('span', 'device-warn', 'Not reachable'));
        if (device.command && kind.key !== 'storageMonitors') {
            meta.append(el('span', 'device-command', `!${device.command}`));
        }
        info.append(title, meta);
        if (kind.key === 'alarms' && device.message) info.append(el('div', 'device-sub', device.message));

        const actions = el('div', 'device-actions');
        const edit = el('button', 'action-btn device-edit', 'Edit');
        edit.type = 'button';
        edit.addEventListener('click', () => {
            this.editing = this.editing === device.entityId ? null : device.entityId;
            this.render();
        });
        const remove = el('button', 'action-btn device-remove', 'Remove');
        remove.type = 'button';
        remove.addEventListener('click', () => this.confirmRemove(kind, device));
        actions.append(edit, remove);

        const top = el('div', 'device-top');
        top.append(img, info, actions);
        row.append(top);
        if (kind.key === 'storageMonitors' && device.upkeep) {
            row.append(renderUpkeepCard(device.upkeep));
            if (device.upkeep.ratesKnown) {
                row.append(el('div', 'upkeep-contents-label', 'In the cupboard'), renderUpkeepContents(device.upkeep));
            }
        }
        if (kind.key === 'storageMonitors' && device.storage) row.append(renderStorageGrid(device.storage));
        if (this.editing === device.entityId) row.append(this.renderEditForm(kind, device));
        return row;
    }

    renderEditForm(kind, device) {
        const form = el('form', 'device-edit-form');
        const field = (label, input) => {
            const wrap = el('label', 'device-field');
            wrap.append(el('span', null, label), input);
            form.append(wrap);
            return input;
        };
        const text = (value, max) => {
            const input = el('input');
            input.type = 'text';
            input.maxLength = max;
            input.value = value || '';
            return input;
        };

        const name = field('Name', text(device.name, 100));
        let message = null;
        let command = null;
        let everyone = null;
        if (kind.key === 'alarms') message = field('Alarm message', text(device.message, 1000));
        if (kind.key !== 'storageMonitors') command = field('In-game command', text(device.command, 50));
        if (kind.key === 'alarms' || (kind.key === 'storageMonitors' && device.type === 'toolCupboard')) {
            const box = el('input');
            box.type = 'checkbox';
            box.checked = device.everyone;
            const wrap = el('label', 'device-check');
            wrap.append(box, el('span', null, kind.key === 'alarms' ?
                'Mention @everyone when it triggers' : 'Mention @everyone when it starts decaying'));
            form.append(wrap);
            everyone = box;
        }

        const buttons = el('div', 'device-edit-buttons');
        const cancel = el('button', 'btn-cancel', 'Cancel');
        cancel.type = 'button';
        cancel.addEventListener('click', () => { this.editing = null; this.render(); });
        const save = el('button', 'btn-save', 'Save');
        save.type = 'submit';
        buttons.append(cancel, save);
        form.append(buttons);

        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const changes = { name: name.value };
            if (message) changes.message = message.value;
            if (command) changes.command = command.value.replace(/^!/, '');
            if (everyone) changes.everyone = everyone.checked;
            save.disabled = true;
            const ok = await this.post(`${kind.key}/${encodeURIComponent(device.entityId)}/edit`, changes);
            save.disabled = false;
            if (ok) {
                this.app.showToast(`${kind.single} saved`, 'success', 2000);
                this.editing = null;
                this.refresh();
            }
        });
        return form;
    }

    confirmRemove(kind, device) {
        const run = async () => {
            const ok = await this.post(`${kind.key}/${encodeURIComponent(device.entityId)}/delete`, {});
            if (ok) {
                this.app.showToast(`${kind.single} removed`, 'success', 2000);
                this.refresh();
            }
        };
        const message = `Remove "${device.name}" (${device.entityId})? Its Discord message and Home Assistant ` +
            'entity go too. You can add it again later by its entity id.';
        if (typeof this.app.showConfirm === 'function') this.app.showConfirm(`Remove ${kind.single}`, message, run);
        else if (confirm(message)) run();
    }

    async addDevice() {
        if (!this.guildId || !this.addKind || !this.addId) return;
        const kind = KINDS.find(k => k.key === this.addKind.value);
        const entityId = this.addId.value.trim();
        if (!/^\d+$/.test(entityId)) {
            this.showAddResult(ERROR_TEXT.invalidId, true);
            return;
        }
        this.addBtn.disabled = true;
        this.showAddResult('Asking the server about this entity…', false);
        const ok = await this.post(kind.key, { entityId }, (text) => this.showAddResult(text, true));
        this.addBtn.disabled = !(this.data && this.data.connected);
        if (ok) {
            this.showAddResult(`${kind.single} ${entityId} added. Its Discord message is on the way.`, false);
            this.addId.value = '';
            this.activeKind = kind.key;
            this.refresh();
        }
    }

    showAddResult(text, isError) {
        if (!this.addResult) return;
        this.addResult.textContent = text;
        this.addResult.classList.toggle('is-error', Boolean(isError));
    }

    /* POST to /api/devices/<guild>/<path>; errors go to onError (default: a toast). */
    async post(path, body, onError) {
        return this.postTo(`${window.RPP_BASE || ''}/api/devices/${encodeURIComponent(this.guildId)}/${path}`, body, onError);
    }

    async postTo(url, body, onError) {
        const report = onError || ((text) => this.app.showToast(text, 'error', 4000));
        try {
            const response = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
            });
            if (response.status === 401) {
                window.location.href = 'login.html';
                return false;
            }
            const result = await response.json().catch(() => ({}));
            if (!response.ok) {
                report(result.code === 'wrongType' ? result.error :
                    (ERROR_TEXT[result.code] || result.error || 'Request failed.'));
                return false;
            }
            return true;
        }
        catch (e) {
            console.error(e);
            report('Request failed.');
            return false;
        }
    }
}
