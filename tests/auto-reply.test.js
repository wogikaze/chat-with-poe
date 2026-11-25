import test from 'node:test';
import assert from 'node:assert/strict';
import { createAutoReplyService } from '../tools/auto-reply-service.js';
const message = { id: '123', channelId: '456', guildId: '789', author: { id: '111' } };
test('classifier applies confidence threshold and rejects malformed decisions', async () => {
    for (const [result, expected] of [
        [{ needs_reply: true, confidence: 0.95 }, true],
        [{ needs_reply: true, confidence: 0.5 }, false],
        [{ needs_reply: false, confidence: 1 }, false],
        [{ needs_reply: true, confidence: 2 }, false],
        [{ needs_reply: true, confidence: '1' }, false],
    ]) {
        const service = createAutoReplyService({ complete: async () => JSON.stringify(result) });
        assert.equal(await service.classify('test', message), expected);
        service.close();
    }
});
test('deadline aborts upstream, bounds admission and allows later requests', async () => {
    let signal;
    const service = createAutoReplyService({ timeoutMs: 10, maxConcurrent: 1,
        complete: async args => { signal = args.signal; return new Promise(() => {}); } });
    const first = service.classify('test', message);
    assert.equal(await service.classify('busy', message), false);
    assert.equal(await first, false);
    assert.equal(signal.aborted, true);
    service.close();
    assert.equal(await service.classify('closed', message), false);
});
test('close interrupts in-flight classifications', async () => {
    const service = createAutoReplyService({ complete: async () => new Promise(() => {}) });
    const job = service.classify('test', message);
    service.close();
    assert.equal(await job, false);
});

test('automatic replies require a current target, exact request evidence and a concrete goal', async () => {
    const candidate = { ...message, content: 'Poe、配列を逆順にする方法を教えて' };
    const valid = { needs_reply: true, confidence: 0.99, target_message_id: candidate.id,
        intent: 'request', evidence_quote: '配列を逆順にする方法を教えて', reply_goal: 'Pythonのリストを逆順にする方法を説明する' };
    for (const [change, allowed] of [
        [{}, true], [{ target_message_id: 'old-history-message' }, false],
        [{ evidence_quote: 'ユーザーが言っていない依頼' }, false],
        [{ reply_goal: '' }, false], [{ intent: 'none' }, false], [{ confidence: 0.5 }, false],
    ]) {
        const service = createAutoReplyService({ complete: async input => {
            assert.ok(input.responseSchema.required.includes('evidence_quote'));
            return JSON.stringify({ ...valid, ...change });
        } });
        const decision = await service.classify('test', candidate, { candidates: [candidate] });
        assert.equal(Boolean(decision), allowed);
        if (allowed) assert.equal(decision.target_message_id, candidate.id);
        service.close();
    }
});
