/*
    The bot's Discord layout: three categories (Control, Feeds, Admin) and which channel goes where.

    Control: panels people press (Base HQ and map, switches, alarms, storage monitors, commands).
    Feeds:   things the bot posts on its own (team chat, activity, trackers).
    Admin:   setup (servers, settings, debug).

    Layout version 1 was a single "rustplusplus" category with plain channel names. Version 2 is
    this layout. Existing guilds are moved over once: the old category becomes Control (same id),
    and each channel keeps its id and messages but gets the new name, topic and category.
*/

const LAYOUT_VERSION = 2;

const LEGACY_CATEGORY_NAME = 'rustplusplus';

/* key is the instance.channelId field that stores the category id. 'category' stays the Control
   category so code and saved instances that only know about one category keep working. */
const CATEGORIES = [
    { key: 'category', group: 'control', name: '🎮 Rust+ Control' },
    { key: 'categoryFeeds', group: 'feeds', name: '📡 Rust+ Feeds' },
    { key: 'categoryAdmin', group: 'admin', name: '🛠️ Rust+ Admin' }
];

const CATEGORY_KEYS = CATEGORIES.map(c => c.key);

/* Order here is the order channels are created in. nameKey is the language key of the
   channel's (translated) base name, topicKey the language key of its channel topic. */
const CHANNELS = [
    { idName: 'information', group: 'control', emoji: '🏠', nameKey: 'channelNameInformation' },
    { idName: 'commands', group: 'control', emoji: '⌨️', nameKey: 'channelNameCommands', write: true },
    { idName: 'switches', group: 'control', emoji: '🔌', nameKey: 'channelNameSwitches' },
    { idName: 'switchGroups', group: 'control', emoji: '🧩', nameKey: 'channelNameSwitchGroups' },
    { idName: 'alarms', group: 'control', emoji: '🚨', nameKey: 'channelNameAlarms' },
    { idName: 'storageMonitors', group: 'control', emoji: '📦', nameKey: 'channelNameStorageMonitors' },
    { idName: 'teamchat', group: 'feeds', emoji: '💬', nameKey: 'channelNameTeamchat', write: true },
    { idName: 'activity', group: 'feeds', emoji: '📰', nameKey: 'channelNameActivity' },
    { idName: 'cameraAlerts', group: 'feeds', emoji: '📷', nameKey: 'channelNameCameraAlerts' },
    { idName: 'trackers', group: 'feeds', emoji: '🎯', nameKey: 'channelNameTrackers' },
    { idName: 'servers', group: 'admin', emoji: '🖥️', nameKey: 'channelNameServers' },
    { idName: 'settings', group: 'admin', emoji: '⚙️', nameKey: 'channelNameSettings' },
    { idName: 'debugMapMarkers', group: 'admin', emoji: '🐞', nameKey: 'channelNameDebugMapMarkers', debug: true }
].map(c => ({ ...c, write: c.write === true, debug: c.debug === true, topicKey: topicKeyFor(c.nameKey) }));

function topicKeyFor(nameKey) {
    return nameKey.replace(/^channelName/, 'channelTopic');
}

/**
 * Turn a channel base name into Discord-style kebab case: "storageMonitors" -> "storage-monitors",
 * "팀 채팅" -> "팀-채팅". Letters outside A-Z are kept as they are.
 */
function toKebab(name) {
    return String(name ?? '')
        .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
        .replace(/[\s_]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '')
        .toLocaleLowerCase();
}

/** The full channel name: emoji, a "・" separator and the kebab-case base name. */
function channelName(emoji, baseName) {
    return `${emoji}・${toKebab(baseName)}`;
}

function categoryForGroup(group) {
    return CATEGORIES.find(c => c.group === group);
}

/** The channels to set up, leaving out debug channels unless debug logging is on. */
function channelsFor({ debug = false } = {}) {
    return CHANNELS.filter(c => debug || !c.debug);
}

function isCategoryKey(key) {
    return CATEGORY_KEYS.includes(key);
}

/** True while a guild still needs the one-time move to this layout. */
function needsMigration(instance) {
    return !instance || !(instance.channelLayoutVersion >= LAYOUT_VERSION);
}

/** The ids of every bot category stored in the instance, Control first. */
function categoryIds(instance) {
    const ids = [];
    for (const key of CATEGORY_KEYS) {
        const id = instance?.channelId?.[key];
        if (id) ids.push(id);
    }
    return ids;
}

module.exports = {
    LAYOUT_VERSION,
    LEGACY_CATEGORY_NAME,
    CATEGORIES,
    CATEGORY_KEYS,
    CHANNELS,
    toKebab,
    channelName,
    categoryForGroup,
    channelsFor,
    isCategoryKey,
    needsMigration,
    categoryIds
};
