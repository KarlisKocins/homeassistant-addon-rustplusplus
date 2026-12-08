/*
    Rust plant genetics: crossbreeding rules and a small breeding-route solver.

    Pure ES module (no DOM) so node --test can load it. Written for this add-on
    from the in-game rules as the community documents them:

    - Each clone has six genes. G (growth), Y (yield) and H (hardiness) are
      green genes with weight 0.6. W (water) and X (empty) are red genes with
      weight 1.0.
    - When a plant grows, every gene slot looks at the same slot of the plants
      around it (in a large planter the centre has eight neighbours). The gene
      type with the highest summed weight wins that slot.
    - The plant's own gene stays if its weight is at least the winning total.
    - A tie between two or more types is settled at random, so the result can
      be one of several genotypes, each with an equal share of the chance.
*/

export const GENES = ['G', 'Y', 'H', 'W', 'X'];
export const GENE_WEIGHT = { G: 0.6, Y: 0.6, H: 0.6, W: 1, X: 1 };
/* Colours match the game: green genes on green circles, red genes on red ones. */
export const GENE_INFO = {
    G: { name: 'Growth', color: '#5f9e2f', good: true },
    Y: { name: 'Yield', color: '#5f9e2f', good: true },
    H: { name: 'Hardiness', color: '#5f9e2f', good: true },
    W: { name: 'Water', color: '#c0392b', good: false },
    X: { name: 'Empty', color: '#c0392b', good: false }
};

/* How much each gene is worth in a finished clone. Users can change this. */
export const DEFAULT_SCORES = { G: 1, Y: 1, H: 0.5, W: -1, X: -1 };

/* Large planter cells, row by row. Index 4 is the centre; the other eight all touch it. */
export const LARGE_PLANTER_CENTER = 4;
/* Order to fill the centre's neighbours: edges first, then corners. */
export const NEIGHBOUR_FILL_ORDER = [1, 3, 5, 7, 0, 2, 6, 8];

const round2 = n => Math.round(n * 100) / 100;

/**
 * Turns user text into a six-gene string, or null when it is not one.
 * Accepts lower case, spaces and dashes: "gg-yyy h" -> "GGYYYH".
 */
export function parseGenes(text) {
    if (typeof text !== 'string') return null;
    const genes = text.toUpperCase().replace(/[\s,\-_.]/g, '');
    return /^[GYHWX]{6}$/.test(genes) ? genes : null;
}

/** Reads a pasted list (one clone per line, or separated by spaces/commas). */
export function parseCloneList(text) {
    const seen = new Set();
    const clones = [];
    const invalid = [];
    for (const raw of String(text || '').split(/[\n,;]+/)) {
        const trimmed = raw.trim();
        if (!trimmed) continue;
        /* A line may hold several clones separated by spaces ("GGYYYY XXWWHH"). */
        const parts = /^[GYHWXgyhwx]{6}(\s+[GYHWXgyhwx]{6})+$/.test(trimmed) ? trimmed.split(/\s+/) : [trimmed];
        for (const part of parts) {
            const genes = parseGenes(part);
            if (!genes) { invalid.push(part); continue; }
            if (!seen.has(genes)) { seen.add(genes); clones.push(genes); }
        }
    }
    return { clones, invalid };
}

export function scoreGenes(genes, scores = DEFAULT_SCORES) {
    let total = 0;
    for (const g of genes) total += scores[g] ?? 0;
    return round2(total);
}

/** "GGGYYY" -> "3G 3Y", in GENES order. */
export function summarizeGenes(genes) {
    return GENES.map(g => [g, [...genes].filter(x => x === g).length])
        .filter(([, n]) => n > 0)
        .map(([g, n]) => `${n}${g}`)
        .join(' ');
}

/**
 * Weights per gene type for one slot across the neighbours.
 * Returns { totals: {G: 1.2, ...}, max, winners: ['G'] }.
 */
export function slotWeights(neighbours, slot) {
    const totals = {};
    for (const genes of neighbours) {
        const g = genes[slot];
        totals[g] = round2((totals[g] || 0) + GENE_WEIGHT[g]);
    }
    let max = 0;
    for (const g in totals) if (totals[g] > max) max = totals[g];
    const winners = GENES.filter(g => totals[g] !== undefined && Math.abs(totals[g] - max) < 0.001);
    return { totals, max, winners };
}

/**
 * Crossbreeds one plant.
 * @param {string[]} neighbours gene strings of the plants around it
 * @param {string|null} center the plant's own genes, or null for "doesn't matter"
 * @returns {{ outcomes: {genes: string, chance: number}[], slots: object[] }}
 *   outcomes sorted by chance (highest first); slots explain each column.
 */
export function crossbreed(neighbours, center = null) {
    const slots = [];
    let partial = [{ genes: '', chance: 1 }];
    for (let slot = 0; slot < 6; slot++) {
        const w = neighbours.length ? slotWeights(neighbours, slot) : { totals: {}, max: 0, winners: [] };
        let options = w.winners;
        let keptCenter = false;
        if (center && (options.length === 0 || GENE_WEIGHT[center[slot]] >= w.max)) {
            options = [center[slot]];
            keptCenter = true;
        }
        if (options.length === 0) options = ['?'];
        slots.push({ ...w, options, keptCenter, tie: options.length > 1 });
        const next = [];
        for (const p of partial) {
            for (const g of options) next.push({ genes: p.genes + g, chance: p.chance / options.length });
        }
        partial = next;
    }
    const merged = new Map();
    for (const o of partial) merged.set(o.genes, (merged.get(o.genes) || 0) + o.chance);
    const outcomes = [...merged].map(([genes, chance]) => ({ genes, chance }))
        .sort((a, b) => b.chance - a.chance || a.genes.localeCompare(b.genes));
    return { outcomes, slots };
}

/** True when genes fit a target such as "GGGYY?" ('?' matches anything). */
export function matchesTarget(genes, target) {
    if (!target) return true;
    for (let i = 0; i < 6; i++) if (target[i] !== '?' && target[i] !== genes[i]) return false;
    return true;
}

/** Target text "ggg yy?" -> "GGGYY?", or null. Empty means "best possible". */
export function parseTarget(text) {
    const t = String(text || '').toUpperCase().replace(/[\s,\-_.]/g, '').replace(/\*/g, '?');
    if (!t) return '';
    return /^[GYHWX?]{6}$/.test(t) ? t : null;
}

/** Gene counts a clone needs at least of, e.g. "4G 2Y" -> {G:4, Y:2}. */
export function meetsCounts(genes, counts) {
    if (!counts) return true;
    for (const g in counts) if ([...genes].filter(x => x === g).length < counts[g]) return false;
    return true;
}

/* Every multiset of size k from n items, as index arrays (non-decreasing). */
function* multisets(n, k, start = 0, prefix = []) {
    if (prefix.length === k) { yield prefix; return; }
    for (let i = start; i < n; i++) {
        prefix.push(i);
        yield* multisets(n, k, i, prefix);
        prefix.pop();
    }
}

function countMultisets(n, k) {
    /* C(n + k - 1, k) */
    let r = 1;
    for (let i = 1; i <= k; i++) r = r * (n + k - i) / i;
    return Math.round(r);
}

/**
 * Evaluates one planter: what the centre turns into and how good that is.
 * When some slot would keep the centre's own gene, every clone is tried as the centre
 * and the best one kept; otherwise the centre does not matter.
 */
function evaluate(neighbours, pool, opts) {
    const needsCenter = (() => {
        for (let s = 0; s < 6; s++) if (slotWeights(neighbours, s).max <= 1) return true;
        return false;
    })();
    const centers = needsCenter ? pool : [null];
    let best = null;
    for (const center of centers) {
        const { outcomes } = crossbreed(neighbours, center);
        let hit = 0, expected = 0;
        for (const o of outcomes) {
            expected += o.chance * scoreGenes(o.genes, opts.scores);
            if (matchesTarget(o.genes, opts.target) && meetsCounts(o.genes, opts.counts)) hit += o.chance;
        }
        const candidate = { neighbours, center, outcomes, hit, expected: round2(expected) };
        if (!best || better(candidate, best, opts)) best = candidate;
    }
    return best;
}

function better(a, b, opts) {
    if (opts.target || opts.counts) {
        if (Math.abs(a.hit - b.hit) > 1e-9) return a.hit > b.hit;
    }
    if (Math.abs(a.expected - b.expected) > 1e-9) return a.expected > b.expected;
    return a.neighbours.length < b.neighbours.length;
}

/**
 * Finds the best planter layouts for a clone bank.
 * @param {string[]} clones gene strings the player owns
 * @param {object} options
 *   target: "GGGYY?" or '' for best score; counts: {G:3, Y:3} minimum genes in any order
 *   maxNeighbours: 1-8 (default 4); scores: per-gene value; limit: results to keep
 *   generations: 1-3. Above 1, the best sure-fire results of each round join the pool as
 *   helper clones and the search runs again; routes then list the helpers to breed first.
 * @returns {{ results: object[], evaluated: number, truncated: boolean }}
 *   Each result: neighbours, center, outcomes, hit (chance of reaching the goal), expected
 *   (score), generation, steps (helper planters in the order to make them), ownedUsed
 *   (distinct owned clones needed) and plants (plants across all planters).
 */
export function solve(clones, options = {}) {
    const opts = {
        target: options.target || '',
        counts: options.counts || null,
        maxNeighbours: Math.min(8, Math.max(1, options.maxNeighbours ?? 4)),
        scores: { ...DEFAULT_SCORES, ...(options.scores || {}) },
        limit: options.limit ?? 12,
        generations: Math.min(3, Math.max(1, Math.round(options.generations ?? 1))),
        budget: options.budget ?? 400000
    };
    const pool = [...new Set(clones.map(parseGenes).filter(Boolean))];
    if (pool.length === 0) return { results: [], evaluated: 0, truncated: false };
    const owned = new Set(pool);
    const bestOwned = Math.max(...pool.map(g => scoreGenes(g, opts.scores)));
    const goal = Boolean(opts.target || opts.counts);
    const keyOf = r => r.outcomes.map(o => `${o.genes}:${o.chance.toFixed(4)}`).join('|');
    let evaluated = 0, truncated = false;

    /* Helper planters a layout depends on, deepest first, each once. */
    const parents = new Map();
    const stepsFor = genesList => {
        const steps = [];
        const seen = new Set();
        const visit = g => {
            const p = parents.get(g);
            if (!p || seen.has(g)) return;
            seen.add(g);
            for (const q of [...p.neighbours, p.center].filter(Boolean)) visit(q);
            steps.push(p);
        };
        genesList.forEach(visit);
        return steps;
    };
    const annotate = r => {
        r.steps = stepsFor([...r.neighbours, r.center].filter(Boolean));
        r.generation = 1 + r.steps.reduce((m, st) => Math.max(m, st.generation), 0);
        const ownedUsed = new Set();
        let plants = r.neighbours.length + 1;
        for (const layout of [r, ...r.steps]) {
            for (const g of [...layout.neighbours, layout.center].filter(Boolean)) if (owned.has(g)) ownedUsed.add(g);
        }
        for (const st of r.steps) plants += st.neighbours.length + 1;
        r.ownedUsed = ownedUsed.size;
        r.plants = plants;
        return r;
    };

    const round = (sources, keepAll) => {
        const found = new Map();
        for (let k = 1; k <= opts.maxNeighbours; k++) {
            if (evaluated + countMultisets(sources.length, k) > opts.budget) { truncated = true; break; }
            for (const idx of multisets(sources.length, k)) {
                evaluated++;
                const neighbours = idx.map(i => sources[i]);
                const r = evaluate(neighbours, sources, keepAll ? { ...opts, target: '', counts: null } : opts);
                /* Copying a clone you already have teaches nothing new. */
                if (r.outcomes.length === 1 && sources.includes(r.outcomes[0].genes)) continue;
                const key = keyOf(r);
                const prev = found.get(key);
                if (!prev || better(r, prev, opts) || (!better(prev, r, opts) && r.neighbours.length < prev.neighbours.length)) found.set(key, r);
            }
        }
        return [...found.values()].filter(r => keepAll || (goal ? r.hit > 0 : r.expected > bestOwned + 1e-9));
    };

    const merged = new Map();
    let sources = pool;
    for (let gen = 1; gen <= opts.generations; gen++) {
        for (const r of round(sources, false)) {
            annotate(r);
            const key = keyOf(r);
            const prev = merged.get(key);
            /* Prefer the shorter route when two reach the same result equally well. */
            if (!prev || better(r, prev, opts) || (!better(prev, r, opts) && r.plants < prev.plants)) merged.set(key, r);
        }
        if (gen === opts.generations) break;
        /* Up to six sure-fire new clones from this round become helpers for the next. */
        const helpers = round(sources, true)
            .filter(r => r.outcomes.length === 1 && !sources.includes(r.outcomes[0].genes))
            .sort((a, b) => b.expected - a.expected || a.neighbours.length - b.neighbours.length);
        const fresh = [];
        for (const r of helpers) {
            const g = r.outcomes[0].genes;
            if (parents.has(g) || fresh.includes(g)) continue;
            annotate(r);
            parents.set(g, { genes: g, neighbours: r.neighbours, center: r.center, generation: r.generation });
            fresh.push(g);
            if (fresh.length >= 6) break;
        }
        if (!fresh.length) break;
        sources = [...sources, ...fresh];
    }

    const results = [...merged.values()].sort((a, b) => {
        if (better(a, b, opts)) return -1;
        if (better(b, a, opts)) return 1;
        return a.plants - b.plants;
    });
    return { results: results.slice(0, opts.limit), evaluated, truncated };
}

/** Goal presets: genes needed in any order. */
export const GOAL_PRESETS = {
    '3G3Y': { G: 3, Y: 3 },
    '4G2Y': { G: 4, Y: 2 },
    '2G4Y': { G: 2, Y: 4 },
    '5G1Y': { G: 5, Y: 1 },
    '6G': { G: 6 }
};

/**
 * Puts a route into the 3x3 large planter: returns 9 cells (null = empty),
 * with the centre (index 4) holding the plant being bred.
 */
export function planterLayout(neighbours, center = null) {
    const cells = Array(9).fill(null);
    neighbours.slice(0, 8).forEach((genes, i) => {
        cells[NEIGHBOUR_FILL_ORDER[i]] = { genes, role: 'parent' };
    });
    cells[LARGE_PLANTER_CENTER] = { genes: center, role: 'center' };
    return cells;
}
