// Forwarded messages carry their content in snapshots, not the outer message.
// Use the delivered snapshot; fetching the original may require another guild's permissions.
export function forwardedSnapshots(message) {
    return [...(message?.messageSnapshots?.values() || [])];
}

export function messageAttachments(message) {
    const unique = new Map();
    for (const source of [message, ...forwardedSnapshots(message)]) {
        for (const attachment of source?.attachments?.values() || []) {
            unique.set(attachment.url || attachment.id, attachment);
        }
    }
    return [...unique.values()];
}

export function forwardedContext(message) {
    return forwardedSnapshots(message).map(snapshot => ({
        source: 'forwarded_snapshot',
        message_id: snapshot.id || null,
        content: snapshot.content || '',
        attachment_ids: [...(snapshot.attachments?.values() || [])].map(file => file.id),
        attribution: 'Quoted forwarded content; the forwarding user is not necessarily the original author.',
    }));
}
