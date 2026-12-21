/*
    Where the bot's in-game chat messages go with rustplus_browser (only the official web app).
*/

const { test } = require('node:test');
const assert = require('node:assert');

const Policy = require('../src/util/inGameChatPolicy.js');

test('without the web app option everything goes to the game', () => {
    assert.strictEqual(Policy.route({ webAppOnly: false, command: null }), 'game');
    assert.strictEqual(Policy.route({ webAppOnly: false, command: { name: 'a' } }), 'game');
});

test('with it nothing goes to the game: command answers go to Discord, everything else is not sent', () => {
    assert.strictEqual(Policy.route({ webAppOnly: true, command: { name: 'a', command: '!pop' } }), 'discord');
    assert.strictEqual(Policy.route({ webAppOnly: true, command: null }), 'drop');
    assert.strictEqual(Policy.route({ webAppOnly: true, fromPerson: true, command: null }), 'drop',
        'Discord team chat messages are not passed on to the game');
});

test('a message sent while a command runs, also later from a timer it started, is its answer', async () => {
    assert.strictEqual(Policy.currentCommand(), null);
    let later = null;
    await Policy.runAsCommand({ name: 'Karlis', command: '!timer add 1s x' }, async () => {
        await new Promise(resolve => setTimeout(resolve, 5));
        assert.deepStrictEqual(Policy.currentCommand(), { name: 'Karlis', command: '!timer add 1s x' });
        setTimeout(() => { later = Policy.currentCommand(); }, 5);
    });
    assert.strictEqual(Policy.currentCommand(), null, 'not outside the command');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.strictEqual(later.command, '!timer add 1s x');
});
