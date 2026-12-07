/*
    Tool Cupboard upkeep runway and top-up maths (pure functions, no Discord or Rust+ here).

    Rust+ gives a storage monitor on a Tool Cupboard its items and protectionExpiry, the unix time
    at which upkeep runs out. Rust protects a base for as long as the scarcest resource lasts:
    runway = min over resources of (amount / cost per hour). So for every snapshot:

        cost per hour of resource i  <=  amount_i / runway        (equal for the limiting one)

    That gives an upper bound per resource. The consumption seen between snapshots (decreases only;
    deposits are ignored) gives an estimate. The rate used is the smaller of the two, so a player
    taking resources out of the TC does not inflate it beyond what the runway allows. A top-up
    computed from it never asks for less than is needed for the limiting resource.

    History is kept per TC in the instance file as a short list of snapshots:
    { at, expiry, amounts: { <itemId>: quantity } }.
*/

/* Item ids of the resources Rust takes for upkeep, in the order they are shown. */
const UPKEEP_ITEM_IDS = ['-151838493', '-2099697608', '69511070', '317398316'];

const SNAPSHOT_MIN_GAP_S = 10 * 60;
const HISTORY_MAX = 48;
const RATE_WINDOW_S = 12 * 60 * 60;
const RATE_MIN_WINDOW_S = 2 * 60 * 60;

/* Alert when the runway drops to these many hours (most urgent last). */
const ALERT_HOURS = [24, 6];

function amountsOf(items) {
    const amounts = {};
    for (const id of UPKEEP_ITEM_IDS) amounts[id] = 0;
    for (const item of items || []) {
        const id = `${item.itemId}`;
        if (Object.prototype.hasOwnProperty.call(amounts, id) && !item.itemIsBlueprint) {
            amounts[id] += Number(item.quantity) || 0;
        }
    }
    return amounts;
}

/* Seconds of upkeep left at `now` (unix seconds), 0 when decaying. */
function runwaySeconds(expiry, now) {
    if (!expiry) return 0;
    return Math.max(0, expiry - now);
}

/*
    The history with a snapshot for `now` added, if the last one is at least 10 minutes old.
    Old and surplus snapshots are dropped.
*/
function addSnapshot(history, now, expiry, items) {
    const list = Array.isArray(history) ? history.filter(e => e && Number.isFinite(e.at)) : [];
    const last = list[list.length - 1];
    if (last && now - last.at < SNAPSHOT_MIN_GAP_S) return list;
    list.push({ at: now, expiry: expiry || 0, amounts: amountsOf(items) });
    return list.filter(e => e.at >= now - RATE_WINDOW_S * 2).slice(-HISTORY_MAX);
}

/*
    Cost per hour of each upkeep resource, { <itemId>: number | null }. null means not known yet
    (less than two hours of snapshots). A resource the base does not use comes out as 0.
*/
function ratesPerHour(history, now) {
    const rates = {};
    for (const id of UPKEEP_ITEM_IDS) rates[id] = null;
    const list = (Array.isArray(history) ? history : []).filter(e => e.at >= now - RATE_WINDOW_S);
    if (list.length < 2) return rates;

    const span = list[list.length - 1].at - list[0].at;
    for (const id of UPKEEP_ITEM_IDS) {
        /* Upper bound from every snapshot that had upkeep. */
        let bound = Infinity;
        for (const snapshot of list) {
            const runway = runwaySeconds(snapshot.expiry, snapshot.at) / 3600;
            if (runway > 0) bound = Math.min(bound, (snapshot.amounts[id] || 0) / runway);
        }

        if (span < RATE_MIN_WINDOW_S) continue;
        let used = 0;
        for (let i = 1; i < list.length; i++) {
            const drop = (list[i - 1].amounts[id] || 0) - (list[i].amounts[id] || 0);
            if (drop > 0) used += drop;
        }
        rates[id] = Math.min(used / (span / 3600), bound);
    }
    return rates;
}

/*
    Everything the bot shows about one TC: runway, the resource that runs out first and the
    cost per day. `items` and `expiry` are the current Rust+ values.
*/
function summarize(history, now, expiry, items) {
    const amounts = amountsOf(items);
    const rates = ratesPerHour(history, now);
    const known = UPKEEP_ITEM_IDS.every(id => rates[id] !== null);

    let limiting = null;
    if (known) {
        let least = Infinity;
        for (const id of UPKEEP_ITEM_IDS) {
            if (!(rates[id] > 0)) continue;
            const hours = amounts[id] / rates[id];
            if (hours < least) {
                least = hours;
                limiting = id;
            }
        }
    }

    const perDay = {};
    for (const id of UPKEEP_ITEM_IDS) perDay[id] = rates[id] === null ? null : Math.ceil(rates[id] * 24);

    return {
        runway: runwaySeconds(expiry, now),
        expiry: expiry || 0,
        amounts: amounts,
        ratesKnown: known,
        limiting: limiting,
        perDay: perDay
    };
}

/*
    What to add so the TC lasts `hours` more: { <itemId>: quantity } with only the resources that
    need more, or null while the rates are not known.
*/
function topUp(summary, hours) {
    if (!summary.ratesKnown) return null;
    const needed = {};
    for (const id of UPKEEP_ITEM_IDS) {
        const perDay = summary.perDay[id] || 0;
        const want = Math.ceil(perDay / 24 * hours) - summary.amounts[id];
        if (want > 0) needed[id] = want;
    }
    return needed;
}

/*
    Which alert to send now, given the runway and the level already alerted (null for none).
    Returns { alert: hours | null, level: new stored level }. A level is re-armed once the runway
    is comfortably back above it, so one refill does not cause a second alert straight away.
*/
function alertLevel(runway, expiry, alerted) {
    if (!expiry) return { alert: null, level: alerted === undefined ? null : alerted };
    const hours = runway / 3600;
    let current = null;
    for (const level of ALERT_HOURS) {
        if (hours <= level) current = level;
    }
    const stored = Number.isFinite(alerted) ? alerted : null;

    if (current !== null && (stored === null || current < stored)) {
        return { alert: current, level: current };
    }
    if (stored !== null && hours > stored * 1.25) {
        return { alert: null, level: current };
    }
    return { alert: null, level: stored };
}

/* "3d", "36h", "2" (days) to hours; null when it does not parse or is over two weeks. */
function parseDuration(text) {
    const match = `${text || ''}`.trim().toLowerCase().match(/^(\d{1,3})\s*([dh]?)$/);
    if (!match) return null;
    const value = Number(match[1]);
    const hours = match[2] === 'h' ? value : value * 24;
    return hours > 0 && hours <= 14 * 24 ? hours : null;
}

module.exports = {
    UPKEEP_ITEM_IDS,
    ALERT_HOURS,
    amountsOf,
    runwaySeconds,
    addSnapshot,
    ratesPerHour,
    summarize,
    topUp,
    alertLevel,
    parseDuration
};
