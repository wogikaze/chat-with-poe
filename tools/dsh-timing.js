import { logError } from './errors.js';
import { logEvent } from './telemetry.js';

// Operational timings only: never log prompts, model text, tool arguments or results.
export function createRunObserver({ model, runId, stage, fields = {}, queueMs = 0, startupMs = 0, now = Date.now, emit = logEvent } = {}) {
    const started = now();
    let stepStarted = started, steps = 0, modelMs = 0, toolMs = 0, toolBusyAt;
    const tools = new Map();
    const context = { model, run_id: runId, stage, ...fields };
    emit('dsh_run_started', { ...context, queue_ms: queueMs, startup_ms: startupMs });
    return {
        notification(notification) {
            if (notification.method !== 'session.event') return;
            const event = notification.params?.event;
            if (!event) return;
            const time = Number.isFinite(event.time) ? event.time : now();
            const data = event.data || {};
            if (event.type === 'step/start') {
                stepStarted = time; steps++;
                emit('dsh_model_step_started', { ...context, steps });
            }
            if (event.type === 'assistant/message') {
                const duration = Math.max(0, time - stepStarted);
                modelMs += duration;
                const first = data.stream?.find(row => row.type === 'chunk' && row.chunk?.type === 'block-start');
                emit('dsh_model_step', { ...context, duration_ms: duration, steps,
                    first_token_ms: first ? Math.max(0, first.time - stepStarted) : undefined,
                    input_tokens: data.usage?.inputTokens, output_tokens: data.usage?.outputTokens,
                    cache_read_tokens: data.usage?.cacheReadTokens });
            }
            if (event.type === 'tool/call') {
                emit('dsh_tool_started', { ...context, tool: data.name });
                if (!tools.size) toolBusyAt = time;
                tools.set(data.callId, { started: time, name: data.name });
            }
            if (event.type === 'tool/result') {
                const id = data.message?.toolCallId;
                const tool = tools.get(id);
                if (!tool) return;
                tools.delete(id);
                emit('dsh_tool_completed', { ...context, tool: tool.name, duration_ms: Math.max(0, time - tool.started) });
                if (data.message?.isError || data.error) {
                    logError('dsh_tool_failed', data.error, { ...context, tool: tool.name });
                }
                if (!tools.size) { toolMs += Math.max(0, time - toolBusyAt); toolBusyAt = undefined; }
            }
            if (event.type === 'llm/retry') {
                emit('dsh_model_retry', { ...context, provider: data.provider, retry_count: data.retry, delay_ms: data.delayMs });
                if (data.failure) logError('dsh_model_retry_cause', data.failure, { ...context, provider: data.provider });
            }
        },
        complete(failed = false) {
            emit(failed ? 'dsh_run_failed' : 'dsh_run_completed', { ...context, duration_ms: now() - started, queue_ms: queueMs,
                startup_ms: startupMs, model_ms: modelMs, tool_ms: toolMs, steps });
        },
    };
}
