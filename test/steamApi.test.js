/*
    Steam Web API client (node --test). Steam is replaced by a fake http.get that checks the
    request like the real API would.
*/

const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert');

const SteamApi = require('../src/util/steamApi.js');

const KEY = '0123456789ABCDEF0123456789ABCDEF';
const ID = '76561198000000001';
const ID2 = '76561198000000002';
const ORIGINAL = process.env.RPP_STEAM_API_KEY;

after(() => {
    if (ORIGINAL === undefined) delete process.env.RPP_STEAM_API_KEY;
    else process.env.RPP_STEAM_API_KEY = ORIGINAL;
});

beforeEach(() => {
    process.env.RPP_STEAM_API_KEY = KEY;
    SteamApi.clearCache();
});

function fakeHttp(routes) {
    const calls = [];
    return {
        calls,
        get: async (url, config) => {
            calls.push({ url, params: config.params });
            assert.strictEqual(config.params.key, KEY);
            const path = url.replace('https://api.steampowered.com', '');
            if (!routes[path]) throw new Error(`unexpected ${path}`);
            return routes[path](config.params);
        }
    };
}

const player = (steamid, extra = {}) => ({
    steamid, personaname: `name-${steamid.slice(-1)}`, communityvisibilitystate: 3, personastate: 1,
    avatarfull: 'https://avatars/x.jpg', profileurl: `https://steamcommunity.com/profiles/${steamid}/`,
    timecreated: 1400000000, lastlogoff: 1700000000, ...extra
});

test('the key must look like a Steam key', () => {
    process.env.RPP_STEAM_API_KEY = 'nope';
    assert.strictEqual(SteamApi.isApiKeyConfigured(), false);
    process.env.RPP_STEAM_API_KEY = ` ${KEY} `;
    assert.strictEqual(SteamApi.isApiKeyConfigured(), true);
});

test('parsePlayerInput: ids, profile links and custom URL names', () => {
    assert.deepStrictEqual(SteamApi.parsePlayerInput(ID), { steamId: ID });
    assert.deepStrictEqual(SteamApi.parsePlayerInput(`https://steamcommunity.com/profiles/${ID}/`), { steamId: ID });
    assert.deepStrictEqual(SteamApi.parsePlayerInput(`steamcommunity.com/profiles/${ID}?l=en`), { steamId: ID });
    assert.deepStrictEqual(SteamApi.parsePlayerInput('https://steamcommunity.com/id/some_name'), { vanity: 'some_name' });
    assert.deepStrictEqual(SteamApi.parsePlayerInput('some-name'), { vanity: 'some-name' });
    assert.strictEqual(SteamApi.parsePlayerInput('12345'), null, 'a BattleMetrics id is not a Steam player');
    assert.strictEqual(SteamApi.parsePlayerInput('https://evil.example/id/x'), null);
    assert.strictEqual(SteamApi.parsePlayerInput('steamcommunity.com/profiles/123'), null);
    assert.strictEqual(SteamApi.parsePlayerInput('a b'), null);
    assert.strictEqual(SteamApi.parsePlayerInput(''), null);
});

test('getPlayerSummaries: one call per 100 players, Rust detected from gameid, cached', async () => {
    const ids = Array.from({ length: 150 }, (_, i) => `765611980000${String(i).padStart(5, '0')}`);
    const http = fakeHttp({
        '/ISteamUser/GetPlayerSummaries/v2/': (params) => {
            const asked = params.steamids.split(',');
            assert.ok(asked.length <= 100);
            return {
                status: 200,
                data: {
                    response: {
                        players: asked.map((id, i) => player(id, i === 0 ? { gameid: '252490' } : {}))
                    }
                }
            };
        }
    });
    const result = await SteamApi.getPlayerSummaries(ids, { http });
    assert.strictEqual(http.calls.length, 2);
    assert.strictEqual(result.size, 150);
    const first = result.get(ids[0]);
    assert.strictEqual(first.inRust, true);
    assert.strictEqual(SteamApi.presenceOf(first), 'rust');
    assert.strictEqual(SteamApi.presenceOf(result.get(ids[1])), 'online');
    assert.strictEqual(first.isPublic, true);

    await SteamApi.getPlayerSummaries(ids.slice(0, 5), { http });
    assert.strictEqual(http.calls.length, 2, 'served from the cache');
});

test('presence: offline and private profiles', async () => {
    const http = fakeHttp({
        '/ISteamUser/GetPlayerSummaries/v2/': () => ({
            status: 200,
            data: { response: { players: [player(ID, { personastate: 0 }), player(ID2, { communityvisibilitystate: 1, personastate: 0 })] } }
        })
    });
    const result = await SteamApi.getPlayerSummaries([ID, ID2], { http });
    assert.strictEqual(SteamApi.presenceOf(result.get(ID)), 'offline');
    assert.strictEqual(result.get(ID2).isPublic, false);
    assert.strictEqual(SteamApi.presenceOf(undefined), 'unknown');
});

test('errors never carry the key or the request URL', async () => {
    const http = {
        get: async (url, config) => {
            const error = new Error(`Request failed for ${url}?key=${config.params.key}`);
            error.code = 'ECONNRESET';
            throw error;
        }
    };
    await assert.rejects(SteamApi.getPlayerSummaries([ID], { http }), (e) => {
        assert.ok(!e.message.includes(KEY));
        assert.match(e.message, /ECONNRESET/);
        return true;
    });

    const refused = { get: async () => ({ status: 403, data: '<html>Forbidden</html>' }) };
    await assert.rejects(SteamApi.getPlayerSummaries([ID], { http: refused }), /refused the API key/);

    delete process.env.RPP_STEAM_API_KEY;
    await assert.rejects(SteamApi.getPlayerSummaries([ID], { http: refused }), /No Steam API key/);
});

test('bans, playtime and custom URL resolution', async () => {
    const http = fakeHttp({
        '/ISteamUser/GetPlayerBans/v1/': () => ({
            status: 200,
            data: { players: [{ SteamId: ID, CommunityBanned: false, VACBanned: true, NumberOfVACBans: 2, DaysSinceLastBan: 40, NumberOfGameBans: 1, EconomyBan: 'none' }] }
        }),
        '/IPlayerService/GetOwnedGames/v1/': (params) => {
            assert.strictEqual(params['appids_filter[0]'], '252490');
            return { status: 200, data: { response: { game_count: 1, games: [{ appid: 252490, playtime_forever: 90000, playtime_2weeks: 600 }] } } };
        },
        '/ISteamUser/ResolveVanityURL/v1/': (params) => ({
            status: 200,
            data: { response: params.vanityurl === 'known' ? { success: 1, steamid: ID } : { success: 42, message: 'No match' } }
        })
    });
    assert.deepStrictEqual(await SteamApi.getPlayerBans(ID, { http }), {
        vacBanned: true, vacBans: 2, gameBans: 1, daysSinceLastBan: 40, communityBanned: false, tradeBanned: false
    });
    assert.deepStrictEqual(await SteamApi.getRustPlaytime(ID, { http }), { total: 90000, twoWeeks: 600, owned: true });
    assert.strictEqual(await SteamApi.resolvePlayer('https://steamcommunity.com/id/known', { http }), ID);
    assert.strictEqual(await SteamApi.resolvePlayer('unknown', { http }), null);
    assert.strictEqual(await SteamApi.resolvePlayer(ID, { http }), ID);
});

test('private game details: playtime is null, an empty library means Rust not owned', async () => {
    let games = null;
    const http = fakeHttp({
        '/IPlayerService/GetOwnedGames/v1/': () => ({ status: 200, data: { response: games === null ? {} : { games } } })
    });
    assert.strictEqual(await SteamApi.getRustPlaytime(ID, { http }), null);
    games = [];
    assert.deepStrictEqual(await SteamApi.getRustPlaytime(ID, { http }), { total: 0, twoWeeks: 0, owned: false });
});

test('lookupPlayer combines summary, bans and playtime; a failing part is null', async () => {
    const http = fakeHttp({
        '/ISteamUser/GetPlayerSummaries/v2/': () => ({ status: 200, data: { response: { players: [player(ID)] } } }),
        '/ISteamUser/GetPlayerBans/v1/': () => ({ status: 500, data: {} }),
        '/IPlayerService/GetOwnedGames/v1/': () => ({ status: 200, data: { response: {} } })
    });
    const result = await SteamApi.lookupPlayer(ID, { http });
    assert.strictEqual(result.summary.steamId, ID);
    assert.strictEqual(result.bans, null);
    assert.strictEqual(result.playtime, null);

    const none = fakeHttp({ '/ISteamUser/GetPlayerSummaries/v2/': () => ({ status: 200, data: { response: { players: [] } } }) });
    SteamApi.clearCache();
    assert.strictEqual(await SteamApi.lookupPlayer(ID2, { http: none }), null);
});
