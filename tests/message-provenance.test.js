import test from 'node:test';
import assert from 'node:assert/strict';
import { messageProvenance } from '../tools/message-provenance.js';
const bot = { id: '42', bot: true };
test('an IM interaction is participant dictation, not an assistant assertion', () => {
    const origin = messageProvenance({ author: bot, interaction: { commandName: 'im', user: { id: 'user' } },
        content: '原始数列数の例としては例えば . がある' }, bot.id);
    assert.equal(origin.kind, 'input_conversion');
    assert.equal(origin.requested_by_user_id, 'user');
    assert.equal(origin.original_input_available, false);
    assert.match(origin.authorship, /not an independently composed/);
});
test('plain IM reply provenance comes from the cached source post, without retaining input text', () => {
    const parent = { id: '1', content: '<@42> /im konnichiwa', author: { id: 'user', bot: false } };
    const origin = messageProvenance({ author: bot, reference: { messageId: '1' },
        channel: { messages: { cache: new Map([['1', parent]]) } } }, bot.id, { contextMessageIds: new Set(['1']) });
    assert.equal(origin.kind, 'input_conversion');
    assert.equal(origin.original_input_message_id, '1');
    assert.equal(origin.original_input_available, true);
    assert.ok(!JSON.stringify(origin).includes('konnichiwa'));
});
test('unknown or external output does not gain invented command provenance', () => {
    assert.equal(messageProvenance({ author: bot, content: 'anything' }, bot.id).kind, 'assistant_reply');
    assert.equal(messageProvenance({ author: { id: 'other', bot: true }, interaction: { commandName: 'im' } }, bot.id).kind, 'external_bot_output');
    assert.equal(messageProvenance({ author: { id: 'user', bot: false } }, bot.id).kind, 'participant_message');
});
