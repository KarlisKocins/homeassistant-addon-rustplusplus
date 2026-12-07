/*
    Team chat through a webhook (node --test): reuse or create the bot's webhook, post as the
    player, fall back when not allowed, and never ping except @everyone typed in game.
*/

const { test, beforeEach } = require('node:test');
const assert = require('node:assert');

const TeamChatWebhook = require('../src/discordTools/teamChatWebhook.js');

const logs = [];
const client = {
    user: { id: 'bot' },
    log: (title, text) => logs.push(text),
    intlGet: (g, key) => key
};

function channel({ allowed = true, existing = [] } = {}) {
    const posts = [];
    let created = 0;
    const hook = (owner, name) => ({ owner: { id: owner }, name, send: async (payload) => { posts.push(payload); } });
    const list = existing.map(([owner, name]) => hook(owner, name));
    return {
        id: `ch${Math.random()}`,
        posts,
        get created() { return created; },
        guild: { members: { me: {} } },
        permissionsFor: () => ({ has: () => allowed }),
        fetchWebhooks: async () => list,
        createWebhook: async ({ name }) => { created += 1; const h = hook('bot', name); list.push(h); return h; }
    };
}

beforeEach(() => {
    TeamChatWebhook.reset();
    logs.length = 0;
});

const scrape = async () => 'https://avatars.example/full.jpg';
const message = (text, name = 'Karlis') => ({ message: text, name, steamId: '76561198000000001' });

test('creates the webhook once and posts as the player with their avatar', async () => {
    const ch = channel({ existing: [['someone-else', TeamChatWebhook.WEBHOOK_NAME]] });
    assert.strictEqual(await TeamChatWebhook.send(client, ch, message('hello'), { scrape }), true);
    assert.strictEqual(await TeamChatWebhook.send(client, ch, message('again'), { scrape }), true);
    assert.strictEqual(ch.created, 1, 'another bot\'s webhook is not reused; ours is made once');
    assert.deepStrictEqual(ch.posts[0], {
        content: 'hello', username: 'Karlis', avatarURL: 'https://avatars.example/full.jpg',
        allowedMentions: { parse: [] }
    });
});

test('reuses the bot\'s existing webhook', async () => {
    const ch = channel({ existing: [['bot', TeamChatWebhook.WEBHOOK_NAME]] });
    await TeamChatWebhook.send(client, ch, message('hi'), { scrape });
    assert.strictEqual(ch.created, 0);
    assert.strictEqual(ch.posts.length, 1);
});

test('@everyone typed in game still pings; nothing else does', async () => {
    const ch = channel();
    await TeamChatWebhook.send(client, ch, message('raid @everyone <@123>'), { scrape });
    assert.deepStrictEqual(ch.posts[0].allowedMentions, { parse: ['everyone'] });
});

test('without Manage Webhooks it falls back and logs once', async () => {
    const ch = channel({ allowed: false });
    assert.strictEqual(await TeamChatWebhook.send(client, ch, message('a'), { scrape }), false);
    assert.strictEqual(await TeamChatWebhook.send(client, ch, message('b'), { scrape }), false);
    assert.strictEqual(logs.length, 1);
    assert.match(logs[0], /Manage Webhooks/);
});

test('usernames Discord would refuse are cleaned', () => {
    assert.strictEqual(TeamChatWebhook.webhookUsername('Discord King'), 'disc0rd King');
    assert.strictEqual(TeamChatWebhook.webhookUsername('clyde'), 'clyd3');
    assert.strictEqual(TeamChatWebhook.webhookUsername('   '), 'Teammate');
    assert.strictEqual(TeamChatWebhook.webhookUsername('x'.repeat(100)).length, 80);
});
