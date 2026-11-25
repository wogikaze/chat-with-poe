import test from 'node:test';
import assert from 'node:assert/strict';
import { readGithub } from '../tools/github-read.js';

test('GitHub reader constrains destinations and decodes actual source', async () => {
    let calls = 0;
    const fetchImpl = async (url, options) => {
        calls++;
        assert.equal(url, 'https://api.github.com/repos/team/repo/contents/src/x.ts?ref=feature%2Fx');
        assert.equal(options.redirect, 'error');
        assert.equal(options.headers.Authorization, undefined);
        return new Response(JSON.stringify({ type: 'file', encoding: 'base64', content: Buffer.from('actual source').toString('base64'), sha: 'abc' }));
    };
    assert.equal((await readGithub({ repository: 'team/repo', operation: 'file', ref: 'feature/x', path: 'src/x.ts' }, { fetchImpl })).source, 'actual source');
    await assert.rejects(readGithub({ repository: 'https://localhost/x', operation: 'file' }, { fetchImpl }));
    await assert.rejects(readGithub({ repository: 'team/repo', operation: 'file', path: '../secret' }, { fetchImpl }));
    assert.equal(calls, 1);
});
test('GitHub errors and incomplete files cannot masquerade as retrieved source', async () => {
    const args = { repository: 'team/repo', operation: 'file', path: 'x' };
    await assert.rejects(readGithub(args, { fetchImpl: async () => new Response('', { status: 403 }) }), /403/);
    await assert.rejects(readGithub(args, { fetchImpl: async () => new Response(JSON.stringify({ type: 'file', encoding: 'none' })) }), /readable/);
});
