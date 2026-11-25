import test from 'node:test';
import assert from 'node:assert/strict';
import { dateTime, inspectData, parseCsv } from '../tools/data-tools.js';
import { DocumentFetchProvider, readDocument, textWindow, extractPdf } from '../tools/document-reader.js';
import { createVertexSearch } from '../tools/vertex-search.js';
import { readGithub } from '../tools/github-read.js';

test('date_time handles DST and requires an unambiguous instant', () => {
    const result = dateTime({ instant: '2026-03-08T06:30:00Z', timezone: 'America/New_York', add_seconds: 3600 });
    assert.equal(result.utc, '2026-03-08T07:30:00.000Z');
    assert.match(result.local, /03:30:00/);
    assert.throws(() => dateTime({ instant: '2026-01-01T12:00:00' }), /offset/);
    assert.throws(() => dateTime({ timezone: 'Not/AZone' }));
});
test('CSV handles quoted delimiters, embedded newlines, escaped quotes and ragged rows', () => {
    assert.deepEqual(parseCsv('a,b\r\n"x,y","line\n""two"""\r\n'), [['a','b'],['x,y','line\n"two"']]);
    const r = inspectData({ format: 'csv', text: 'name,amount\na,2\nb,3\nc,\nd\n' });
    assert.equal(r.row_count, 4);
    assert.equal(r.inconsistent_rows, 1);
    assert.equal(r.columns[1].sum, 5);
    assert.equal(r.columns[1].empty, 2);
    assert.throws(() => parseCsv('"unclosed'), /quote/);
});
test('JSON pointer stays within own properties; text search is literal', () => {
    assert.equal(inspectData({ format: 'json', text: '{"a/b":{"~x":4}}', pointer: '/a~1b/~0x' }).value, '4');
    assert.throws(() => inspectData({ format: 'json', text: '{}', pointer: '/constructor' }), /not found/);
    assert.equal(inspectData({ text: 'a.*\nb', query: '.*' }).matches[0].line, 1);
    assert.throws(() => inspectData({ text: 'a'.repeat(200001) }), /limit/);
});
test('document windows expose remaining data and reject invalid ranges', async () => {
    assert.deepEqual(textWindow('abcdef', 1, 3), { text: 'bcd', offset: 1, total_chars: 6, next_offset: 4 });
    const provider = { fetch: async () => ({ url: 'https://example.com/a', statusCode: 200, body: { kind: 'text', content: 'abcdef' }, truncated: true }) };
    const r = await readDocument({ url: 'https://example.com/a', length: 3 }, { provider });
    assert.equal(r.source_truncated, true);
    assert.equal(r.next_offset, 3);
    assert.throws(() => textWindow('x', -1), /offset/);
    assert.throws(() => new DocumentFetchProvider({ firstPage: 1, lastPage: 21 }), /pages/);
});
test('document fetch blocks local files, loopback, metadata endpoints and credentials', async () => {
    const reader = new DocumentFetchProvider();
    for (const url of ['file:///etc/passwd', 'http://127.0.0.1/', 'http://[::1]/', 'http://169.254.169.254/latest/meta-data/', 'https://user:pass@example.com/']) {
        await assert.rejects(reader.fetch({ url }));
    }
});
test('PDF extraction reads a real text PDF and rejects invalid data', async () => {
    const parts = ['%PDF-1.4\n'];
    const offsets = [0];
    const objects = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ];
    const stream = 'BT /F1 12 Tf 72 720 Td (Poe PDF verification) Tj ET\n';
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}endstream`);
    for (const [i, obj] of objects.entries()) { offsets.push(Buffer.byteLength(parts.join(''))); parts.push(`${i + 1} 0 obj\n${obj}\nendobj\n`); }
    const xref = Buffer.byteLength(parts.join(''));
    parts.push(`xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    assert.match(await extractPdf(Buffer.from(parts.join(''))), /Poe PDF verification/);
    await assert.rejects(extractPdf(Buffer.from('invalid')), /PDF extraction failed/);
});
test('Vertex search uses ADC and actual grounding metadata; ungrounded prose fails', async () => {
    let grounded = true;
    const auth = { getClient: async () => ({ getRequestHeaders: async () => ({ Authorization: 'Bearer test' }) }) };
    const search = createVertexSearch({ auth, projectId: 'test-project', location: 'global', fetchImpl: async (url, options) => {
        assert.match(url, /^https:\/\/aiplatform.googleapis.com\/v1\/projects\/test-project\//);
        assert.equal(options.redirect, 'error');
        assert.deepEqual(JSON.parse(options.body).tools, [{ googleSearch: {} }]);
        return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'result' }] }, groundingMetadata: { groundingChunks: grounded ? [{ web: { uri: 'https://example.com', title: 'Source' } }] : [] } }] }));
    } });
    assert.equal((await search({ query: 'test' })).sources[0].url, 'https://example.com');
    grounded = false;
    await assert.rejects(search({ query: 'test' }), /no grounded sources/);
    const controller = new AbortController(); controller.abort();
    await assert.rejects(search({ query: 'test' }, controller.signal));
});
test('GitHub tree paging/filter and source windows do not silently omit remaining content', async () => {
    const fetchImpl = async () => new Response(JSON.stringify({ sha: 'commit', tree: Array.from({length: 305}, (_, i) => ({path: `web/${i}.ts`, type: 'blob'})) }));
    const result = await readGithub({ repository: 'a/b', operation: 'tree', path: 'web' }, { fetchImpl });
    assert.equal(result.paths.length, 300); assert.equal(result.next_page, 2);
    const source = await readGithub({ repository: 'a/b', operation: 'file', path: 'x', start_line: 2, end_line: 2 }, { fetchImpl: async () => new Response(JSON.stringify({ type: 'file', encoding: 'base64', content: Buffer.from('a\nb\nc').toString('base64') })) });
    assert.equal(source.source, 'b'); assert.equal(source.next_line, 3);
});
test('GitHub issues and comparisons use fixed read-only routes', async () => {
    await readGithub({ repository: 'a/b', operation: 'issue', number: 42 }, { fetchImpl: async url => {
        assert.equal(url, 'https://api.github.com/repos/a/b/issues/42');
        return new Response(JSON.stringify({ number: 42, body: 'issue', title: 'title' }));
    } });
    await assert.rejects(readGithub({ repository: 'a/b', operation: 'issue', number: -1 }));
});

test('document reader handles source/CSV attachments served as octet-stream without accepting binary data', async () => {
    const reader = new DocumentFetchProvider();
    const result = await reader.readBody(new Response('name,amount\na,2', { headers: { 'content-type': 'application/octet-stream' } }), new URL('https://cdn.discordapp.com/attachments/example.csv'));
    assert.equal(result.body.content, 'name,amount\na,2');
    await assert.rejects(reader.readBody(new Response('a\0b', { headers: { 'content-type': 'application/octet-stream' } }), new URL('https://example.com/x.txt')), /Binary/);
});
