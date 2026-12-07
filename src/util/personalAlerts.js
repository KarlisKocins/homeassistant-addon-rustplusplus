/*
    Personal alerts (pure part): members subscribe with /notify (or the 🔔 button on an alarm) and get
    a direct message instead of relying on @everyone.

    Subscriptions are in instance.notifySubscriptions:
      { id, userId, type: 'alarm' | 'player' | 'upkeep', serverId?, entityId?, steamId?, name?, hours?,
        onlyWhenOffline? }
    and members can link their Steam ID with /notify link (instance.notifyLinks[userId] = steamId), so
    "only when I'm not in game" can be checked against the team.
*/

const RATE_MS = 5 * 60 * 1000;
const MAX_PER_USER = 25;

function list(instance) {
    return Array.isArray(instance.notifySubscriptions) ? instance.notifySubscriptions : [];
}

function nextId(instance) {
    return list(instance).reduce((max, s) => Math.max(max, Number(s.id) || 0), 0) + 1;
}

/* Add a subscription unless an equal one exists. Returns { subscription, added, error }. */
function add(instance, subscription) {
    const all = list(instance);
    const same = all.find(s => s.userId === subscription.userId && s.type === subscription.type &&
        s.serverId === subscription.serverId && s.entityId === subscription.entityId &&
        `${s.steamId || ''}` === `${subscription.steamId || ''}` &&
        `${s.name || ''}`.toLowerCase() === `${subscription.name || ''}`.toLowerCase());
    if (same) {
        Object.assign(same, { hours: subscription.hours, onlyWhenOffline: subscription.onlyWhenOffline });
        return { subscription: same, added: false };
    }
    if (all.filter(s => s.userId === subscription.userId).length >= MAX_PER_USER) {
        return { subscription: null, added: false, error: 'limit' };
    }
    const created = { id: nextId(instance), ...subscription };
    instance.notifySubscriptions = [...all, created];
    return { subscription: created, added: true };
}

function remove(instance, userId, id) {
    const all = list(instance);
    const keep = all.filter(s => !(s.userId === userId && `${s.id}` === `${id}`));
    instance.notifySubscriptions = keep;
    return keep.length !== all.length;
}

/* Turn the alarm subscription of a member on or off (the 🔔 button). Returns true when now on. */
function toggleAlarm(instance, userId, serverId, entityId) {
    const existing = list(instance).find(s => s.userId === userId && s.type === 'alarm' &&
        s.serverId === serverId && `${s.entityId}` === `${entityId}`);
    if (existing) {
        remove(instance, userId, existing.id);
        return false;
    }
    add(instance, { userId: userId, type: 'alarm', serverId: serverId, entityId: `${entityId}`, onlyWhenOffline: false });
    return true;
}

/* The Steam ID linked to a member, from /notify link or the member's own Rust+ credentials. */
function linkedSteamId(instance, credentials, userId) {
    if (instance.notifyLinks && instance.notifyLinks[userId]) return `${instance.notifyLinks[userId]}`;
    for (const [steamId, credential] of Object.entries(credentials || {})) {
        if (credential && credential.discord_user_id === userId) return `${steamId}`;
    }
    return null;
}

/* Is that Steam ID online in the team right now? (players: [{ steamId, isOnline }]) */
function inGame(players, steamId) {
    if (!steamId) return false;
    return (players || []).some(p => `${p.steamId}` === `${steamId}` && p.isOnline);
}

function sameName(a, b) {
    return `${a || ''}`.trim().toLowerCase() === `${b || ''}`.trim().toLowerCase() && `${a || ''}`.trim() !== '';
}

/*
    The subscriptions an event should reach.
    event: { type: 'alarm', serverId, entityId }
         | { type: 'player', steamId, name }
         | { type: 'upkeep', serverId, entityId, hoursLeft, previousHoursLeft }
    ctx: { players (team), steamIdOf(userId), sentAt (Map key -> ms), now }
*/
function matches(instance, event, ctx) {
    const now = ctx.now || Date.now();
    const result = [];
    for (const s of list(instance)) {
        if (s.type !== event.type) continue;
        if (event.type === 'alarm') {
            if (s.serverId !== event.serverId || `${s.entityId}` !== `${event.entityId}`) continue;
            if (s.onlyWhenOffline && inGame(ctx.players, ctx.steamIdOf(s.userId))) continue;
        }
        else if (event.type === 'player') {
            const bySteamId = s.steamId && event.steamId && `${s.steamId}` === `${event.steamId}`;
            if (!bySteamId && !sameName(s.name, event.name)) continue;
        }
        else if (event.type === 'upkeep') {
            if (s.serverId && s.serverId !== event.serverId) continue;
            /* Only when the time left crosses below the member's threshold. */
            const threshold = Number(s.hours) || 0;
            if (!(event.hoursLeft < threshold && !(event.previousHoursLeft < threshold))) continue;
        }
        /* A player subscription is one player, who may be reported by several sources (team,
           BattleMetrics, Steam), so it is rate limited as a whole. */
        const key = event.type === 'player' ? `${s.id}:player` :
            `${s.id}:${event.entityId || event.steamId || event.name || ''}`;
        const last = ctx.sentAt ? ctx.sentAt.get(key) : null;
        if (last && now - last < RATE_MS) continue;
        result.push({ subscription: s, key: key });
    }
    return result;
}

module.exports = { RATE_MS, MAX_PER_USER, list, add, remove, toggleAlarm, linkedSteamId, inGame, matches };
