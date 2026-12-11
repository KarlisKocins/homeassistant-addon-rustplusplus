/*
    Home Assistant: shows whether MQTT and the Home Assistant API are reachable, and creates or
    updates the "Rust++" sidebar dashboard (src/util/haDashboard.js), or shows its YAML.
*/

const ERRORS = {
    noApi: 'The Home Assistant API is not reachable. This works only when the add-on runs inside Home Assistant.'
};

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function base() {
    return window.RPP_BASE || '';
}

export class HaModalManager {
    constructor() {
        this.modal = document.getElementById('haModal');
        this.button = document.getElementById('haNavBtn');
        if (!this.modal) return;
        this.status = document.getElementById('ha-status');
        this.result = document.getElementById('ha-result');
        this.installBtn = document.getElementById('ha-install-btn');
        this.yamlBtn = document.getElementById('ha-yaml-btn');
        this.yaml = document.getElementById('ha-yaml');
        this.openLink = document.getElementById('ha-open-link');

        if (this.button) {
            this.button.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                this.open();
            });
        }
        this.modal.querySelector('.close-modal')?.addEventListener('click', () => this.close());
        this.modal.addEventListener('click', (e) => {
            if (e.target === this.modal) this.close();
        });
        this.installBtn?.addEventListener('click', () => this.install());
        this.yamlBtn?.addEventListener('click', () => this.showYaml());
    }

    /* Inside Home Assistant (ingress) the dashboard is one level up, at /rust-plus. */
    get inIngress() {
        return base().includes('/api/hassio_ingress/');
    }

    open() {
        this.modal.classList.add('open');
        this.setResult('');
        this.loadStatus();
    }

    close() {
        this.modal.classList.remove('open');
    }

    setResult(text, kind = '') {
        this.result.textContent = text;
        this.result.className = `ha-result${kind ? ` is-${kind}` : ''}`;
    }

    pill(label, on) {
        const pill = el('span', `ha-pill ${on ? 'is-on' : 'is-off'}`, `${on ? '●' : '○'} ${label}`);
        this.status.appendChild(pill);
    }

    async loadStatus() {
        this.status.replaceChildren();
        try {
            const response = await fetch(`${base()}/api/ha/status`);
            const data = await response.json();
            this.urlPath = data.urlPath || 'rust-plus';
            this.pill(data.mqtt ? 'MQTT connected' : (data.discovery ? 'MQTT not connected' : 'MQTT discovery off'), data.mqtt);
            this.pill(data.api ? 'Home Assistant API' : 'No Home Assistant API', data.api);
            this.installBtn.disabled = !data.api;
            this.yamlBtn.disabled = !data.api;
            this.openLink.href = `/${this.urlPath}`;
        } catch (e) {
            this.pill('Status unavailable', false);
        }
    }

    async request(method) {
        const response = await fetch(`${base()}/api/ha/dashboard`, { method: method });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(ERRORS[data.code] || data.error || response.statusText);
        return data;
    }

    async install() {
        if (!window.confirm('Create or replace the Rust++ dashboard in Home Assistant? Changes you made to that dashboard are replaced.')) return;
        this.installBtn.disabled = true;
        this.setResult('Building the dashboard…');
        try {
            const data = await this.request('POST');
            const servers = data.servers === 1 ? '1 server' : `${data.servers} servers`;
            this.setResult(`${data.created ? 'Created' : 'Updated'} the Rust++ dashboard (${servers}). It is in the Home Assistant sidebar.`, 'ok');
            this.openLink.hidden = !this.inIngress;
        } catch (e) {
            this.setResult(e.message, 'error');
        } finally {
            this.installBtn.disabled = false;
        }
    }

    async showYaml() {
        this.setResult('Building the YAML…');
        try {
            const data = await this.request('GET');
            this.yaml.value = data.yaml;
            this.yaml.hidden = false;
            this.yaml.select();
            this.setResult('Copy this into a dashboard\'s Raw configuration editor.', 'ok');
        } catch (e) {
            this.setResult(e.message, 'error');
        }
    }
}
