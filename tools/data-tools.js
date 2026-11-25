import { createHash } from 'node:crypto';

export function dateTime({ instant, timezone = 'Asia/Tokyo', add_seconds = 0 } = {}) {
    if (instant !== undefined && (typeof instant !== 'string' || !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(instant))) throw new Error('Use an ISO 8601 instant with Z or an explicit UTC offset');
    if (!Number.isFinite(add_seconds) || Math.abs(add_seconds) > 3155760000) throw new Error('Invalid add_seconds');
    const date = instant === undefined ? new Date() : new Date(instant);
    date.setTime(date.getTime() + add_seconds * 1000);
    if (!Number.isFinite(date.getTime())) throw new Error('Invalid date');
    const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, dateStyle: 'full', timeStyle: 'long', hourCycle: 'h23' });
    return { utc: date.toISOString(), unix_seconds: date.getTime() / 1000, timezone, local: formatter.format(date), note: 'add_seconds is elapsed time; calendar arithmetic across DST may differ' };
}

export function parseCsv(text, delimiter = ',') {
    delimiter = ({ comma: ',', tab: '\t', semicolon: ';' })[delimiter] || delimiter;
    if (![',', '\t', ';'].includes(delimiter)) throw new Error('delimiter must be comma, tab or semicolon');
    const rows = [];
    let row = [], cell = '', quoted = false, afterQuote = false;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (quoted) {
            if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
            else if (ch === '"') { quoted = false; afterQuote = true; }
            else cell += ch;
        } else if (ch === delimiter || ch === '\n' || ch === '\r') {
            row.push(cell); cell = ''; afterQuote = false;
            if (ch !== delimiter) { rows.push(row); row = []; if (ch === '\r' && text[i + 1] === '\n') i++; }
        } else if (ch === '"' && !cell && !afterQuote) quoted = true;
        else { if (afterQuote || ch === '"') throw new Error('Malformed CSV quoting'); cell += ch; }
    }
    if (quoted) throw new Error('Unclosed CSV quote');
    if (cell || row.length || afterQuote) { row.push(cell); rows.push(row); }
    return rows;
}
export function inspectData({ text, format = 'text', delimiter = ',', pointer = '', query = '' }) {
    if (typeof text !== 'string' || Buffer.byteLength(text) > 200000) throw new Error('Input limit: 200000 UTF-8 bytes');
    if (format === 'json') {
        const root = JSON.parse(text);
        let value = root;
        if (pointer) {
            if (typeof pointer !== 'string' || !pointer.startsWith('/')) throw new Error('Use JSON Pointer /path/to/value');
            for (const segment of pointer.slice(1).split('/').map(s => s.replace(/~1/g, '/').replace(/~0/g, '~'))) {
                if (value === null || typeof value !== 'object' || !Object.hasOwn(value, segment)) throw new Error('JSON Pointer not found');
                value = value[segment];
            }
        }
        const serialized = JSON.stringify(value, null, 2);
        return { type: value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value,
            count: value && typeof value === 'object' ? Object.keys(value).length : null,
            keys: value && !Array.isArray(value) && typeof value === 'object' ? Object.keys(value).slice(0, 100) : undefined,
            value: serialized.slice(0, 16000), truncated: serialized.length > 16000 };
    }
    if (format === 'csv') {
        const rows = parseCsv(text.replace(/^\uFEFF/, ''), delimiter);
        const header = rows.shift() || [];
        return { header, row_count: rows.length, inconsistent_rows: rows.reduce((n, r) => n + (r.length !== header.length ? 1 : 0), 0), sample: rows.slice(0, 10), columns: header.map((name, i) => {
            const cells = rows.map(r => r[i] ?? '');
            const nonempty = cells.filter(s => s.trim());
            const numbers = nonempty.map(Number);
            const numeric = nonempty.length > 0 && numbers.every(Number.isFinite);
            return { name, empty: cells.length - nonempty.length, numeric, ...(numeric ? { min: numbers.reduce((a, b) => Math.min(a, b), Infinity), max: numbers.reduce((a, b) => Math.max(a, b), -Infinity), sum: numbers.reduce((a, b) => a + b, 0) } : {}) };
        }) };
    }
    if (format !== 'text') throw new Error('format must be text, json or csv');
    if (typeof query !== 'string' || query.length > 1000) throw new Error('query limit: 1000 characters');
    const lines = text.split(/\r?\n/);
    const matches = query ? lines.flatMap((line, i) => line.toLowerCase().includes(query.toLowerCase()) ? [{ line: i + 1, text: line.slice(0, 500) }] : []).slice(0, 50) : [];
    return { utf8_bytes: Buffer.byteLength(text), unicode_characters: [...text].length, lines: lines.length, sha256: createHash('sha256').update(text).digest('hex'), matches };
}
