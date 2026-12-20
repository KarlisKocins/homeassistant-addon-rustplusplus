/*
    Copyright (C) 2022 Alexander Emanuelsson (alexemanuelol)

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

    This program is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.

    You should have received a copy of the GNU General Public License
    along with this program.  If not, see <https://www.gnu.org/licenses/>.

    https://github.com/alexemanuelol/rustplusplus

*/

const _ = require('lodash');
const Builder = require('@discordjs/builders');

const Client = require('../../index.js');
const Config = require('../../config');
const DiscordEmbeds = require('../discordTools/discordEmbeds.js');
const DiscordMessages = require('../discordTools/discordMessages.js');
const DiscordTools = require('../discordTools/discordTools.js');
const AuthTokens = require('../util/authTokens.js');
const DiscordSteamLogin = require('../util/discordSteamLogin.js');
const InstanceUtils = require('../util/instanceUtils.js');
const RustRelay = require('../util/rustRelay.js');
const TokenRenewal = require('../util/tokenRenewal.js');

module.exports = {
    name: 'credentials',

    getData(client, guildId) {
        return new Builder.SlashCommandBuilder()
            .setName('credentials')
            .setDescription(client.intlGet(guildId, 'commandsCredentialsDesc'))
            .addSubcommand(subcommand => subcommand
                .setName('add')
                .setDescription(client.intlGet(guildId, 'commandsCredentialsAddDesc'))
                .addStringOption(option => option
                    .setName('gcm_android_id')
                    .setDescription('GCM Android ID.')
                    .setRequired(true))
                .addStringOption(option => option
                    .setName('gcm_security_token')
                    .setDescription('GCM Security Token.')
                    .setRequired(true))
                .addStringOption(option => option
                    .setName('steam_id')
                    .setDescription('Steam ID.')
                    .setRequired(true))
                .addStringOption(option => option
                    .setName('issued_date')
                    .setDescription('Issued date of the credentials.')
                    .setRequired(true))
                .addStringOption(option => option
                    .setName('expire_date')
                    .setDescription('Expire date of the credentials.')
                    .setRequired(true))
                .addBooleanOption(option => option
                    .setName('host')
                    .setDescription('Host the bot')
                    .setRequired(false))
                .addStringOption(option => option
                    .setName('rustplus_auth_token')
                    .setDescription(client.intlGet(guildId, 'commandsCredentialsTokenDesc'))
                    .setRequired(false)))
            .addSubcommand(subcommand => subcommand
                .setName('login')
                .setDescription(client.intlGet(guildId, 'commandsCredentialsLoginDesc'))
                .addBooleanOption(option => option
                    .setName('auto_renew')
                    .setDescription(client.intlGet(guildId, 'commandsCredentialsAutoRenewDesc'))
                    .setRequired(false)))
            .addSubcommand(subcommand => subcommand
                .setName('stop_auto_renew')
                .setDescription(client.intlGet(guildId, 'commandsCredentialsStopAutoRenewDesc')))
            .addSubcommand(subcommand => subcommand
                .setName('get_token')
                .setDescription(client.intlGet(guildId, 'commandsCredentialsGetTokenDesc')))
            .addSubcommand(subcommand => subcommand
                .setName('set_token')
                .setDescription(client.intlGet(guildId, 'commandsCredentialsSetTokenDesc'))
                .addStringOption(option => option
                    .setName('rustplus_auth_token')
                    .setDescription(client.intlGet(guildId, 'commandsCredentialsTokenDesc'))
                    .setRequired(true))
                .addStringOption(option => option
                    .setName('steam_id')
                    .setDescription(client.intlGet(guildId, 'commandsCredentialsSetTokenSteamIdDesc'))
                    .setRequired(false)))
            .addSubcommand(subcommand => subcommand
                .setName('remove')
                .setDescription(client.intlGet(guildId, 'commandsCredentialsRemoveDesc'))
                .addStringOption(option => option
                    .setName('steam_id')
                    .setDescription(client.intlGet(guildId, 'commandsCredentialsRemoveSteamIdDesc'))
                    .setRequired(false)))
            .addSubcommand(subcommand => subcommand
                .setName('show')
                .setDescription(client.intlGet(guildId, 'commandsCredentialsShowDesc')))
            .addSubcommand(subcommand => subcommand
                .setName('set_hoster')
                .setDescription(client.intlGet(guildId, 'commandsCredentialsSetHosterDesc'))
                .addStringOption(option => option
                    .setName('steam_id')
                    .setDescription(client.intlGet(guildId, 'commandsCredentialsSetHosterSteamIdDesc'))
                    .setRequired(false)));
    },

    async execute(client, interaction) {
        const verifyId = Math.floor(100000 + Math.random() * 900000);
        client.logInteraction(interaction, verifyId, 'slashCommand');

        if (!await client.validatePermissions(interaction)) return;
        await interaction.deferReply({ ephemeral: true });

        switch (interaction.options.getSubcommand()) {
            case 'add': {
                addCredentials(client, interaction, verifyId);
            } break;

            case 'remove': {
                removeCredentials(client, interaction, verifyId);
            } break;

            case 'show': {
                showCredentials(client, interaction, verifyId);
            } break;

            case 'set_hoster': {
                setHosterCredentials(client, interaction, verifyId);
            } break;

            case 'login': {
                DiscordSteamLogin.runDiscordLogin(client, interaction, {
                    autoRenew: interaction.options.getBoolean('auto_renew') === true
                }).catch((e) => {
                    client.log(client.intlGet(null, 'errorCap'), `Discord Steam login failed: ${e.message}`, 'error');
                });
            } break;

            case 'stop_auto_renew': {
                await stopAutoRenew(client, interaction);
            } break;

            case 'get_token': {
                const str = client.intlGet(interaction.guildId, 'credentialsGetTokenInfo', {
                    url: RustRelay.LOGIN_URL
                });
                await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(0, str));
            } break;

            case 'set_token': {
                setTokenCredentials(client, interaction, verifyId);
            } break;

            default: {
            } break;
        }
    },
};

async function addCredentials(client, interaction, verifyId) {
    const guildId = interaction.guildId;
    const credentials = InstanceUtils.readCredentialsFile(guildId);
    const steamId = interaction.options.getString('steam_id');
    const isHoster = interaction.options.getBoolean('host') || Object.keys(credentials).length === 1;

    if (Object.keys(credentials) !== 1 && isHoster) {
        if (Config.discord.needAdminPrivileges && !client.isAdministrator(interaction)) {
            const str = client.intlGet(interaction.guildId, 'missingPermission');
            client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
            client.log(client.intlGet(null, 'warningCap'), str);
            return;
        }
    }

    if (!/^\d{17}$/.test(steamId)) {
        const str = 'steam_id must be a 17-digit SteamID64.';
        await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
        client.log(client.intlGet(null, 'warningCap'), str);
        return;
    }

    /* Refuse a bad token before anything is registered, so the account is not half-added. */
    const rawAuthToken = interaction.options.getString('rustplus_auth_token');
    if (rawAuthToken) {
        const checked = AuthTokens.validateAuthToken(steamId, rawAuthToken);
        if (!checked.ok) {
            await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, checked.error));
            client.log(client.intlGet(null, 'warningCap'), checked.error);
            return;
        }
    }

    if (Object.hasOwn(credentials, steamId)) {
        const str = client.intlGet(guildId, 'credentialsAlreadyRegistered', { steamId: steamId });
        await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
        client.log(client.intlGet(null, 'warningCap'), str);
        return;
    }

    credentials[steamId] = new Object();
    credentials[steamId].gcm = new Object();
    credentials[steamId].gcm.android_id = interaction.options.getString('gcm_android_id');
    credentials[steamId].gcm.security_token = interaction.options.getString('gcm_security_token');
    credentials[steamId].issued_date = interaction.options.getString('issued_date');
    credentials[steamId].expire_date = interaction.options.getString('expire_date');
    credentials[steamId].discord_user_id = interaction.member.user.id;

    const prevHoster = credentials.hoster;
    if (isHoster) credentials.hoster = steamId;

    InstanceUtils.writeCredentialsFile(guildId, credentials);

    let tokenError = null;
    if (rawAuthToken) {
        const saved = AuthTokens.saveAuthToken(client, guildId, steamId, rawAuthToken);
        if (!saved.ok) tokenError = saved.error;
    }

    /* Start Fcm Listener */
    if (isHoster) {
        require('../util/FcmListener')(client, DiscordTools.getGuild(interaction.guildId));
        if (prevHoster !== null) {
            require('../util/FcmListenerLite')(client, DiscordTools.getGuild(interaction.guildId), prevHoster);
        }
    }
    else {
        require('../util/FcmListenerLite')(client, DiscordTools.getGuild(interaction.guildId), steamId);

        const rustplus = client.rustplusInstances[guildId];
        if (rustplus && rustplus.team.leaderSteamId === steamId) {
            rustplus.updateLeaderRustPlusLiteInstance();
        }
    }

    client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'slashCommandValueChange', {
        id: `${verifyId}`,
        value: `add, ${steamId}, ` +
            `${credentials[steamId].discord_user_id}, ` +
            `${isHoster}, ` +
            `[gcm credentials redacted], ` +
            `${credentials[steamId].issued_date}, ` +
            `${credentials[steamId].expire_date}, ` +
            `[rustplus auth token ${rawAuthToken ? 'set' : 'not set'}]`
    }));

    let str = client.intlGet(interaction.guildId, 'credentialsAddedSuccessfully', { steamId: steamId });
    if (tokenError) str += `\nThe Rust+ auth token was not saved: ${tokenError}`;
    await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(tokenError ? 1 : 0, str));
    client.log(client.intlGet(null, 'infoCap'), str);
}

async function removeCredentials(client, interaction, verifyId) {
    const guildId = interaction.guildId;
    const credentials = InstanceUtils.readCredentialsFile(guildId);
    let steamId = interaction.options.getString('steam_id');

    if (steamId && (steamId in credentials) && credentials[steamId].discord_user_id !== interaction.member.user.id) {
        if (Config.discord.needAdminPrivileges && !client.isAdministrator(interaction)) {
            const str = client.intlGet(interaction.guildId, 'missingPermission');
            client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
            client.log(client.intlGet(null, 'warningCap'), str);
            return;
        }
    }

    if (!steamId) {
        for (const credential of Object.keys(credentials)) {
            if (credential === 'hoster') continue;

            if (credentials[credential].discord_user_id === interaction.member.user.id) {
                steamId = credential;
                break;
            }
        }
    }

    if (!(steamId in credentials)) {
        const str = client.intlGet(guildId, 'credentialsDoNotExist', {
            steamId: steamId ? steamId : client.intlGet(guildId, 'unknown')
        });
        await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
        client.log(client.intlGet(null, 'warningCap'), str);
        return;
    }

    if (steamId === credentials.hoster) {
        if (client.fcmListeners[guildId]) {
            client.fcmListeners[guildId].destroy();
        }
        delete client.fcmListeners[guildId];
        credentials.hoster = null;
    }
    else {
        if (client.fcmListenersLite[guildId][steamId]) {
            client.fcmListenersLite[guildId][steamId].destroy();
        }
        delete client.fcmListenersLite[guildId][steamId];
    }

    delete credentials[steamId];
    /* The kept Rust+ web app sign-in of this account (rustplus_browser), if any. */
    require('../util/webAppLogin.js').removeProfile(steamId);
    InstanceUtils.writeCredentialsFile(guildId, credentials);

    if (Client.ha && typeof Client.ha.removeAccountDiscovery === 'function') {
        Client.ha.removeAccountDiscovery(steamId);
    }

    client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'slashCommandValueChange', {
        id: `${verifyId}`,
        value: `remove, ${steamId}`
    }));

    const str = client.intlGet(guildId, 'credentialsRemovedSuccessfully', { steamId: steamId });
    await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(0, str));
    client.log(client.intlGet(null, 'infoCap'), str);
}

async function showCredentials(client, interaction, verifyId) {
    client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'slashCommandValueChange', {
        id: `${verifyId}`,
        value: `show`
    }));

    await DiscordMessages.sendCredentialsShowMessage(interaction);
}

async function setHosterCredentials(client, interaction, verifyId) {
    const guildId = interaction.guildId;
    const credentials = InstanceUtils.readCredentialsFile(guildId);
    let steamId = interaction.options.getString('steam_id');

    if (Config.discord.needAdminPrivileges && !client.isAdministrator(interaction)) {
        const str = client.intlGet(interaction.guildId, 'missingPermission');
        client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
        client.log(client.intlGet(null, 'warningCap'), str);
        return;
    }

    if (!steamId) {
        steamId = Object.keys(credentials).find(e => credentials[e] &&
            credentials[e].discord_user_id === interaction.member.user.id);
    }

    if (!(steamId in credentials)) {
        const str = client.intlGet(guildId, 'credentialsDoNotExist', {
            steamId: steamId ? steamId : client.intlGet(guildId, 'unknown')
        });
        await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
        client.log(client.intlGet(null, 'warningCap'), str);
        return;
    }

    const prevHoster = credentials.hoster;
    credentials.hoster = steamId;
    InstanceUtils.writeCredentialsFile(guildId, credentials);

    const instance = client.getInstance(guildId);
    const rustplus = client.rustplusInstances[guildId];
    if (rustplus) {
        instance.activeServer = null;
        client.setInstance(guildId, instance);
        client.resetRustplusVariables(guildId);
        rustplus.disconnect();
        delete client.rustplusInstances[guildId];
        await DiscordMessages.sendServerMessage(guildId, rustplus.serverId);
    }

    require('../util/FcmListener')(client, DiscordTools.getGuild(interaction.guildId));
    if (prevHoster !== null) {
        require('../util/FcmListenerLite')(client, DiscordTools.getGuild(interaction.guildId), prevHoster);
    }

    client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'slashCommandValueChange', {
        id: `${verifyId}`,
        value: `setHoster, ${steamId}`
    }));

    const str = client.intlGet(guildId, 'credentialsSetHosterSuccessfully', { steamId: steamId });
    await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(0, str));
    client.log(client.intlGet(null, 'infoCap'), str);
}

async function setTokenCredentials(client, interaction, verifyId) {
    const guildId = interaction.guildId;
    const credentials = InstanceUtils.readCredentialsFile(guildId);
    let steamId = interaction.options.getString('steam_id');

    if (!steamId) {
        steamId = Object.keys(credentials).find(e => e !== 'hoster' && credentials[e] &&
            credentials[e].discord_user_id === interaction.member.user.id);
    }

    if (!steamId || steamId === 'hoster' || !(steamId in credentials)) {
        const str = client.intlGet(guildId, 'credentialsDoNotExist', {
            steamId: steamId ? steamId : client.intlGet(guildId, 'unknown')
        });
        await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
        client.log(client.intlGet(null, 'warningCap'), str);
        return;
    }

    if (credentials[steamId].discord_user_id !== interaction.member.user.id) {
        if (Config.discord.needAdminPrivileges && !client.isAdministrator(interaction)) {
            const str = client.intlGet(guildId, 'missingPermission');
            await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
            client.log(client.intlGet(null, 'warningCap'), str);
            return;
        }
    }

    const saved = AuthTokens.saveAuthToken(client, guildId, steamId, interaction.options.getString('rustplus_auth_token'));
    if (!saved.ok) {
        await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, saved.error));
        client.log(client.intlGet(null, 'warningCap'), saved.error);
        return;
    }

    client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'slashCommandValueChange', {
        id: `${verifyId}`,
        value: `setToken, ${steamId}, [rustplus auth token redacted]`
    }));

    const str = client.intlGet(guildId, 'credentialsTokenSavedSuccessfully', {
        steamId: steamId,
        date: saved.expiresAt ? new Date(saved.expiresAt * 1000).toISOString().slice(0, 10) : '-'
    });
    await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(0, str));
    client.log(client.intlGet(null, 'infoCap'), str);
}

/* Turn automatic token renewal off for the member's own Rust+ accounts (deletes the Steam refresh token). */
async function stopAutoRenew(client, interaction) {
    const guildId = interaction.guildId;
    const credentials = InstanceUtils.readCredentialsFile(guildId);
    const own = Object.keys(credentials).filter(e => e !== 'hoster' && credentials[e] &&
        credentials[e].discord_user_id === interaction.member.user.id);
    const stopped = own.filter(steamId => TokenRenewal.disable(guildId, steamId));

    const str = stopped.length > 0
        ? client.intlGet(guildId, 'credentialsAutoRenewStopped', { steamIds: stopped.join(', ') })
        : client.intlGet(guildId, 'credentialsAutoRenewNotOn');
    await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(stopped.length > 0 ? 0 : 1, str));
    client.log(client.intlGet(null, 'infoCap'), str);
}
