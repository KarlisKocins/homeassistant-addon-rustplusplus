/*
    Steam-driven trackers and the /steam lookup card (node --test). The bot, Discord and Steam are
    replaced by stand-ins.
*/

const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert');
const Path = require('node:path');

const GUILD = '123456789012345678';
const ID = '76561198000000001';
const ID2 = '76561198000000002';
const KEY = '0123456789ABCDEF0123456789ABCDEF';
const SAVED = { steam: process.env.RPP_STEAM_API_KEY, bm: process.env.RPP_BATTLEMETRICS_API_KEY };

let instance;
const client = {
    instances: { [GUILD]: {} },
    rustplusInstances: {},
    logs: [],
    getInstance: () => instance,
    setInstance: (guildId, value) => { instance = value; },
    intlGet: (guildId, key, vars) => `${key}${vars ? ` ${JSON.stringify(vars)}` : ''}`,
    log(title, text) { this.logs.push(text); }
};

function stub(modulePath, exports) {
    const resolved = require.resolve(modulePath);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}
stub(Path.join(__dirname, '..', 'index.js'), { client });

const SteamTracker = require('../src/handlers/steamTrackerHandler.js');
const SteamCommand = require('../src/commands/steam.js');

after(() => {
    for (const [name, value] of [['RPP_STEAM_API_KEY', SAVED.steam], ['RPP_BATTLEMETRICS_API_KEY', SAVED.bm]]) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
});

beforeEach(() => {
    process.env.RPP_STEAM_API_KEY = KEY;
    delete process.env.RPP_BATTLEMETRICS_API_KEY;
    client.logs = [];
    client.steamTrackerError = null;
    client.steamTrackerRuns = 0;
    instance = {
        trackers: {
            0: {
                name: 'Raiders', serverId: 's1', title: 'Server', clanTag: '[RD]', everyone: false, inGame: true,
                players: [
                    { name: 'old', steamId: ID, playerId: null },
                    { name: 'two', steamId: ID2, playerId: null }
                ]
            }
        }
    };
});

function summaries(map) {
    return async (ids) => new Map(ids.filter(id => map[id]).map(id => [id, { steamId: id, ...map[id] }]));
}

function run(map, now, extra = {}) {
    const posts = [];
    const updates = [];
    return SteamTracker.handler(client, extra.firstTime === true, {
        getPlayerSummaries: summaries(map),
        now: () => now,
        notify: async (c, guildId, tracker, text) => { posts.push(text); },
        sendTrackerMessage: async (guildId, trackerId) => { updates.push(trackerId); }
    }).then(() => ({ posts, updates }));
}

test('trackerSource: BattleMetrics first, then Steam, else none', () => {
    assert.strictEqual(SteamTracker.trackerSource(), 'steam');
    process.env.RPP_BATTLEMETRICS_API_KEY = 'x'.repeat(40);
    assert.strictEqual(SteamTracker.trackerSource(), 'battlemetrics');
    delete process.env.RPP_BATTLEMETRICS_API_KEY;
    delete process.env.RPP_STEAM_API_KEY;
    assert.strictEqual(SteamTracker.trackerSource(), null);
});

test('first run records presence and names without posting', async () => {
    const result = await run({
        [ID]: { name: 'Alice', inRust: true, personaState: 1, lastLogoff: null },
        [ID2]: { name: 'Bob', inRust: false, personaState: 0, lastLogoff: 1000 }
    }, 5000000, { firstTime: true });
    assert.deepStrictEqual(result.posts, []);
    assert.deepStrictEqual(result.updates, ['0']);
    const [a, b] = instance.trackers[0].players;
    assert.strictEqual(a.name, '[RD] Alice');
    assert.deepStrictEqual(a.steam, { presence: 'rust', since: 5000000 });
    assert.deepStrictEqual(b.steam, { presence: 'offline', since: 1000 * 1000 }, 'offline since Steam\'s last log-off');
});

test('starting and stopping Rust is posted once; Steam-online changes are not', async () => {
    await run({ [ID]: { name: 'Alice', inRust: false, personaState: 0 }, [ID2]: { name: 'Bob', inRust: false, personaState: 0 } }, 1000, { firstTime: true });

    let result = await run({ [ID]: { name: 'Alice', inRust: true, personaState: 1 }, [ID2]: { name: 'Bob', inRust: false, personaState: 1 } }, 2000);
    assert.strictEqual(result.posts.length, 1);
    assert.match(result.posts[0], /^playerStartedRustTracker/);
    assert.match(result.posts[0], /\[RD\] Alice/);
    assert.deepStrictEqual(instance.trackers[0].players[0].steam, { presence: 'rust', since: 2000 });
    assert.deepStrictEqual(instance.trackers[0].players[1].steam, { presence: 'online', since: 2000 });

    result = await run({ [ID]: { name: 'Alice', inRust: true, personaState: 1 }, [ID2]: { name: 'Bob', inRust: false, personaState: 1 } }, 3000);
    assert.deepStrictEqual(result.posts, [], 'no change, no post');

    result = await run({ [ID]: { name: 'Alice', inRust: false, personaState: 1 }, [ID2]: { name: 'Bob', inRust: false, personaState: 1 } }, 4000);
    assert.strictEqual(result.posts.length, 1);
    assert.match(result.posts[0], /^playerStoppedRustTracker/);
});

test('a player Steam stops returning becomes unknown without a post, and back without one', async () => {
    await run({ [ID]: { name: 'Alice', inRust: true, personaState: 1 }, [ID2]: { name: 'Bob', inRust: false, personaState: 0 } }, 1000, { firstTime: true });
    let result = await run({ [ID2]: { name: 'Bob', inRust: false, personaState: 0 } }, 2000);
    assert.deepStrictEqual(result.posts, []);
    assert.strictEqual(instance.trackers[0].players[0].steam.presence, 'unknown');
    result = await run({ [ID]: { name: 'Alice', inRust: false, personaState: 0 }, [ID2]: { name: 'Bob', inRust: false, personaState: 0 } }, 3000);
    assert.deepStrictEqual(result.posts, []);
});

test('a Steam failure is logged once and changes nothing', async () => {
    const failing = async () => { throw new Error('Steam API answered 500.'); };
    for (let i = 0; i < 3; i++) {
        await SteamTracker.handler(client, false, { getPlayerSummaries: failing, sendTrackerMessage: async () => { } });
    }
    assert.strictEqual(client.logs.filter(l => /answered 500/.test(l)).length, 1);
    assert.strictEqual(instance.trackers[0].players[0].steam, undefined);
});

test('does nothing when BattleMetrics drives the trackers', async () => {
    process.env.RPP_BATTLEMETRICS_API_KEY = 'x'.repeat(40);
    let called = false;
    await SteamTracker.handler(client, true, { getPlayerSummaries: async () => { called = true; return new Map(); } });
    assert.strictEqual(called, false);
});

test('/steam card: hours, bans, private parts hidden', () => {
    const embed = SteamCommand.buildLookupEmbed(client, GUILD, {
        summary: { steamId: ID, name: 'Alice', isPublic: true, inRust: true, personaState: 1, createdAt: 1400000000, avatar: null, profileUrl: null },
        bans: { vacBans: 1, gameBans: 0, communityBanned: false, tradeBanned: false, daysSinceLastBan: 12, vacBanned: true },
        playtime: { total: 6000, twoWeeks: 90, owned: true }
    }).toJSON();
    assert.strictEqual(embed.title, 'Alice');
    const field = (name) => embed.fields.find(f => f.name === name).value;
    assert.match(field('status'), /steamPresenceRust/);
    assert.match(field('steamRust'), /"total":100,"twoWeeks":1.5/);
    assert.match(field('steamBans'), /steamVacBans/);
    assert.match(field('steamBans'), /"days":12/);
    assert.match(field('steamAccountCreated'), /<t:1400000000:D>/);

    const hidden = SteamCommand.buildLookupEmbed(client, GUILD, {
        summary: { steamId: ID, name: null, isPublic: false, inRust: false, personaState: 0, createdAt: null },
        bans: { vacBans: 0, gameBans: 0, communityBanned: false, tradeBanned: false, daysSinceLastBan: 0, vacBanned: false },
        playtime: null
    }).toJSON();
    assert.strictEqual(hidden.title, ID);
    assert.match(hidden.fields.find(f => f.name === 'steamRust').value, /steamHidden/);
    assert.match(hidden.fields.find(f => f.name === 'steamBans').value, /steamNoBans/);
    assert.ok(hidden.fields.some(f => /steamPrivateProfile/.test(f.value)));
});
