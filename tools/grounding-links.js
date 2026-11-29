import { logError } from "./errors.js";
import { HttpFetchProvider } from '@deepseek-ai/dsh-web-fetch-http';

export function isGroundingUrl(value) {
    try {
        const url = new URL(value);
        return ['https:', 'http:'].includes(url.protocol) && url.hostname === 'vertexaisearch.cloud.google.com'
            && url.pathname.startsWith('/grounding-api-redirect/');
    } catch { return false; }
}
function publicHttpUrl(value) {
    if (typeof value !== 'string' || value.length > 8192) throw new Error('Invalid citation URL');
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Citation URL must be anonymous HTTP(S)');
    return url;
}

export function createGroundingLinkResolver({ provider = new HttpFetchProvider({
    maxResponseBytes: 1024, maxBodyChars: 1024, timeoutMs: 8000, maxRedirects: 0,
    userAgent: 'Poe-Citation-Resolver/1.0',
}), now = Date.now, cacheMs = 3600000, maxCacheEntries = 256 } = {}) {
    const cache = new Map();
    return async function resolve(value, { signal } = {}) {
        signal?.throwIfAborted();
        if (!isGroundingUrl(value)) return value;
        const cached = cache.get(value);
        if (cached && cached.expires > now()) return cached.url;
        cache.delete(value);
        const bounded = signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000);
        let current = publicHttpUrl(value);
        const visited = new Set();
        for (let hop = 0; hop <= 5; hop++) {
            if (visited.has(current.href)) throw new Error('Citation redirect loop');
            visited.add(current.href);
            bounded.throwIfAborted();
            // Each hop uses DSH's anonymous transport with public-address
            // validation and DNS pinning. Never auto-follow a Location or send
            // the Vertex API's authentication headers to source sites.
            const request = await provider.requestOnce(current, bounded);
            let location, redirected;
            try {
                const response = request.response;
                redirected = [301, 302, 303, 307, 308].includes(response.status);
                location = response.headers.get('location');
                await response.body?.cancel(); // No page body is downloaded.
            } finally { await request.close(); }
            if (redirected) {
                if (!location) throw new Error('Citation redirect has no Location');
                if (hop === 5) throw new Error('Too many citation redirects');
                current = publicHttpUrl(new URL(location, current).href);
                continue;
            }
            if (isGroundingUrl(current.href)) throw new Error('Grounding link did not resolve to a publisher');
            cache.set(value, { url: current.href, expires: now() + cacheMs });
            while (cache.size > maxCacheEntries) cache.delete(cache.keys().next().value);
            return current.href;
        }
        throw new Error('Citation redirect resolution failed');
    };
}
export const resolveGroundingLink = createGroundingLinkResolver();

// Restrict replacement to the known Google grounding redirect path. Do not
// guess a publisher URL from a domain-only title or remove URL query data.
const GROUNDING_PATTERN = /https?:\/\/vertexaisearch\.cloud\.google\.com\/grounding-api-redirect\/[^\s<>"'\])}]+/giu;
const citationParts = url => {
    const clean = url.replace(/[.,;!?。、]+$/u, '');
    return [clean, url.slice(clean.length)];
};
export async function resolveGroundingText(text, { resolve = resolveGroundingLink, signal, replacements } = {}) {
    const urls = [...new Set((text.match(GROUNDING_PATTERN) || []).map(url => citationParts(url)[0]))];
    if (!urls.length) return text;
    const mapping = new Map(replacements || []);
    for (let at = 0; at < urls.length; at += 4) {
        await Promise.all(urls.slice(at, at + 4).map(async url => {
            if (mapping.has(url)) return;
            try { mapping.set(url, await resolve(url, { signal })); }
            catch (error) {
                logError("grounding_link_failed", error);
                signal?.throwIfAborted();
                mapping.set(url, null);
            }
        }));
    }
    const formatted = raw => {
        const [url, punctuation] = citationParts(raw);
        return (mapping.get(url) ? `<${mapping.get(url)}>` : '（出典URLを解決できませんでした）') + punctuation;
    };
    // Remove the Markdown/angle wrapper as well, so links never become
    // [label](<url>) or <<url>> when the model already supplied formatting.
    return text.replace(/\[([^\[\]\r\n]*(?:\[[^\]\r\n]*\][^\[\]\r\n]*)*)\]\((https?:\/\/vertexaisearch\.cloud\.google\.com\/grounding-api-redirect\/[^\s)]+)(?:\s+(?:"[^"\r\n]*"|'[^'\r\n]*'))?\)/giu,
        (_, label, url) => `${label} ${formatted(url)}`)
        .replace(/<(https?:\/\/vertexaisearch\.cloud\.google\.com\/grounding-api-redirect\/[^\s<>]+)>/giu,
            (_, url) => formatted(url))
        .replace(GROUNDING_PATTERN, url => formatted(url));
}
