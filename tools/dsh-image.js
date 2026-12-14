import sharp from 'sharp';

// DSH checks these limits before its own image normalization.
export async function prepareDshImage(data, mimeType) {
    const image = sharp(data, { limitInputPixels: 100_000_000 });
    const { width, height } = await image.metadata();
    if (Math.max(width, height) <= 8192 && width * height <= 64_000_000) {
        return { data, mimeType };
    }
    const scale = Math.min(8192 / Math.max(width, height), Math.sqrt(2048 ** 2 / (width * height)));
    const resized = await image.autoOrient().resize({
        width: Math.max(1, Math.floor(width * scale)),
        height: Math.max(1, Math.floor(height * scale)),
        fit: 'inside',
    }).webp({ quality: 92 }).toBuffer();
    return { data: resized, mimeType: 'image/webp' };
}
