import { messageAttachments, forwardedContext } from './message-attachments.js';

export function mentionsBot(message, bot) {
    const mentions = message?.mentions;
    if (mentions?.has?.(bot, {
        ignoreRepliedUser: true, ignoreEveryone: true, ignoreRoles: true,
    })) return true;
    return mentions?.repliedUser?.id === bot.id && mentions.users.has(bot.id)
        && !mentionsOtherUser(message, bot);
}
export function mentionsOtherUser(message, bot) {
    return [...(message?.mentions?.users?.keys?.() || [])].some(id => id !== bot.id);
}
export function selectReplyTarget(batch, bot) {
    return [...batch].reverse().find(message => mentionsBot(message, bot))
        || [...batch].reverse().find(message => !message.author?.bot && !mentionsOtherUser(message, bot));
}
export function withoutBotMention(message, botId) {
    return (message.content || '').replace(/<@!?(\d+)>/g, (mention, id) => id === botId ? '' : mention).trim();
}
export function isMentionOnly(message, bot) {
    return mentionsBot(message, bot) && !withoutBotMention(message, bot.id)
        && !messageAttachments(message).length && !forwardedContext(message).some(row => row.content);
}
export function taskInstruction({ message, batch, referencedMessage, bot, isImageAttachment }) {
    const text = withoutBotMention(message, bot.id);
    if (text) return text;
    const forwarded = forwardedContext(message).map(row => row.content).filter(Boolean).join('\n');
    if (forwarded) return `転送されたメッセージに回答してください:\n${forwarded}`;
    if (referencedMessage?.content?.trim()) return `指定された返信先の質問・依頼に回答してください:\n${referencedMessage.content.trim()}`;
    if (isMentionOnly(message, bot) && !referencedMessage) return MENTION_NUDGE_INSTRUCTION;
    const attachments = [...batch, referencedMessage].filter(Boolean).flatMap(messageAttachments);
    if (attachments.some(isImageAttachment)) return '添付画像を確認してください。';
    if (attachments.length) return '添付ファイルを読み取り、内容を確認してください。';
    if (isMentionOnly(message, bot)) return MENTION_NUDGE_INSTRUCTION;
    return '';
}
const MENTION_NUDGE_INSTRUCTION = 'このユーザーはPoeへのメンションだけで、まだ返答されていない直前の質問・依頼への回答を促しています。会話履歴から、まずこのユーザーの直近の未回答の質問・依頼（複数投稿の補足やURLを含む）を見つけて回答してください。他の参加者の発言も文脈として読み、必要なら直前の会話全体から回答対象を判断してください。Botのエラー通知や質問の入力を求めた発言だけでは回答済みと扱わないでください。履歴全体の要約を返すのではなく、特定した依頼を実行してください。回答対象を本当に特定できないときだけ、何について答えてほしいか具体的に確認してください。';
export function chronologicalMessages(messages) {
    return [...new Map(messages.map(message => [message.id, message])).values()]
        .sort((a, b) => a.createdTimestamp - b.createdTimestamp);
}
export function selectReplyHistory(messages, { batch, target, referencedMessage, bot }) {
    const recent = chronologicalMessages(messages).slice(isMentionOnly(target, bot) ? -50 : -12);
    if (referencedMessage) recent.push(referencedMessage);
    const observed = new Set(batch.map(row => row.id));
    return chronologicalMessages(recent).filter(row => !observed.has(row.id));
}
