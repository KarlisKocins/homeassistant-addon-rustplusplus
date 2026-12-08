/*
    Genetics Lab: a numbered clone bank, a breeding goal, ranked breeding routes and a route
    inspector with a 3D large planter that shows where each clone goes and how its genes flow
    into the centre.

    The rules and the solver live in genetics-math.js; the 3D view is in
    genetics-planter3d.js and loads three.js only when the lab is first opened.
*/

import {
    GENE_INFO, GOAL_PRESETS, parseGenes, parseCloneList, parseTarget, solve, crossbreed,
    planterLayout, NEIGHBOUR_FILL_ORDER, LARGE_PLANTER_CENTER
} from './genetics-math.js';

const STORAGE_KEY = 'geneticsLab';
const MIN_ROWS = 10;

export const PLANTS = {
    hemp: { name: 'Hemp', icon: '🌿' },
    'blue-berry': { name: 'Blue Berry', icon: '🫐' },
    'red-berry': { name: 'Red Berry', icon: '🍒' },
    'yellow-berry': { name: 'Yellow Berry', icon: '🟡' },
    'green-berry': { name: 'Green Berry', icon: '🟢' },
    'white-berry': { name: 'White Berry', icon: '⚪' },
    corn: { name: 'Corn', icon: '🌽' },
    pumpkin: { name: 'Pumpkin', icon: '🎃' },
    potato: { name: 'Potato', icon: '🥔' },
    wheat: { name: 'Wheat', icon: '🌾' },
    sunflower: { name: 'Sunflower', icon: '🌻' },
    rose: { name: 'Rose', icon: '🌹' },
    orchid: { name: 'Orchid', icon: '🌸' }
};

/* Goal chips: 'best', a preset key from GOAL_PRESETS, or 'exact'. */
const GOALS = [
    { id: 'best', label: 'Best' },
    { id: '3G3Y', label: '3G 3Y' },
    { id: '4G2Y', label: '4G 2Y' },
    { id: '2G4Y', label: '2G 4Y' },
    { id: '5G1Y', label: '5G 1Y' },
    { id: '6G', label: '6G' },
    { id: 'exact', label: 'Exact…' }
];

const SORTS = {
    recommended: 'Recommended',
    chance: 'Highest chance',
    plants: 'Fewest plants',
    generations: 'Fewest steps'
};

const geneTiles = (genes, size = '') => `<span class="gene-seq ${size}">${[...genes].map(g =>
    `<span class="gene-tile gene-${g === '?' ? 'any' : g}" title="${GENE_INFO[g]?.name || 'Any gene'}">${g}</span>`).join('')}</span>`;

const pct = n => (n >= 0.995 ? '100%' : n < 0.01 ? '<1%' : `${Math.round(n * 100)}%`);
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/* Six-slot picture of a goal: GGGYYY for 3G 3Y, ?????? for best. */
function goalPicture(state) {
    if (state.goal === 'exact') return state.target;
    const counts = GOAL_PRESETS[state.goal];
    if (!counts) return '??????';
    return Object.entries(counts).map(([g, n]) => g.repeat(n)).join('').padEnd(6, '?');
}

export class GeneticsLab {
    constructor() {
        this.state = {
            plant: 'hemp',
            clones: { hemp: ['GGXYYY', 'XGGYYY', 'GXGYYY', 'YYYHWW'] },
            goal: '3G3Y',
            target: 'GGGYYY',
            maxNeighbours: 4,
            generations: 2,
            sort: 'recommended'
        };
        this.results = [];
        this.selected = 0;
        this.view = null;
        this.load();
    }

    load() {
        try {
            const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
            if (!saved || typeof saved !== 'object') return;
            if (Object.hasOwn(PLANTS, saved.plant)) this.state.plant = saved.plant;
            if (saved.clones && typeof saved.clones === 'object') {
                const clones = {};
                for (const [plant, list] of Object.entries(saved.clones)) {
                    if (Object.hasOwn(PLANTS, plant) && Array.isArray(list)) clones[plant] = list.map(parseGenes).filter(Boolean);
                }
                this.state.clones = clones;
            }
            if (GOALS.some(g => g.id === saved.goal)) this.state.goal = saved.goal;
            if (parseTarget(saved.target)) this.state.target = parseTarget(saved.target);
            if (Number.isInteger(saved.maxNeighbours)) this.state.maxNeighbours = Math.min(6, Math.max(2, saved.maxNeighbours));
            if ([1, 2, 3].includes(saved.generations)) this.state.generations = saved.generations;
            if (Object.hasOwn(SORTS, saved.sort)) this.state.sort = saved.sort;
        } catch { /* keep defaults */ }
    }

    save() {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state));
    }

    get clones() {
        return this.state.clones[this.state.plant] || (this.state.clones[this.state.plant] = []);
    }

    show() {
        const modal = document.getElementById('geneticsModal');
        if (!modal) return;
        modal.style.display = 'flex';
        this.container = document.getElementById('geneticsContent');
        this.render();
        this.calculate();
    }

    hide() {
        const modal = document.getElementById('geneticsModal');
        if (modal) modal.style.display = 'none';
        this.view?.dispose();
        this.view = null;
    }

    /* ---------- layout ---------- */

    render() {
        const s = this.state;
        const plantOptions = Object.entries(PLANTS).map(([key, p]) => {
            const n = (s.clones[key] || []).length;
            return `<option value="${key}" ${key === s.plant ? 'selected' : ''}>${p.icon} ${p.name}${n ? ` (${n})` : ''}</option>`;
        }).join('');
        this.container.innerHTML = `
            <div class="gl-shell">
                <aside class="gl-col gl-inputs">
                    <div class="gl-col-head">
                        <h3>Gene inputs</h3>
                        <span id="geneticsCount" class="gl-pill"></span>
                    </div>
                    <select id="geneticsPlant" class="gl-select gl-plant" aria-label="Plant">${plantOptions}</select>
                    <ol id="geneticsRows" class="gl-rows"></ol>
                    <div class="gl-inputs-actions">
                        <button id="geneticsPasteBtn" class="gl-link">Paste a list</button>
                        <button id="geneticsClearBtn" class="gl-link danger">Clear</button>
                    </div>
                    <div id="geneticsPasteBox" class="gl-paste" hidden>
                        <textarea id="geneticsPasteText" rows="5" spellcheck="false"
                            placeholder="One clone per line, e.g.&#10;GGYYYH&#10;XGGYYY"></textarea>
                        <button id="geneticsPasteAdd" class="gl-btn">Add clones</button>
                    </div>
                    <div id="geneticsInputError" class="gl-error" role="alert"></div>
                    <p class="gl-foot">Six genes per row: G, Y, H, W or X. Saved in this browser.</p>
                </aside>

                <section class="gl-col gl-center">
                    <div class="gl-goalbar">
                        <span class="gl-label">Breeding goal</span>
                        <span id="geneticsGoalPic"></span>
                        <div class="gl-chips" role="radiogroup" aria-label="Goal">
                            ${GOALS.map(g => `<button class="gl-chip" data-goal="${g.id}" role="radio">${g.label}</button>`).join('')}
                        </div>
                        <input id="geneticsTarget" class="gl-target" maxlength="12" value="${s.target}" spellcheck="false"
                            aria-label="Exact target genes" title="Six genes, ? for any">
                    </div>
                    <div class="gl-toolbar">
                        <label class="gl-field">Steps
                            <select id="geneticsGenerations" class="gl-select">
                                ${[1, 2, 3].map(n => `<option value="${n}" ${s.generations === n ? 'selected' : ''}>${n === 1 ? '1 generation' : `Up to ${n} generations`}</option>`).join('')}
                            </select>
                        </label>
                        <label class="gl-field">Planter
                            <select id="geneticsMax" class="gl-select">
                                ${[2, 3, 4, 5, 6].map(n => `<option value="${n}" ${s.maxNeighbours === n ? 'selected' : ''}>Up to ${n} around the centre</option>`).join('')}
                            </select>
                        </label>
                        <label class="gl-field">Sort
                            <select id="geneticsSort" class="gl-select">
                                ${Object.entries(SORTS).map(([k, v]) => `<option value="${k}" ${s.sort === k ? 'selected' : ''}>${v}</option>`).join('')}
                            </select>
                        </label>
                        <span id="geneticsStatus" class="gl-status"></span>
                    </div>
                    <ol id="geneticsResults" class="gl-routes"></ol>
                </section>

                <aside class="gl-col gl-inspector">
                    <div class="gl-col-head"><h3>Route inspector</h3><span id="geneticsStageTitle" class="gl-pill"></span></div>
                    <div class="gl-stage">
                        <div id="geneticsCanvas" class="gl-canvas" aria-label="3D large planter"></div>
                        <div id="geneticsStageInfo" class="gl-stage-info"></div>
                        <div class="gl-stage-hint">Drag to turn · scroll to zoom · click a plant</div>
                    </div>
                    <div id="geneticsInspector" class="gl-inspect"></div>
                </aside>
            </div>`;
        this.renderGoal();
        this.renderRows();
        this.bind();
        this.mountView();
    }

    renderGoal() {
        this.container.querySelector('#geneticsGoalPic').innerHTML = geneTiles(goalPicture(this.state));
        this.container.querySelectorAll('[data-goal]').forEach(b => {
            const on = b.dataset.goal === this.state.goal;
            b.classList.toggle('on', on);
            b.setAttribute('aria-checked', String(on));
        });
        this.container.querySelector('#geneticsTarget').hidden = this.state.goal !== 'exact';
    }

    renderRows() {
        const list = this.container.querySelector('#geneticsRows');
        const used = new Set();
        const r = this.results[this.selected];
        if (r) for (const layout of [r, ...r.steps]) for (const g of [...layout.neighbours, layout.center].filter(Boolean)) used.add(g);
        const rows = Math.max(MIN_ROWS, this.clones.length + 1);
        let html = '';
        for (let i = 0; i < rows; i++) {
            const g = this.clones[i] || '';
            const isUsed = g && used.has(g);
            html += `<li class="gl-row ${isUsed ? 'used' : ''}">
                <span class="gl-row-no">#${i + 1}${isUsed ? '<span class="gl-check" title="Used in this route">✓</span>' : ''}</span>
                <input class="gl-row-input" data-row="${i}" value="${g}" maxlength="8" spellcheck="false" autocomplete="off" aria-label="Clone ${i + 1}">
                <span class="gl-row-tiles">${g ? geneTiles(g, 'xs') : '<span class="gl-row-empty"></span>'}</span>
            </li>`;
        }
        list.innerHTML = html;
        this.container.querySelector('#geneticsCount').textContent = count(this.clones.length, 'plant');
        list.querySelectorAll('.gl-row-input').forEach(input => {
            input.addEventListener('keydown', e => {
                if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
            });
            input.addEventListener('change', () => this.editRow(Number(input.dataset.row), input.value));
        });
    }

    editRow(index, value) {
        const err = this.container.querySelector('#geneticsInputError');
        err.textContent = '';
        const text = value.trim();
        const clones = this.clones;
        if (!text) {
            if (index < clones.length) clones.splice(index, 1);
        } else {
            const genes = parseGenes(text);
            if (!genes) {
                err.textContent = `Row ${index + 1}: use six genes from G, Y, H, W and X.`;
                return;
            }
            const dup = clones.indexOf(genes);
            if (dup !== -1 && dup !== index) {
                err.textContent = `${genes} is already row ${dup + 1}.`;
                this.renderRows();
                return;
            }
            if (index < clones.length) clones[index] = genes;
            else clones.push(genes);
        }
        this.save();
        this.renderRows();
        this.refreshPlantOption();
        this.calculateSoon();
        /* Keep typing flowing down the list. */
        this.container.querySelector(`.gl-row-input[data-row="${Math.min(index + 1, clones.length)}"]`)?.focus();
    }

    refreshPlantOption() {
        const opt = this.container.querySelector(`#geneticsPlant option[value="${this.state.plant}"]`);
        const p = PLANTS[this.state.plant];
        if (opt) opt.textContent = `${p.icon} ${p.name}${this.clones.length ? ` (${this.clones.length})` : ''}`;
    }

    bind() {
        const $ = id => this.container.querySelector(`#${id}`);
        $('geneticsPlant').addEventListener('change', e => {
            this.state.plant = e.target.value;
            this.save();
            this.render();
            this.calculate();
        });
        $('geneticsPasteBtn').addEventListener('click', () => {
            const box = $('geneticsPasteBox');
            box.hidden = !box.hidden;
            if (!box.hidden) $('geneticsPasteText').focus();
        });
        $('geneticsPasteAdd').addEventListener('click', () => {
            const { clones, invalid } = parseCloneList($('geneticsPasteText').value);
            for (const g of clones) if (!this.clones.includes(g)) this.clones.push(g);
            this.save();
            $('geneticsPasteText').value = '';
            $('geneticsPasteBox').hidden = true;
            $('geneticsInputError').textContent = invalid.length
                ? `Skipped ${count(invalid.length, 'entry', 'entries')} that ${invalid.length === 1 ? 'is' : 'are'} not six genes.` : '';
            this.renderRows();
            this.refreshPlantOption();
            this.calculate();
        });
        $('geneticsClearBtn').addEventListener('click', () => {
            this.state.clones[this.state.plant] = [];
            this.save();
            this.renderRows();
            this.refreshPlantOption();
            this.calculate();
        });
        this.container.querySelectorAll('[data-goal]').forEach(b => b.addEventListener('click', () => {
            this.state.goal = b.dataset.goal;
            this.save();
            this.renderGoal();
            if (this.state.goal === 'exact') $('geneticsTarget').focus();
            this.calculate();
        }));
        $('geneticsTarget').addEventListener('input', e => {
            const t = parseTarget(e.target.value);
            e.target.classList.toggle('invalid', !t);
            if (t) {
                this.state.target = t;
                this.save();
                this.renderGoal();
                this.calculateSoon();
            }
        });
        $('geneticsGenerations').addEventListener('change', e => {
            this.state.generations = Number(e.target.value);
            this.save();
            this.calculate();
        });
        $('geneticsMax').addEventListener('change', e => {
            this.state.maxNeighbours = Number(e.target.value);
            this.save();
            this.calculate();
        });
        $('geneticsSort').addEventListener('change', e => {
            this.state.sort = e.target.value;
            this.save();
            this.sortResults();
            this.renderResults();
            this.select(0);
        });
    }

    /* ---------- routes ---------- */

    calculateSoon() {
        clearTimeout(this.calcTimer);
        this.calcTimer = setTimeout(() => this.calculate(), 250);
    }

    calculate() {
        const status = this.container?.querySelector('#geneticsStatus');
        if (!status) return;
        status.textContent = 'Calculating…';
        /* Let the status paint before the (synchronous) search runs. */
        setTimeout(() => {
            const s = this.state;
            const started = performance.now();
            const out = solve(this.clones, {
                target: s.goal === 'exact' ? s.target : '',
                counts: GOAL_PRESETS[s.goal] || null,
                maxNeighbours: s.maxNeighbours,
                generations: s.generations,
                limit: 20
            });
            this.results = out.results;
            this.sortResults();
            const ms = Math.round(performance.now() - started);
            status.textContent = this.clones.length
                ? `${count(this.results.length, 'route')} · ${out.evaluated.toLocaleString()} layouts in ${ms} ms${out.truncated ? ' · stopped early' : ''}`
                : '';
            this.renderResults();
            this.select(0);
        }, 20);
    }

    goalChance(r) {
        return this.state.goal === 'best' ? r.outcomes[0].chance : r.hit;
    }

    sortResults() {
        const by = {
            chance: (a, b) => this.goalChance(b) - this.goalChance(a) || b.expected - a.expected,
            plants: (a, b) => a.plants - b.plants || this.goalChance(b) - this.goalChance(a),
            generations: (a, b) => a.generation - b.generation || this.goalChance(b) - this.goalChance(a)
        }[this.state.sort];
        /* 'recommended' keeps the solver's order: goal chance, then score, then fewest plants. */
        if (by) this.results.sort(by);
    }

    renderResults() {
        const list = this.container.querySelector('#geneticsResults');
        if (!this.clones.length) {
            list.innerHTML = '<li class="gl-empty">Add the clones you own on the left to see breeding routes.</li>';
            return;
        }
        if (!this.results.length) {
            list.innerHTML = `<li class="gl-empty">${this.state.goal === 'best'
                ? 'These clones cannot breed anything better than you already have. Add more clones or allow more generations.'
                : 'No route reaches this goal with these clones. Try more generations, more plants around the centre or another goal.'}</li>`;
            return;
        }
        const recommended = this.state.sort === 'recommended';
        list.innerHTML = this.results.map((r, i) => {
            const chance = this.goalChance(r);
            const helpers = r.steps.length;
            const title = i === 0 && recommended ? 'Recommended route' : `Alternative route ${i + 1}`;
            const detail = helpers
                ? `Uses ${count(r.ownedUsed, 'of your clones', 'of your clones')}; breed ${count(helpers, 'helper clone')} first`
                : `Ready now with your clone bank, ${count(r.neighbours.length + 1, 'plant')} in one planter`;
            return `<li class="gl-route gen-${r.generation} ${i === this.selected ? 'selected' : ''}" data-index="${i}" tabindex="0">
                <span class="gl-rank">${i === 0 && recommended ? '★ Best' : `#${i + 1}`}</span>
                <span class="gl-route-genes">${geneTiles(r.outcomes[0].genes)}${r.outcomes.length > 1 ? `<span class="gl-more">or ${count(r.outcomes.length - 1, 'other')}</span>` : ''}</span>
                <span class="gl-route-body">
                    <b>${title}</b>
                    <span class="gl-route-detail">${detail}</span>
                    <span class="gl-tags">
                        <span class="gl-tag ${helpers ? 'warn' : 'ok'}">${helpers ? `Breed ${helpers} first` : 'Ready now'}</span>
                        <span class="gl-tag ${chance >= 0.995 ? 'ok' : 'warn'}">${pct(chance)}</span>
                        <span class="gl-tag gen-tag">${r.generation} gen</span>
                        <span class="gl-tag plain">${count(r.ownedUsed, 'clone')} · ${count(r.plants, 'plant')}</span>
                    </span>
                </span>
            </li>`;
        }).join('');
        list.querySelectorAll('.gl-route').forEach(li => {
            const pick = () => this.select(Number(li.dataset.index));
            li.addEventListener('click', pick);
            li.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
        });
    }

    select(index) {
        this.selected = index;
        this.container.querySelectorAll('.gl-route').forEach(li =>
            li.classList.toggle('selected', Number(li.dataset.index) === index));
        const r = this.results[index];
        this.renderRows();
        this.renderInspector(r);
        this.showLayout(r, r ? r.steps.length : 0);
    }

    /* ---------- inspector ---------- */

    /* Run `run` of a route: 0..steps-1 are helper planters, steps.length is the final one. */
    showLayout(r, run) {
        this.run = run;
        const title = this.container.querySelector('#geneticsStageTitle');
        if (!r) {
            title.textContent = '';
            this.view?.show(null);
            return;
        }
        const layout = run < r.steps.length ? r.steps[run] : r;
        const total = r.steps.length + 1;
        title.textContent = total > 1 ? `Run ${run + 1} of ${total}` : '1 planter';
        this.view?.show(this.sceneFor(layout));
        this.container.querySelectorAll('.gl-run').forEach(el => el.classList.toggle('on', Number(el.dataset.run) === run));
    }

    sceneFor(layout) {
        const cells = planterLayout(layout.neighbours, layout.center);
        const { slots, outcomes } = crossbreed(layout.neighbours, layout.center);
        return { cells, slots, result: outcomes[0].genes, outcomes, plant: this.state.plant };
    }

    renderInspector(r) {
        const el = this.container.querySelector('#geneticsInspector');
        if (!r) { el.innerHTML = '<p class="gl-empty">Pick a route to see how to plant it.</p>'; return; }
        const top = r.outcomes[0].genes;
        const chance = this.goalChance(r);
        const runs = [...r.steps, r];
        const runHtml = runs.map((layout, i) => {
            const { outcomes } = crossbreed(layout.neighbours, layout.center);
            const final = i === runs.length - 1;
            const parents = layout.neighbours.map((g, k) => `
                <div class="gl-slot"><span>Slot ${NEIGHBOUR_FILL_ORDER[k] + 1}</span>${geneTiles(g, 'xs')}</div>`).join('');
            return `<li class="gl-run" data-run="${i}" tabindex="0">
                <div class="gl-run-head">
                    <b>Run ${i + 1} of ${runs.length}</b>
                    <span class="gl-run-what">${final ? 'Result' : 'Helper'} ${geneTiles(final ? top : layout.genes, 'xs')}</span>
                    <span class="gl-run-chance">${pct(final ? chance : outcomes[0].chance)}</span>
                </div>
                <div class="gl-run-grid">
                    ${parents}
                    <div class="gl-slot centre"><span>Centre · slot ${LARGE_PLANTER_CENTER + 1}</span>${layout.center ? geneTiles(layout.center, 'xs') : '<em>any clone or seed</em>'}</div>
                </div>
            </li>`;
        }).join('');
        const first = runs[0];
        el.innerHTML = `
            <div class="gl-result">
                ${geneTiles(top)}
                <div class="gl-result-meta">Gen ${r.generation} · score ${r.expected} · chance ${pct(chance)}</div>
                ${r.outcomes.length > 1 ? `<div class="gl-outcomes">${r.outcomes.slice(0, 6).map(o => `<span>${geneTiles(o.genes, 'xs')} ${pct(o.chance)}</span>`).join('')}</div>` : ''}
            </div>
            <div class="gl-next">
                <b>Next</b>
                Plant the ${count(first.neighbours.length, 'clone')} of run 1 in a large planter and let them grow past the sapling stage.
                Then plant ${first.center ? `<span class="gl-nowrap">${geneTiles(first.center, 'xs')}</span>` : 'any clone or seed'} in the centre, and take a cutting from it once it is grown.
            </div>
            <ol class="gl-runs">${runHtml}</ol>`;
        el.querySelectorAll('.gl-run').forEach(li => {
            const pick = () => this.showLayout(r, Number(li.dataset.run));
            li.addEventListener('click', pick);
            li.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
        });
    }

    async mountView() {
        const host = this.container.querySelector('#geneticsCanvas');
        /* Re-rendering the panel keeps the same WebGL view: move its canvas into the new host. */
        if (this.view) { this.view.attach(host); return; }
        try {
            const { PlanterView } = await import('./genetics-planter3d.js');
            if (!host.isConnected) return;
            this.view = await PlanterView.create(host, { onPick: info => this.showPick(info) });
            const r = this.results[this.selected];
            if (r) this.showLayout(r, this.run ?? r.steps.length);
        } catch (err) {
            console.warn('[Genetics Lab] 3D view unavailable:', err);
            host.classList.add('gl-canvas-fallback');
            host.textContent = '3D view is not available in this browser. The steps below still work.';
        }
    }

    showPick(info) {
        const el = this.container?.querySelector('#geneticsStageInfo');
        if (!el) return;
        if (!info) { el.innerHTML = ''; return; }
        const label = info.role === 'center' ? 'Centre (result)' : `Slot ${info.index + 1}`;
        el.innerHTML = `<div class="gl-pick"><span>${label}</span>${info.genes ? geneTiles(info.genes, 'xs') : '<em>any clone</em>'}</div>`;
    }
}

window.geneticsLab = new GeneticsLab();
