const { test, afterEach } = require('node:test');
const assert = require('node:assert');

const CompanionMode = require('../src/util/companionMode.js');
const RustRelay = require('../src/util/rustRelay.js');

afterEach(() => CompanionMode.setOverride(null));

test('companion mode is on unless the add-on option turns it off', () => {
    const saved = process.env.RPP_COMPANION_MODE;
    delete process.env.RPP_COMPANION_MODE;
    assert.strictEqual(CompanionMode.enabled(), true);
    process.env.RPP_COMPANION_MODE = 'false';
    assert.strictEqual(CompanionMode.enabled(), false);
    process.env.RPP_COMPANION_MODE = 'true';
    assert.strictEqual(CompanionMode.enabled(), true);
    if (saved === undefined) delete process.env.RPP_COMPANION_MODE;
    else process.env.RPP_COMPANION_MODE = saved;
});

test('writes run only for a person; the night switch only when allowed', async () => {
    CompanionMode.setOverride({ enabled: true, nightSwitch: false });
    assert.strictEqual(CompanionMode.mayWrite('switch'), false);
    assert.strictEqual(CompanionMode.mayWrite('teamMessage'), false);
    assert.strictEqual(await CompanionMode.runAsUser(async () => {
        await new Promise(resolve => setTimeout(resolve, 5));
        return CompanionMode.mayWrite('switch') && CompanionMode.mayWrite('teamMessage');
    }), true);
    assert.strictEqual(CompanionMode.runAs(CompanionMode.ORIGIN_NIGHT, () => CompanionMode.mayWrite('switch')), false);
    assert.strictEqual(CompanionMode.runAs(CompanionMode.ORIGIN_COMMAND, () => CompanionMode.mayWrite('switch')), false);

    CompanionMode.setOverride({ enabled: true, nightSwitch: true });
    assert.strictEqual(CompanionMode.runAs(CompanionMode.ORIGIN_NIGHT, () => CompanionMode.mayWrite('switch')), true);
    assert.strictEqual(CompanionMode.runAs(CompanionMode.ORIGIN_NIGHT, () => CompanionMode.mayWrite('teamMessage')), false);

    CompanionMode.setOverride({ enabled: false });
    assert.strictEqual(CompanionMode.mayWrite('switch'), true);
});

test('a blocked write is recognisable', () => {
    const response = CompanionMode.blockedResponse('switch');
    assert.strictEqual(CompanionMode.isBlockedResponse(response), true);
    assert.strictEqual(CompanionMode.isBlockedResponse({ error: 'other' }), false);
});

test('polls ask for markers every time, team and info every 30 s, the clock every 70 s', () => {
    CompanionMode.setOverride({ enabled: true });
    const state = {};
    const t0 = 1000000;
    let due = CompanionMode.readsDue(state, t0);
    assert.deepStrictEqual(due, { getMapMarkers: true, getInfo: true, getTeamInfo: true, getTime: true });
    for (const kind of Object.keys(due)) CompanionMode.markRead(state, kind, t0);

    due = CompanionMode.readsDue(state, t0 + 10000);
    assert.deepStrictEqual(due, { getMapMarkers: true, getInfo: false, getTeamInfo: false, getTime: false });
    due = CompanionMode.readsDue(state, t0 + 30000);
    assert.deepStrictEqual(due, { getMapMarkers: true, getInfo: true, getTeamInfo: true, getTime: false });
    due = CompanionMode.readsDue(state, t0 + 70000);
    assert.strictEqual(due.getTime, true);

    CompanionMode.setOverride({ enabled: false });
    due = CompanionMode.readsDue(state, t0 + 1);
    assert.deepStrictEqual(due, { getMapMarkers: true, getInfo: true, getTeamInfo: true, getTime: true });
});

test('teammates move with their player markers between team polls', () => {
    const teamInfo = { members: [{ steamId: 1n, x: 0, y: 0 }, { steamId: 2n, x: 5, y: 5 }] };
    const mapMarkers = { markers: [{ type: 1, steamId: 1n, x: 100, y: 200 }, { type: 5, x: 9, y: 9 }] };
    CompanionMode.moveTeamToMarkers(teamInfo, mapMarkers);
    assert.deepStrictEqual([teamInfo.members[0].x, teamInfo.members[0].y], [100, 200]);
    assert.deepStrictEqual([teamInfo.members[1].x, teamInfo.members[1].y], [5, 5]);
    CompanionMode.moveTeamToMarkers(null, mapMarkers);
});

test('refused or silent connections wait for a person; a server that is down is retried', () => {
    CompanionMode.setOverride({ enabled: true });
    assert.strictEqual(CompanionMode.mayAutoRetry('refused'), false);
    assert.strictEqual(CompanionMode.mayAutoRetry('silent'), false);
    assert.strictEqual(CompanionMode.mayAutoRetry('serverDown'), true);
    CompanionMode.setOverride({ enabled: false });
    assert.strictEqual(CompanionMode.mayAutoRetry('refused'), true);
});

test('relay failures are sorted into refused and server down', () => {
    for (const code of [401, 403, 423, 429]) {
        assert.strictEqual(RustRelay.companionFailureReason(new Error(`Unexpected server response: ${code}`)), 'refused');
    }
    assert.strictEqual(RustRelay.companionFailureReason(new Error('Unexpected server response: 502')), 'serverDown');
    assert.strictEqual(RustRelay.companionFailureReason(new Error('getaddrinfo ENOTFOUND')), 'serverDown');
});

test('no automatic token renewal, push sign-up or camera scanning in companion mode', () => {
    CompanionMode.setOverride({ enabled: true });
    assert.strictEqual(CompanionMode.mayAutoRenewToken(), false);
    assert.strictEqual(CompanionMode.mayWatchCameras(), false);
    CompanionMode.setOverride({ enabled: false });
    assert.strictEqual(CompanionMode.mayAutoRenewToken(), true);
});
