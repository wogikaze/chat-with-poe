import { logError } from "./errors.js";
import { logEvent } from "./telemetry.js";
import { HttpFetchProvider } from '@deepseek-ai/dsh-web-fetch-http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const execFileAsync = promisify(execFile);

export function textWindow(text, offset = 0, length = 16000) {
    if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(length) || length < 1 || length > 30000) throw new Error('offset must be nonnegative; length must be 1–30000');
    return { text: text.slice(offset, offset + length), offset, total_chars: text.length, next_offset: offset + length < text.length ? offset + length : null };
}

// Reuse DSH's public-only, DNS-pinned transport, redirect checks and byte cap.
// The extension only adds PDF decoding; it does not allow arbitrary host files.
export class DocumentFetchProvider extends HttpFetchProvider {
    constructor({ firstPage = 1, lastPage = 20 } = {}) {
        super({ maxResponseBytes: 8 * 1024 * 1024, maxBodyChars: 2 * 1024 * 1024, timeoutMs: 25000, maxRedirects: 5, userAgent: 'Poe-Document-Reader/1.0' });
        if (!Number.isInteger(firstPage) || firstPage < 1 || !Number.isInteger(lastPage) || lastPage < firstPage || lastPage - firstPage >= 20 || lastPage > 10000) throw new Error('Read 1–20 PDF pages per request');
        this.firstPage = firstPage;
        this.lastPage = lastPage;
    }
    async readBody(response, finalUrl, signal) {
        const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
        const generic = !type || type === 'application/octet-stream';
        const pdf = type === 'application/pdf' || (generic && /\.pdf$/i.test(finalUrl.pathname));
        const sourceType = ['application/javascript', 'application/x-javascript', 'application/yaml', 'application/x-yaml', 'application/toml', 'application/sql'].includes(type);
        const textExtension = /\.(?:txt|md|csv|tsv|json|jsonl|ndjson|xml|ya?ml|toml|log|js|ts|tsx|jsx|py|rs|c|h|cpp|java|go|sql|sh|css)$/i.test(finalUrl.pathname);
        if (!pdf && (sourceType || (generic && textExtension))) {
            const { bytes, truncatedByBytes } = await this.readCapped(response, signal);
            const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
            if (content.includes('\0')) throw new Error('Binary attachments cannot be read as text');
            return { url: finalUrl.toString(), statusCode: response.status, body: { kind: 'text', content: content.slice(0, this.limits.maxBodyChars) }, truncated: truncatedByBytes || content.length > this.limits.maxBodyChars };
        }
        if (!pdf) return super.readBody(response, finalUrl, signal);
        if (!response.ok) { await response.body?.cancel(); throw new Error(`Document HTTP ${response.status}`); }
        const { bytes, truncatedByBytes } = await this.readCapped(response, signal);
        if (truncatedByBytes) throw new Error('PDF exceeds 8 MiB limit');
        return { url: finalUrl.toString(), statusCode: response.status, body: { kind: 'text', content: await extractPdf(bytes, { firstPage: this.firstPage, lastPage: this.lastPage, signal }) }, truncated: false, pages_requested: [this.firstPage, this.lastPage] };
    }
}
export async function extractPdf(bytes, { firstPage = 1, lastPage = 20, signal } = {}) {
    signal?.throwIfAborted();
    const dir = await mkdtemp(join(tmpdir(), 'poe-document-'));
    try {
        const file = join(dir, 'document.pdf');
        await writeFile(file, bytes, { mode: 0o600 });
        const { stdout } = await execFileAsync('/usr/bin/pdftotext', ['-f', String(firstPage), '-l', String(lastPage), '-layout', '-nopgbrk', file, '-'], { timeout: 10000, maxBuffer: 4 * 1024 * 1024, signal, env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' } });
        if (!stdout.trim()) throw new Error('PDF contains no extractable text; scanned PDFs require OCR');
        return stdout;
    } catch (error) {
        logError("pdf_extraction_failed", error);
        if (error.code === 'ENOENT') throw new Error('PDF text extraction is not installed');
        if (signal?.aborted) throw signal.reason;
        throw new Error('PDF extraction failed: invalid/encrypted/scanned PDF or page range outside document');
    } finally { await rm(dir, { recursive: true, force: true }); }
}
export async function readDocument({ url, offset = 0, length = 16000, first_page = 1, last_page = first_page + 19 }, { signal, provider } = {}) {
    textWindow('', offset, length); // Validate before networking.
    const reader = provider || new DocumentFetchProvider({ firstPage: first_page, lastPage: last_page });
    const result = await reader.fetch({ url }, signal);
    if (result.statusCode < 200 || result.statusCode >= 300) throw new Error(`Document HTTP ${result.statusCode}`);
    if (result.body.kind === 'html') throw new Error('This URL is an HTML page; use web_fetch to extract readable page content');
    logEvent('document_read_completed', { chars: result.body.content.length });
    return { url: result.url, ...textWindow(result.body.content, offset, length), source_truncated: result.truncated, pages_requested: result.pages_requested || null };
}
