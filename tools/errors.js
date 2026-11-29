import { metadata } from "./telemetry.js";

const projectRoot = new URL("../", import.meta.url).pathname;

const knownStatuses = {
    UNAUTHENTICATED: 401, PERMISSION_DENIED: 403, NOT_FOUND: 404,
    RESOURCE_EXHAUSTED: 429, UNAVAILABLE: 503, DEADLINE_EXCEEDED: 504,
};

const googleStatus = value => Object.hasOwn(knownStatuses, value) ? knownStatuses[value] : undefined;

function inspectError(error, depth = 0) {
    if (!error || depth > 9) return {};
    if (typeof error === "string") {
        if (error.length <= 32768 && error.trimStart().startsWith("{")) {
            let parsed;
            try { parsed = JSON.parse(error); } catch { /* Plain diagnostic text. */ }
            if (parsed) return inspectError(parsed, depth + 1);
        }
        const detail = error.slice(0, 32768);
        const code = detail.match(/\b(UNAUTHENTICATED|PERMISSION_DENIED|RESOURCE_EXHAUSTED|UNAVAILABLE|DEADLINE_EXCEEDED|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|ENOENT|ENOSPC|EACCES|SQLITE_BUSY|SQLITE_LOCKED|SQLITE_CORRUPT)\b/)?.[1];
        const status = googleStatus(code) ?? Number(detail.match(/(?:\bHTTP\s+|\bstatus(?:\s+code)?[ :]+|^|\()(\d{3})(?=\b)/i)?.[1]);
        return { detail, code, status: status >= 400 && status <= 599 ? status : undefined,
            reason: /this model is currently experiencing high demand/i.test(detail) ? "model_high_demand" : undefined };
    }
    const fallback = inspectError(error.message, depth + 1);
    const nested = [error.error, error.cause, error.errors?.[0]].map(value => inspectError(value, depth + 1));
    const first = key => nested.find(value => value[key] !== undefined)?.[key] ?? fallback[key];
    const status = [error.status, error.statusCode, error.response?.status, error.code]
        .map(Number).find(value => Number.isInteger(value) && value >= 400 && value <= 599);
    return { detail: [fallback.detail, ...nested.map(value => value.detail)].filter(Boolean).join(" "),
        status: status ?? googleStatus(error.status) ?? googleStatus(error.code) ?? first("status"),
        reason: first("reason"), code: error.code ?? first("code"), causeCode: error.cause?.code ?? first("causeCode") ?? first("code") };
}

function classify(error, { status, detail = "", code, causeCode }) {
    const marker = [error?.name, code, causeCode, detail].join(" ");
    if (/TransportClosed|transport.*closed|JSON-RPC input closed|process.*exited/i.test(marker)) return "transport_closed";
    if (status === 429 || (!status && /rate.?limit|quota|RESOURCE_EXHAUSTED/i.test(marker))) return "rate_limit";
    if (status === 401 || status === 403 || /MISSING_CREDENTIAL|unauthorized|permission.?denied/i.test(marker)) return "authentication";
    if (status === 504 || /timeout|timed out|ETIMEDOUT|DEADLINE_EXCEEDED/i.test(marker)) return "timeout";
    if (status === 503 || /\bUNAVAILABLE\b/i.test(marker)) return "upstream_unavailable";
    if (/ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|UND_ERR_/i.test(marker)) return "network";
    if (/SQLITE|ENOSPC|EROFS|EIO\b/i.test(marker)) return "storage";
    return "upstream_failure";
}

export function errorCategory(error) {
    return classify(error, inspectError(error));
}

export function logError(event, error, fields = {}) {
    const details = inspectError(error);
    const label = /^[a-z_]+$/.test(event) ? event : "operation_failed";
    const { status, code, causeCode, reason } = details;
    const source = typeof error?.stack === "string" ? error.stack.split("\n").slice(1, 12)
        .map(frame => frame.includes(projectRoot) ? frame.slice(frame.indexOf(projectRoot) + projectRoot.length) : "")
        .map(frame => frame.match(/^(?:index\.js|tools\/[a-z0-9-]+\.js):\d+:\d+/)?.[0])
        .find(Boolean) : undefined;
    // Store only diagnostic fields, never upstream payloads or error messages.
    const fieldCode = value => Number.isInteger(value) ? String(value)
        : typeof value === "string" && /^[A-Z0-9_]{2,64}$/.test(value) ? value : undefined;
    console.error(JSON.stringify({
        timestamp: new Date().toISOString(), event: label, category: classify(error, details),
        ...metadata(fields),
        ...metadata({ status, error_name: error?.name, error_code: fieldCode(code),
            cause_code: fieldCode(causeCode), source, reason }),
    }));
}

export function formatDshError(error) {
    switch (errorCategory(error)) {
        case "authentication": return "Gemini の認証に失敗しました。管理者に設定の確認を依頼してください。";
        case "rate_limit": return "Gemini の利用上限に達したか、一時的に混雑しています。少し待って再試行してください。";
        case "timeout": return "モデルまたは外部サービスからの応答待ちで通信エラーが発生しました。必要に応じて再度依頼してください。";
        default: return "DSH / Gemini でエラーが発生しました。少し待って再試行してください。";
    }
}
