/*
    Unit tests for /credentials login (node --test). The Steam login itself is replaced; this checks
    what the member sees in Discord and that the account is added for that member.
*/

const { test } = require('node:test');
const assert = require('node:assert');

/* rustAccount.js pulls in the whole bot (index.js); the tests pass their own addAccount. */
const rustAccountPath = require.resolve('../src/util/rustAccount.js');
require.cache[rustAccountPath] = { id: rustAccountPath, filename: rustAccountPath, loaded: true, exports: {} };
const DiscordSteamLogin = require('../src/util/discordSteamLogin.js');

const PNG = `data:image/png;base64,${Buffer.from('png').toString('base64')}`;

function fakeClient() {
    const replies = [];
    return {
        replies,
        intlGet: (guildId, id, vars) => (vars ? `${id} ${JSON.stringify(vars)}` : id),
        log: () => {},
        interactionEditReply: async (interaction, content) => { replies.push(content); }
    };
}

const interaction = { guildId: '10', member: { user: { id: '20' } } };

test('shows the QR code and Steam app button, then reports the added account', async () => {
    const client = fakeClient();
    const states = ['waiting', 'scanned', 'done'];
    let onToken = null;
    let owner = null;
    const added = [];
    const status = await DiscordSteamLogin.runDiscordLogin(client, interaction, {
        startLogin: async (o, cb) => { owner = o; onToken = cb; return { ok: true, loginId: 'L', qrImage: PNG, qrUrl: 'https://s.team/q/1/2' }; },
        getStatus: (id, o) => {
            assert.strictEqual(o, owner);
            const state = states.shift();
            return state === 'done' ? { state, steamId: '765', expiresAt: 0, created: true } : { state };
        },
        addAccount: async (client_, guildId, found, discordUserId) => { added.push([guildId, found, discordUserId]); return { ok: true }; },
        wait: async () => {}
    });

    assert.strictEqual(owner, '10:discord:20');
    assert.strictEqual(status.state, 'done');
    const first = client.replies[0];
    assert.strictEqual(first.files.length, 1);
    assert.strictEqual(first.components[0].components[0].data.url, 'https://s.team/q/1/2');
    assert.strictEqual(client.replies[1].files.length, 0, 'QR removed once scanned');
    assert.match(client.replies.at(-1).embeds[0].data.description, /credentialsLoginAdded/);

    await onToken({ steamId: '765', token: 't' });
    assert.deepStrictEqual(added, [['10', { steamId: '765', token: 't' }, '20']]);
});

test('a failed start is reported', async () => {
    const client = fakeClient();
    const status = await DiscordSteamLogin.runDiscordLogin(client, interaction, {
        startLogin: async () => ({ ok: false, error: 'Could not reach Facepunch: down' }),
        wait: async () => {}
    });
    assert.strictEqual(status.state, 'error');
    assert.match(client.replies[0].embeds[0].data.description, /Could not reach Facepunch/);
});

test('qrAttachment accepts only PNG data URLs', () => {
    assert.ok(DiscordSteamLogin.qrAttachment(PNG));
    assert.strictEqual(DiscordSteamLogin.qrAttachment('https://x'), null);
    assert.strictEqual(DiscordSteamLogin.qrAttachment(null), null);
});
