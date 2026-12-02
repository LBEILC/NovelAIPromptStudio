import fs from 'node:fs';
import zlib from 'node:zlib';
import sharp from 'sharp';
import { extractV4PromptData } from '../src/lib/promptStructure.js';
import { detectGenerationMode } from '../src/lib/generationMetadata.js';
import { extractEmbeddedVibes } from './vibes.js';

const PNG_SIGNATURE = '89504e470d0a1a0a';
const STEALTH_MAGIC_LENGTH = 15;
const STEALTH_HEADER_BYTES = STEALTH_MAGIC_LENGTH + 4;
const MAX_STEALTH_METADATA_BYTES = 16 * 1024 * 1024;

function parsePngText(buffer) {
  const text = {};
  let offset = 8;
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    offset += length + 12;
    try {
      if (type === 'tEXt') {
        const separator = data.indexOf(0);
        if (separator > -1)
          text[data.subarray(0, separator).toString('utf8')] = data
            .subarray(separator + 1)
            .toString('utf8');
      } else if (type === 'zTXt') {
        const separator = data.indexOf(0);
        if (separator > -1)
          text[data.subarray(0, separator).toString('utf8')] = zlib
            .inflateSync(data.subarray(separator + 2))
            .toString('utf8');
      } else if (type === 'iTXt') {
        let cursor = data.indexOf(0);
        const key = data.subarray(0, cursor).toString('utf8');
        const compressed = data[cursor + 1] === 1;
        cursor += 3;
        cursor = data.indexOf(0, cursor) + 1;
        cursor = data.indexOf(0, cursor) + 1;
        const payload = data.subarray(cursor);
        text[key] = compressed
          ? zlib.inflateSync(payload).toString('utf8')
          : payload.toString('utf8');
      }
    } catch {
      // Preserve all other metadata if one optional text chunk is malformed.
    }
    if (type === 'IEND') break;
  }
  return text;
}

function readAlphaLsbByte(data, width, height, byteIndex, stride = 1) {
  let value = 0;
  for (let bit = 0; bit < 8; bit += 1) {
    const streamIndex = byteIndex * 8 + bit;
    const x = Math.floor(streamIndex / height);
    const y = streamIndex % height;
    value = (value << 1) | (data[(y * width + x) * stride] & 1);
  }
  return value;
}

// A composite can retain its source's stealth header outside the mask. Invalidate
// its first bit so stealth-first readers cannot recover an obsolete prompt.
export function clearStealthHeader(rgba, { width, height }) {
  if (width * height < STEALTH_HEADER_BYTES * 8) return;
  const alpha = rgba.subarray(3);
  const header = Buffer.alloc(STEALTH_MAGIC_LENGTH);
  for (let i = 0; i < header.length; i++) header[i] = readAlphaLsbByte(alpha, width, height, i, 4);
  const magic = header.toString('latin1');
  if (magic === 'stealth_pngcomp' || magic === 'stealth_pnginfo') rgba[3] ^= 1;
}

export function appendPngText(pixels, text) {
  const chunks = Object.entries(text).map(([key, value]) => {
    const content = Buffer.from(`${key}\0\0\0\0\0${value}`, 'utf8');
    const body = Buffer.concat([Buffer.from('iTXt'), content]);
    const length = Buffer.alloc(4),
      checksum = Buffer.alloc(4);
    length.writeUInt32BE(content.length);
    checksum.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([length, body, checksum]);
  });
  return Buffer.concat([pixels.subarray(0, -12), ...chunks, pixels.subarray(-12)]);
}

async function parseStealthText(image) {
  try {
    const { data, info } = await image
      .ensureAlpha()
      .extractChannel('alpha')
      .raw()
      .toBuffer({ resolveWithObject: true });
    const capacity = Math.floor((info.width * info.height) / 8);
    if (capacity < STEALTH_HEADER_BYTES) return {};

    const header = Buffer.alloc(STEALTH_HEADER_BYTES);
    for (let index = 0; index < header.length; index += 1) {
      header[index] = readAlphaLsbByte(data, info.width, info.height, index);
    }
    const magic = header.subarray(0, STEALTH_MAGIC_LENGTH).toString('utf8');
    if (magic !== 'stealth_pngcomp' && magic !== 'stealth_pnginfo') return {};

    const bitLength = header.readUInt32BE(STEALTH_MAGIC_LENGTH);
    if (bitLength % 8 !== 0) return {};
    const payloadLength = bitLength / 8;
    if (
      payloadLength <= 0 ||
      payloadLength > capacity - STEALTH_HEADER_BYTES ||
      payloadLength > MAX_STEALTH_METADATA_BYTES
    )
      return {};

    const payload = Buffer.alloc(payloadLength);
    for (let index = 0; index < payload.length; index += 1) {
      payload[index] = readAlphaLsbByte(
        data,
        info.width,
        info.height,
        STEALTH_HEADER_BYTES + index,
      );
    }
    const decoded =
      magic === 'stealth_pngcomp'
        ? zlib.gunzipSync(payload, { maxOutputLength: MAX_STEALTH_METADATA_BYTES })
        : payload;
    const parsed = safeJson(decoded.toString('utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function parsePngDimensions(buffer) {
  if (buffer.length < 24 || buffer.subarray(12, 16).toString('ascii') !== 'IHDR')
    return { width: 0, height: 0 };
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function safeJson(value) {
  if (value && typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function first(source, keys, fallback = '') {
  for (const key of keys) {
    if (source?.[key] !== undefined && source[key] !== null) return source[key];
  }
  return fallback;
}

async function readContainerMetadata(buffer) {
  if (buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP') {
    const image = sharp(buffer);
    try {
      const { width, height, hasAlpha } = await image.metadata();
      // WebP can preserve the original alpha bits even when its RGB data is lossy.
      return { text: hasAlpha ? await parseStealthText(image) : {}, dimensions: { width, height } };
    } catch {
      return { text: {}, dimensions: { width: 0, height: 0 } };
    }
  }
  if (buffer.subarray(0, 8).toString('hex') !== PNG_SIGNATURE)
    return { text: {}, dimensions: { width: 0, height: 0 } };
  let text = parsePngText(buffer);
  const hasStandardGenerationMetadata = Object.values(text).some((value) => {
    const parsed = safeJson(value);
    // Editors can add unrelated JSON chunks; these must not suppress stealth recovery.
    return (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      [
        'prompt',
        'description',
        'uc',
        'negative_prompt',
        'negativePrompt',
        'v4_prompt',
        'v4_negative_prompt',
        'seed',
        'steps',
        'sampler',
        'scale',
        'cfg_scale',
        'guidance',
        'reference_image_multiple',
        'request_type',
      ].some((key) => Object.hasOwn(parsed, key))
    );
  });
  if (!hasStandardGenerationMetadata)
    text = { ...(await parseStealthText(sharp(buffer))), ...text };
  return { text, dimensions: parsePngDimensions(buffer) };
}

export async function readNovelAIMetadata(filePath, buffer = fs.readFileSync(filePath)) {
  const { text, dimensions } = await readContainerMetadata(buffer);
  const candidates = Object.values(text)
    .map(safeJson)
    .filter((value) => value && typeof value === 'object');
  const raw = candidates.reduce((merged, item) => ({ ...merged, ...item }), {});
  const legacyPrompt = first(raw, ['prompt', 'description'], text.Description || '');
  const legacyNegative = first(raw, ['uc', 'negative_prompt', 'negativePrompt'], '');
  const model = String(first(raw, ['model', 'source'], text.Source || text.Software || ''));
  const promptStructure = extractV4PromptData(raw, legacyPrompt, legacyNegative, model);
  return {
    prompt_raw: promptStructure.base_prompt_raw,
    negative_prompt: promptStructure.base_undesired_raw,
    prompt_structure_raw: promptStructure,
    model,
    seed: String(first(raw, ['seed'], '')),
    steps: first(raw, ['steps'], ''),
    sampler: String(first(raw, ['sampler'], '')),
    guidance: first(raw, ['scale', 'cfg_scale', 'guidance'], ''),
    width: dimensions.width,
    height: dimensions.height,
    generation_mode: detectGenerationMode(raw),
    embedded_vibes: extractEmbeddedVibes(raw, model),
    extra_json: JSON.stringify({ pngText: text, parsed: raw }),
  };
}
