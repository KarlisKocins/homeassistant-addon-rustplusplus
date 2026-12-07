/*
    Raid incidents, personal alerts, alarm modes and the Oil Rig countdown (node --test).
*/

const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert');
const Path = require('node:path');

const RaidIncident = require('../src/util/raidIncident.js');
const PersonalAlerts = require('../src/util/personalAlerts.js');
const RigTimer = require('../src/util/rigTimer.js');
const AlarmModes = require('../src/util/alarmModes.js');

/* ------------------------------------------------------------ stand-ins for the bot */

const sent = { activity: [], trigger: [], cards: [], lines: [], inGame: [], dms: [], ha: [] };
let instance = null;

function stubModule(path, exports) {
    const resolved = require.resolve(path);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}

function fakeChannel(id) {
    return {
        id,
        send: async (content) => {
            if (content.embeds && content.content !== undefined && id === 'activity') {
                sent.cards.push(content);
                return {
                    id: 'card-1',
                    startThread: async () => fakeChannel('thread-1'),
                    edit: async () => { }
                };
            }
            sent.lines.push({ channel: id, content });
            return { id: `m${sent.lines.length}` };
        },
        messages: { fetch: async () => ({ edit: async () => { } }) },
        setArchived: async () => { sent.lines.push({ channel: id, archived: true }); }
    };
}

const client = {
    log() { },
    intlGet: (g, key, vars) => vars ? `${key} ${JSON.stringify(vars)}` : key,
    getInstance: () => instance,
    setInstance: () => { },
    rustplusInstances: {},
    channels: { fetch: async (id) => fakeChannel(id) },
    users: { fetch: async (id) => ({ send: async (c) => sent.dms.push({ id, text: c.content }) }) },
    items: { getName: (id) => `item${id}` }
};

const indexPath = Path.join(__dirname, '..', 'index.js');
require.cache[indexPath] = {
    id: indexPath, filename: indexPath, loaded: true,
    exports: {
        client,
        ha: {
            publishState: (s, e, state) => sent.ha.push(state),
            publishEvent: () => { }
        }
    }
};
stubModule('../src/discordTools/discordMessages.js', {
    sendActivityNotificationMessage: async (g, s, color, text) => sent.activity.push(text),
    sendSmartAlarmTriggerMessage: async (g, s, e) => sent.trigger.push(e),
    sendSmartAlarmMessage: async () => { },
    sendMessage: async () => { }
});
stubModule('../src/discordTools/discordVoice.js', { playAlarmSiren: () => true });
stubModule('../src/util/instanceUtils.js', { readCredentialsFile: () => ({}) });

const AlarmTriggerHandler = require('../src/handlers/alarmTriggerHandler.js');
const PersonalAlertSender = require('../src/discordTools/personalAlertSender.js');
const Notify = require('../src/commands/notify.js');
const Rig = require('../src/textCommands/rig.js');

function freshInstance(mode) {
    return {
        generalSettings: { smartAlarmNotifyInGame: true, smartAlarmVoiceSiren: false },
        channelId: { activity: 'activity', alarms: 'alarms' },
        notifySubscriptions: [],
        notifyLinks: {},
        serverList: {
            s1: {
                title: 'Test server',
                alarms: {
                    100: { name: 'Core', message: 'raid', location: 'K12', everyone: false, active: false, mode },
                    200: { name: 'Rig RF', message: 'rig', location: null, everyone: false, active: false, mode: 'rig' }
                },
                storageMonitors: { 300: { name: 'Loot box' } },
                switchGroups: {},
                incident: null,
                incidentHistory: []
            }
        }
    };
}

function fakeRustplus() {
    return {
        guildId: 'g1',
        serverId: 's1',
        server: '1.2.3.4',
        port: 28082,
        currentAlarmTimeouts: {},
        storageMonitors: {
            300: { capacity: 30, items: [{ itemId: -932201673, quantity: 1000, itemIsBlueprint: false }] }
        },
        team: { players: [] },
        log() { },
        sendInGameMessage: (text) => sent.inGame.push(text)
    };
}

/* The HA pulse timer would keep the test process alive for 10 s. */
function clearTimers(rustplus) {
    for (const timeout of Object.values(rustplus.currentAlarmTimeouts)) clearTimeout(timeout);
}

beforeEach(() => {
    for (const list of Object.values(sent)) list.length = 0;
    PersonalAlertSender.reset();
});

/* ------------------------------------------------------------ raid incident state */

describe('raidIncident', () => {
    test('losses only count decreases and skip blueprints', () => {
        const before = RaidIncident.itemsMap([
            { itemId: 1, quantity: 10 }, { itemId: 2, quantity: 5 }, { itemId: 3, quantity: 1, itemIsBlueprint: true }]);
        assert.deepStrictEqual(before, { 1: 10, 2: 5 });
        assert.deepStrictEqual(RaidIncident.losses(before, { 1: 4, 2: 9 }), { 1: 6 });
    });

    test('repeat triggers, responders and batched losses', () => {
        const t0 = 1_000_000;
        const incident = RaidIncident.open('100', { name: 'Core' }, t0,
            { 300: { name: 'Box', items: { 1: 100 } } });
        assert.strictEqual(RaidIncident.recordTrigger(incident, '100', { name: 'Core' }, t0 + 1000), 2);
        assert.strictEqual(RaidIncident.addResponder(incident, 'u1', 'Ann', t0), true);
        assert.strictEqual(RaidIncident.addResponder(incident, 'u1', 'Ann', t0), false);

        RaidIncident.recordStorage(incident, '300', 'Box', [{ itemId: 1, quantity: 70 }]);
        RaidIncident.recordStorage(incident, '300', 'Box', [{ itemId: 1, quantity: 40 }]);
        assert.deepStrictEqual(RaidIncident.takeLosses(incident, t0 + 10_000), [], 'not before the flush interval');
        const batch = RaidIncident.takeLosses(incident, t0 + RaidIncident.FLUSH_MS);
        assert.deepStrictEqual(batch, [{ entityId: '300', name: 'Box', items: { 1: 60 } }]);
        assert.deepStrictEqual(RaidIncident.takeLosses(incident, t0 + 3 * RaidIncident.FLUSH_MS), []);
    });

    test('closes after the quiet time and summarizes, a vanished monitor counts as destroyed', () => {
        const t0 = 2_000_000;
        const incident = RaidIncident.open('100', { name: 'Core' }, t0,
            { 300: { name: 'Box', items: { 1: 100 } }, 301: { name: 'TC', items: { 2: 50 } } });
        RaidIncident.recordTrigger(incident, '100', { name: 'Core' }, t0 + 60_000);
        assert.strictEqual(RaidIncident.shouldClose(incident, t0 + 60_000 + RaidIncident.QUIET_MS - 1), false);
        assert.strictEqual(RaidIncident.shouldClose(incident, t0 + 60_000 + RaidIncident.QUIET_MS), true);

        const summary = RaidIncident.summarize(incident, t0 + 999_999, { 300: { name: 'Box', items: { 1: 30 } } });
        assert.strictEqual(summary.triggers, 2);
        assert.strictEqual(summary.durationMs, 60_000);
        assert.deepStrictEqual(summary.lost, [
            { entityId: '300', name: 'Box', items: { 1: 70 }, gone: false },
            { entityId: '301', name: 'TC', items: { 2: 50 }, gone: true }
        ]);

        let history = [];
        for (let i = 0; i < RaidIncident.HISTORY_MAX + 3; i++) {
            history = RaidIncident.addToHistory(history, RaidIncident.historyEntry(incident, summary));
        }
        assert.strictEqual(history.length, RaidIncident.HISTORY_MAX);
    });
});

/* ------------------------------------------------------------ personal alerts */

describe('personalAlerts', () => {
    test('add de-duplicates and respects the per-member limit', () => {
        const inst = { notifySubscriptions: [] };
        assert.strictEqual(PersonalAlerts.add(inst, { userId: 'u', type: 'player', name: 'Bob' }).added, true);
        assert.strictEqual(PersonalAlerts.add(inst, { userId: 'u', type: 'player', name: 'bob' }).added, false);
        for (let i = 0; i < PersonalAlerts.MAX_PER_USER; i++) {
            PersonalAlerts.add(inst, { userId: 'u', type: 'player', name: `p${i}` });
        }
        assert.strictEqual(PersonalAlerts.add(inst, { userId: 'u', type: 'player', name: 'one more' }).error, 'limit');
        assert.strictEqual(PersonalAlerts.list(inst).length, PersonalAlerts.MAX_PER_USER);
    });

    test('toggleAlarm turns the subscription on and off', () => {
        const inst = { notifySubscriptions: [] };
        assert.strictEqual(PersonalAlerts.toggleAlarm(inst, 'u', 's1', 100), true);
        assert.strictEqual(PersonalAlerts.list(inst).length, 1);
        assert.strictEqual(PersonalAlerts.toggleAlarm(inst, 'u', 's1', '100'), false);
        assert.strictEqual(PersonalAlerts.list(inst).length, 0);
    });

    test('only-when-offline uses the linked Steam ID, then the Rust+ credentials', () => {
        const inst = { notifySubscriptions: [], notifyLinks: {} };
        PersonalAlerts.add(inst, { userId: 'u', type: 'alarm', serverId: 's1', entityId: '100', onlyWhenOffline: true });
        const credentials = { '76561198000000001': { discord_user_id: 'u' } };
        const ctx = (players) => ({
            players,
            steamIdOf: (id) => PersonalAlerts.linkedSteamId(inst, credentials, id),
            sentAt: new Map(),
            now: 1
        });
        const event = { type: 'alarm', serverId: 's1', entityId: '100' };
        assert.strictEqual(PersonalAlerts.matches(inst, event, ctx([{ steamId: '76561198000000001', isOnline: true }])).length, 0);
        assert.strictEqual(PersonalAlerts.matches(inst, event, ctx([{ steamId: '76561198000000001', isOnline: false }])).length, 1);
        inst.notifyLinks.u = '76561198000000002';
        assert.strictEqual(PersonalAlerts.matches(inst, event, ctx([{ steamId: '76561198000000001', isOnline: true }])).length, 1,
            'the /notify link wins over the credentials');
    });

    test('upkeep fires only when crossing the threshold, and is rate limited', () => {
        const inst = { notifySubscriptions: [] };
        PersonalAlerts.add(inst, { userId: 'u', type: 'upkeep', hours: 6 });
        const sentAt = new Map();
        const ctx = { players: [], steamIdOf: () => null, sentAt, now: 10 };
        const at = (hoursLeft, previousHoursLeft) =>
            PersonalAlerts.matches(inst, { type: 'upkeep', serverId: 's1', entityId: '1', hoursLeft, previousHoursLeft }, ctx);
        assert.strictEqual(at(7, 8).length, 0);
        assert.strictEqual(at(5, 5.5).length, 0, 'already below');
        const hit = at(5.9, 6.1);
        assert.strictEqual(hit.length, 1);
        sentAt.set(hit[0].key, 10);
        assert.strictEqual(at(5.9, 6.1).length, 0, 'rate limited');
    });

    test('player alerts match by Steam ID or by name', () => {
        const inst = { notifySubscriptions: [] };
        PersonalAlerts.add(inst, { userId: 'u', type: 'player', name: 'Bob' });
        PersonalAlerts.add(inst, { userId: 'v', type: 'player', steamId: '76561198000000009' });
        const ctx = { players: [], steamIdOf: () => null, sentAt: new Map(), now: 1 };
        assert.deepStrictEqual(PersonalAlerts.matches(inst, { type: 'player', name: ' bob ' }, ctx).map(m => m.subscription.userId), ['u']);
        assert.deepStrictEqual(PersonalAlerts.matches(inst, { type: 'player', steamId: '76561198000000009', name: 'X' }, ctx)
            .map(m => m.subscription.userId), ['v']);
    });

    test('one player reported by two sources gives one alert', () => {
        const inst = { notifySubscriptions: [] };
        PersonalAlerts.add(inst, { userId: 'u', type: 'player', name: 'Bob' });
        const sentAt = new Map();
        const ctx = { players: [], steamIdOf: () => null, sentAt, now: 1 };
        const first = PersonalAlerts.matches(inst, { type: 'player', steamId: '76561198000000009', name: 'Bob' }, ctx);
        sentAt.set(first[0].key, 1);
        assert.strictEqual(PersonalAlerts.matches(inst, { type: 'player', steamId: null, name: 'Bob' }, ctx).length, 0);
    });

    test('a closed DM falls back to a mention, and repeats are rate limited', async () => {
        instance = freshInstance('alarm');
        PersonalAlerts.add(instance, { userId: 'u', type: 'alarm', serverId: 's1', entityId: '100' });
        const fallbacks = [];
        const deps = {
            fetchUser: async () => ({ send: async () => { throw new Error('Cannot send messages to this user'); } }),
            postFallback: async (g, userId, text) => fallbacks.push({ userId, text }),
            credentials: {},
            players: [],
            now: 5_000
        };
        const event = { type: 'alarm', serverId: 's1', entityId: '100' };
        assert.strictEqual(await PersonalAlertSender.dispatch(client, 'g1', event, 'hello', deps), 1);
        assert.deepStrictEqual(fallbacks, [{ userId: 'u', text: 'hello' }]);
        assert.strictEqual(await PersonalAlertSender.dispatch(client, 'g1', event, 'hello', { ...deps, now: 6_000 }), 0);
    });
});

/* ------------------------------------------------------------ modes and the rig timer */

describe('alarm modes and Oil Rig', () => {
    test('mode defaults and HA device class', () => {
        assert.strictEqual(AlarmModes.modeOf({}), 'alarm');
        assert.strictEqual(AlarmModes.modeOf({ mode: 'nonsense' }), 'alarm');
        assert.strictEqual(AlarmModes.haDeviceClass({ mode: 'state' }), 'power');
        assert.strictEqual(AlarmModes.haDeviceClass({ mode: 'incident' }), 'safety');
        assert.strictEqual(AlarmModes.isSnoozed({ snoozedUntil: 100 }, 99), true);
        assert.strictEqual(AlarmModes.isSnoozed({ snoozedUntil: 100 }, 100), false);
    });

    test('rig countdown: ignores re-triggers, reminds at 5, 1 and 0 minutes', () => {
        const alarm = {};
        const t0 = 10_000_000;
        assert.strictEqual(RigTimer.start(alarm, t0), true);
        assert.strictEqual(RigTimer.start(alarm, t0 + 1000), false);
        assert.deepStrictEqual(RigTimer.due(alarm, t0 + 60_000), []);
        assert.deepStrictEqual(RigTimer.due(alarm, t0 + 10 * 60_000), [5]);
        assert.deepStrictEqual(RigTimer.due(alarm, t0 + 10 * 60_000 + 5), []);
        assert.deepStrictEqual(RigTimer.due(alarm, t0 + 14 * 60_000), [1]);
        assert.strictEqual(RigTimer.secondsLeft(alarm, t0 + 14 * 60_000), 60);
        assert.deepStrictEqual(RigTimer.due(alarm, t0 + RigTimer.CRATE_MS), [0]);
        assert.strictEqual(RigTimer.running(alarm, t0 + RigTimer.CRATE_MS), false);
        assert.strictEqual(RigTimer.start(alarm, t0 + RigTimer.CRATE_MS + 1), true, 'a new hack after the unlock');
    });

    test('after a restart only the latest due reminder is said', () => {
        const alarm = {};
        RigTimer.start(alarm, 0);
        assert.deepStrictEqual(RigTimer.due(alarm, RigTimer.CRATE_MS + 1), [0]);
    });

    test('!rig lists the running countdowns', async () => {
        instance = freshInstance('alarm');
        const rustplus = fakeRustplus();
        assert.strictEqual(await Rig.execute(rustplus, client), 'rigNone');
        RigTimer.start(instance.serverList.s1.alarms[200], Date.now());
        assert.match(await Rig.execute(rustplus, client), /^rigRunning .*Rig RF: 1[45]:\d\d/);
        assert.strictEqual(Rig.minutesSeconds(65), '1:05');
    });

    test('/notify finds an alarm by id or by name', () => {
        instance = freshInstance('alarm');
        assert.strictEqual(Notify.findAlarm(instance, null, '100').alarm.name, 'Core');
        assert.strictEqual(Notify.findAlarm(instance, null, ' core ').entityId, '100');
        assert.strictEqual(Notify.findAlarm(instance, null, 'nope'), null);
    });
});

/* ------------------------------------------------------------ routing by mode */

describe('alarmTriggerHandler', () => {
    test('alarm mode: trigger message, in-game line, DM and an HA pulse', async () => {
        instance = freshInstance('alarm');
        PersonalAlerts.add(instance, { userId: 'u', type: 'alarm', serverId: 's1', entityId: '100' });
        const rustplus = fakeRustplus();
        await AlarmTriggerHandler.onAlarmChanged(rustplus, client, '100', true, Date.now());
        clearTimers(rustplus);
        assert.deepStrictEqual(sent.trigger, ['100']);
        assert.deepStrictEqual(sent.inGame, ['Core: raid']);
        assert.strictEqual(sent.dms.length, 1);
        assert.deepStrictEqual(sent.ha, ['ON']);
        assert.ok(rustplus.currentAlarmTimeouts['100'] !== undefined, 'OFF pulse scheduled');
    });

    test('snoozed alarm: no notifications, state still tracked', async () => {
        instance = freshInstance('alarm');
        instance.serverList.s1.alarms[100].snoozedUntil = Date.now() + 60_000;
        const rustplus = fakeRustplus();
        await AlarmTriggerHandler.onAlarmChanged(rustplus, client, '100', true, Date.now());
        clearTimers(rustplus);
        assert.deepStrictEqual(sent.trigger, []);
        assert.deepStrictEqual(sent.inGame, []);
        assert.strictEqual(instance.serverList.s1.alarms[100].active, true);
    });

    test('state mode: on once, off message, HA follows the power without a pulse', async () => {
        instance = freshInstance('state');
        const rustplus = fakeRustplus();
        await AlarmTriggerHandler.onAlarmChanged(rustplus, client, '100', true, Date.now());
        await AlarmTriggerHandler.onAlarmChanged(rustplus, client, '100', true, Date.now());
        assert.deepStrictEqual(sent.trigger, ['100'], 'only the rising edge notifies');
        assert.deepStrictEqual(rustplus.currentAlarmTimeouts, {}, 'no auto-OFF');
        await AlarmTriggerHandler.onAlarmChanged(rustplus, client, '100', false, Date.now());
        assert.deepStrictEqual(sent.ha, ['ON', 'ON', 'OFF']);
        assert.ok(sent.activity.some(t => t.startsWith('alarmStateOff')));
    });

    test('incident mode: one card with a thread, repeats and deaths in the thread, summary after quiet time', async () => {
        instance = freshInstance('incident');
        const rustplus = fakeRustplus();
        const t0 = Date.now();
        await AlarmTriggerHandler.onAlarmChanged(rustplus, client, '100', true, t0);
        clearTimers(rustplus);
        assert.strictEqual(sent.cards.length, 1);
        assert.strictEqual(sent.trigger.length, 0, 'no classic trigger message');
        const incident = instance.serverList.s1.incident;
        assert.strictEqual(incident.threadId, 'thread-1');
        assert.deepStrictEqual(incident.before, { 300: { name: 'Loot box', items: { '-932201673': 1000 } } });

        await AlarmTriggerHandler.onAlarmChanged(rustplus, client, '100', true, t0 + 5_000);
        clearTimers(rustplus);
        assert.strictEqual(sent.cards.length, 1, 'a repeat does not post a new card');
        assert.ok(sent.lines.some(l => l.channel === 'thread-1' && /incidentAgain/.test(l.content.content)));

        await AlarmTriggerHandler.onTeamDeath(rustplus, client, 'Ann', 'K12');
        assert.strictEqual(incident.deaths.length, 1);

        rustplus.storageMonitors[300].items = [{ itemId: -932201673, quantity: 200, itemIsBlueprint: false }];
        AlarmTriggerHandler.onStorageChanged(rustplus, client, '300');
        await AlarmTriggerHandler.tick(rustplus, client, t0 + 5_000 + RaidIncident.QUIET_MS);

        const server = instance.serverList.s1;
        assert.strictEqual(server.incident, null);
        assert.strictEqual(server.incidentHistory.length, 1);
        assert.deepStrictEqual(server.incidentHistory[0].lost[0].items, { '-932201673': 800 });
        assert.ok(sent.lines.some(l => l.archived), 'thread archived');
        assert.ok(sent.lines.some(l => l.content && l.content.embeds), 'summary posted');
    });

    test('incident card buttons: on it once, snooze sets every alarm of the incident', async () => {
        instance = freshInstance('incident');
        const rustplus = fakeRustplus();
        client.rustplusInstances.g1 = rustplus;
        await AlarmTriggerHandler.onAlarmChanged(rustplus, client, '100', true, Date.now());
        clearTimers(rustplus);
        const user = { id: 'u1', username: 'ann' };
        assert.strictEqual(await AlarmTriggerHandler.incidentAction(client, 'g1', 's1', 'ack', user), null);
        assert.strictEqual(await AlarmTriggerHandler.incidentAction(client, 'g1', 's1', 'ack', user), 'incidentAlreadyOnIt');
        assert.strictEqual(await AlarmTriggerHandler.incidentAction(client, 'g1', 's1', 'snooze', user), null);
        assert.ok(AlarmModes.isSnoozed(instance.serverList.s1.alarms[100]));
        delete client.rustplusInstances.g1;
    });

    test('rig mode: starts the countdown once, reminders come from the tick', async () => {
        instance = freshInstance('alarm');
        const rustplus = fakeRustplus();
        const t0 = Date.now();
        await AlarmTriggerHandler.onAlarmChanged(rustplus, client, '200', true, t0);
        await AlarmTriggerHandler.onAlarmChanged(rustplus, client, '200', true, t0 + 2_000);
        clearTimers(rustplus);
        assert.strictEqual(sent.activity.filter(t => /rigCrateStarted/.test(t)).length, 1);
        await AlarmTriggerHandler.tick(rustplus, client, t0 + RigTimer.CRATE_MS);
        assert.ok(sent.inGame.some(t => t.startsWith('rigCrateUnlockedInGame')));
        assert.ok(sent.activity.some(t => /rigCrateUnlocked /.test(t)));
    });
});

/* ------------------------------------------------------------ WebUI raid timeline */

describe('raid timeline (WebUI)', () => {
    test('replay window pads the incident and never reaches into the future', async () => {
        const { pathToFileURL } = require('node:url');
        const Timeline = await import(pathToFileURL(Path.join(__dirname, '..', 'public/js/raid-timeline.js')).href);
        const startedAt = 1_700_000_000_000;
        assert.deepStrictEqual(Timeline.replayWindow({ startedAt, lastTrigger: startedAt + 600_000, endedAt: startedAt + 2_400_000 },
            startedAt + 10_000_000), { from: 1_700_000_000 - 120, to: 1_700_002_400 + 120 });
        const live = Timeline.replayWindow({ startedAt, lastTrigger: startedAt + 60_000, endedAt: null }, startedAt + 90_000);
        assert.strictEqual(live.to, 1_700_000_090, 'clamped to now');
        assert.strictEqual(Timeline.eventText({ type: 'loss', text: 'Box', items: { 1: 5, 2: 50 } }, { 2: 'Wood' }),
            '📦 Box: −50 Wood, −5 1');
        assert.strictEqual(Timeline.formatDuration(3_900_000), '1h 5m');
    });

    test('the API drops Discord ids and names the lost items', () => {
        const IncidentTimeline = require('../src/webserver/incidentTimeline.js');
        const incident = RaidIncident.open('100', { name: 'Core' }, 1000, {});
        incident.messageId = 'secret-message';
        RaidIncident.addResponder(incident, 'discord-user-id', 'Ann', 1000);
        const data = IncidentTimeline.build(client, {
            title: 'T', incident,
            incidentHistory: [{ id: 'x', lost: [{ items: { 7: 1 } }], events: [] }]
        }, 's1');
        assert.deepStrictEqual(data.active.responders, ['Ann']);
        assert.ok(!JSON.stringify(data).includes('discord-user-id'));
        assert.ok(!JSON.stringify(data).includes('secret-message'));
        assert.deepStrictEqual(data.itemNames, { 7: 'item7' });
    });
});

/* ------------------------------------------------------------ pictures */

describe('pictures', () => {
    const Fs = require('node:fs');
    const IncidentMessages = require('../src/discordTools/raidIncidentMessages.js');

    test('alarm cards use the mode picture unless a custom one was chosen', () => {
        assert.strictEqual(AlarmModes.imageFor({ image: 'smart_alarm.png', mode: 'state' }), 'smart_alarm_power.png');
        assert.strictEqual(AlarmModes.imageFor({ image: 'smart_alarm.png', mode: 'rig' }), 'smart_alarm_rig.png');
        assert.strictEqual(AlarmModes.imageFor({ image: 'smart_alarm.png', mode: 'incident' }), 'smart_alarm.png');
        assert.strictEqual(AlarmModes.imageFor({ image: 'autoturret.png', mode: 'state' }), 'autoturret.png');
        for (const name of ['smart_alarm_power.png', 'smart_alarm_rig.png']) {
            assert.ok(Fs.existsSync(Path.join(__dirname, '..', 'src/resources/images/electrics', name)), name);
        }
    });

    test('the raid card picture follows its state, and the file is attached', () => {
        instance = freshInstance('incident');
        const now = Date.now();
        const incident = RaidIncident.open('100', { name: 'Core' }, now, {});
        const picture = (card) => card.embeds[0].data.thumbnail.url;
        let card = IncidentMessages.buildCard(client, 'g1', 's1', incident, now);
        assert.strictEqual(picture(card), 'attachment://raid_active.png');
        assert.strictEqual(card.files[0].name, 'raid_active.png');
        assert.ok(Fs.existsSync(card.files[0].attachment));

        instance.serverList.s1.alarms[100].snoozedUntil = now + 60_000;
        assert.strictEqual(picture(IncidentMessages.buildCard(client, 'g1', 's1', incident, now)), 'attachment://snoozed.png');

        incident.endedAt = now;
        card = IncidentMessages.buildCard(client, 'g1', 's1', incident, now);
        assert.strictEqual(picture(card), 'attachment://raid_over.png');
        assert.ok(Fs.existsSync(card.files[0].attachment));
    });
});
