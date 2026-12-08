/*
    Genetics Lab: a clone bank, a breeding-route search and a 3D large planter
    that shows where each clone goes and how its genes flow into the centre.

    The rules and the solver live in genetics-math.js; the 3D view is in
    genetics-planter3d.js and loads three.js only when the lab is first opened.
*/

import {
    GENE_INFO, parseGenes, parseCloneList, parseTarget, solve, crossbreed,
    planterLayout, summarizeGenes, scoreGenes, NEIGHBOUR_FILL_ORDER, LARGE_PLANTER_CENTER
} from './genetics-math.js';

const STORAGE_KEY = 'geneticsLab';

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

const geneTiles = (genes, size = '') => `<span class="gene-seq ${size}">${[...genes].map(g =>
    `<span class="gene-tile gene-${g === '?' ? 'any' : g}" title="${GENE_INFO[g]?.name || 'Any'}">${g}</span>`).join('')}</span>`;

const pct = n => (n >= 0.995 ? '100%' : n < 0.01 ? '<1%' : `${Math.round(n * 100)}%`);

export class GeneticsLab {
    constructor() {
        this.state = {
            plant: 'hemp',
            clones: { hemp: ['GGXYYY', 'XGGYYY', 'GXGYYY', 'YYYHWW'] },
            mode: 'best',
            target: 'GGGYYY',
            maxNeighbours: 4,
            generations: 1
        };
        this.results = [];
        this.selected = 0;
        this.view = null;
        this.load();
    }

    load() {
        try {
            const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
            if (saved && typeof saved === 'object') {
                if (PLANTS[saved.plant]) this.state.plant = saved.plant;
                if (saved.clones && typeof saved.clones === 'object') {
                    const clones = {};
                    for (const [plant, list] of Object.entries(saved.clones)) {
                        if (PLANTS[plant] && Array.isArray(list)) clones[plant] = list.map(parseGenes).filter(Boolean);
                    }
                    this.state.clones = clones;
                }
                if (['best', 'target'].includes(saved.mode)) this.state.mode = saved.mode;
                if (parseTarget(saved.target)) this.state.target = parseTarget(saved.target);
                if (Number.isInteger(saved.maxNeighbours)) this.state.maxNeighbours = Math.min(8, Math.max(2, saved.maxNeighbours));
                if ([1, 2].includes(saved.generations)) this.state.generations = saved.generations;
            }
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

    render() {
        const s = this.state;
        const plantOptions = Object.entries(PLANTS).map(([key, p]) => {
            const n = (s.clones[key] || []).length;
            return `<option value="${key}" ${key === s.plant ? 'selected' : ''}>${p.icon} ${p.name}${n ? ` (${n})` : ''}</option>`;
        }).join('');
        const sortedClones = [...this.clones].sort((a, b) => scoreGenes(b) - scoreGenes(a));
        this.container.innerHTML = `
            <div class="genetics-layout">
                <section class="genetics-side">
                    <div class="genetics-card">
                        <div class="genetics-card-head">
                            <h3>Clone bank</h3>
                            <select id="geneticsPlant" class="genetics-select" aria-label="Plant">${plantOptions}</select>
                        </div>
                        <div class="genetics-add">
                            <input id="geneticsCloneInput" class="genetics-input" maxlength="400"
                                placeholder="GGYYYH, or paste a list" autocomplete="off" spellcheck="false">
                            <button id="geneticsAddBtn" class="genetics-btn">Add</button>
                        </div>
                        <div id="geneticsAddError" class="genetics-error" role="alert"></div>
                        <ul class="genetics-clones">
                            ${sortedClones.length ? sortedClones.map(g => `
                                <li class="genetics-clone">
                                    ${geneTiles(g)}
                                    <span class="genetics-clone-sum">${summarizeGenes(g)}</span>
                                    <button class="genetics-icon-btn" data-remove="${g}" title="Remove ${g}">&times;</button>
                                </li>`).join('') : '<li class="genetics-empty">Add the clones you have for this plant.</li>'}
                        </ul>
                        ${sortedClones.length ? '<button id="geneticsClearBtn" class="genetics-link-btn">Clear all</button>' : ''}
                    </div>
                    <div class="genetics-card">
                        <h3>Goal</h3>
                        <div class="genetics-seg" role="radiogroup">
                            <label><input type="radio" name="geneticsMode" value="best" ${s.mode === 'best' ? 'checked' : ''}> Best clone</label>
                            <label><input type="radio" name="geneticsMode" value="target" ${s.mode === 'target' ? 'checked' : ''}> Exact genes</label>
                        </div>
                        <div class="genetics-target" ${s.mode === 'target' ? '' : 'hidden'}>
                            <input id="geneticsTarget" class="genetics-input mono" maxlength="12" value="${s.target}"
                                placeholder="GGGYYY" spellcheck="false" aria-label="Target genes">
                            <div class="genetics-hint">Use ? for any gene, e.g. GGGYY?</div>
                            <div id="geneticsTargetError" class="genetics-error" role="alert"></div>
                        </div>
                        <label class="genetics-range">
                            <span>Plants around the centre: <b id="geneticsMaxLabel">up to ${s.maxNeighbours}</b></span>
                            <input id="geneticsMax" type="range" min="2" max="8" value="${s.maxNeighbours}">
                        </label>
                        <label class="genetics-check">
                            <input id="geneticsGen2" type="checkbox" ${s.generations === 2 ? 'checked' : ''}>
                            Allow a two-step route (breed a helper clone first)
                        </label>
                    </div>
                </section>
                <section class="genetics-main">
                    <div class="genetics-stage">
                        <div id="geneticsCanvas" class="genetics-canvas" aria-label="3D large planter"></div>
                        <div id="geneticsStageInfo" class="genetics-stage-info"></div>
                        <div class="genetics-stage-hint">Drag to turn · scroll to zoom · click a plant</div>
                    </div>
                    <div id="geneticsRoute" class="genetics-route"></div>
                    <div class="genetics-card">
                        <div class="genetics-card-head">
                            <h3>Routes</h3>
                            <span id="geneticsStatus" class="genetics-status"></span>
                        </div>
                        <ol id="geneticsResults" class="genetics-results"></ol>
                    </div>
                </section>
            </div>`;
        this.bind();
        this.mountView();
    }

    bind() {
        const $ = id => this.container.querySelector(`#${id}`);
        $('geneticsPlant').addEventListener('change', e => {
            this.state.plant = e.target.value;
            this.save();
            this.render();
            this.calculate();
        });
        const add = () => {
            const input = $('geneticsCloneInput');
            const { clones, invalid } = parseCloneList(input.value);
            const owned = new Set(this.clones);
            for (const g of clones) if (!owned.has(g)) this.clones.push(g);
            this.save();
            this.render();
            this.calculate();
            const err = this.container.querySelector('#geneticsAddError');
            if (invalid.length) {
                err.textContent = `Skipped ${invalid.length === 1 ? 'one entry' : `${invalid.length} entries`} that ${invalid.length === 1 ? 'is' : 'are'} not six genes (G, Y, H, W, X).`;
            }
            this.container.querySelector('#geneticsCloneInput').focus();
        };
        $('geneticsAddBtn').addEventListener('click', add);
        $('geneticsCloneInput').addEventListener('keydown', e => { if (e.key === 'Enter') add(); });
        this.container.querySelectorAll('[data-remove]').forEach(btn => btn.addEventListener('click', () => {
            const i = this.clones.indexOf(btn.dataset.remove);
            if (i >= 0) this.clones.splice(i, 1);
            this.save();
            this.render();
            this.calculate();
        }));
        $('geneticsClearBtn')?.addEventListener('click', () => {
            this.state.clones[this.state.plant] = [];
            this.save();
            this.render();
            this.calculate();
        });
        this.container.querySelectorAll('input[name="geneticsMode"]').forEach(r => r.addEventListener('change', () => {
            this.state.mode = r.value;
            this.container.querySelector('.genetics-target').hidden = r.value !== 'target';
            this.save();
            this.calculate();
        }));
        $('geneticsTarget').addEventListener('input', e => {
            const t = parseTarget(e.target.value);
            const err = this.container.querySelector('#geneticsTargetError');
            err.textContent = t === null ? 'Six genes from G, Y, H, W, X or ?' : '';
            if (t) { this.state.target = t; this.save(); this.calculateSoon(); }
        });
        $('geneticsMax').addEventListener('input', e => {
            this.state.maxNeighbours = Number(e.target.value);
            this.container.querySelector('#geneticsMaxLabel').textContent = `up to ${this.state.maxNeighbours}`;
            this.save();
            this.calculateSoon();
        });
        $('geneticsGen2').addEventListener('change', e => {
            this.state.generations = e.target.checked ? 2 : 1;
            this.save();
            this.calculate();
        });
    }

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
                target: s.mode === 'target' ? s.target : '',
                maxNeighbours: s.maxNeighbours,
                generations: s.generations,
                limit: 10
            });
            this.results = out.results;
            this.selected = 0;
            const ms = Math.round(performance.now() - started);
            status.textContent = this.clones.length
                ? `${out.evaluated.toLocaleString()} layouts in ${ms} ms${out.truncated ? ' (stopped early: try fewer plants)' : ''}`
                : '';
            this.renderResults();
            this.select(0);
        }, 20);
    }

    renderResults() {
        const list = this.container.querySelector('#geneticsResults');
        if (!this.clones.length) {
            list.innerHTML = '<li class="genetics-empty">Add a few clones to see breeding routes.</li>';
            return;
        }
        if (!this.results.length) {
            list.innerHTML = `<li class="genetics-empty">${this.state.mode === 'target'
                ? 'No route reaches that target with these clones. Try more plants, a two-step route or a ? in the target.'
                : 'These clones cannot breed anything new. Add more clones.'}</li>`;
            return;
        }
        const targeted = this.state.mode === 'target';
        list.innerHTML = this.results.map((r, i) => {
            const top = r.outcomes[0];
            const chance = targeted ? r.hit : top.chance;
            const plants = r.neighbours.length + (r.center ? 1 : 0);
            return `<li class="genetics-result ${i === this.selected ? 'selected' : ''}" data-index="${i}" tabindex="0">
                <div class="genetics-result-main">
                    ${geneTiles(top.genes)}
                    ${r.outcomes.length > 1 ? `<span class="genetics-more">+${r.outcomes.length - 1} possible</span>` : ''}
                </div>
                <div class="genetics-result-meta">
                    <span class="genetics-chance ${chance >= 0.995 ? 'sure' : ''}">${pct(chance)}</span>
                    <span>${plants} plant${plants === 1 ? '' : 's'}</span>
                    ${r.generation === 2 ? '<span class="genetics-badge">2 steps</span>' : ''}
                </div>
            </li>`;
        }).join('');
        list.querySelectorAll('.genetics-result').forEach(li => {
            const pick = () => this.select(Number(li.dataset.index));
            li.addEventListener('click', pick);
            li.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
        });
    }

    select(index) {
        this.selected = index;
        this.container.querySelectorAll('.genetics-result').forEach(li =>
            li.classList.toggle('selected', Number(li.dataset.index) === index));
        const r = this.results[index];
        this.renderRoute(r);
        this.view?.show(r ? this.sceneFor(r) : null);
    }

    sceneFor(r) {
        const cells = planterLayout(r.neighbours, r.center);
        const { slots } = crossbreed(r.neighbours, r.center);
        return { cells, slots, result: r.outcomes[0].genes, outcomes: r.outcomes, plant: this.state.plant };
    }

    renderRoute(r) {
        const el = this.container.querySelector('#geneticsRoute');
        if (!r) { el.innerHTML = ''; return; }
        const slotNo = i => i + 1;
        const parentSlots = r.neighbours.map((g, i) => ({ g, slot: NEIGHBOUR_FILL_ORDER[i] }));
        const stepHtml = (step, title) => `
            <li><b>${title}</b> In another large planter, plant ${step.neighbours.map(g => geneTiles(g, 'sm')).join(', ')}
            around the centre${step.center ? `, then ${geneTiles(step.center, 'sm')} in the centre` : ', then any clone in the centre'}.
            When it is grown, clone it: you get ${geneTiles(step.genes, 'sm')}.</li>`;
        const steps = (r.steps || []).map((s, i) => stepHtml(s, `Step ${i + 1}.`)).join('');
        const final = r.steps?.length ? `Step ${r.steps.length + 1}.` : '';
        const centre = r.center
            ? `${geneTiles(r.center, 'sm')} in slot ${slotNo(LARGE_PLANTER_CENTER)} (centre). Its own genes matter here, so use this one.`
            : `any clone or seed in slot ${slotNo(LARGE_PLANTER_CENTER)} (centre). Its own genes are all replaced.`;
        const outcomes = r.outcomes.slice(0, 6).map(o => `<span class="genetics-outcome">${geneTiles(o.genes, 'sm')} ${pct(o.chance)}</span>`).join('');
        el.innerHTML = `
            <h3>How to plant it</h3>
            <ol class="genetics-steps">
                ${steps}
                <li>${final ? `<b>${final}</b> ` : ''}In a large planter, plant
                    ${parentSlots.map(p => `${geneTiles(p.g, 'sm')} in slot ${slotNo(p.slot)}`).join(', ')}.
                    Let them grow past the sapling stage.</li>
                <li>Then plant ${centre}</li>
                <li>While the centre plant grows it takes on the winning genes. Clone it once it is mature.</li>
            </ol>
            <div class="genetics-outcomes"><span>Result:</span> ${outcomes}${r.outcomes.length > 6 ? ` <span class="genetics-more">+${r.outcomes.length - 6} more</span>` : ''}</div>`;
    }

    async mountView() {
        const host = this.container.querySelector('#geneticsCanvas');
        /* Re-rendering the panel keeps the same WebGL view: move its canvas into the new host. */
        if (this.view) { this.view.attach(host); return; }
        try {
            const { PlanterView } = await import('./genetics-planter3d.js');
            if (!host.isConnected) return;
            this.view = await PlanterView.create(host, {
                onPick: info => this.showPick(info)
            });
            const r = this.results[this.selected];
            this.view.show(r ? this.sceneFor(r) : null);
        } catch (err) {
            console.warn('[Genetics Lab] 3D view unavailable:', err);
            host.classList.add('genetics-canvas-fallback');
            host.textContent = '3D view is not available in this browser. The routes below still work.';
        }
    }

    showPick(info) {
        const el = this.container?.querySelector('#geneticsStageInfo');
        if (!el) return;
        if (!info) { el.innerHTML = ''; return; }
        const label = info.role === 'center' ? 'Centre (result)' : `Slot ${info.index + 1}`;
        el.innerHTML = `<div class="genetics-pick"><span>${label}</span>${info.genes ? geneTiles(info.genes, 'sm') : '<em>any clone</em>'}</div>`;
    }
}

window.geneticsLab = new GeneticsLab();
