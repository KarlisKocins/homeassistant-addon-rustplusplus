/*
    /credentials login: the Steam QR login from the WebUI, run from Discord.

    The reply is ephemeral (only the member who ran the command sees it). It shows the QR code as an
    image and a button that opens the login straight in the Steam app on a phone, so the member can
    approve it without scanning anything. When Steam approves, the account is added for that member
    (or, if it is already registered, gets its new token) and the reply says so.

    There is no password login here on purpose: Discord text fields cannot hide what is typed. The
    WebUI has the password login.
*/

const Discord = require('discord.js');

const RustAccount = require('./rustAccount.js');
const RustLogin = require('./rustLogin.js');

/* Not discordEmbeds.js: that loads the whole bot through index.js. Colours as in constants.js. */
const COLOR_DEFAULT = '#CE412B';
const COLOR_PROBLEM = '#FF0040';

const POLL_MS = 3000;
const MAX_WAIT_MS = 6 * 60 * 1000;

function qrAttachment(dataUrl) {
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png;base64,')) return null;
    return new Discord.AttachmentBuilder(Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64'),
        { name: 'steam-login.png' });
}

function waitingReply(guildId, client, start, scanned) {
    const text = scanned
        ? client.intlGet(guildId, 'credentialsLoginScanned')
        : client.intlGet(guildId, 'credentialsLoginWaiting');
    const file = scanned ? null : qrAttachment(start.qrImage);
    const embed = new Discord.EmbedBuilder()
        .setColor(COLOR_DEFAULT)
        .setTitle(client.intlGet(guildId, 'credentialsLoginTitle'))
        .setDescription(text);
    if (file) embed.setImage('attachment://steam-login.png');
    const reply = { embeds: [embed], components: [], files: [], attachments: [] };
    /* The web app login may not need a QR code at all (Steam still signed in). Without a QR link
       the picture is a screenshot of the login page. */
    if (!scanned && start.qrUrl) {
        reply.components = [new Discord.ActionRowBuilder().addComponents(new Discord.ButtonBuilder()
            .setStyle(Discord.ButtonStyle.Link)
            .setLabel(client.intlGet(guildId, 'credentialsLoginOpenSteamApp'))
            .setURL(start.qrUrl))];
    }
    else if (!scanned && file) {
        embed.setDescription(client.intlGet(guildId, 'credentialsLoginScreenshot'));
    }
    if (!scanned && file) reply.files = [file];
    return reply;
}

function finalReply(color, text) {
    const embed = new Discord.EmbedBuilder()
        .setColor(color === 0 ? COLOR_DEFAULT : COLOR_PROBLEM)
        .setDescription(`\`\`\`diff\n${color === 0 ? '+' : '-'} ${text}\n\`\`\``);
    return { embeds: [embed], components: [], files: [], attachments: [] };
}

/*
    Run the login for interaction.member in interaction.guildId. deps.autoRenew keeps the Steam
    refresh token for automatic renewal (opt-in). deps: startLogin, addAccount, enableRenewal, wait
    (tests replace them). Returns the final status.
*/
async function runDiscordLogin(client, interaction, deps = {}) {
    const guildId = interaction.guildId;
    const discordUserId = interaction.member.user.id;
    const owner = `${guildId}:discord:${discordUserId}`;
    const startLogin = deps.startLogin || RustLogin.startLogin;
    const getStatus = deps.getStatus || RustLogin.getLoginStatus;
    const addAccount = deps.addAccount || RustAccount.addOrRefreshAccount;
    const wait = deps.wait || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    const now = deps.now || Date.now;

    const enableRenewal = deps.enableRenewal ||
        ((gid, steamId, extra) => require('./tokenRenewal.js').enableFromLogin(gid, steamId, extra));
    const autoRenew = deps.autoRenew === true;

    const start = await startLogin(owner, async (found, extra) => {
        const saved = await addAccount(client, guildId, found, discordUserId);
        if (autoRenew && saved && saved.ok && extra && (extra.steamRefreshToken || extra.webAppProfile)) {
            const renewal = enableRenewal(guildId, found.steamId, extra);
            if (renewal && renewal.ok) saved.autoRenewUntil = renewal.until || null;
        }
        return saved;
    }, { keepRefreshToken: autoRenew });
    if (!start.ok) {
        await client.interactionEditReply(interaction, finalReply(1, start.error));
        return { state: 'error', error: start.error };
    }
    await client.interactionEditReply(interaction, waitingReply(guildId, client, start, false));

    const until = now() + MAX_WAIT_MS;
    let shownScanned = false;
    while (now() < until) {
        await wait(POLL_MS);
        const status = getStatus(start.loginId, owner);
        if (status.state === 'done') {
            const date = status.expiresAt ? new Date(status.expiresAt * 1000).toISOString().slice(0, 10) : '-';
            let text = status.created
                ? client.intlGet(guildId, 'credentialsLoginAdded', { steamId: status.steamId, date })
                : client.intlGet(guildId, 'credentialsTokenSavedSuccessfully', { steamId: status.steamId, date });
            if (status.autoRenewUntil) {
                text += ` ${client.intlGet(guildId, 'credentialsLoginAutoRenewOn', {
                    date: new Date(status.autoRenewUntil * 1000).toISOString().slice(0, 10)
                })}`;
            }
            await client.interactionEditReply(interaction, finalReply(0, text));
            return status;
        }
        if (status.state === 'error') {
            await client.interactionEditReply(interaction, finalReply(1, status.error || 'Login failed.'));
            return status;
        }
        /* Steam's web login can replace its QR code: show the new one. */
        if (status.state === 'waiting' && status.qrUrl && status.qrUrl !== start.qrUrl) {
            start.qrUrl = status.qrUrl;
            start.qrImage = status.qrImage;
            await client.interactionEditReply(interaction, waitingReply(guildId, client, start, false));
        }
        if (status.state !== 'waiting' && !shownScanned) {
            shownScanned = true;
            await client.interactionEditReply(interaction, waitingReply(guildId, client, start, true));
        }
    }
    (deps.cancelLogin || RustLogin.cancelLogin)(start.loginId, owner);
    const text = client.intlGet(guildId, 'credentialsLoginTimedOut');
    await client.interactionEditReply(interaction, finalReply(1, text));
    return { state: 'error', error: text };
}

module.exports = { runDiscordLogin, qrAttachment };
