// Allow only operational metadata. Never record message bodies, prompts or upstream errors.
const ids = new Set(['guild_id', 'channel_id', 'message_id', 'user_id', 'interaction_id']);
const numbers = new Set(['duration_ms', 'batch_size', 'active', 'confidence', 'status',
    'shard_id', 'source_count', 'chars', 'start_line', 'end_line', 'exit_code', 'retry_count', 'delay_ms', 'queue_ms', 'startup_ms', 'model_ms', 'tool_ms', 'first_token_ms', 'steps', 'input_tokens', 'output_tokens', 'cache_read_tokens']);
const labels = new Set(['model', 'stage', 'reason', 'command', 'tool', 'run_id', 'error_name', 'error_code', 'cause_code', 'provider', 'category', 'language', 'source']);
export function messageContext(message) {
    const interaction = message?.isChatInputCommand?.();
    return { guild_id: message?.guildId, channel_id: message?.channelId,
        message_id: interaction ? undefined : message?.id,
        interaction_id: interaction ? message.id : undefined, user_id: message?.author?.id || message?.user?.id };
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
    const write = process.env.POE_DSH_CHILD === "1" ? console.error : console.log;
    write(JSON.stringify({ timestamp: new Date().toISOString(), event, ...metadata(fields) }));
}
