import { logEvent, messageContext } from "./telemetry.js";
import { loadImContext } from "./im-context.js";
import { logError } from "./errors.js";
import { mentionsBot, mentionsOtherUser } from './conversation-context.js';

export function parseImMessage(content, botId) {
    let text = content.trimStart();
    const mention = text.match(/^<@!?(\d+)>\s*/);
    if (mention?.[1] === botId) text = text.slice(mention[0].length).trimStart();
    const command = text.match(/^\/im(?:\s+|$)/i);
    return command ? text.slice(command[0].length) : null;
}

export function createMessageDispatcher({ getBotUser, isClosing, coordinator, imService, startTyping, reply }) {
    return function dispatch(message) {
        if (message.author.bot || isClosing()) return;
        const bot = getBotUser();
        if (!bot) return;
        logEvent("message_received", messageContext(message));
        // IM is recognized before admission to the ordinary conversation batch.
        // It must neither wait for nor revise/suppress an in-flight answer.
        const input = parseImMessage(message.content, bot.id);
        if (input !== null) {
            return (async () => {
                if (!input.trim()) {
                    await reply(message, "変換するテキストを入力してください。");
                    return;
                }
                const started = Date.now();
                logEvent("im_started", messageContext(message));
                const stopTyping = startTyping(message.channel);
                try {
                    await reply(message, await imService.convert(input, { loadContext: signal => loadImContext(message, signal) }));
                    logEvent("im_completed", { ...messageContext(message), duration_ms: Date.now() - started });
                }
                catch (error) {
                    logError("im_conversion_failed", error, { ...messageContext(message), duration_ms: Date.now() - started });
                } finally { stopTyping(); }
            })().catch(error => logError("im_reply_failed", error, messageContext(message)));
        }
        // One observation window per channel, including all participants.
        const key = message.channelId;
        const invited = mentionsBot(message, bot);
        if (!invited && mentionsOtherUser(message, bot)) {
            if (!coordinator.has(key)) {
                logEvent("message_skipped", { ...messageContext(message), reason: "other_user_mention" });
                return;
            }
            // Keep it as context; selectTarget will never address this post.
        }
        const accepted = coordinator.submit(key, message, { invited });
        logEvent(accepted ? "message_queued" : "message_rejected", messageContext(message));
    };
}
