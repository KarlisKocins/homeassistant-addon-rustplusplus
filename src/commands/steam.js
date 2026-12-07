/*
    /steam player:<SteamID, profile link or custom URL name>

    Looks a player up with the Steam Web API (steam_api_key): name, whether they are playing Rust
    right now, Rust hours, account age and bans. Parts a private profile hides are shown as hidden.
    The answer is only shown to the member who asked.
*/

const Builder = require('@discordjs/builders');

const Constants = require('../util/constants.js');
const DiscordEmbeds = require('../discordTools/discordEmbeds.js');
const SteamApi = require('../util/steamApi.js');

function hours(minutes) {
    return Math.round(minutes / 6) / 10;
}

/* The embed for a lookup result. Exported for tests. */
function buildLookupEmbed(client, guildId, result, now = Date.now()) {
    const intl = (key, vars) => client.intlGet(guildId, key, vars);
    const { summary, bans, playtime } = result;
    const hidden = intl('steamHidden');

    const presence = SteamApi.presenceOf(summary);
    const status = {
        rust: `${Constants.ONLINE_EMOJI} ${intl('steamPresenceRust')}`,
        online: `:yellow_circle: ${intl('steamPresenceOnline')}`,
        offline: `${Constants.OFFLINE_EMOJI} ${intl('steamPresenceOffline')}`,
        unknown: `${Constants.NOT_FOUND_EMOJI} ${intl('steamPresenceUnknown')}`
    }[presence];

    let rust = hidden;
    if (playtime && playtime.owned) {
        rust = intl('steamRustHours', { total: hours(playtime.total), twoWeeks: hours(playtime.twoWeeks) });
    }
    else if (playtime && !playtime.owned) {
        rust = intl('steamRustNotOwned');
    }

    const created = summary.createdAt ? `<t:${summary.createdAt}:D> (<t:${summary.createdAt}:R>)` : hidden;

    let banText = hidden;
    let color = Constants.COLOR_DEFAULT;
    if (bans) {
        const parts = [];
        if (bans.vacBans > 0) parts.push(intl('steamVacBans', { count: bans.vacBans }));
        if (bans.gameBans > 0) parts.push(intl('steamGameBans', { count: bans.gameBans }));
        if (bans.communityBanned) parts.push(intl('steamCommunityBanned'));
        if (bans.tradeBanned) parts.push(intl('steamTradeBanned'));
        if (parts.length > 0 && bans.daysSinceLastBan !== null) {
            parts.push(intl('steamDaysSinceBan', { days: bans.daysSinceLastBan }));
        }
        banText = parts.length > 0 ? parts.join(', ') : intl('steamNoBans');
        if (bans.vacBans > 0 || bans.gameBans > 0) color = Constants.COLOR_INACTIVE;
    }

    const fields = [
        { name: intl('status'), value: status, inline: true },
        { name: intl('steamRust'), value: rust, inline: true },
        { name: intl('steamAccountCreated'), value: created, inline: true },
        { name: intl('steamBans'), value: banText, inline: false }
    ];
    if (!summary.isPublic) fields.push({ name: '​', value: intl('steamPrivateProfile'), inline: false });

    return DiscordEmbeds.getEmbed({
        title: summary.name || summary.steamId,
        url: summary.profileUrl || `${Constants.STEAM_PROFILES_URL}${summary.steamId}`,
        color: color,
        thumbnail: summary.avatar || '',
        description: `SteamID: \`${summary.steamId}\``,
        fields: fields,
        footer: { text: intl('steamLookupFooter') },
        timestamp: true
    });
}

module.exports = {
    name: 'steam',
    buildLookupEmbed,

    getData(client, guildId) {
        return new Builder.SlashCommandBuilder()
            .setName('steam')
            .setDescription(client.intlGet(guildId, 'commandsSteamDesc'))
            .addStringOption(option => option
                .setName('player')
                .setDescription(client.intlGet(guildId, 'commandsSteamPlayerDesc'))
                .setMaxLength(200)
                .setRequired(true));
    },

    async execute(client, interaction) {
        const guildId = interaction.guildId;
        const verifyId = Math.floor(100000 + Math.random() * 900000);
        client.logInteraction(interaction, verifyId, 'slashCommand');

        if (!await client.validatePermissions(interaction)) return;

        if (!SteamApi.isApiKeyConfigured()) {
            const str = client.intlGet(guildId, 'steamApiKeyRequired');
            await client.interactionReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
            return;
        }

        await interaction.deferReply({ ephemeral: true });
        const input = interaction.options.getString('player');

        try {
            const steamId = await SteamApi.resolvePlayer(input);
            const result = steamId ? await SteamApi.lookupPlayer(steamId) : null;
            if (!result) {
                const str = client.intlGet(guildId, 'steamPlayerNotFound', { player: `${input}`.slice(0, 100) });
                await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
                return;
            }
            await client.interactionEditReply(interaction, { embeds: [buildLookupEmbed(client, guildId, result)] });
            client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'slashCommandValueChange', {
                id: `${verifyId}`,
                value: `steam ${steamId}`
            }));
        }
        catch (e) {
            const str = client.intlGet(guildId, 'steamApiFailed', { error: e.message });
            client.log(client.intlGet(null, 'warningCap'), `/steam: ${e.message}`, 'warn');
            await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
        }
    }
};
