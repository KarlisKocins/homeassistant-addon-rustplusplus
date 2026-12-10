/*
    What the Tool Cupboard upkeep card shows, like the game's own TC panel: the cost per 24 hours
    of each upkeep resource with its icon, how long each one lasts and how long the base is
    protected. Pure functions; the Discord card (discordTools/upkeepCard.js) and the WebUI both
    draw from `cardData`.
*/

const Upkeep = require('./upkeep.js');

/* In the game's order: stones, metal fragments, high quality metal, wood. Each has its own colour. */
const CARD_ITEMS = [
    { itemId: '-2099697608', shortname: 'stones', name: 'Stones', color: '#b9bec6' },
    { itemId: '69511070', shortname: 'metal.fragments', name: 'Metal Fragments', color: '#6fa8dc' },
    { itemId: '317398316', shortname: 'metal.refined', name: 'High Quality Metal', color: '#4fd1c5' },
    { itemId: '-151838493', shortname: 'wood', name: 'Wood', color: '#d08a4a' }
];

/*
    `entity` is the saved storage monitor (with upkeepHistory), `state` its live Rust+ state
    ({ items, expiry, capacity }) or null. Returns null when the TC can't be read.

    { expiry, runway, decaying, ratesKnown, limiting: shortname | null,
      items: [{ itemId, shortname, name, color, amount, perDay: number | null, hoursLeft: number | null }] }

    perDay is null while the rate is still being learned; 0 means the base does not use it.
*/
function cardData(entity, state, now = Math.floor(Date.now() / 1000)) {
    if (!entity || !state || state.capacity === 0) return null;
    const expiry = state.expiry || 0;
    const summary = Upkeep.summarize(entity.upkeepHistory, now, expiry, state.items);
    const limiting = CARD_ITEMS.find(item => item.itemId === summary.limiting);

    return {
        expiry: expiry,
        runway: summary.runway,
        decaying: expiry === 0 || summary.runway <= 0,
        ratesKnown: summary.ratesKnown,
        limiting: limiting && summary.runway > 0 ? limiting.shortname : null,
        items: CARD_ITEMS.map(item => {
            const amount = summary.amounts[item.itemId] || 0;
            const perDay = summary.perDay[item.itemId];
            return {
                itemId: item.itemId,
                shortname: item.shortname,
                name: item.name,
                color: item.color,
                amount: amount,
                perDay: perDay === undefined ? null : perDay,
                hoursLeft: perDay > 0 ? amount / perDay * 24 : null
            };
        })
    };
}

/* 55728 to "0d 15h 28m 48s", like the game. */
function protectedFor(seconds) {
    const s = Math.max(0, Math.floor(seconds));
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    return `${d}d ${h}h ${m}m ${s % 60}s`;
}

/* 5522 to "5,522". */
function count(n) {
    return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

module.exports = { CARD_ITEMS, cardData, protectedFor, count };
