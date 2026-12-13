const test = require('node:test');
const assert = require('node:assert');
const Cleanup = require('../src/discordTools/storageMonitorCleanup.js');

const card = (id, key, t, author = 'bot') =>
    ({ id, authorId: author, createdTimestamp: t, customIds: [`StorageMonitorEdit${key}`, `StorageMonitorRecycle${key}`] });

test('keeps the tracked card of each storage monitor and deletes its copies', () => {
    const messages = [
        card('1', 'A', 1), card('2', 'A', 2), card('3', 'A', 3),
        card('4', 'B', 1),
        card('5', 'C', 1), card('6', 'C', 2),
        card('7', 'A', 4, 'someone'),
        { id: '8', authorId: 'bot', createdTimestamp: 5, customIds: ['UpkeepAlert'] }
    ];
    const remove = Cleanup.pickDuplicates(messages, 'bot', ['2', '4']);
    assert.deepStrictEqual(remove.sort(), ['1', '3', '5']);
});

test('finds custom ids in classic rows and Components V2 containers', () => {
    const v2 = [{ type: 17, components: [{ type: 9, accessory: { custom_id: 'StorageMonitorEditX' } },
        { type: 1, components: [{ custom_id: 'StorageMonitorRecycleX' }] }] }];
    assert.deepStrictEqual(Cleanup.customIds(v2), ['StorageMonitorEditX', 'StorageMonitorRecycleX']);
    const classic = [{ toJSON: () => ({ type: 1, components: [{ custom_id: 'StorageMonitorEditY' }] }) }];
    assert.deepStrictEqual(Cleanup.customIds(classic), ['StorageMonitorEditY']);
});
