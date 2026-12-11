/*
    Home Assistant "live" entities: what the add-on publishes besides the smart devices, as pure
    functions so they can be tested without a broker or a Rust+ connection.

    - teammates: one enum sensor each (online, afk, dead, offline) with grid, monument and times
    - in-game time, night, next sunrise/sunset and wipe start for the server
    - Tool Cupboards: "protected until" timestamp sensors
    - events: raid incidents, team changes and team chat as HA event entities

    HomeAssistant.js does the MQTT side and calls these to build discovery configs and payloads.
*/

const Constants = require('./constants.js');
const UpkeepView = require('./upkeepView.js');

const TEAM_STATES = ['online', 'afk', 'dead', 'offline'];
const RAID_EVENT_TYPES = ['started', 'ended'];
const TEAM_EVENT_TYPES = ['died', 'came_online', 'went_offline', 'went_afk', 'joined', 'left'];
const CHAT_EVENT_TYPES = ['message'];
const CAMERA_EVENT_TYPES = ['player_spotted'];
const AFK_SECONDS = 5 * 60;
/* Pseudo entity id in the rustplus/<serverId>/<id>/set command topic for the team chat notify entity. */
const TEAM_CHAT_ID = 'team_chat';

function iso(ms) {
    return new Date(ms).toISOString();
}

/* Rust's in-game clock is a float hour (21.25); "21:15". */
function clock(hours) {
    if (typeof hours !== 'number' || !isFinite(hours)) return null;
    const total = Math.floor(((hours % 24) + 24) % 24 * 60);
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

/*
    One teammate. `player` is a structures/Player (or the same fields). The state is what an
    automation needs most: offline beats dead (Rust+ keeps isAlive false for offline sleepers that
    died), dead beats afk.
*/
function teamMemberState(player, leaderSteamId, now = Date.now()) {
    const afkSeconds = typeof player.afkSeconds === 'number' ? player.afkSeconds : 0;
    let state = 'online';
    if (!player.isOnline) state = 'offline';
    else if (!player.isAlive) state = 'dead';
    else if (afkSeconds >= AFK_SECONDS) state = 'afk';

    const pos = player.pos || null;
    return {
        state: state,
        name: player.name,
        steam_id: `${player.steamId}`,
        online: !!player.isOnline,
        alive: !!player.isAlive,
        leader: leaderSteamId !== undefined && `${leaderSteamId}` === `${player.steamId}`,
        grid: pos && pos.location ? pos.location : null,
        monument: pos && pos.monument ? pos.monument : null,
        afk_minutes: state === 'afk' ? Math.floor(afkSeconds / 60) : 0,
        spawned_at: player.spawnTime ? iso(player.spawnTime * 1000) : null,
        died_at: player.deathTime ? iso(player.deathTime * 1000) : null,
        offline_since: player.wentOfflineTime ? iso(new Date(player.wentOfflineTime).getTime()) : null,
        x: typeof player.x === 'number' ? Math.round(player.x) : null,
        y: typeof player.y === 'number' ? Math.round(player.y) : null,
        updated: iso(now)
    };
}

/*
    Server clock. `time` is a structures/Time (time, sunrise, sunset, isNight()), `secondsTillChange`
    the learned real seconds to the next sunrise/sunset (null until learned), `info` a structures/Info.
*/
function serverState(time, secondsTillChange, info, team, now = Date.now()) {
    const night = time ? !(time.time >= time.sunrise && time.time < time.sunset) : null;
    const players = team && Array.isArray(team.players) ? team.players : [];
    return {
        time: time ? clock(time.time) : null,
        night: night === null ? null : (night ? 'ON' : 'OFF'),
        next_phase: night === null ? null : (night ? 'day' : 'night'),
        next_change: typeof secondsTillChange === 'number' && secondsTillChange >= 0 ?
            iso(now + secondsTillChange * 1000) : null,
        sunrise: time ? clock(time.sunrise) : null,
        sunset: time ? clock(time.sunset) : null,
        wipe_started: info && info.wipeTime ? iso(info.wipeTime * 1000) : null,
        team_online: players.filter(p => p.isOnline).length,
        team_size: players.length
    };
}

/*
    A Tool Cupboard. `entity` is the saved storage monitor (upkeepHistory), `state` its live Rust+
    state ({ items, expiry, capacity }). protected_until is null while decaying.
*/
function toolCupboardState(entity, state, now = Date.now()) {
    const nowSec = Math.floor(now / 1000);
    const data = UpkeepView.cardData(entity, state, nowSec);
    if (!data) return null;
    const limiting = data.limiting ? UpkeepView.CARD_ITEMS.find(i => i.shortname === data.limiting) : null;
    return {
        protected_until: data.decaying ? null : iso(data.expiry * 1000),
        decaying: data.decaying,
        hours_left: data.decaying ? 0 : Math.round(data.runway / 360) / 10,
        first_out: limiting ? limiting.name : null,
        materials: Object.fromEntries(data.items.map(i => [i.name, i.amount]))
    };
}

/* Storage monitor state: the old payload plus a total so the entity's state fits HA's 255 chars. */
function storageState(state) {
    if (!state) return null;
    const items = Array.isArray(state.items) ? state.items : [];
    return {
        ...state,
        total: items.reduce((sum, item) => sum + (item.quantity || 0), 0),
        slots_used: items.length
    };
}

function eventPayload(eventType, attrs = {}, now = Date.now()) {
    return { event_type: eventType, ...attrs, at: iso(now) };
}

function isToolCupboard(entity, state) {
    return !!entity && (entity.type === 'toolCupboard' || (state && state.capacity === Constants.STORAGE_MONITOR_TOOL_CUPBOARD_CAPACITY));
}

module.exports = {
    TEAM_STATES, RAID_EVENT_TYPES, TEAM_EVENT_TYPES, CHAT_EVENT_TYPES, CAMERA_EVENT_TYPES, AFK_SECONDS, TEAM_CHAT_ID,
    clock, teamMemberState, serverState, toolCupboardState, storageState, eventPayload, isToolCupboard
};
