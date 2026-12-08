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
export const GENE_INFO = {
    G: { name: 'Growth', color: '#4cc38a', good: true },
    Y: { name: 'Yield', color: '#e8c547', good: true },
    H: { name: 'Hardiness', color: '#5fb3d9', good: true },
    W: { name: 'Water', color: '#f0524b', good: false },
    X: { name: 'Empty', color: '#b04545', good: false }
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
 *   target: "GGGYY?" or '' for best score; counts: {G:4, Y:2} minimum genes
 *   maxNeighbours: 1-8 (default 4); scores: per-gene value; limit: results to keep
 *   generations: 1 or 2. With 2, the best sure-fire results of the first round join the
 *   pool and the search runs again; routes then say which first-round plant to make.
 * @returns {{ results: object[], evaluated: number, truncated: boolean }}
 */
export function solve(clones, options = {}) {
    const baseOpts = {
        target: options.target || '',
        counts: options.counts || null,
        maxNeighbours: Math.min(8, Math.max(1, options.maxNeighbours ?? 4)),
        scores: { ...DEFAULT_SCORES, ...(options.scores || {}) },
        limit: options.limit ?? 12,
        generations: options.generations === 2 ? 2 : 1,
        budget: options.budget ?? 400000
    };
    const opts = baseOpts;
    const pool = [...new Set(clones.map(parseGenes).filter(Boolean))];
    if (pool.length === 0) return { results: [], evaluated: 0, truncated: false };

    const round = (sources, parents, opts = baseOpts) => {
        const found = new Map();
        let evaluated = 0, truncated = false;
        for (let k = 1; k <= opts.maxNeighbours; k++) {
            if (evaluated + countMultisets(sources.length, k) > opts.budget) { truncated = true; break; }
            for (const idx of multisets(sources.length, k)) {
                evaluated++;
                const neighbours = idx.map(i => sources[i]);
                /* Copying a clone you already have teaches nothing new. */
                const r = evaluate(neighbours, sources, opts);
                const top = r.outcomes[0];
                if (r.outcomes.length === 1 && sources.includes(top.genes)) continue;
                const key = r.outcomes.map(o => o.genes).join('|');
                const prev = found.get(key);
                if (!prev || better(r, prev, opts)) found.set(key, r);
            }
        }
        /* Without a target, only show plants that beat the best clone already owned. */
        const bestOwned = Math.max(...pool.map(g => scoreGenes(g, opts.scores)));
        const results = [...found.values()]
            .filter(r => opts.keepAll || ((opts.target || opts.counts) ? r.hit > 0 : r.expected > bestOwned + 1e-9))
            .sort((a, b) => (better(a, b, opts) ? -1 : 1));
        for (const r of results) {
            r.steps = [];
            const seenParents = new Set();
            for (const g of [...r.neighbours, r.center].filter(Boolean)) {
                if (parents.has(g) && !seenParents.has(g)) { seenParents.add(g); r.steps.push(parents.get(g)); }
            }
            r.generation = r.steps.length ? 2 : 1;
        }
        return { results, evaluated, truncated };
    };

    const first = round(pool, new Map());
    if (opts.generations === 1) {
        return { results: first.results.slice(0, opts.limit), evaluated: first.evaluated, truncated: first.truncated };
    }

    /* Second generation: add up to six guaranteed first-round clones as helpers: the
       best-scoring sure results, even ones no better than what is owned. */
    const helpers = round(pool, new Map(), { ...opts, target: '', counts: null, keepAll: true });
    const parents = new Map();
    const fresh = [];
    for (const r of [...helpers.results].sort((a, b) => b.expected - a.expected)) {
        if (r.outcomes.length !== 1) continue;
        const g = r.outcomes[0].genes;
        if (pool.includes(g) || parents.has(g)) continue;
        parents.set(g, { genes: g, neighbours: r.neighbours, center: r.center });
        fresh.push(g);
        if (fresh.length >= 6) break;
    }
    const second = round([...pool, ...fresh], parents);
    const merged = new Map();
    for (const r of [...first.results, ...second.results]) {
        const key = r.outcomes.map(o => o.genes).join('|');
        const prev = merged.get(key);
        /* Prefer the one-generation route when both reach the same result. */
        if (!prev || better(r, prev, opts) || (r.generation < prev.generation && !better(prev, r, opts))) merged.set(key, r);
    }
    const results = [...merged.values()].sort((a, b) => {
        if (better(a, b, opts)) return -1;
        if (better(b, a, opts)) return 1;
        return a.generation - b.generation;
    });
    return {
        results: results.slice(0, opts.limit),
        evaluated: first.evaluated + second.evaluated + helpers.evaluated,
        truncated: first.truncated || second.truncated
    };
}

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
