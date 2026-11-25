import test from 'node:test';
import assert from 'node:assert/strict';
import { messageAttachments, forwardedContext } from '../tools/message-attachments.js';
const collection = rows => new Map(rows.map(row => [row.id, row]));

test('forwarded image is available without fetching the original message', () => {
    const image = { id: 'image', name: 'image0.jpg', url: 'https://cdn.discordapp.com/attachments/image0.jpg', contentType: 'image/jpeg' };
    const message = { attachments: collection([]), messageSnapshots: collection([
        { id: 'original', content: 'quoted text', attachments: collection([image]) },
    ]), fetchReference: () => { throw new Error('No permission to original channel'); } };
    assert.deepEqual(messageAttachments(message), [image]);
    assert.equal(forwardedContext(message)[0].content, 'quoted text');
    assert.equal(forwardedContext(message)[0].source, 'forwarded_snapshot');
    assert.deepEqual(forwardedContext(message)[0].attachment_ids, ['image']);
    assert.equal(forwardedContext(message)[0].author, undefined);
});

test('ordinary attachments stay available and duplicate forwarded images are deduplicated', () => {
    const image = { id: 'image', url: 'https://cdn.discordapp.com/image.jpg' };
    assert.deepEqual(messageAttachments({ attachments: collection([image]) }), [image]);
    assert.deepEqual(messageAttachments({ attachments: collection([image]), messageSnapshots: collection([
        { id: 'original', attachments: collection([image]) },
    ]) }), [image]);
    assert.deepEqual(messageAttachments({}), []);
    assert.deepEqual(forwardedContext({}), []);
});
