/*
    Pairing and alarms from the Rust+ notification history (rustplus_browser), without a browser:
    the history answer is given directly.
*/

const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const Fs = require('node:fs');
const Os = require('node:os');
const Path = require('node:path');

const statePath = Path.join(Fs.mkdtempSync(Path.join(Os.tmpdir(), 'rpp-notes-')), 'state.json');
process.env.RPP_WEBAPP_NOTIFICATION_STATE = statePath;
const Notes = require('../src/util/webAppNotifications.js');

const NOW = Date.UTC(2026, 11, 21, 12, 0, 0);
const iso = (ms) => new Date(ms).toISOString();

const PAIR_SERVER = JSON.stringify({
    type: 'server', id: 'relay-1', ip: '1.2.3.4', port: '28082', name: 'Rusty Moose |EU Monthly|',
    playerId: '76561198000000001', playerToken: '-12345'
});
const ALARM = JSON.stringify({ type: 'alarm', ip: '1.2.3.4', port: '28082', name: 'Rusty Moose' });

function entry(id, ms, channel, data, title = 't', body = 'b') {
    return { notificationId: id, date: iso(ms), serverId: 'relay-1', title, body, data, channel };
}

function fakeClient() {
    return { logs: [], log(title, text, level) { this.logs.push({ title, text, level }); } };
}

/* Runs the scheduled polls one at a time. */
function manualScheduler() {
    const queue = [];
    return {
        schedule: (fn, ms) => { queue.push({ fn, ms }); return queue.length; },
        next: async () => { const item = queue.shift(); await item.fn(); return item.ms; },
        get pending() { return queue.length; }
    };
}

beforeEach(() => {
    Notes.stopAll();
    Notes._resetState();
    Fs.rmSync(statePath, { force: true });
});

test('a history entry becomes the push notification the listeners already handle', () => {
    const data = Notes.toPushData(entry(1, NOW, 1001, PAIR_SERVER, 'Rusty Moose', 'Tap to pair'));
    const get = (key) => data.appData.find(item => item.key === key).value;
    assert.strictEqual(get('channelId'), 'pairing');
    assert.strictEqual(get('title'), 'Rusty Moose');
    assert.strictEqual(get('message'), 'Tap to pair');
    assert.deepStrictEqual(JSON.parse(get('body')), JSON.parse(PAIR_SERVER));
    assert.strictEqual(Notes.toPushData(entry(2, NOW, 1004, ALARM)).appData[2].value, 'alarm');
    assert.strictEqual(Notes.toPushData(entry(3, NOW, 1003, '{}')).appData[2].value, 'player');
    assert.strictEqual(Notes.toPushData(entry(4, NOW, 1002, '{}')).appData[2].value, 'team');
    assert.strictEqual(Notes.toPushData(entry(5, NOW, 1, '{}')), null, 'news is not handled');
    assert.strictEqual(Notes.toPushData(entry(6, NOW, 1004, 'not json')).appData[3].value, '{}');
});

test('the first read does not replay old history; later reads hand over each new entry once, oldest first', () => {
    const state = {};
    const history = [entry(1, NOW - 86400000, 1001, PAIR_SERVER), entry(2, NOW - 30000, 1004, ALARM)];
    assert.deepStrictEqual(Notes.pickNew(history, state, NOW).map(e => e.notificationId), [2],
        'only what arrived in the last two minutes');

    const later = [entry(4, NOW + 20000, 1004, ALARM), entry(3, NOW + 10000, 1001, PAIR_SERVER), ...history];
    assert.deepStrictEqual(Notes.pickNew(later, state, NOW + 30000).map(e => e.notificationId), [3, 4]);
    assert.deepStrictEqual(Notes.pickNew(later, state, NOW + 45000), [], 'nothing twice');

    /* Same timestamp as the last one, new id: still handled. */
    const same = [entry(5, NOW + 20000, 1004, ALARM), ...later];
    assert.deepStrictEqual(Notes.pickNew(same, state, NOW + 50000).map(e => e.notificationId), [5]);
});

test('watch reads through the web app, hands new entries to the listener and remembers them over a restart', async () => {
    const client = fakeClient();
    const handled = [];
    let history = [entry(1, NOW - 86400000, 1001, PAIR_SERVER)];
    const reads = [];
    const timer = manualScheduler();
    let now = NOW;
    const deps = {
        read: async (token) => { reads.push(token); return { status: 200, entries: history }; },
        readToken: () => 'TOKEN',
        now: () => now,
        schedule: timer.schedule
    };

    Notes.watch(client, 'g1', '76561198000000001', (data) => handled.push(data), deps);
    await timer.next();
    assert.deepStrictEqual(handled, [], 'old history is not replayed');

    now += 15000;
    history = [entry(2, now - 1000, 1001, PAIR_SERVER, 'Rusty Moose'), ...history];
    const delay = await timer.next();
    assert.strictEqual(handled.length, 1);
    assert.strictEqual(handled[0].appData.find(i => i.key === 'channelId').value, 'pairing');
    assert.strictEqual(delay, Notes.POLL_MS);
    assert.deepStrictEqual(reads, ['TOKEN', 'TOKEN']);

    /* After a restart the stored position is used: an alarm that came while down is handled. */
    Notes.stopAll();
    Notes._resetState();
    now += 60 * 60 * 1000;
    history = [entry(3, now - 30 * 60 * 1000, 1004, ALARM), ...history];
    const again = [];
    const timer2 = manualScheduler();
    Notes.watch(client, 'g1', '76561198000000001', (data) => again.push(data), { ...deps, schedule: timer2.schedule });
    await timer2.next();
    assert.strictEqual(again.length, 1);
    assert.strictEqual(again[0].appData.find(i => i.key === 'channelId').value, 'alarm');
    assert.ok(!JSON.stringify(client.logs).includes('TOKEN'), 'the token is never logged');
});

test('failures back off, are logged once, and a removed account stops the reading', async () => {
    const client = fakeClient();
    const timer = manualScheduler();
    let status = 500;
    let token = 'TOKEN';
    Notes.watch(client, 'g2', '76561198000000002', () => {}, {
        read: async () => ({ status, entries: null }),
        readToken: () => token,
        now: () => NOW,
        schedule: timer.schedule
    });
    await timer.next();
    const second = await timer.next();
    const third = await timer.next();
    assert.deepStrictEqual([second, third], [Notes.POLL_MS, 2 * Notes.POLL_MS], 'growing pauses');
    assert.strictEqual(client.logs.filter(l => /HTTP 500/.test(l.text)).length, 1);

    status = 423;
    await timer.next();
    assert.strictEqual(await timer.next(), 60 * 60 * 1000, 'a lock pauses for an hour');

    token = undefined;
    await timer.next();
    assert.strictEqual(timer.pending, 0);
    assert.strictEqual(Notes._watchers.size, 0);
});

test('the first read also takes the pairings made since the login, but no other old entry', () => {
    const login = NOW - 11 * 60 * 60 * 1000;
    const history = [
        entry(1, login - 60000, 1001, PAIR_SERVER),
        entry(2, login + 60000, 1001, PAIR_SERVER),
        entry(3, login + 120000, 1004, ALARM)
    ];
    const state = {};
    assert.deepStrictEqual(Notes.pickNew(history, state, NOW, login).map(e => e.notificationId), [2]);
    assert.deepStrictEqual(Notes.pickNew(history, state, NOW + 1000, login), [], 'nothing twice');

    /* This machine's clock is five minutes ahead of Facepunch's: the next pairing is still new. */
    const next = [entry(4, NOW - 5 * 60000, 1001, PAIR_SERVER), ...history];
    assert.deepStrictEqual(Notes.pickNew(next, state, NOW + 120000, login).map(e => e.notificationId), [4]);
});

test('entries of one read are handled one after the other', async () => {
    const steps = [];
    const timer = manualScheduler();
    Notes.watch(fakeClient(), 'g3', '76561198000000003', async (data) => {
        const id = data.appData[0].value;
        steps.push(`start ${id}`);
        await new Promise(resolve => setImmediate(resolve));
        steps.push(`end ${id}`);
    }, {
        read: async () => ({ status: 200, entries: [
            entry(2, NOW - 1000, 1001, PAIR_SERVER, 'switch'), entry(1, NOW - 2000, 1001, PAIR_SERVER, 'server')] }),
        readToken: () => 'TOKEN', now: () => NOW, schedule: timer.schedule
    });
    await timer.next();
    assert.deepStrictEqual(steps, ['start server', 'end server', 'start switch', 'end switch']);
});

test('a refused read waits as long as Facepunch asks and is logged again after half an hour', async () => {
    const client = fakeClient();
    const timer = manualScheduler();
    let now = NOW;
    let retryAfter = '900';
    Notes.watch(client, 'g4', '76561198000000004', () => {}, {
        read: async () => ({ status: 429, entries: null, retryAfter }),
        readToken: () => 'TOKEN', now: () => now, schedule: timer.schedule
    });
    await timer.next();
    retryAfter = null;
    assert.strictEqual(await timer.next(), 900 * 1000);
    const lines = () => client.logs.filter(l => /HTTP 429/.test(l.text)).length;
    assert.strictEqual(lines(), 1);
    now += 31 * 60 * 1000;
    await timer.next();
    assert.strictEqual(lines(), 2);
    assert.strictEqual(Notes.retryAfterMs(new Date(NOW + 60000).toUTCString(), NOW), 60000);
    assert.strictEqual(Notes.retryAfterMs('nonsense', NOW), 0);
});

test('a page that never answers ends the read and restarts the browser', async () => {
    const page = { evaluate: () => new Promise(() => {}) };
    const restarted = [];
    const browserRelay = { getPage: async () => page, restart: async (p) => { restarted.push(p); } };
    await assert.rejects(Notes.readHistoryInWebApp('TOKEN', { browserRelay, pageAnswerTimeoutMs: 20 }), /stopped answering/);
    assert.deepStrictEqual(restarted, [page]);
});

test('restarting a browser that does not close still ends its connections', async () => {
    const { BrowserRelay } = require('../src/util/browserRelay.js');
    const relay = new BrowserRelay({ log: () => {}, closeTimeoutMs: 20 });
    const page = {};
    let finished = 0;
    relay.browser = { close: () => new Promise(() => {}) };
    relay.page = page;
    relay.sockets.set('1', { readyState: 1, setFailureReason() {}, emitError() {}, finish() { finished += 1; } });
    await relay.restart({});
    assert.strictEqual(finished, 0, 'another page is not touched');
    await relay.restart(page);
    assert.strictEqual(finished, 1);
    assert.strictEqual(relay.browser, null);
});
