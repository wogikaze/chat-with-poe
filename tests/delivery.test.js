import test from "node:test";
import assert from "node:assert/strict";
import { nextFence, splitDiscordMessage, replyToInteraction, replyToMessage } from "../tools/delivery.js";

function assertValid(chunks, limit) {
    for (const chunk of chunks) {
        assert.ok(chunk.length <= limit, `oversized chunk: ${chunk.length}`);
        assert.ok(chunk.isWellFormed(), "split surrogate pair");
        let fence = null;
        for (const line of chunk.match(/[^\n]*\n|[^\n]+$/g) || []) fence = nextFence(line, fence);
        assert.equal(fence, null, "unclosed fence");
    }
}

test("plain text and emoji retain every code point at the UTF-16 boundary", () => {
    for (const input of ["a".repeat(1999) + "😀".repeat(3000), "🧑🏽‍💻\n".repeat(1400), "short text"]) {
        const chunks = splitDiscordMessage(input);
        assertValid(chunks, 2000);
        assert.equal(chunks.join(""), input);
    }
});

test("long code blocks split between complete lines and retain their language and source", () => {
    const body = ('console.log("😀");\n').repeat(700);
    const chunks = splitDiscordMessage(`\`\`\`js\n${body}\`\`\``);
    assertValid(chunks, 2000);
    assert.ok(chunks.every(chunk => chunk.startsWith("```js\n")));
    assert.equal(chunks.map(chunk => chunk.replace(/^```js\n/, "").replace(/```$/, "")).join(""), body);
});

test("four-backtick and tilde fences ignore shorter and inline markers", () => {
    const input = "inline `` ``` `` is prose\n````js\n" + ("```\n😀hello\n".repeat(100)) + "````\n~~~py\n" + ("x".repeat(400) + "\n").repeat(10) + "~~~";
    assertValid(splitDiscordMessage(input), 2000);
    const outer = nextFence("````js\n", null);
    assert.equal(nextFence("```\n", outer), outer);
    assert.equal(nextFence("`````\n", outer), null);
    assert.equal(nextFence("inline ```\n", null), null);
});

test("an enormous fence is rejected rather than looping or exceeding Discord limits", () => {
    assert.throws(() => splitDiscordMessage("```" + "a".repeat(2000) + "\nx"), RangeError);
});

test("all interaction fragments stay ephemeral and disable mentions", async () => {
    const sent = [];
    await replyToInteraction({ ephemeral: true, editReply: async p => sent.push(p), followUp: async p => sent.push(p) }, "😀".repeat(2500));
    assert.equal(sent.length, 3);
    assert.ok(sent.slice(1).every(p => p.ephemeral === true));
    assert.ok(sent.every(p => p.allowedMentions.parse.length === 0));
});

test("message fragments cannot trigger user/role/everyone mentions", async () => {
    const sent = [];
    await replyToMessage({ reply: async p => sent.push(p), channel: { send: async p => sent.push(p) } }, "@everyone".repeat(500));
    assert.ok(sent.length > 1);
    assert.ok(sent.every(p => p.allowedMentions.parse.length === 0));
    assert.equal(sent[0].allowedMentions.repliedUser, false);
});

test('bare URLs, autolinks and Markdown links move whole to the next message', () => {
    for (const atom of [
        'https://example.com/docs/' + 'a'.repeat(100) + '?x=1&y=2#fragment',
        '<https://example.com/a(b)?x=1&y=2>',
        '[説明 [補足]](https://example.com/a_(b) "リンクの説明")',
        '![画像](<https://example.com/a_(b).png> "画像 (例)")',
        '`one inline code span with spaces`',
    ]) {
        const input = '前置き'.repeat(30) + atom + ' 後書き\n';
        const chunks = splitDiscordMessage(input, 180);
        assertValid(chunks, 180);
        assert.equal(chunks.join(''), input);
        assert.equal(chunks.filter(chunk => chunk.includes(atom)).length, 1, `split protected text: ${atom}`);
    }
});

test('code blocks that fit one message stay intact after a long paragraph', () => {
    const block = '```ts\nconst link = "https://example.com/";\nconsole.log(link);\n```\n';
    const input = '前置き'.repeat(660) + '\n' + block + '後書き';
    const chunks = splitDiscordMessage(input);
    assertValid(chunks, 2000);
    assert.equal(chunks.join(''), input);
    assert.ok(chunks.some(chunk => chunk.includes(block)));
});

test('fence closing at a boundary never appends a closer to a code line or creates an empty block', () => {
    for (let size = 1; size <= 150; size++) {
        const input = '前置き\n```py\n' + ('x = 1\n'.repeat(size)) + '```\n後書き';
        const chunks = splitDiscordMessage(input, 80);
        assertValid(chunks, 80);
        assert.ok(chunks.every(chunk => !chunk.includes('```py\n```')), 'empty continuation');
        const source = chunks.join('\n').match(/x = 1/g) || [];
        assert.equal(source.length, size);
    }
});

test('CRLF fences, adjacent blocks and unclosed input remain balanced', () => {
    for (const input of [
        '```js\r\n' + 'const x = 1;\r\n'.repeat(60) + '```\r\n終わり',
        '```js\n' + 'a();\n'.repeat(60) + '```\n```py\n' + 'b()\n'.repeat(60) + '```',
        '```js\n' + 'a();\n'.repeat(60),
    ]) assertValid(splitDiscordMessage(input, 100), 100);
});

test('oversized links, single code lines and fence headers are delivered as a lossless attachment', async () => {
    for (const input of [
        '前置き\nhttps://example.com/' + 'a'.repeat(2100) + '\n後書き',
        '[長いリンク](https://example.com/' + 'a'.repeat(2100) + ')',
        '```js\n' + '😀'.repeat(1500) + '\n```',
        '```' + 'a'.repeat(2100) + '\nbody\n```',
    ]) {
        assert.throws(() => splitDiscordMessage(input), {code:'DISCORD_ATOMIC_TOO_LONG'});
        const sent = [];
        await replyToMessage({reply:async p=>sent.push(p),channel:{send:async p=>sent.push(p)}}, input);
        assert.equal(sent.length, 1);
        assert.equal(sent[0].files[0].name, 'reply.md');
        assert.equal(sent[0].files[0].attachment.toString('utf8'), input);
        assert.equal(sent[0].allowedMentions.repliedUser, false);
        assert.ok(sent[0].content.length <= 2000);
        const interactions = [];
        await replyToInteraction({ephemeral:true,editReply:async p=>interactions.push(p),followUp:async p=>interactions.push(p)}, input);
        assert.equal(interactions.length, 1);
        assert.equal(interactions[0].files[0].attachment.toString('utf8'), input);
        assert.deepEqual(interactions[0].allowedMentions.parse, []);
    }
});

test('escaped brackets and malformed Markdown remain lossless without repeated unbounded lookahead', () => {
    const input = '\\[not a link] ' + '['.repeat(20000) + '\\`text';
    const chunks = splitDiscordMessage(input);
    assert.equal(chunks.join(''), input);
    assert.ok(chunks.every(chunk => chunk.length <= 2000));
    for (const url of ['https://example.com/?', 'https://example.com/a_(b);', 'https://example.com/a(b)).']) {
        const text = 'prefix '.repeat(15) + url + ' rest';
        const parts = splitDiscordMessage(text, 120);
        assert.equal(parts.join(''), text);
        assert.ok(parts.some(part => part.includes(url)));
    }
});
