import { constants as bufferLimits } from 'node:buffer';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { fingerprintVibe } from './vibes.js';
import { describeVibe, MAX_REFERENCE_IMAGE_BYTES } from './vibeLibrary.js';

const invalidVibe = 'Vibe 文件无效';
const images = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const imageFormats = new Set(['png', 'jpeg', 'webp']);
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
const base64 = (value) =>
  typeof value === 'string' && value.length > 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(value);

function validDocument(doc) {
  if (
    doc?.identifier !== 'novelai-vibe-transfer' ||
    doc.version !== 1 ||
    !object(doc.encodings) ||
    (doc.importInfo != null &&
      (!object(doc.importInfo) ||
        (doc.importInfo.information_extracted != null &&
          !Number.isFinite(doc.importInfo.information_extracted)))) ||
    (doc.createdAt != null && !['string', 'number'].includes(typeof doc.createdAt)) ||
    !['image', 'encoding'].includes(doc.type)
  )
    return false;
  for (const variants of Object.values(doc.encodings)) {
    if (
      !object(variants) ||
      !Object.values(variants).every(
        (v) =>
          base64(v?.encoding) &&
          (v.params == null || Number.isFinite(v.params.information_extracted)),
      )
    )
      return false;
  }
  const content =
    doc.type === 'image'
      ? doc.image
      : Object.values(doc.encodings).flatMap(Object.values)[0]?.encoding;
  return (
    base64(content) &&
    fingerprintVibe(content) === doc.id &&
    (doc.thumbnail == null ||
      (typeof doc.thumbnail === 'string' &&
        /^data:image\/(png|jpe?g|webp);base64,/i.test(doc.thumbnail))) &&
    (doc.createdAt == null || Number.isFinite(new Date(doc.createdAt).getTime()))
  );
}

async function readDocuments(file, ext) {
  const isImage = images.has(ext);
  if (!isImage && ext !== '.naiv4vibe' && ext !== '.naiv4vibebundle') throw new Error(invalidVibe);
  const sizeLimit = isImage ? MAX_REFERENCE_IMAGE_BYTES : bufferLimits.MAX_STRING_LENGTH;
  if ((await fs.stat(file)).size > sizeLimit) throw new Error('文件过大');
  const bytes = await fs.readFile(file);
  if (isImage) {
    const source = sharp(bytes);
    if (!imageFormats.has((await source.metadata()).format)) throw new Error('无法读取图片');
    const thumbnail = await source
      .rotate()
      .resize(256, 256, { fit: 'inside', withoutEnlargement: true })
      .png()
      .toBuffer();
    const image = bytes.toString('base64');
    return [
      {
        identifier: 'novelai-vibe-transfer',
        version: 1,
        type: 'image',
        id: fingerprintVibe(image),
        image,
        thumbnail: 'data:image/png;base64,' + thumbnail.toString('base64'),
        encodings: {},
        importInfo: { model: 'nai-diffusion-4-5-full', information_extracted: 1, strength: 0.6 },
      },
    ];
  }
  const parsed = JSON.parse(bytes.toString('utf8'));
  if (ext === '.naiv4vibe') return [parsed];
  if (
    ext === '.naiv4vibebundle' &&
    parsed?.identifier === 'novelai-vibe-transfer-bundle' &&
    parsed.version === 1 &&
    Array.isArray(parsed.vibes)
  )
    return parsed.vibes;
  throw new Error(invalidVibe);
}

export async function importVibeFiles(library, paths) {
  const items = [],
    skipped = [];
  for (const file of paths) {
    const { base: name, ext, name: basename } = path.parse(file);
    const extension = ext.toLowerCase();
    let docs;
    try {
      docs = await readDocuments(file, extension);
    } catch {
      skipped.push({ name, reason: images.has(extension) ? '无法读取图片' : invalidVibe });
      continue;
    }
    for (const doc of docs) {
      if (!validDocument(doc)) {
        skipped.push({ name, reason: invalidVibe });
      } else if (library.isTrashed(doc.id)) {
        skipped.push({ name, reason: '此 Vibe 已在素材回收站中，可恢复使用' });
      } else if (library.get(doc.id)) {
        skipped.push({ name, reason: 'Vibe 库中已有此项' });
      } else {
        const item = {
          ...doc,
          name: typeof doc.name === 'string' && doc.name.trim() ? doc.name : basename,
          createdAt: doc.createdAt ?? new Date().toISOString(),
        };
        library.save(item);
        items.push(describeVibe(item));
      }
    }
  }
  return { items, skipped };
}
