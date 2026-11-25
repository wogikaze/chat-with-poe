import { logEvent, messageContext } from './telemetry.js';
import { logError } from './errors.js';
import { validateReplyAction } from './auto-reply-policy.js';
export function createAutoReplyService({ complete, model = 'gemini-3.1-flash-lite', timeoutMs = 8000,
    maxConcurrent = 4, threshold = 0.9 }) {
    const active = new Set();
    let closed = false;
    return {
        async classify(prompt, message, { candidates } = {}) {
            const context = { ...messageContext(message), model };
            if (closed || active.size >= maxConcurrent) {
                logEvent('autoreply_skipped', { ...context, reason: closed ? 'closed' : 'busy', active: active.size });
                return false;
            }
            const started = Date.now();
            const controller = new AbortController();
            active.add(controller);
            logEvent('autoreply_started', { ...context, active: active.size });
            let timer;
            let onAbort;
            try {
                const aborted = new Promise((_, reject) => {
                    onAbort = () => reject(controller.signal.reason);
                    controller.signal.addEventListener('abort', onAbort, { once: true });
                });
                timer = setTimeout(() => controller.abort(new Error('auto-reply timeout')), timeoutMs);
                const text = await Promise.race([complete({ model,
                    messages: [{ role: 'user', content: prompt }], maxTokens: candidates ? 512 : 256,
                    signal: controller.signal, responseSchema: {
                        type: 'OBJECT', properties: { needs_reply: { type: 'BOOLEAN' }, confidence: { type: 'NUMBER' },
                            ...(candidates ? { target_message_id: { type: 'STRING' }, evidence_quote: { type: 'STRING' },
                                intent: { type: 'STRING', enum: ['question', 'request', 'followup', 'none'] }, reply_goal: { type: 'STRING' } } : {}) },
                        required: ['needs_reply', 'confidence', ...(candidates ? ['target_message_id', 'evidence_quote', 'intent', 'reply_goal'] : [])],
                    } }), aborted]);
                const result = JSON.parse(text);
                if (typeof result.needs_reply !== 'boolean' || typeof result.confidence !== 'number'
                    || !Number.isFinite(result.confidence) || result.confidence < 0 || result.confidence > 1) {
                    throw Object.assign(new Error('invalid classifier output'), { code: 'INVALID_OUTPUT' });
                }
                const decision = result.needs_reply && result.confidence >= threshold
                    && (candidates ? validateReplyAction(result, candidates) : true);
                logEvent('autoreply_completed', { ...context, duration_ms: Date.now() - started,
                    needs_reply: Boolean(decision), confidence: result.confidence });
                return decision;
            } catch (error) {
                logError('autoreply_classification_failed', error, { ...context, duration_ms: Date.now() - started });
                return false;
            } finally {
                clearTimeout(timer);
                controller.signal.removeEventListener('abort', onAbort);
                active.delete(controller);
            }
        },
        close() {
            closed = true;
            for (const controller of active) controller.abort(new Error('classifier closed'));
        },
    };
}
