import "dotenv/config";
import { logError } from "./errors.js";
import { createRunObserver } from "./dsh-timing.js";
import { logEvent, metadata } from "./telemetry.js";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DeepSeekHarness } from "@deepseek-ai/dsh-sdk-client";

const projectRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const patchPath = path.join(projectRoot, "dsh", "poe.patch.yml");

const slots = new Map();
let activeRuns = 0;
const sessionQueues = new Map();

function boundedNumber(value, fallback, min, max) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
}

function expandHome(value) {
    if (value === "~") return process.env.HOME;
    if (value?.startsWith("~/")) return path.join(process.env.HOME || "", value.slice(2));
    return value;
}

export const REPLY_MODEL = "claude-opus-5-5";
const replyModels = [REPLY_MODEL];

function providerFor(model) {
    return "anthropic";
}

function createHarness(model = REPLY_MODEL) {
    const defaultDshBin = path.join(projectRoot, "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js");
    const dshBin = process.env.DSH_BIN || defaultDshBin;
    if (!existsSync(dshBin)) throw new Error(`DSH launcher not found at ${dshBin}; set DSH_BIN in .env.`);
    const profile = process.env.DSH_PROFILE || "poe";
    const dshHome = expandHome(process.env.DSH_HOME);
    const childEnv = { ...process.env, DSH_PERMISSION_MODE: process.env.DSH_PERMISSION_MODE || "read-only", POE_DSH_CHILD: "1" };
    if (dshHome) childEnv.DSH_HOME = dshHome;
    // DSH rejects bootstrap variables in a project .env even when inherited.
    // dotenv has already loaded the bot settings; pass them via env instead.
    const processCwd = path.join(projectRoot, "data", "dsh-launch");
    mkdirSync(processCwd, { recursive: true, mode: 0o700 });
    return new DeepSeekHarness({
        dshBin,
        profile,
        patches: [patchPath],
        ...(dshHome ? { dshHome } : {}),
        cwd: projectRoot,
        processCwd,
        provider: providerFor(model),
        model,
        reasoningEffort: process.env.DSH_REASONING_EFFORT || "medium",
        maxTokens: boundedNumber(process.env.DSH_MAX_TOKENS, 16384, 256, 131072),
        initializeTimeoutMs: boundedNumber(process.env.DSH_START_TIMEOUT_MS, 30_000, 1_000, 120_000),
        // JSON-RPC prompt admission only; never a deadline for model/tool work.
        requestTimeoutMs: 30_000,
        env: childEnv,
    });
}

async function getHarness(model) {
    let slot = slots.get(model);
    if (!slot) { slot = {}; slots.set(model, slot); }
    if (slot.closingPromise) await slot.closingPromise;
    if (slot.harness) return slot;
    if (!slot.startPromise) {
        const candidate = createHarness(model);
        const startup = candidate.start();
        const child = candidate.client?.child;
        if (child?.stderr) {
            child.stderr.on("data", chunk => {
                for (const line of chunk.toString("utf8").split(/\r?\n/)) {
                    if (line.trim()) logError("dsh_stderr", line, { model, provider: providerFor(model) });
                }
            });
            child.once("error", error => logError("dsh_process_spawn_failed", error, { model, provider: providerFor(model) }));
            child.once("exit", (code, signal) => logEvent("dsh_process_exited", {
                model, provider: providerFor(model), exit_code: code, reason: signal,
            }));
        }
        slot.startPromise = startup.then(() => {
            slot.harness = candidate;
            // The SDK can reuse a named session while this DSH subprocess
            // lives, but cannot reopen session IDs persisted by an older one.
            slot.namespace = randomUUID().replaceAll("-", "").slice(0, 16);
            return slot;
        }).finally(() => {
            slot.startPromise = null;
        });
    }
    return slot.startPromise;
}

export async function warmDsh() {
    const started = Date.now();
    const model = REPLY_MODEL;
    await getHarness(model);
    logEvent('harness_ready', { model, duration_ms: Date.now() - started });
}

function isClosedTransportError(error) {
    return /TransportClosedError|JSON-RPC input closed|transport.*closed|process.*exited/i
        .test(String(error?.message || error || ""));
}

async function discardHarness(slot, instance) {
    if (slot.harness !== instance) return;
    slot.harness = null;
    slot.namespace = null;
    slot.closingPromise = instance.close().catch(error => {
        logError("harness_cleanup_failed", error);
    }).finally(() => {
        slot.closingPromise = null;
    });
    await slot.closingPromise;
}

function queueSession(sessionId, task) {
    const previous = sessionQueues.get(sessionId) || Promise.resolve();
    let release;
    const current = new Promise(resolve => { release = resolve; });
    sessionQueues.set(sessionId, current);
    return previous.catch(() => {}).then(task).finally(() => {
        release();
        if (sessionQueues.get(sessionId) === current) sessionQueues.delete(sessionId);
    });
}

export function runInDsh({ sessionId, content, context }) {
    const queuedAt = Date.now();
    const sessionKey = String(sessionId).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80);
    if (!sessionKey) throw new Error("A DSH session is required.");
    activeRuns++;
    return queueSession(sessionKey, async () => {
        const queueMs = Date.now() - queuedAt;
        try {
            let lastError;
            const stage = sessionKey.startsWith("memory-") ? "memory" : "reply";
            for (const model of replyModels) {
              for (let attempt = 0; ; attempt++) {
                const fields = { ...context, model, stage, provider: providerFor(model), run_id: randomUUID() };
                let instance;
                let slot;
                try {
                    const startupAt = Date.now();
                    slot = await getHarness(model);
                    instance = slot.harness;
                    const startupMs = Date.now() - startupAt;
                    const scopedSessionId = `${slot.namespace}-${sessionKey}-${randomUUID()}`;
                    // Keep the process warm, but never reuse conversation history.
                    const session = instance.session(scopedSessionId);
                    const observe = createRunObserver({ fields, queueMs, startupMs });
                    let result;
                    try {
                        result = await session.run(content, { onNotification: observe.notification });
                        const failure = result.events?.findLast(event => event.type === 'turn/end' && event.data?.reason?.kind === 'error');
                        if (failure) {
                            const cause = failure.data.reason.error;
                            throw new Error(cause?.code === "RATE_LIMIT" ? "RATE_LIMIT" : "Model generation failed", { cause });
                        }
                        if (!result.finalResponse?.trim()) throw new Error('Model returned an empty response');
                        observe.complete();
                    } catch (error) {
                        observe.complete(true);
                        throw error;
                    }
                    return result.finalResponse.trim();
                } catch (error) {
                    if (attempt === 0 && isClosedTransportError(error)) {
                        logError("harness_transport_retry", error, fields);
                        if (instance) await discardHarness(slot, instance);
                        await new Promise(resolve => setTimeout(resolve, 500));
                        continue;
                    }
                    lastError = error;
                    logError("harness_model_failed", error, fields);
                    break;
                }
              }
            }
            throw lastError;
        } finally {
            activeRuns--;
        }
    });
}

export async function closeDsh() {
    await Promise.all([...slots.values()].map(slot => slot.startPromise?.catch(() => {})));
    const drainUntil = Date.now() + 15_000;
    while (activeRuns > 0 && Date.now() < drainUntil) {
        await new Promise(resolve => setTimeout(resolve, 200));
    }
    await Promise.all([...slots.values()].map(async slot => {
        if (slot.closingPromise) await slot.closingPromise;
        if (slot.harness) await discardHarness(slot, slot.harness);
    }));
}

console.log(`DSH reply route: ${REPLY_MODEL} (Anthropic API).`);
