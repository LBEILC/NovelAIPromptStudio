import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStealthImage } from './fixtures/stealthImage.js';
import { readWorkbenchImage } from './workbench.js';

const clipboardMock = vi.hoisted(() => ({
  availableFormats: vi.fn(() => []),
  read: vi.fn(() => ''),
  readBuffer: vi.fn(() => Buffer.alloc(0)),
  readImage: vi.fn(),
}));
vi.mock('electron', () => ({ clipboard: clipboardMock }));

const {
  cleanupWorkbenchTemporaryImages,
  createWorkbenchTemporaryCleanup,
  readClipboardImageSource,
} = await import('./clipboardImages.js');
const temporaryDirectories = [];

it('retains clipboard handoffs across stale cleanup until the session acknowledges them', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nai-clipboard-handoff-'));
  temporaryDirectories.push(directory);
  const file = path.join(directory, 'synthetic.png');
  fs.writeFileSync(file, 'synthetic image');
  const cleanup = createWorkbenchTemporaryCleanup(directory);
  cleanup.reserve(file);
  expect(cleanup.sync([])).toEqual([]);
  expect(fs.existsSync(file)).toBe(true);
  expect(cleanup.sync([file])).toEqual([]);
  expect(cleanup.sync([])).toEqual([file]);
  fs.writeFileSync(file, 'failed handoff');
  cleanup.reserve(file);
  cleanup.release(file);
  expect(cleanup.sync([])).toEqual([file]);
});

afterEach(() => {
  clipboardMock.availableFormats.mockReset().mockReturnValue([]);
  clipboardMock.read.mockReset().mockReturnValue('');
  clipboardMock.readBuffer.mockReset().mockReturnValue(Buffer.alloc(0));
  clipboardMock.readImage.mockReset();
  for (const directory of temporaryDirectories.splice(0))
    fs.rmSync(directory, { recursive: true, force: true });
});

describe('clipboard image reading', () => {
  it('opens a raw WebP from the clipboard in the workbench with its generation metadata', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nai-clipboard-'));
    temporaryDirectories.push(directory);
    const original = await createStealthImage({
      Comment: JSON.stringify({ prompt: 'paper kite', uc: 'torn paper', seed: 123 }),
    })
      .webp()
      .toBuffer();
    const preview = Buffer.from('89504e470d0a1a0a', 'hex');
    clipboardMock.readBuffer.mockImplementation((format) => {
      if (['org.webmproject.webp', 'image/webp'].includes(format)) return original;
      if (['PNG', 'public.png', 'image/png'].includes(format)) return preview;
      return Buffer.alloc(0);
    });
    const source = readClipboardImageSource(directory);
    expect(source.fromBitmap).toBe(false);
    expect(path.extname(source.filePath)).toBe('.webp');
    const project = await readWorkbenchImage(source.filePath);
    expect(project.metadata).toMatchObject({
      prompt_raw: 'paper kite',
      negative_prompt: 'torn paper',
      seed: '123',
    });
  });

  it('prefers an accessible local image file so original metadata can be retained', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nai-clipboard-'));
    temporaryDirectories.push(directory);
    const imagePath = path.join(directory, 'metadata image.png');
    fs.writeFileSync(imagePath, 'png bytes');
    clipboardMock.read.mockImplementation((format) =>
      format === 'public.file-url' ? pathToFileURL(imagePath).toString() : '',
    );

    expect(readClipboardImageSource(path.join(directory, 'temporary'))).toEqual({
      filePath: imagePath,
      fromBitmap: false,
      temporaryId: '',
      fingerprint: '',
    });
    expect(clipboardMock.readImage).not.toHaveBeenCalled();
  });

  it('reads Finder file URLs from platform buffers when text conversion is unavailable', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nai-clipboard-'));
    temporaryDirectories.push(directory);
    const imagePath = path.join(directory, 'Finder image.png');
    fs.writeFileSync(imagePath, 'png bytes');
    clipboardMock.availableFormats.mockReturnValue(['public.file-url']);
    clipboardMock.readBuffer.mockImplementation((format) =>
      format === 'public.file-url'
        ? Buffer.from(pathToFileURL(imagePath).toString())
        : Buffer.alloc(0),
    );

    expect(readClipboardImageSource(path.join(directory, 'temporary'))).toMatchObject({
      filePath: imagePath,
      fromBitmap: false,
    });
    expect(clipboardMock.readImage).not.toHaveBeenCalled();
  });

  it('persists a clipboard bitmap by content fingerprint and cleans only unreferenced files', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nai-clipboard-'));
    temporaryDirectories.push(directory);
    const png = Buffer.from('encoded png pixels');
    clipboardMock.readImage.mockReturnValue({
      isEmpty: () => false,
      getSize: () => ({ width: 640, height: 960 }),
      toPNG: () => png,
    });

    const source = readClipboardImageSource(directory);
    expect(source).toMatchObject({ fromBitmap: true, temporaryId: source.fingerprint });
    expect(fs.readFileSync(source.filePath)).toEqual(png);
    expect(cleanupWorkbenchTemporaryImages(directory, [source.filePath])).toEqual([]);
    expect(cleanupWorkbenchTemporaryImages(directory, [])).toEqual([source.filePath]);
    expect(fs.existsSync(source.filePath)).toBe(false);
  });

  it('persists raw PNG clipboard bytes without re-encoding or dropping metadata', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nai-clipboard-'));
    temporaryDirectories.push(directory);
    const original = Buffer.from('89504e470d0a1a0a744558744e6f76656c41493a70726f6d7074', 'hex');
    // Each platform exposes a different raw PNG format name (PNG / public.png / image/png).
    const rawImageFormats = [
      'PNG',
      'JFIF',
      'WebP',
      'public.png',
      'public.jpeg',
      'public.webp',
      'image/png',
      'image/jpeg',
      'image/webp',
    ];
    clipboardMock.readBuffer.mockImplementation((format) =>
      rawImageFormats.includes(format) ? original : Buffer.alloc(0),
    );

    const source = readClipboardImageSource(directory);
    expect(source).toMatchObject({ fromBitmap: false, temporaryId: source.fingerprint });
    expect(path.extname(source.filePath)).toBe('.png');
    expect(fs.readFileSync(source.filePath)).toEqual(original);
    expect(clipboardMock.readImage).not.toHaveBeenCalled();
  });

  it('reports an empty clipboard without creating a temporary image', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nai-clipboard-'));
    temporaryDirectories.push(directory);
    clipboardMock.readImage.mockReturnValue({ isEmpty: () => true });
    expect(() => readClipboardImageSource(directory)).toThrow('剪贴板中没有可导入的图片');
  });
});

it('resolves no historical snapshots for missing or empty directories, and keeps candidates on read failure', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-empty-clipboard-'));
  temporaryDirectories.push(directory);
  const read = vi.fn(() => {
    throw Error('damaged snapshot');
  });
  const cleanup = createWorkbenchTemporaryCleanup(directory);
  expect(cleanup.sync(read)).toEqual([]);
  expect(createWorkbenchTemporaryCleanup(path.join(directory, 'missing')).sync(read)).toEqual([]);
  expect(read).not.toHaveBeenCalled();
  const file = path.join(directory, 'candidate.png');
  fs.writeFileSync(file, 'synthetic');
  expect(() => cleanup.sync(read)).toThrow();
  expect(fs.existsSync(file)).toBe(true);
});
