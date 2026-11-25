import test from 'node:test';
import assert from 'node:assert/strict';
import { autoReplyPrompt, automaticTaskInstruction, shouldSilenceAutomaticAnswer, NO_AUTOMATIC_REPLY } from '../tools/auto-reply-policy.js';
import { selectReplyHistory } from '../tools/conversation-context.js';
const bot = { id: '42' };
const post = (id, content = '', mentioned = false) => ({ id: String(id), createdTimestamp: id, content,
    author: { id: 'u', bot: false }, mentions: { has: () => mentioned, users: new Map() } });
test('unrelated old image posts are not injected into a new topic; explicit references are preserved', () => {
    const image = { ...post(1, '昔の設定のスクショ'), attachments: new Map([['a', {url:'https://example.com/old.png'}]]) };
    const history = [image, ...Array.from({length:15}, (_,i)=>post(i+2, '別の話題'))];
    const target = post(20, 'Poe、Pythonについて教えて');
    assert.ok(!selectReplyHistory(history, {batch:[target],target,bot}).includes(image));
    assert.ok(selectReplyHistory(history, {batch:[target],target,bot,referencedMessage:image}).includes(image));
    const nudge = post(21, '<@42>', true);
    assert.ok(selectReplyHistory(history, {batch:[nudge],target:nudge,bot}).includes(image));
});
test('automatic routing hints permit silence without exposing waiting mechanics as conversational content', () => {
    const instruction = automaticTaskInstruction({reply_goal:'配列を逆順にする方法を説明する'});
    assert.match(instruction, /配列を逆順/);
    assert.ok(!instruction.includes('10秒'));
    assert.equal(shouldSilenceAutomaticAnswer(` ${NO_AUTOMATIC_REPLY}\n`, true), true);
    assert.equal(shouldSilenceAutomaticAnswer(NO_AUTOMATIC_REPLY, false), false);
    assert.equal(shouldSilenceAutomaticAnswer('具体的な回答', true), false);
});
test('classification data distinguishes current candidates from historical context', () => {
    const prompt = autoReplyPrompt({channelName:'test',context:[{content:'古い依頼'}],candidates:[post(2,'ww')]});
    assert.match(prompt, /履歴.*過去の依頼/);
    assert.match(prompt, /evidence_quote/);
    assert.ok(prompt.includes('古い依頼'));
    assert.ok(prompt.includes('"message_id":"2"'));
});
