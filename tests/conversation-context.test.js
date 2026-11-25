import test from 'node:test';
import assert from 'node:assert/strict';
import { ConversationCoordinator } from '../tools/conversation-coordinator.js';
import { createMessageDispatcher } from '../tools/message-dispatcher.js';
import { selectReplyTarget, taskInstruction, isMentionOnly, chronologicalMessages } from '../tools/conversation-context.js';
const bot = { id: '42' };
const tick = () => new Promise(resolve => setImmediate(resolve));
function post(id, user, content, to = []) {
    return { id, channelId: 'room', createdTimestamp: Number(id), content, author: { id: user, bot: false },
        mentions: { has: b => to.includes(b.id), users: new Map(to.map(id => [id, { id }])) } };
}
function setup(extra = {}) {
    const batches = [], targets = [], decisions = [];
    const coordinator = new ConversationCoordinator({ selectTarget: batch => selectReplyTarget(batch, bot),
        shouldReply: async batch => { decisions.push(batch); return true; },
        generate: async (batch, target) => { batches.push(batch); targets.push(target); return 'answer'; },
        deliver: async () => {}, onError: error => { throw error; }, ...extra });
    const dispatch = createMessageDispatcher({ getBotUser: () => bot, isClosing: () => false,
        coordinator, imService: {}, startTyping: () => () => {}, reply: async () => {} });
    return { coordinator, dispatch, batches, targets, decisions };
}
test('unmentioned channel posts accumulate across participants for a fixed ten-second window', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
    const { coordinator, dispatch, batches, decisions } = setup();
    const first = post('1', 'a', '質問です'); const second = post('2', 'b', '補足です');
    dispatch(first);
    t.mock.timers.tick(5000); dispatch(second);
    t.mock.timers.tick(4999); await tick(); assert.equal(decisions.length, 0);
    t.mock.timers.tick(1); await tick();
    assert.deepEqual(batches, [[first, second]]);
    assert.equal(decisions.length, 1);
    await coordinator.close(); t.mock.timers.reset();
});
test('a bot mention interrupts observation and remains the target despite later contextual replies', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
    const { coordinator, dispatch, batches, targets } = setup();
    const question = post('1', 'a', '前の質問'); const mention = post('2', 'a', '<@42>', ['42']);
    dispatch(question); t.mock.timers.tick(5000); dispatch(mention);
    // Synchronously arriving context must not turn into a request addressed to someone else.
    const other = post('3', 'b', '<@99> あとで確認して', ['99']); dispatch(other);
    await tick();
    assert.deepEqual(batches, [[question, mention, other]]);
    assert.equal(targets[0], mention);
    await coordinator.close(); t.mock.timers.reset();
});
test('direct mentions use short collection instead of waiting ten seconds', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
    const { coordinator, dispatch, batches } = setup();
    dispatch(post('1', 'a', '<@42> 質問です', ['42']));
    t.mock.timers.tick(1199); await tick(); assert.equal(batches.length, 0);
    t.mock.timers.tick(1); await tick(); assert.equal(batches.length, 1);
    await coordinator.close(); t.mock.timers.reset();
});
test('a post addressed only to another user does not create an automatic reply', async () => {
    const { coordinator, dispatch, decisions } = setup();
    dispatch(post('1', 'a', '<@99> 質問です', ['99']));
    assert.equal(coordinator.states.size, 0); assert.equal(decisions.length, 0);
    await coordinator.close();
});
test('mention-only prompts ask the model to answer the pending request from history', () => {
    const mention = post('3', 'a', '<@!42>', ['42']);
    assert.equal(isMentionOnly(mention, bot), true);
    const instruction = taskInstruction({ message: mention, batch: [mention], bot, isImageAttachment: () => false });
    assert.match(instruction, /直近の未回答/);
    assert.match(instruction, /エラー通知/);
    assert.notEqual(instruction, '質問を入力してください。');
    const reference = post('1', 'b', 'この式の意味は？');
    assert.match(taskInstruction({ message: mention, batch: [mention], referencedMessage: reference, bot, isImageAttachment: () => false }), /この式の意味は？/);
});
test('other mentions remain meaningful text and chronological context is deduplicated', () => {
    const target = post('2', 'a', '<@42> <@99> の質問に答えて', ['42', '99']);
    assert.equal(taskInstruction({ message: target, batch: [target], bot, isImageAttachment: () => false }), '<@99> の質問に答えて');
    const earlier = post('1', 'b', '質問');
    assert.deepEqual(chronologicalMessages([target, earlier, target]), [earlier, target]);
});

test('a reply ping to the bot invites an answer unless the reply addresses another user', async () => {
    const { Client, MessageMentions } = await import('discord.js');
    const client = new Client({ intents: [] });
    const botData = { id: '1479916092033073162', username: 'poe', discriminator: '0', avatar: null, bot: true };
    const otherData = { id: '515779514807353355', username: 'other', discriminator: '0', avatar: null };
    const nativeBot = client.users._add(botData);
    client.users._add(otherData);
    const { mentionsBot, mentionsOtherUser } = await import('../tools/conversation-context.js');
    const nativePost = (content, users, repliedUser, everyone = false) => {
        const message = { ...post('7', 'a', content), client, guild: null };
        message.mentions = new MessageMentions(message, users, [], everyone, undefined, repliedUser);
        return message;
    };
    const crossTalk = nativePost(`<@${otherData.id}> プロンプト消え去ってるな`, [botData, otherData], botData);
    assert.equal(crossTalk.mentions.has(nativeBot), true, 'Discord defaults include the replied-to bot');
    assert.equal(mentionsBot(crossTalk, nativeBot), false);
    assert.equal(mentionsOtherUser(crossTalk, nativeBot), true);
    assert.equal(selectReplyTarget([crossTalk], nativeBot), undefined);
    const submissions = [];
    const dispatch = createMessageDispatcher({ getBotUser: () => nativeBot, isClosing: () => false,
        coordinator: { has: () => false, submit: (_key, message, options) => { submissions.push({ message, ...options }); return true; } }, imService: {},
        reply: async () => {}, startTyping: () => () => {} });
    dispatch(crossTalk);
    assert.deepEqual(submissions, [], 'must not interrupt another participant');
    const followup = nativePost('どういう意味？', [botData], botData);
    const unpinged = nativePost('補足です', [], botData);
    assert.equal(mentionsBot(followup, nativeBot), true);
    assert.equal(mentionsBot(unpinged, nativeBot), false);
    assert.equal(selectReplyTarget([followup, unpinged], nativeBot), followup);
    dispatch(followup);
    dispatch(unpinged);
    assert.deepEqual(submissions, [{ message: followup, invited: true }, { message: unpinged, invited: false }]);
    const explicit = nativePost(`<@${botData.id}> 教えて`, [botData], botData);
    assert.equal(mentionsBot(explicit, nativeBot), true);
    assert.equal(mentionsBot(nativePost('@everyone', [], undefined, true), nativeBot), false);
    client.destroy();
});
