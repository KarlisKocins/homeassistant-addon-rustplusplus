/*
	Copyright (C) 2026 rustplusplus contributors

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

/*
	/notify: personal alerts by direct message (see util/personalAlerts.js).
	Every answer is ephemeral and every subscription belongs to the member who made it.
*/

const Builder = require('@discordjs/builders');
const Discord = require('discord.js');

const PersonalAlerts = require('../util/personalAlerts.js');

const STEAM_ID = /^\d{17}$/;

/* An alarm by id or (case-insensitive) name, on the connected server first. */
function findAlarm(instance, rustplus, query) {
	const text = `${query}`.trim().toLowerCase();
	const serverIds = Object.keys(instance.serverList);
	if (rustplus && rustplus.serverId) {
		serverIds.sort((a, b) => (b === rustplus.serverId) - (a === rustplus.serverId));
	}
	for (const serverId of serverIds) {
		const alarms = instance.serverList[serverId].alarms || {};
		if (alarms[text]) return { serverId, entityId: text, alarm: alarms[text] };
		for (const [entityId, alarm] of Object.entries(alarms)) {
			if (`${alarm.name}`.trim().toLowerCase() === text) return { serverId, entityId, alarm };
		}
	}
	return null;
}

function describe(client, guildId, instance, s) {
	const intl = (key, vars) => client.intlGet(guildId, key, vars);
	if (s.type === 'alarm') {
		const server = instance.serverList[s.serverId];
		const alarm = server && server.alarms ? server.alarms[s.entityId] : null;
		return `🚨 ${alarm ? alarm.name : s.entityId}${s.onlyWhenOffline ? ` (${intl('notifyOnlyOffline')})` : ''}`;
	}
	if (s.type === 'player') return `🟢 ${s.name || s.steamId}`;
	if (s.type === 'upkeep') return `🪵 ${intl('notifyUpkeepBelow', { hours: s.hours })}`;
	return `${s.type}`;
}

module.exports = {
	name: 'notify',

	getData(client, guildId) {
		const intl = (key) => client.intlGet(guildId, key);
		return new Builder.SlashCommandBuilder()
			.setName('notify')
			.setDescription(intl('commandsNotifyDesc'))
			.addSubcommand(sub => sub
				.setName('alarm')
				.setDescription(intl('commandsNotifyAlarmDesc'))
				.addStringOption(option => option
					.setName('alarm')
					.setDescription(intl('commandsNotifyAlarmAlarmDesc'))
					.setRequired(true))
				.addBooleanOption(option => option
					.setName('only_when_offline')
					.setDescription(intl('commandsNotifyOnlyOfflineDesc'))
					.setRequired(false)))
			.addSubcommand(sub => sub
				.setName('player')
				.setDescription(intl('commandsNotifyPlayerDesc'))
				.addStringOption(option => option
					.setName('player')
					.setDescription(intl('commandsNotifyPlayerPlayerDesc'))
					.setRequired(true)))
			.addSubcommand(sub => sub
				.setName('upkeep')
				.setDescription(intl('commandsNotifyUpkeepDesc'))
				.addIntegerOption(option => option
					.setName('hours')
					.setDescription(intl('commandsNotifyHoursDesc'))
					.setMinValue(1)
					.setMaxValue(168)
					.setRequired(true)))
			.addSubcommand(sub => sub
				.setName('link')
				.setDescription(intl('commandsNotifyLinkDesc'))
				.addStringOption(option => option
					.setName('steamid')
					.setDescription(intl('commandsNotifySteamIdDesc'))
					.setRequired(true)))
			.addSubcommand(sub => sub
				.setName('list')
				.setDescription(intl('commandsNotifyListDesc')))
			.addSubcommand(sub => sub
				.setName('remove')
				.setDescription(intl('commandsNotifyRemoveDesc'))
				.addIntegerOption(option => option
					.setName('id')
					.setDescription(intl('commandsNotifyIdDesc'))
					.setMinValue(1)
					.setRequired(true)));
	},

	async execute(client, interaction) {
		const guildId = interaction.guildId;
		const instance = client.getInstance(guildId);
		const rustplus = client.rustplusInstances[guildId];
		const intl = (key, vars) => client.intlGet(guildId, key, vars);
		const userId = interaction.user.id;

		const verifyId = Math.floor(100000 + Math.random() * 900000);
		client.logInteraction(interaction, verifyId, 'slashCommand');

		if (!await client.validatePermissions(interaction)) return;
		await interaction.deferReply({ flags: Discord.MessageFlags.Ephemeral });

		const sub = interaction.options.getSubcommand();
		let answer = '';

		if (sub === 'alarm') {
			const found = findAlarm(instance, rustplus, interaction.options.getString('alarm'));
			if (!found) {
				answer = intl('notifyAlarmNotFound');
			}
			else {
				const onlyWhenOffline = Boolean(interaction.options.getBoolean('only_when_offline'));
				const result = PersonalAlerts.add(instance, {
					userId, type: 'alarm', serverId: found.serverId, entityId: `${found.entityId}`, onlyWhenOffline
				});
				answer = result.error ? intl('notifyLimit', { max: PersonalAlerts.MAX_PER_USER }) :
					intl('notifyAlarmAdded', { name: found.alarm.name });
				if (!result.error && onlyWhenOffline &&
					!PersonalAlerts.linkedSteamId(instance, readCredentials(guildId), userId)) {
					answer += `\n${intl('notifyNeedsLink')}`;
				}
			}
		}
		else if (sub === 'player') {
			const value = interaction.options.getString('player').trim();
			const bySteamId = STEAM_ID.test(value);
			const result = PersonalAlerts.add(instance, {
				userId, type: 'player', steamId: bySteamId ? value : undefined, name: bySteamId ? undefined : value
			});
			answer = result.error ? intl('notifyLimit', { max: PersonalAlerts.MAX_PER_USER }) :
				intl('notifyPlayerAdded', { name: value });
		}
		else if (sub === 'upkeep') {
			const hours = interaction.options.getInteger('hours');
			/* One upkeep threshold per member: a new one replaces the old. */
			for (const s of PersonalAlerts.list(instance).filter(x => x.userId === userId && x.type === 'upkeep')) {
				PersonalAlerts.remove(instance, userId, s.id);
			}
			const result = PersonalAlerts.add(instance, { userId, type: 'upkeep', hours });
			answer = result.error ? intl('notifyLimit', { max: PersonalAlerts.MAX_PER_USER }) :
				intl('notifyUpkeepAdded', { hours });
		}
		else if (sub === 'link') {
			const steamId = interaction.options.getString('steamid').trim();
			if (!STEAM_ID.test(steamId)) {
				answer = intl('notifyBadSteamId');
			}
			else {
				instance.notifyLinks = instance.notifyLinks || {};
				instance.notifyLinks[userId] = steamId;
				answer = intl('notifyLinked', { steamId });
			}
		}
		else if (sub === 'list') {
			const mine = PersonalAlerts.list(instance).filter(s => s.userId === userId);
			answer = mine.length === 0 ? intl('notifyNone') :
				`${intl('notifyYours')}\n${mine.map(s => `\`${s.id}\` ${describe(client, guildId, instance, s)}`).join('\n')}`;
		}
		else if (sub === 'remove') {
			const id = interaction.options.getInteger('id');
			answer = PersonalAlerts.remove(instance, userId, id) ? intl('notifyRemoved', { id }) :
				intl('notifyNotFound', { id });
		}

		if (sub !== 'list') client.setInstance(guildId, instance);

		client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'slashCommandValueChange', {
			id: `${verifyId}`,
			value: `notify ${sub}`
		}));

		await client.interactionEditReply(interaction, { content: answer.slice(0, 2000) });
	},

	findAlarm: findAlarm
};

function readCredentials(guildId) {
	try {
		return require('../util/instanceUtils.js').readCredentialsFile(guildId);
	}
	catch (e) {
		return {};
	}
}
