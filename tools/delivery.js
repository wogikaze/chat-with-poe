import { resolveGroundingText, resolveGroundingLink } from './grounding-links.js';

// Discord counts UTF-16 code units. Slice only between Unicode code points.
function safeCut(text, available) {
    let cut = Math.min(text.length, available);
    if (cut > 0 && cut < text.length && /[\uD800-\uDBFF]/.test(text[cut - 1]) && /[\uDC00-\uDFFF]/.test(text[cut])) cut--;
    return cut;
}

export function nextFence(line, fence) {
    const match = line.match(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)\r?\n?$/);
    if (!match) return fence;
    const [, marker, info] = match;
    if (fence) return marker[0] === fence.marker[0] && marker.length >= fence.marker.length && !info.trim() ? null : fence;
    if (marker[0] === '`' && info.includes('`')) return null;
    return { marker, opening: `${marker}${info}` };
}

function tooLong(kind) {
    return Object.assign(new RangeError(`${kind} exceeds the message limit; deliver the original as an attachment`), {
        code: 'DISCORD_ATOMIC_TOO_LONG',
    });
}

// Find a balanced Markdown label/destination, respecting escapes, nested
// parentheses and optional quoted titles. Never split a valid link's syntax.
function balancedEnd(text, start, open, close, cache) {
    if (cache.has(start)) return cache.get(start);
    const stack = [];
    let quote = null, angle = false;
    for (let i = start; i < text.length; i++) {
        const ch = text[i];
        if (ch === '\\') { i++; continue; }
        if (open === '(') {
            if (quote) { if (ch === quote) quote = null; continue; }
            if (angle) { if (ch === '>') angle = false; continue; }
            if (ch === '<') { angle = true; continue; }
            if ((ch === '"' || ch === "'") && /\s/.test(text[i - 1] || '')) { quote = ch; continue; }
        }
        if (ch === open) stack.push(i);
        else if (ch === close && stack.length) {
            cache.set(stack.pop(), i + 1);
            if (!stack.length) return i + 1;
        }
    }
    for (const position of stack) cache.set(position, -1);
    return -1;
}

function linkEnd(text, start, labels, destinations) {
    const bracket = text[start] === '!' ? start + 1 : start;
    const label = balancedEnd(text, bracket, '[', ']', labels);
    if (label < 0) return -1;
    if (text[label] === '(') return balancedEnd(text, label, '(', ')', destinations);
    if (text[label] === '[') return balancedEnd(text, label, '[', ']', labels);
    return -1;
}

function inlineCodeEnd(text, start) {
    let width = 1;
    while (text[start + width] === '`') width++;
    let at = start + width;
    while (at < text.length) {
        const next = text.indexOf('`', at);
        if (next < 0) break;
        let end = next + 1;
        while (text[end] === '`') end++;
        if (end - next === width) return end;
        at = end;
    }
    return -1;
}

function plainUrlEnd(text, start) {
    const match = text.slice(start).match(/^(?:https?:\/\/|ftp:\/\/|www\.)[^\s<>`"]+/iu);
    if (!match) return -1;
    // Keep adjacent punctuation in the same unit as well. Guessing where a
    // sentence ends could split a valid URL ending in ?, ; or a parenthesis.
    return start + match[0].length;
}

function* proseTokens(text) {
    const labels = new Map(), destinations = new Map();
    let plain = 0;
    for (let i = 0; i < text.length;) {
        if (text[i] === '\\') { i += 2; continue; }
        let end = -1;
        {
            if (text[i] === '`') end = inlineCodeEnd(text, i);
            else if (text[i] === '[' || (text[i] === '!' && text[i + 1] === '[')) end = linkEnd(text, i, labels, destinations);
            else if (text[i] === '<' && /^(?:https?:\/\/|ftp:\/\/)/i.test(text.slice(i + 1))) {
                const close = text.indexOf('>', i + 1);
                if (close >= 0 && !/\s/.test(text.slice(i + 1, close))) end = close + 1;
            } else if (text[i] === 'h' || text[i] === 'H' || text[i] === 'f' || text[i] === 'F' || text[i] === 'w' || text[i] === 'W') end = plainUrlEnd(text, i);
        }
        if (end > i) {
            if (i > plain) yield { text: text.slice(plain, i), atomic: false };
            yield { text: text.slice(i, end), atomic: true, inlineCode: text[i] === '`' };
            plain = end; i = end;
        } else i++;
    }
    if (plain < text.length) yield { text: text.slice(plain), atomic: false };
}

function codeParts(opening, body, closing, fence, limit) {
    const prefix = /\n$/.test(opening) ? opening : `${opening}\n`;
    const close = closing || fence.marker;
    const render = (content, final) => prefix + content + (content.endsWith('\n') || !content ? '' : '\n') + (final ? close : fence.marker);
    const whole = render(body.join(''), true);
    if (whole.length <= limit) return [whole];
    if (render('', true).length > limit || render('😀', false).length > limit) throw tooLong('Code fence');
    const parts = [];
    let current = '';
    for (const line of body) {
        if (render(line, false).length > limit || render(line, true).length > limit) throw tooLong('Code line');
        // Reserve enough space for either the original or a synthetic closer.
        if (render(current + line, false).length > limit || render(current + line, true).length > limit) {
            parts.push(render(current, false)); current = '';
        }
        current += line;
    }
    parts.push(render(current, true));
    return parts;
}

function* markdownParts(text, limit, { rawCode = false } = {}) {
    const lines = text.match(/[^\n]*\n|[^\n]+$/g) || [];
    let prose = '';
    for (let i = 0; i < lines.length; i++) {
        const fence = nextFence(lines[i], null);
        if (!fence) { prose += lines[i]; continue; }
        if (prose) { yield { text: prose, atomic: false }; prose = ''; }
        const opening = lines[i];
        const body = [];
        let closing = '';
        while (++i < lines.length) {
            if (nextFence(lines[i], fence) === null) { closing = lines[i]; break; }
            body.push(lines[i]);
        }
        if (rawCode) yield { text: opening + body.join('') + closing, atomic: true };
        else for (const part of codeParts(opening, body, closing, fence, limit)) yield { text: part, atomic: true };
    }
    if (prose) yield { text: prose, atomic: false };
}

export function splitDiscordMessage(value, limit = 2000) {
    if (!Number.isInteger(limit) || limit < 16) throw new RangeError('Message limit must be at least 16');
    const text = String(value ?? '');
    if (!text) return [''];
    const chunks = [];
    let current = '';
    const flush = () => { if (current) chunks.push(current); current = ''; };
    const atomic = value => {
        if (value.length > limit) throw tooLong('URL, link, inline code or block');
        if (current.length + value.length > limit) flush();
        current += value;
    };
    const plain = value => {
        // Prefer complete lines, then words. Only ordinary text can
        // fall back to a code-point boundary; protected Markdown remains intact.
        const units = value.match(/[^\n]*\n|[^\n]+$/g) || [];
        for (const line of units) {
            if (line.length <= limit) { atomic(line); continue; }
            for (const word of line.match(/\s+|\S+/gu) || []) {
                if (word.length <= limit) { atomic(word); continue; }
                let rest = word;
                while (rest) {
                    const cut = safeCut(rest, limit - current.length);
                    if (!cut) { flush(); continue; }
                    current += rest.slice(0, cut); rest = rest.slice(cut);
                    if (rest) flush();
                }
            }
        }
    };
    for (const part of markdownParts(text, limit)) {
        if (part.atomic) { atomic(part.text); continue; }
        for (const token of proseTokens(part.text)) {
            if (token.atomic) atomic(token.text);
            else plain(token.text);
        }
    }
    flush();
    return chunks;
}

export async function normalizeCitationLinks(value, options) {
    const text = String(value ?? '');
    if (!text.includes('vertexaisearch.cloud.google.com/grounding-api-redirect/')) return text;
    const pieces = [];
    const pending = [];
    const resolved = new Map();
    const resolver = options?.resolve || resolveGroundingLink;
    const resolve = (url, settings) => {
        if (!resolved.has(url)) resolved.set(url, Promise.resolve().then(() => resolver(url, settings)));
        return resolved.get(url);
    };
    for (const part of markdownParts(text, Number.MAX_SAFE_INTEGER, { rawCode: true })) {
        if (part.atomic) { pieces.push(part.text); continue; }
        for (const token of proseTokens(part.text)) {
            const index = pieces.length;
            pieces.push(token.text);
            if (!token.inlineCode && token.text.includes('vertexaisearch.cloud.google.com/grounding-api-redirect/')) pending.push(index);
        }
    }
    for (let at = 0; at < pending.length; at += 4) {
        await Promise.all(pending.slice(at, at + 4).map(async index => {
            pieces[index] = await resolveGroundingText(pieces[index], { ...options, resolve });
        }));
    }
    return pieces.join('');
}

function payloads(text) {
    try { return splitDiscordMessage(text).map(content => ({ content })); }
    catch (error) {
        if (error.code !== 'DISCORD_ATOMIC_TOO_LONG') throw error;
        return [{ content: 'URLやコードを途中で切らずに読めるよう、全文を添付します。',
            files: [{ attachment: Buffer.from(String(text), 'utf8'), name: 'reply.md' }] }];
    }
}

export async function replyToInteraction(interaction, text) {
    const parts = payloads(await normalizeCitationLinks(text));
    await interaction.editReply({ ...parts[0], allowedMentions: { parse: [] } });
    for (const part of parts.slice(1)) {
        await interaction.followUp({ ...part, ephemeral: interaction.ephemeral === true, allowedMentions: { parse: [] } });
    }
}

export async function replyToMessage(message, text) {
    const parts = payloads(await normalizeCitationLinks(text));
    await message.reply({ ...parts[0], allowedMentions: { parse: [], repliedUser: false } });
    for (const part of parts.slice(1)) {
        await message.channel.send({ ...part, allowedMentions: { parse: [] } });
    }
}
