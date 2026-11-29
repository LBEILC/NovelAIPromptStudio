import zlib from 'node:zlib';
import sharp from 'sharp';

export function createStealthImage(metadata, { compressed = true } = {}) {
  const width = 160;
  const height = 128;
  const raw = Buffer.alloc(width * height * 4, 255);
  const json = Buffer.from(JSON.stringify(metadata));
  const payload = compressed ? zlib.gzipSync(json) : json;
  const length = Buffer.alloc(4);
  length.writeUInt32BE(payload.length * 8);
  const hidden = Buffer.concat([
    Buffer.from(compressed ? 'stealth_pngcomp' : 'stealth_pnginfo'),
    length,
    payload,
  ]);
  if (hidden.length * 8 > width * height)
    throw new Error('Stealth test metadata exceeds image capacity');

  for (let streamIndex = 0; streamIndex < hidden.length * 8; streamIndex += 1) {
    const x = Math.floor(streamIndex / height);
    const y = streamIndex % height;
    const bit = (hidden[Math.floor(streamIndex / 8)] >> (7 - (streamIndex % 8))) & 1;
    const alphaIndex = (y * width + x) * 4 + 3;
    raw[alphaIndex] = (raw[alphaIndex] & 0xfe) | bit;
  }
  return sharp(raw, { raw: { width, height, channels: 4 } });
}
