import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { prepareDshImage } from '../tools/dsh-image.js';

for (const [width, height] of [[8192, 16], [16, 8400], [11310, 24]]) {
    test(`DSH image admission ${width}x${height}`, async () => {
        const data = await sharp({ create: { width, height, channels: 3, background: 'blue' } }).png().toBuffer();
        const result = await prepareDshImage(data, 'image/png');
        if (Math.max(width, height) === 8192) return assert.equal(result.data, data);
        const output = await sharp(result.data).metadata();
        assert.equal(result.mimeType, 'image/webp');
        assert.equal(output.format, 'webp');
        assert.ok(Math.max(output.width, output.height) <= 8192);
    });
}
