import test from 'node:test';
import assert from 'node:assert/strict';
import { HttpFetchProvider } from '@deepseek-ai/dsh-web-fetch-http';
import { createGroundingLinkResolver, resolveGroundingText } from '../tools/grounding-links.js';
import { normalizeCitationLinks, splitDiscordMessage } from '../tools/delivery.js';
import { createVertexSearch } from '../tools/vertex-search.js';
const source = 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/token';
const destination = 'https://publisher.example/article?q=one&lang=ja#section';
const fakeResponse = (status, location) => new Response('', {status,headers:location ? {location}: {}});
function transport(respond) {
    const calls = [];
    let closed = 0;
    return {calls,get closed(){return closed;},async requestOnce(url,signal){
        signal.throwIfAborted();calls.push(url.href);
        return {response:respond(url),close:async()=>{closed++;}};
    }};
}
test('publisher redirects resolve without bodies, preserving query/fragment; success is cached', async () => {
    let now = 0;
    const provider = transport(url => url.href === source ? fakeResponse(302, 'https://publisher.example/old')
        : url.pathname === '/old' ? fakeResponse(301,destination) : fakeResponse(200));
    const resolve = createGroundingLinkResolver({provider,now:()=>now,cacheMs:10});
    assert.equal(await resolve(source),destination);
    assert.equal(provider.closed,3);
    assert.equal(await resolve(source),destination);
    assert.equal(provider.calls.length,3);
    now = 11;
    assert.equal(await resolve(source),destination);
    assert.equal(provider.calls.length,6);
    assert.equal(await resolve(destination),destination);
    assert.equal(provider.calls.length,6);
});
test('redirect loops, missing locations and unsafe schemes or credentials fail closed', async () => {
    for (const location of [source,'file:///etc/passwd','https://user:pass@publisher.example/']) {
        const provider = transport(()=>fakeResponse(302,location));
        await assert.rejects(createGroundingLinkResolver({provider})(source));
        assert.equal(provider.calls.length,1);
        assert.equal(provider.closed,1);
    }
    await assert.rejects(createGroundingLinkResolver({provider:transport(()=>fakeResponse(302))})(source),/Location/);
});
test('cross-origin resolution cannot fetch loopback or metadata service endpoints', async () => {
    for(const location of ['http://127.0.0.1/','http://[::1]/','http://169.254.169.254/latest/meta-data/']) {
        const safe = new HttpFetchProvider({maxResponseBytes:1024,maxBodyChars:1024,timeoutMs:1000,maxRedirects:0,userAgent:'test'});
        const provider = {requestOnce:async(url,signal)=>url.href === source
            ? {response:fakeResponse(302,location),close:async()=>{}}
            : safe.requestOnce(url,signal)};
        await assert.rejects(createGroundingLinkResolver({provider})(source),/non-public|blocked/i);
    }
});
test('a cancelled caller cannot issue a citation request', async () => {
    const provider = transport(()=>fakeResponse(200));
    await assert.rejects(createGroundingLinkResolver({provider})(source,{signal:AbortSignal.abort()}));
    assert.equal(provider.calls.length,0);
});
test('citations use the destination in angle brackets without duplicate wrappers or guessed URLs', async () => {
    const resolve = async url => {assert.equal(url,source);return destination;};
    for(const [input,expected] of [
        [`[記事](${source})`,`記事 <${destination}>`],
        [`[記事 [補足]](${source} "title")`,`記事 [補足] <${destination}>`],
        [`<${source}>`,`<${destination}>`],
        [`参考: ${source}.`,`参考: <${destination}>.`],
    ]) assert.equal(await resolveGroundingText(input,{resolve}),expected);
    const failed = await resolveGroundingText(`[Source](${source})`,{resolve:async()=>{throw new Error('unavailable');}});
    assert.equal(failed,'Source （出典URLを解決できませんでした）');
    assert.ok(!failed.includes('vertexaisearch'));
});
test('delivery rewrites citations while preserving inline and fenced code literally', async () => {
    const code = `\`\`\`js\nconst url = "${source}";\n\`\`\``;
    const inline = `\`${source}\``;
    const input = `参考 [記事](${source})\n再掲 <${source}>\n${inline}\n${code}\n`;
    let calls = 0;
    const result = await normalizeCitationLinks(input,{resolve:async()=>{calls++;return destination;}});
    assert.equal(result,`参考 記事 <${destination}>\n再掲 <${destination}>\n${inline}\n${code}\n`);
    assert.equal(calls,1);
    assert.equal(splitDiscordMessage(result).join(''),result);
    const unclosed = `\`\`\`js\n${source}`;
    assert.equal(await normalizeCitationLinks(unclosed,{resolve:async()=>{throw new Error('code must not be fetched');}}),unclosed);
});
test('Vertex search replaces grounding metadata and inline citations, deduplicating destinations', async () => {
    const auth = {getClient:async()=>({getRequestHeaders:async()=>({Authorization:'Bearer private-test'})})};
    const resolveCalls=[];
    const search = createVertexSearch({auth,projectId:'test-project',resolveLink:async(url,options)=>{
        assert.ok(options.signal);resolveCalls.push(url);return destination;
    },fetchImpl:async()=>new Response(JSON.stringify({candidates:[{content:{parts:[{text:`[記事](${source})`}]},
        groundingMetadata:{groundingChunks:[{web:{uri:source,title:'記事'}},{web:{uri:source+'2',title:'同じ記事'}}]}}]}))});
    const result=await search({query:'test'});
    assert.equal(result.sources.length,1);
    assert.equal(result.sources[0].url,destination);
    assert.equal(result.content,`記事 <${destination}>`);
    assert.ok(!JSON.stringify(result).includes('vertexaisearch'));
    assert.equal(resolveCalls.length,2);
});
