/*
    Sends personal alerts (see util/personalAlerts.js) as direct messages. A member whose DMs are
    closed is mentioned in #activity instead (only that member is pinged).
*/

const PersonalAlerts = require('../util/personalAlerts.js');

const sentAt = new Map();   /* `${guildId}:${subscription key}` -> ms */

function teamPlayers(client, guildId) {
    const rustplus = client.rustplusInstances ? client.rustplusInstances[guildId] : null;
    if (!rustplus || !rustplus.team || !Array.isArray(rustplus.team.players)) return [];
    return rustplus.team.players.map(p => ({ steamId: p.steamId, isOnline: p.isOnline }));
}

function readCredentials(guildId) {
    try {
        return require('../util/instanceUtils.js').readCredentialsFile(guildId);
    }
    catch (e) {
        return {};
    }
}

/*
    Deliver `text` to everyone subscribed to `event` (see PersonalAlerts.matches).
    deps (tests): { fetchUser(id), postFallback(guildId, userId, text), now }
*/
async function dispatch(client, guildId, event, text, deps = {}) {
    const instance = client.getInstance(guildId);
    if (PersonalAlerts.list(instance).length === 0) return 0;

    const now = deps.now || Date.now();
    const credentials = deps.credentials || readCredentials(guildId);
    const guildSent = new Map();
    for (const [key, value] of sentAt) {
        if (key.startsWith(`${guildId}:`)) guildSent.set(key.slice(guildId.length + 1), value);
    }

    const targets = PersonalAlerts.matches(instance, event, {
        players: deps.players || teamPlayers(client, guildId),
        steamIdOf: (userId) => PersonalAlerts.linkedSteamId(instance, credentials, userId),
        sentAt: guildSent,
        now: now
    });

    const fetchUser = deps.fetchUser || ((id) => client.users.fetch(id));
    const postFallback = deps.postFallback || (async (gId, userId, message) => {
        const DiscordMessages = require('./discordMessages.js');
        const fresh = client.getInstance(gId);
        await DiscordMessages.sendMessage(gId, {
            content: `<@${userId}> ${message}`,
            allowedMentions: { users: [userId] }
        }, null, fresh.channelId.activity);
    });

    let delivered = 0;
    for (const { subscription, key } of targets) {
        sentAt.set(`${guildId}:${key}`, now);
        try {
            const user = await fetchUser(subscription.userId);
            await user.send({ content: text, allowedMentions: { parse: [] } });
            delivered += 1;
        }
        catch (e) {
            try {
                await postFallback(guildId, subscription.userId, text);
                delivered += 1;
            }
            catch (e2) {
                client.log(client.intlGet(null, 'warningCap'),
                    `Personal alert to ${subscription.userId} failed: ${e2.message}`, 'warn');
            }
        }
    }
    return delivered;
}

function reset() {
    sentAt.clear();
}

module.exports = { dispatch, reset };
