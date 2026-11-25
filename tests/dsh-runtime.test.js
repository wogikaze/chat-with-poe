import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { existsSync } from 'node:fs';

const instances = [];
let onLongRun;
class FakeHarness {
    constructor(options) { this.options = options; this.starts = 0; this.closes = 0; this.sessions = []; instances.push(this); }
    async start() { this.starts++; await new Promise(resolve => setImmediate(resolve)); }
    async close() { this.closes++; }
    session(id) {
        this.sessions.push(id);
        return { run: async content => {
            if (content === 'rate-limited') return { finalResponse: '', events: [{ type: 'turn/end', data: { reason: { kind: 'error', error: { code: 'RATE_LIMIT' } } } }] };
            if (content === 'empty') return { finalResponse: '', events: [] };
            if (content === 'long-running') return new Promise(resolve => onLongRun(resolve));
            if (content === 'disconnect' && instances.indexOf(this) === 0) throw new Error('JSON-RPC input closed');
            if (content === 'fallback' && this.options.model !== 'gemini-3.1-pro-preview') throw new Error('model unavailable');
            return { finalResponse: content };
        } };
    }
}
globalThis.__poeTestHarness = FakeHarness;
const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
        if (specifier === '@deepseek-ai/dsh-sdk-client') return { url: 'poe-test:sdk', shortCircuit: true };
        return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
        if (url === 'poe-test:sdk') return { format: 'module', source: 'export const DeepSeekHarness = globalThis.__poeTestHarness;', shortCircuit: true };
        return nextLoad(url, context);
    },
});

process.env.ANTHROPIC_API_KEY = 'test-key';
const { runInDsh, closeDsh, REPLY_MODEL } = await import('../tools/dsh-runtime.js');
hooks.deregister();
delete globalThis.__poeTestHarness;

test('concurrent and sequential requests share one process with fresh sessions; disconnect recovers', async () => {
    try {
        assert.deepEqual(await Promise.all([
            runInDsh({ sessionId: 'a', content: 'first' }),
            runInDsh({ sessionId: 'b', content: 'second' }),
        ]), ['first', 'second']);
        assert.equal(await runInDsh({ sessionId: 'a', content: 'third' }), 'third');
        assert.equal(instances.length, 1);
        assert.equal(instances[0].starts, 1);
        assert.equal(instances[0].closes, 0);
        assert.equal(instances[0].options.model, REPLY_MODEL);
        assert.equal(REPLY_MODEL, 'claude-opus-5-5');
        assert.equal(instances[0].options.reasoningEffort, process.env.DSH_REASONING_EFFORT || 'medium');
        assert.equal(instances[0].options.requestTimeoutMs, 30000);
        assert.notEqual(instances[0].options.processCwd, instances[0].options.cwd);
        assert.ok(existsSync(instances[0].options.processCwd));
        assert.equal(existsSync(path.join(instances[0].options.processCwd, ".env")), false);
        assert.equal(new Set(instances[0].sessions).size, 3);
        assert.equal(await runInDsh({ sessionId: 'a', content: 'disconnect' }), 'disconnect');
        assert.equal(instances[0].closes, 1);
        assert.equal(instances.length, 2);
        await runInDsh({ sessionId: 'a', content: 'after recovery' });
        assert.equal(instances.length, 2);
        assert.equal(instances[1].closes, 0);
    } finally { await closeDsh(); }
    assert.equal(instances[1].closes, 1);
});

test('model and tool work survives ten minutes without an application deadline', async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    let release;
    let admitted;
    const started = new Promise(resolve => { admitted = resolve; });
    onLongRun = resolve => { release = resolve; admitted(); };
    let settled = false;
    const pending = runInDsh({ sessionId: 'long', content: 'long-running' })
        .then(value => { settled = true; return value; });
    try {
        await started;
        t.mock.timers.tick(600000);
        await Promise.resolve();
        assert.equal(settled, false);
        release({ finalResponse: 'finished after ten minutes' });
        assert.equal(await pending, 'finished after ten minutes');
    } finally {
        t.mock.timers.reset();
        await closeDsh();
    }
});

test('model failures and empty responses are reported as failures', async () => {
    try {
        await assert.rejects(runInDsh({ sessionId: 'failure', content: 'empty' }), /empty response/);
        await assert.rejects(runInDsh({ sessionId: 'failure', content: 'rate-limited' }), /RATE_LIMIT/);
    } finally { await closeDsh(); }
});

test('failed models fall through in order until one returns an answer', async () => {
    const start = instances.length;
    try {
        assert.equal(await runInDsh({ sessionId: 'fallback', content: 'fallback' }), 'fallback');
        assert.deepEqual(instances.slice(start).map(({ options }) => [options.provider, options.model]),
            [['anthropic', REPLY_MODEL], ['google-vertex', 'gemini-3.1-pro-preview']]);
    } finally { await closeDsh(); }
});
