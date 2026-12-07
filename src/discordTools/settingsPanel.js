/*
    The #settings channel as three Components V2 panels (General, Notifications and alarms,
    BattleMetrics) instead of 18 messages with header images.

    The rows reuse the existing buttons and select menus (same customIds), so the existing button
    and select menu handlers keep working. Those handlers answer with only their own row, which
    suited the old one-setting-per-message layout. On a panel, `interceptPanelAnswer` replaces that
    answer with the whole panel, re-rendered from the new settings.
*/

const Discord = require('discord.js');

const DiscordButtons = require('./discordButtons.js');
const DiscordSelectMenus = require('./discordSelectMenus.js');

const ACCENT = 0x861C0C;

function separator() {
    return new Discord.SeparatorBuilder().setDivider(false).setSpacing(Discord.SeparatorSpacingSize.Small);
}

/* A setting: a title (and an optional note in small text) followed by its row(s) of controls. */
function addSetting(container, title, rows, note = null) {
    container.addTextDisplayComponents(new Discord.TextDisplayBuilder()
        .setContent(note ? `**${title}**\n-# ${note}` : `**${title}**`));
    for (const row of Array.isArray(rows) ? rows : [rows]) container.addActionRowComponents(row);
}

function payload(container) {
    return {
        components: [container],
        flags: Discord.MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] }
    };
}

/* The three settings panels for a guild, as message payloads. */
function build(client, guildId) {
    const intl = (key, vars) => client.intlGet(guildId, key, vars);
    const instance = client.getInstance(guildId);
    const settings = instance.generalSettings;

    const lastChange = instance.settingsLastChange && instance.settingsLastChange.userId ?
        `\n-# ${intl('settingsLastChange', {
            user: `<@${instance.settingsLastChange.userId}>`,
            time: `<t:${Math.floor(instance.settingsLastChange.at / 1000)}:R>`
        })}` : '';

    const general = new Discord.ContainerBuilder().setAccentColor(ACCENT)
        .addTextDisplayComponents(new Discord.TextDisplayBuilder()
            .setContent(`## ⚙️ ${intl('settingsGeneralTitle')}${lastChange}`));
    addSetting(general, intl('selectLanguageSetting'),
        DiscordSelectMenus.getLanguageSelectMenu(guildId, settings.language), intl('selectLanguageExtendSetting'));
    addSetting(general, intl('selectInGamePrefixSetting'), DiscordSelectMenus.getPrefixSelectMenu(guildId, settings.prefix));
    addSetting(general, intl('selectTrademarkSetting'), DiscordSelectMenus.getTrademarkSelectMenu(guildId, settings.trademark));
    addSetting(general, intl('commandDelaySetting'),
        DiscordSelectMenus.getCommandDelaySelectMenu(guildId, settings.commandDelay));
    addSetting(general, intl('commandsVoiceGenderDesc'),
        DiscordSelectMenus.getVoiceGenderSelectMenu(guildId, settings.voiceGender));
    general.addSeparatorComponents(separator());
    addSetting(general, intl('shouldCommandsEnabledSetting'),
        DiscordButtons.getInGameCommandsEnabledButton(guildId, settings.inGameCommandsEnabled));
    addSetting(general, intl('shouldBotBeMutedSetting'),
        DiscordButtons.getBotMutedInGameButton(guildId, settings.muteInGameBotMessages));
    addSetting(general, intl('shouldLeaderCommandEnabledSetting'),
        DiscordButtons.getLeaderCommandEnabledButton(guildId, settings.leaderCommandEnabled));
    addSetting(general, intl('shouldLeaderCommandOnlyForPairedSetting'),
        DiscordButtons.getLeaderCommandOnlyForPairedButton(guildId, settings.leaderCommandOnlyForPaired));

    const notifications = new Discord.ContainerBuilder().setAccentColor(ACCENT)
        .addTextDisplayComponents(new Discord.TextDisplayBuilder()
            .setContent(`## 🔔 ${intl('settingsNotificationsTitle')}`));
    addSetting(notifications, intl('inGameTeamNotificationsSetting'),
        DiscordButtons.getInGameTeammateNotificationsButtons(guildId));
    addSetting(notifications, intl('shouldSmartAlarmNotifyNotConnectedSetting'),
        DiscordButtons.getFcmAlarmNotificationButtons(guildId, settings.fcmAlarmNotificationEnabled,
            settings.fcmAlarmNotificationEveryone), intl('smartAlarmNotifyExtendSetting'));
    addSetting(notifications, intl('shouldSmartAlarmsNotifyInGameSetting'),
        DiscordButtons.getSmartAlarmNotifyInGameButton(guildId, settings.smartAlarmNotifyInGame));
    addSetting(notifications, intl('shouldSmartAlarmsPlaySirenInVoiceSetting'),
        DiscordButtons.getSmartAlarmVoiceSirenButton(guildId, settings.smartAlarmVoiceSiren),
        intl('smartAlarmVoiceSirenExtendSetting'));
    addSetting(notifications, intl('shouldSmartSwitchNotifyInGameWhenChangedFromDiscord'),
        DiscordButtons.getSmartSwitchNotifyInGameWhenChangedFromDiscordButton(guildId,
            settings.smartSwitchNotifyInGameWhenChangedFromDiscord));
    addSetting(notifications, intl('mapWipeDetectedNotifySetting', { group: '@everyone' }),
        DiscordButtons.getMapWipeNotifyEveryoneButton(settings.mapWipeNotifyEveryone));

    const battlemetrics = new Discord.ContainerBuilder().setAccentColor(ACCENT)
        .addTextDisplayComponents(new Discord.TextDisplayBuilder()
            .setContent(`## 📊 ${intl('settingsBattlemetricsTitle')}\n-# ${intl('settingsBattlemetricsNote')}`));
    addSetting(battlemetrics, intl('displayInformationBattlemetricsAllOnlinePlayers'),
        DiscordButtons.getDisplayInformationBattlemetricsAllOnlinePlayersButton(guildId,
            settings.displayInformationBattlemetricsAllOnlinePlayers));
    addSetting(battlemetrics, intl('subscribeToChangesBattlemetrics'),
        DiscordButtons.getSubscribeToChangesBattlemetricsButtons(guildId));

    return [payload(general), payload(notifications), payload(battlemetrics)];
}

function isSettingsPanel(instance, interaction) {
    const ids = Array.isArray(instance.settingsPanelMessageIds) ? instance.settingsPanelMessageIds : [];
    return Boolean(interaction.message && ids.includes(interaction.message.id));
}

/*
    For a button or select menu used on a settings panel: answer with the whole panel the control
    is on, rendered after the handler changed the setting, and remember who changed it.
*/
function interceptPanelAnswer(client, guildId, interaction) {
    const instance = client.getInstance(guildId);
    if (!isSettingsPanel(instance, interaction)) return;

    instance.settingsLastChange = { userId: interaction.user ? interaction.user.id : null, at: Date.now() };
    client.setInstance(guildId, instance);

    const panelFor = () => {
        const panels = build(client, guildId);
        const needle = `"custom_id":${JSON.stringify(interaction.customId)}`;
        const own = panels.find(p => JSON.stringify(p.components[0].toJSON()).includes(needle));
        const index = instance.settingsPanelMessageIds.indexOf(interaction.message.id);
        return own || panels[index] || panels[0];
    };
    const update = interaction.update.bind(interaction);
    const editReply = interaction.editReply.bind(interaction);
    interaction.update = () => update(panelFor());
    interaction.editReply = () => editReply(panelFor());

    /* The "last changed by" line is on the first panel: refresh it when another panel was used. */
    const first = instance.settingsPanelMessageIds[0];
    if (first && first !== interaction.message.id) {
        setTimeout(() => {
            const DiscordMessages = require('./discordMessages.js');
            DiscordMessages.sendMessage(guildId, build(client, guildId)[0], first, instance.channelId.settings)
                .catch(() => { });
        }, 1000);
    }
}

/* Count every component, nested ones included (Discord allows 40 per message). */
function countComponents(json) {
    let count = 0;
    const walk = (component) => {
        count += 1;
        for (const child of component.components || []) walk(child);
        if (component.accessory) walk(component.accessory);
    };
    walk(json);
    return count;
}

module.exports = { build, isSettingsPanel, interceptPanelAnswer, countComponents };
