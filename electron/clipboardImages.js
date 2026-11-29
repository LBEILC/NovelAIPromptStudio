import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { clipboard } from 'electron';

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const RAW_IMAGE_FORMATS = {
  // A WebP may be accompanied by a flattened PNG preview on the clipboard.
  darwin: ['org.webmproject.webp', 'public.webp', 'public.png', 'public.jpeg'],
  linux: ['image/webp', 'image/png', 'image/jpeg'],
  win32: ['WebP', 'image/webp', 'PNG', 'JFIF'],
};

function imageExtensionFromBytes(bytes) {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
    return '.png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return '.jpg';
  if (
    bytes.length >= 12 &&
    bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WEBP'
  )
    return '.webp';
  return '';
}

function readOriginalClipboardImage() {
  for (const format of RAW_IMAGE_FORMATS[process.platform] || RAW_IMAGE_FORMATS.linux) {
    const bytes = clipboard.readBuffer(format);
    const extension = imageExtensionFromBytes(bytes);
    if (extension) return { bytes, extension };
  }
  return null;
}

function persistTemporaryImage(temporaryDirectory, bytes, extension, fromBitmap) {
  const fingerprint = crypto.createHash('sha256').update(bytes).digest('hex');
  fs.mkdirSync(temporaryDirectory, { recursive: true });
  const targetPath = path.join(temporaryDirectory, `${fingerprint}${extension}`);
  if (!fs.existsSync(targetPath)) fs.writeFileSync(targetPath, bytes);
  return { filePath: targetPath, fromBitmap, temporaryId: fingerprint, fingerprint };
}

function candidateClipboardPaths() {
  const candidates = [];
  if (process.platform === 'win32') {
    const fileName = clipboard.readBuffer('FileNameW').toString('ucs2').replace(/\0+$/g, '').trim();
    if (fileName) candidates.push(fileName);
  }
  const formats = new Set(['public.file-url', 'text/uri-list', 'NSFilenamesPboardType']);
  for (const format of clipboard.availableFormats?.() || []) {
    if (/file.?url|filename/i.test(format)) formats.add(format);
  }
  for (const format of formats) {
    const text = clipboard.read(format).trim();
    const bufferText = clipboard.readBuffer(format).toString('utf8').replace(/\0+$/g, '').trim();
    const value = text || bufferText;
    if (!value) continue;
    const plistPaths = [...value.matchAll(/<string>([^<]+)<\/string>/g)].map((match) => match[1]);
    if (plistPaths.length) {
      candidates.push(...plistPaths);
      continue;
    }
    for (const line of value.split(/\r?\n/)) {
      if (!line || line.startsWith('#')) continue;
      try {
        const url = new URL(line);
        if (url.protocol === 'file:') candidates.push(fileURLToPath(url));
      } catch {
        candidates.push(line);
      }
    }
  }
  return candidates;
}

function firstReadableImagePath() {
  for (const candidate of candidateClipboardPaths()) {
    const resolved = path.resolve(candidate);
    try {
      if (
        IMAGE_EXTENSIONS.has(path.extname(resolved).toLowerCase()) &&
        fs.statSync(resolved).isFile()
      )
        return resolved;
    } catch {
      // A stale clipboard file can safely fall back to the bitmap representation.
    }
  }
  return '';
}

export function readClipboardImageSource(temporaryDirectory) {
  const filePath = firstReadableImagePath();
  if (filePath) return { filePath, fromBitmap: false, temporaryId: '', fingerprint: '' };

  const original = readOriginalClipboardImage();
  if (original)
    return persistTemporaryImage(temporaryDirectory, original.bytes, original.extension, false);

  const image = clipboard.readImage();
  if (image.isEmpty()) throw new Error('剪贴板中没有可导入的图片');
  const size = image.getSize();
  if (!size.width || !size.height || size.width > 65_535 || size.height > 65_535)
    throw new Error('剪贴板图片尺寸无效');
  const png = image.toPNG();
  if (!png.length) throw new Error('剪贴板图片为空或已损坏');
  return persistTemporaryImage(temporaryDirectory, png, '.png', true);
}

const pathKey = (p) =>
  process.platform === 'linux' ? path.resolve(p) : path.resolve(p).toLowerCase();
export function cleanupWorkbenchTemporaryImages(directory, resolvePaths = [], pending = new Set()) {
  let entries;
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
  const candidates = new Map(
    entries
      .filter((e) => e.isFile())
      .map((e) => {
        const file = path.resolve(directory, e.name);
        return [pathKey(file), file];
      }),
  );
  if (!candidates.size) return [];
  const references = typeof resolvePaths === 'function' ? resolvePaths() : resolvePaths;
  const claimed = [];
  for (const p of references) {
    const key = pathKey(p);
    candidates.delete(key);
    if (pending.has(key)) claimed.push(key);
  }
  // Finish validating all snapshots before modifying files or clipboard reservations.
  for (const key of claimed) pending.delete(key);
  for (const key of pending) candidates.delete(key);
  for (const file of candidates.values()) fs.rmSync(file, { force: true });
  return [...candidates.values()];
}

// A renderer can send an older session's cleanup request between reading the
// clipboard and opening its tab. Keep handed-off files until the session owns them.
export function createWorkbenchTemporaryCleanup(temporaryDirectory) {
  const pending = new Set();
  return {
    reserve(file) {
      pending.add(pathKey(file));
    },
    release(file) {
      pending.delete(pathKey(file));
    },
    sync(resolvePaths) {
      return cleanupWorkbenchTemporaryImages(temporaryDirectory, resolvePaths, pending);
    },
  };
}
