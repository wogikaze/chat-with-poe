import test from 'node:test';
import assert from 'node:assert/strict';
import { createRunObserver } from '../tools/dsh-timing.js';
import { metadata } from '../tools/telemetry.js';
import { apply as github } from '../tools/dsh-github-tool.js';
import { apply as general } from '../tools/dsh-general-tools.js';
import { apply as code } from '../tools/dsh-code-tool.js';

test('timings distinguish model latency, tool duration and overlapping parallel work without logging content', () => {
    const logs = [];
    let time = 100;
    const observer = createRunObserver({ model: 'gemini-4-argon', queueMs: 3, startupMs: 4, now: () => time,
        emit: (event, fields) => logs.push({ event, ...metadata(fields) }) });
    const notify = (type, at, data = {}) => observer.notification({ method: 'session.event', params: { event: { type, time: at, data } } });
    notify('step/start', 100);
    notify('assistant/message', 180, { usage: { inputTokens: 12, outputTokens: 4 }, stream: [{ type: 'chunk', time: 150, chunk: { type: 'block-start' } }], message: { content: 'SECRET' } });
    notify('tool/call', 181, { callId: 'a', name: 'read_github', arguments: 'SECRET' });
    notify('tool/call', 182, { callId: 'b', name: 'read_document' });
    notify('tool/result', 191, { message: { toolCallId: 'a', content: 'SECRET' } });
    notify('tool/result', 201, { message: { toolCallId: 'b' } });
    time = 210;
    observer.complete();
    assert.equal(logs.find(r => r.event === 'dsh_model_step').first_token_ms, 50);
    const total = logs.at(-1);
    assert.equal(total.model_ms, 80);
    assert.equal(total.tool_ms, 20); // union of concurrent tool intervals, not sum
    assert.equal(total.duration_ms, 110);
    assert.equal(JSON.stringify(logs).includes('SECRET'), false);
});
test('all independent custom tools declare parallel execution safety', () => {
    const registered = [];
    const ctx = { tools: { register: definition => registered.push(definition) } };
    github(ctx); general(ctx); code(ctx);
    assert.equal(registered.length, 5);
    const valid = {
        read_github: { repository: 'a/b', operation: 'repository' },
        read_document: { url: 'https://example.com/a.txt' },
        inspect_data: { text: 'x' }, date_time: {},
        execute_code: { language: 'javascript', source: 'console.log(1)' },
    };
    for (const definition of registered) assert.equal(definition.isConcurrencySafe(valid[definition.name]), true, definition.name);
});
