import test from "node:test";
import assert from "node:assert/strict";
import { errorCategory, formatDshError, logError } from "../tools/errors.js";

test("upstream secrets, prompts and newlines never reach logs or public errors", () => {
    const outputs = []; const original = console.error;
    console.error = value => outputs.push(value);
    try {
        for (const detail of ["401 auth", "429 quota", "ETIMEDOUT", "TransportClosedError", "arbitrary failure"]) {
            const error = new Error(`${detail}\nAuthorization: Bearer DUMMY_SECRET prompt: DUMMY_PROMPT`);
            logError("request_failed", error);
            outputs.push(formatDshError(error));
        }
    } finally { console.error = original; }
    assert.ok(outputs.every(output => !/DUMMY_|Bearer|Authorization|prompt:|\n/.test(output)));
    assert.equal(errorCategory(new Error("429")), "rate_limit");
});

test("operational context survives but arbitrary diagnostic payloads do not", () => {
    const outputs = []; const original = console.error;
    console.error = value => outputs.push(JSON.parse(value));
    try {
        logError('request_failed', Object.assign(new Error('DUMMY_SECRET'), { status: 429 }), {
            message_id: '123', channel_id: '456', duration_ms: 80, model: 'gemini-3.1-flash-lite',
            prompt: 'DUMMY_SECRET', token: 'DUMMY_SECRET', reason: 'Authorization: Bearer DUMMY_SECRET',
        });
    } finally { console.error = original; }
    assert.equal(outputs[0].message_id, '123');
    assert.equal(outputs[0].status, 429);
    assert.equal(outputs[0].duration_ms, 80);
    assert.ok(outputs[0].timestamp);
    assert.ok(!JSON.stringify(outputs).includes('DUMMY_SECRET'));
});

test("transport failures mentioning timeout settings are not generation timeouts", () => {
    const error = Object.assign(new Error('JSON-RPC input closed: .env sets DSH_TURN_TIMEOUT_MS'), { name: 'TransportClosedError' });
    assert.equal(errorCategory(error), 'transport_closed');
    assert.ok(!formatDshError(error).includes('制限時間'));
});

test("nested DSH provider errors preserve HTTP status and reason without the response body", () => {
    const lines = [];
    const original = console.error;
    console.error = value => lines.push(JSON.parse(value));
    try {
        const cause = { code: "SERVER", message: JSON.stringify({ error: {
            code: 503, message: JSON.stringify({ error: {
                code: 503, status: "UNAVAILABLE",
                message: "This model is currently experiencing high demand. DUMMY_PROMPT",
            } }),
        } }) };
        logError("harness_model_failed", new Error("Model generation failed", { cause }), {
            provider: "google", stage: "reply", run_id: "run-123",
        });
    } finally { console.error = original; }
    assert.equal(lines[0].status, 503);
    assert.equal(lines[0].category, "upstream_unavailable");
    assert.equal(lines[0].reason, "model_high_demand");
    assert.equal(lines[0].cause_code, "SERVER");
    assert.equal(lines[0].run_id, "run-123");
    assert.ok(!JSON.stringify(lines).includes("DUMMY_PROMPT"));
});
