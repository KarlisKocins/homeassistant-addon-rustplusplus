/*
    Team chat in #teamchat through a channel webhook: each in-game message appears under the
    player's in-game name and Steam avatar, like a normal Discord conversation, instead of as a
    coloured embed from the bot.

    Needs the bot to have Manage Webhooks in #teamchat. Without it (or if the webhook fails) the old
    embed messages are used, and the webhook is tried again after 10 minutes.
*/

const Discord = require('discord.js');

const WEBHOOK_NAME = 'Rust++ team chat';
const RETRY_MS = 10 * 60 * 1000;
const AVATAR_CACHE_MS = 6 * 60 * 60 * 1000;

const webhooks = new Map();     /* channelId -> Webhook */
const unavailable = new Map();  /* channelId -> time of the last failure */
const avatars = new Map();      /* steamId -> { url, at } */

/*
    Discord refuses webhook usernames that contain "discord" or "clyde", are empty, or are
    longer than 80 characters.
*/
function webhookUsername(name) {
    let clean = `${name || ''}`.replace(/discord/gi, 'disc0rd').replace(/clyde/gi, 'clyd3').replace(/\s+/g, ' ').trim();
    if (clean.length === 0) clean = 'Teammate';
    return clean.slice(0, 80);
}

/* The channel's webhook made by this bot, created if needed; null when not allowed. */
async function getWebhook(client, channel, now = Date.now()) {
    if (!channel) return null;
    if (webhooks.has(channel.id)) return webhooks.get(channel.id);
    const failedAt = unavailable.get(channel.id);
    if (failedAt && now - failedAt < RETRY_MS) return null;

    try {
        const me = channel.guild && channel.guild.members ? channel.guild.members.me : null;
        if (me && !channel.permissionsFor(me).has(Discord.PermissionsBitField.Flags.ManageWebhooks)) {
            throw new Error('the bot lacks the Manage Webhooks permission in this channel');
        }
        const existing = await channel.fetchWebhooks();
        let webhook = existing.find(e => e.owner && client.user && e.owner.id === client.user.id && e.name === WEBHOOK_NAME);
        if (!webhook) webhook = await channel.createWebhook({ name: WEBHOOK_NAME, reason: 'Rust++ team chat bridge' });
        webhooks.set(channel.id, webhook);
        unavailable.delete(channel.id);
        return webhook;
    }
    catch (e) {
        if (!failedAt) {
            client.log(client.intlGet(null, 'warningCap'),
                `Team chat: using embeds, not a webhook (${e.message}).`, 'warn');
        }
        unavailable.set(channel.id, now);
        return null;
    }
}

async function avatarFor(client, steamId, scrape, now = Date.now()) {
    const cached = avatars.get(`${steamId}`);
    if (cached && now - cached.at < AVATAR_CACHE_MS) return cached.url;
    let url = null;
    try {
        url = await scrape(client, steamId);
    }
    catch (e) {
        url = null;
    }
    avatars.set(`${steamId}`, { url: url, at: now });
    return url;
}

/*
    Post one in-game team message through the webhook. Returns true when posted, false when the
    caller should fall back to an embed. deps (for tests): scrape(client, steamId).
*/
async function send(client, channel, message, deps = {}) {
    const webhook = await getWebhook(client, channel);
    if (!webhook) return false;

    const scrape = deps.scrape || require('../util/scrape.js').scrapeSteamProfilePicture;
    const text = `${message.message || ''}`.slice(0, 2000);
    if (text.trim() === '') return true;

    try {
        await webhook.send({
            content: text,
            username: webhookUsername(message.name),
            avatarURL: (await avatarFor(client, message.steamId, scrape)) || undefined,
            /* Teammates could always ping @everyone from the game; nothing else pings. */
            allowedMentions: { parse: text.includes('@everyone') ? ['everyone'] : [] }
        });
        return true;
    }
    catch (e) {
        /* Deleted webhook or lost permission: forget it and fall back. */
        webhooks.delete(channel.id);
        unavailable.set(channel.id, Date.now());
        client.log(client.intlGet(null, 'warningCap'), `Team chat webhook failed: ${e.message}`, 'warn');
        return false;
    }
}

function reset() {
    webhooks.clear();
    unavailable.clear();
    avatars.clear();
}

module.exports = { send, getWebhook, webhookUsername, reset, WEBHOOK_NAME };
