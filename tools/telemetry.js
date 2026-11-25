// Allow only operational metadata. Never record message bodies, prompts or upstream errors.
const ids = new Set(['guild_id', 'channel_id', 'message_id', 'user_id', 'interaction_id']);
const numbers = new Set(['duration_ms', 'batch_size', 'active', 'confidence', 'status',
    'queue_ms', 'startup_ms', 'model_ms', 'tool_ms', 'first_token_ms', 'steps', 'input_tokens', 'output_tokens', 'cache_read_tokens']);
const labels = new Set(['model', 'stage', 'reason', 'command', 'tool', 'run_id', 'error_name', 'error_code']);
export function messageContext(message) {
    return { guild_id: message?.guildId, channel_id: message?.channelId,
        message_id: message?.id, user_id: message?.author?.id || message?.user?.id };
}
export function metadata(fields = {}) {
    const result = {};
    for (const [key, value] of Object.entries(fields)) {
        if (ids.has(key) && typeof value === 'string' && /^\d{1,24}$/.test(value)) result[key] = value;
        if (numbers.has(key) && typeof value === 'number' && Number.isFinite(value)) result[key] = value;
        if (labels.has(key) && typeof value === 'string' && /^[a-zA-Z0-9_.:/-]{1,100}$/.test(value)) result[key] = value;
        if (key === 'needs_reply' && typeof value === 'boolean') result[key] = value;
    }
    return result;
}
export function logEvent(event, fields = {}) {
    if (!/^[a-z_]+$/.test(event)) event = 'operation';
    console.log(JSON.stringify({ timestamp: new Date().toISOString(), event, ...metadata(fields) }));
}
