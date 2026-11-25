// Public origin metadata only. Never infer private command input or model state
// from a bot display name, an interaction ID, or a short output fragment.
export function messageProvenance(message, botId, { contextMessageIds } = {}) {
    if (!message?.author?.bot) return { kind: 'participant_message' };
    if (message.author.id !== botId) return { kind: 'external_bot_output' };
    const interaction = message.interaction;
    const metadata = message.interactionMetadata;
    const parent = message.reference?.messageId && message.channel?.messages?.cache?.get(message.reference.messageId);
    const parentText = parent?.content?.replace(/^\s*<@!?(\d+)>\s*/, (mention, id) => id === botId ? '' : mention) || '';
    const plainIm = !parent?.author?.bot && /^\s*\/im(?:\s|$)/i.test(parentText);
    const command = interaction?.commandName || metadata?.commandName || metadata?.name || (plainIm ? 'im' : null);
    const user = interaction?.user || metadata?.user || (plainIm ? parent.author : null);
    if (command === 'im') return {
        kind: 'input_conversion', command: 'im', requested_by_user_id: user?.id || null,
        authorship: 'The bot converted participant-supplied text; this is not an independently composed answer, joke or factual assertion by the assistant.',
        original_input_available: Boolean(plainIm && contextMessageIds?.has(parent.id)),
        input_preservation: 'Without the original input, fidelity is unknown. Punctuation or apparent placeholders in the output do not establish lost content or a conversion error.',
        ...(plainIm ? { original_input_message_id: parent.id } : {}),
    };
    return { kind: command ? 'command_output' : 'assistant_reply',
        ...(command ? { command, requested_by_user_id: user?.id || null } : {}),
        note: 'Visible output alone does not establish the original prompt, internal intent or active configuration.' };
}
