/*
    The Base HQ board: one Components V2 message at the top of #information that replaces the
    old "Server Information" and "Team Member Information" embeds.

    It answers "is the base OK and who is on?" at a glance:
    - accent colour and a status line: green when all is fine, amber when a Tool Cupboard has
      less than 24 hours of upkeep or a device is unreachable, red when a TC has under 6 hours or
      is decaying, or a Smart Alarm went off in the last 15 minutes;
    - the server: population, wipe, in-game time and when day or night starts;
    - one line per teammate;
    - the base: Tool Cupboard runways, switches on, last alarm;
    - a Refresh button.

    Times are Discord timestamps (<t:...:R>), which every reader's client counts down in their
    own time zone, so the message only needs editing when something actually changes.
*/

const Discord = require('discord.js');

const Constants = require('../util/constants.js');
const Timer = require('../util/timer.js');
const UpkeepReport = require('../util/upkeepReport.js');

const ALARM_RECENT_S = 15 * 60;
const MAX_TEAM_TEXT = 1800;
const MAX_BASE_TEXT = 1200;

const COLORS = { ok: 0x2ECC71, warn: 0xF1A33C, alert: 0xE74C3C };
const STATE_EMOJI = { ok: ':green_circle:', warn: ':orange_circle:', alert: ':red_circle:' };

function escape(text) {
    return Discord.escapeMarkdown(`${text === undefined || text === null ? '' : text}`);
}

function minute(unixSeconds) {
    return Math.round(unixSeconds / 60) * 60;
}

/* Add lines until `max` characters, then a "+N more" line. */
function capLines(lines, max, moreText) {
    const kept = [];
    let length = 0;
    for (let i = 0; i < lines.length; i++) {
        if (length + lines[i].length + 1 > max) {
            kept.push(moreText(lines.length - i));
            break;
        }
        kept.push(lines[i]);
        length += lines[i].length + 1;
    }
    return kept.join('\n');
}

/*
    The base state from Tool Cupboards (UpkeepReport.toolCupboards), the server's instance entry
    and the time. Returns { level: 'ok' | 'warn' | 'alert', reasons: [{ key, vars }] }.
*/
function baseState(cupboards, server, now) {
    const reasons = [];
    let level = 'ok';
    const raise = (to) => {
        if (to === 'alert' || (to === 'warn' && level === 'ok')) level = to;
    };

    for (const tc of cupboards) {
        if (!tc.reachable) continue;
        if (tc.decaying) {
            raise('alert');
            reasons.push({ key: 'baseHqReasonDecaying', vars: { name: tc.name } });
        }
        else if (tc.runway < 6 * 3600) {
            raise('alert');
            reasons.push({ key: 'baseHqReasonUpkeep', vars: { name: tc.name, time: Timer.secondsToFullScale(tc.runway, 's') } });
        }
        else if (tc.runway < 24 * 3600) {
            raise('warn');
            reasons.push({ key: 'baseHqReasonUpkeep', vars: { name: tc.name, time: Timer.secondsToFullScale(tc.runway, 's') } });
        }
    }

    for (const alarm of Object.values(server.alarms || {})) {
        if (Number.isFinite(alarm.lastTrigger) && now - alarm.lastTrigger <= ALARM_RECENT_S) {
            raise('alert');
            reasons.push({ key: 'baseHqReasonAlarm', vars: { name: alarm.name } });
        }
    }

    let unreachable = 0;
    for (const group of [server.switches, server.alarms, server.storageMonitors]) {
        for (const device of Object.values(group || {})) {
            if (device.reachable === false) unreachable += 1;
        }
    }
    if (unreachable > 0) {
        raise('warn');
        reasons.push({ key: 'baseHqReasonUnreachable', vars: { count: unreachable } });
    }

    return { level, reasons };
}

function serverText(client, rustplus, server, now) {
    const guildId = rustplus.guildId;
    const intl = (key, vars) => client.intlGet(guildId, key, vars);
    const info = rustplus.info;
    const parts = [];

    if (info) {
        let pop = `${intl('players')} **${info.players}/${info.maxPlayers}**`;
        if (info.isQueue && info.isQueue()) pop += ` (${intl('baseHqQueue', { count: info.queuedPlayers })})`;
        parts.push(pop);
        if (Number.isFinite(info.wipeTime) && info.wipeTime > 0) {
            parts.push(`${intl('wipe')} <t:${info.wipeTime}:R>`);
        }
    }

    if (rustplus.time && Number.isFinite(rustplus.time.time)) {
        const isDay = rustplus.time.isDay();
        let time = `${isDay ? Constants.DAY_EMOJI : Constants.NIGHT_EMOJI} ` +
            `${Timer.convertDecimalToHoursMinutes(rustplus.time.time)}`;
        const till = rustplus.time.getSecondsTillDayOrNight ? rustplus.time.getSecondsTillDayOrNight() : null;
        if (till !== null && till !== undefined) {
            time += ` · ${intl(isDay ? 'baseHqNightIn' : 'baseHqDayIn', { time: `<t:${minute(now + till)}:R>` })}`;
        }
        parts.push(time);
    }

    let text = `## ${escape(server.title)}\n${parts.join(' · ')}`;
    if (server.connect) text += `\n\`${`${server.connect}`.replace(/`/g, '')}\``;
    return text;
}

function teamText(client, rustplus, now) {
    const guildId = rustplus.guildId;
    const intl = (key, vars) => client.intlGet(guildId, key, vars);
    const players = rustplus.team && Array.isArray(rustplus.team.players) ? [...rustplus.team.players] : [];
    if (players.length === 0) return `### ${intl('baseHqTeam')}\n${intl('empty')}`;

    const rank = (p) => (p.isOnline ? 0 : 1);
    players.sort((a, b) => rank(a) - rank(b) || `${a.name}`.localeCompare(`${b.name}`));

    let online = 0;
    const lines = players.map((player) => {
        const name = player.name ? `[${escape(player.name)}](${Constants.STEAM_PROFILES_URL}${player.steamId})` : '-';
        const leader = player.teamLeader ? ` ${Constants.LEADER_EMOJI}` : '';
        const where = (player.isOnline || player.isAlive) && player.pos && player.pos.string ?
            ` · ${escape(player.pos.string)}` : '';

        if (player.isOnline) {
            online += 1;
            const afkSeconds = player.getAfkSeconds ? player.getAfkSeconds() : 0;
            const isAfk = afkSeconds >= Constants.AFK_TIME_SECONDS;
            const icon = isAfk ? Constants.AFK_EMOJI : Constants.ONLINE_EMOJI;
            const life = player.isAlive ? '' : ` ${Constants.DEAD_EMOJI}`;
            const afk = isAfk ? ` · ${intl('baseHqAfkSince', { time: `<t:${minute(now - afkSeconds)}:R>` })}` : '';
            return `${icon}${life} ${name}${leader}${where}${afk}`;
        }

        const life = player.isAlive ? Constants.SLEEPING_EMOJI : Constants.DEAD_EMOJI;
        const since = player.wentOfflineTime instanceof Date ?
            ` · ${intl('baseHqOfflineSince', { time: `<t:${Math.floor(player.wentOfflineTime.getTime() / 1000)}:R>` })}` : '';
        return `${Constants.OFFLINE_EMOJI}${life} ${name}${leader}${where}${since}`;
    });

    const header = `### ${intl('baseHqTeam')} · ${intl('baseHqOnlineCount', { online: online, total: players.length })}`;
    return `${header}\n${capLines(lines, MAX_TEAM_TEXT, (n) => intl('baseHqMore', { count: n }))}`;
}

function baseText(client, rustplus, server, cupboards) {
    const guildId = rustplus.guildId;
    const intl = (key, vars) => client.intlGet(guildId, key, vars);
    const lines = [];

    for (const tc of cupboards) {
        const grid = tc.location ? ` (${escape(tc.location)})` : '';
        let line = `:shield: **${escape(tc.name)}**${grid} · `;
        if (!tc.reachable) line += intl('upkeepUnreachable');
        else if (tc.decaying) line += `:warning: **${intl('decayingCap')}**`;
        else {
            const flag = tc.runway < 6 * 3600 ? ' :rotating_light:' : tc.runway < 24 * 3600 ? ' :warning:' : '';
            line += `${intl('baseHqDecays', { time: `<t:${tc.expiry}:R>` })}${flag}`;
            if (tc.limiting) line += ` · ${intl('upkeepFirstOut', { item: escape(tc.limiting) })}`;
        }
        lines.push(line);
    }

    const switches = Object.values(server.switches || {}).filter(e => e.reachable !== false);
    const devices = [];
    if (switches.length > 0) {
        devices.push(intl('baseHqSwitchesOn', { on: switches.filter(e => e.active).length, total: switches.length }));
    }
    let lastAlarm = null;
    for (const alarm of Object.values(server.alarms || {})) {
        if (Number.isFinite(alarm.lastTrigger) && (lastAlarm === null || alarm.lastTrigger > lastAlarm.lastTrigger)) {
            lastAlarm = alarm;
        }
    }
    if (lastAlarm) {
        devices.push(intl('baseHqLastAlarm', { name: escape(lastAlarm.name), time: `<t:${Math.floor(lastAlarm.lastTrigger)}:R>` }));
    }
    if (devices.length > 0) lines.push(devices.join(' · '));

    if (lines.length === 0) lines.push(intl('baseHqNoDevices'));
    return `### ${intl('baseHqBase')}\n${capLines(lines, MAX_BASE_TEXT, (n) => intl('baseHqMore', { count: n }))}`;
}

/*
    The message payload for the Base HQ board, or null when the server is not in the instance.
    `now` is unix seconds.
*/
function build(client, rustplus, now = Math.floor(Date.now() / 1000)) {
    const guildId = rustplus.guildId;
    const intl = (key, vars) => client.intlGet(guildId, key, vars);
    const instance = client.getInstance(guildId);
    const server = instance.serverList[rustplus.serverId];
    if (!server) return null;

    const cupboards = UpkeepReport.toolCupboards(client, rustplus, null, now);
    const state = baseState(cupboards, server, now);

    let status = `${STATE_EMOJI[state.level]} **${intl(`baseHqState_${state.level}`)}**`;
    if (state.reasons.length > 0) {
        status += ` · ${state.reasons.slice(0, 4).map(r => escape(intl(r.key, r.vars))).join(' · ')}`;
    }

    const header = new Discord.TextDisplayBuilder().setContent(`${serverText(client, rustplus, server, now)}\n${status}`);
    const container = new Discord.ContainerBuilder().setAccentColor(COLORS[state.level]);

    if (typeof server.img === 'string' && /^https:\/\//.test(server.img)) {
        container.addSectionComponents(new Discord.SectionBuilder()
            .addTextDisplayComponents(header)
            .setThumbnailAccessory(new Discord.ThumbnailBuilder().setURL(server.img)));
    }
    else {
        container.addTextDisplayComponents(header);
    }

    container
        .addSeparatorComponents(new Discord.SeparatorBuilder())
        .addTextDisplayComponents(new Discord.TextDisplayBuilder().setContent(teamText(client, rustplus, now)))
        .addSeparatorComponents(new Discord.SeparatorBuilder())
        .addTextDisplayComponents(new Discord.TextDisplayBuilder().setContent(baseText(client, rustplus, server, cupboards)))
        .addSeparatorComponents(new Discord.SeparatorBuilder().setDivider(false).setSpacing(Discord.SeparatorSpacingSize.Small))
        .addActionRowComponents(new Discord.ActionRowBuilder().addComponents(
            new Discord.ButtonBuilder()
                .setCustomId('BaseHqRefresh')
                .setLabel(intl('baseHqRefresh'))
                .setEmoji('🔄')
                .setStyle(Discord.ButtonStyle.Secondary)));

    return {
        components: [container],
        flags: Discord.MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] }
    };
}

module.exports = { build, baseState };
