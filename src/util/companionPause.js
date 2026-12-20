/*
    Read-only companion mode: stop the Rust+ connection after Facepunch refused it or stopped
    answering, and wait for a person to press Connect on the server card (that is the Retry).
    No timer reconnects it: every automatic retry is one more request that Facepunch sees.
*/

const REASON_TEXT = {
    refused: 'Facepunch refused the Rust+ connection (401/403/423/429)',
    silent: 'Facepunch opened the Rust+ connection but stopped answering'
};

async function pause(client, guildId, serverId, reason) {
    const DiscordMessages = require('../discordTools/discordMessages.js');
    const text = REASON_TEXT[reason] || 'The Rust+ connection stopped';

    if (!client.companionPaused) client.companionPaused = {};
    client.companionPaused[guildId] = { reason: reason, at: Date.now(), serverId: serverId };

    if (client.rustplusReconnectTimers && client.rustplusReconnectTimers[guildId]) {
        clearTimeout(client.rustplusReconnectTimers[guildId]);
        client.rustplusReconnectTimers[guildId] = null;
    }
    const rustplus = client.rustplusInstances ? client.rustplusInstances[guildId] : null;
    if (rustplus) {
        rustplus.isDeleted = true;
        try {
            rustplus.disconnect();
        }
        catch (e) {
            /* already closed */
        }
        delete client.rustplusInstances[guildId];
    }

    const instance = client.getInstance(guildId);
    if (instance) {
        instance.activeServer = null;
        client.setInstance(guildId, instance);
    }
    client.resetRustplusVariables(guildId);

    client.log(client.intlGet(null, 'warningCap'),
        `${text}. Read-only companion mode does not retry on its own: press Connect on the server card to try again.`,
        'warn');

    try {
        if (serverId && instance && instance.serverList && instance.serverList[serverId]) {
            await DiscordMessages.sendServerMessage(guildId, serverId, null);
        }
        const channelId = instance && instance.channelId ? instance.channelId.activity : null;
        if (channelId) {
            await DiscordMessages.sendMessage(guildId, {
                content: `⏸️ ${text}. The bot will not retry on its own, so Facepunch sees no more ` +
                    'requests from it. Press **Connect** on the server card to try again later.'
            }, null, channelId);
        }
    }
    catch (e) {
        client.log(client.intlGet(null, 'errorCap'), `Companion pause message: ${e.message}`, 'error');
    }
    client.updatePresence();
}

function clear(client, guildId) {
    if (client.companionPaused) delete client.companionPaused[guildId];
}

module.exports = { pause, clear, REASON_TEXT };
