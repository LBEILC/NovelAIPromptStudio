import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';
import { createVibeLibrary } from './vibeLibrary.js';
import { createEmbeddedVibeDocument, fingerprintVibe } from './vibes.js';
import { parameterCommands } from './commands/params.js';
import { materialCommands } from './commands/materials.js';

const model = 'nai-diffusion-4-5-full';
const encoded = (n) => Buffer.alloc(128, n).toString('base64');
const document = (n) => createEmbeddedVibeDocument({ encoding: encoded(n), model });
let directory, connection, library, selectVibeFiles, commands;
beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-vibes-'));
  connection = new DatabaseSync(':memory:');
  library = createVibeLibrary(connection);
  selectVibeFiles = vi.fn();
  commands = parameterCommands({
    services: { database: { vibeLibrary: library }, selectVibeFiles },
  });
});
afterEach(async () => {
  connection.close();
  await fs.rm(directory, { recursive: true, force: true });
});

it('imports files and bundle members independently and reuses their original encodings', async () => {
  const first = document(1),
    second = document(2);
  delete second.name;
  first.importInfo.information_extracted = 0.7;
  const single = path.join(directory, 'synthetic.naiv4vibe'),
    bundle = path.join(directory, 'pair.naiv4vibeBundle');
  const broken = path.join(directory, 'broken.naiv4vibe'),
    image = path.join(directory, 'sample.webp');
  await fs.writeFile(single, JSON.stringify(first));
  await fs.writeFile(
    bundle,
    JSON.stringify({
      identifier: 'novelai-vibe-transfer-bundle',
      version: 1,
      vibes: [first, {}, second],
    }),
  );
  await fs.writeFile(broken, '{');
  await sharp({ create: { width: 8, height: 4, channels: 3, background: '#448855' } })
    .webp()
    .toFile(image);
  const missing = path.join(directory, 'absent.jpg');
  const result = await commands['vibe.import']({
    paths: [single, bundle, image, image, broken, missing],
  });
  expect(result.items.map((i) => i.name)).toEqual([first.name, 'pair', 'sample']);
  expect(result.skipped).toEqual([
    { name: path.basename(bundle), reason: 'Vibe 库中已有此项' },
    { name: path.basename(bundle), reason: 'Vibe 文件无效' },
    { name: path.basename(image), reason: 'Vibe 库中已有此项' },
    { name: path.basename(broken), reason: 'Vibe 文件无效' },
    { name: path.basename(missing), reason: '无法读取图片' },
  ]);
  expect(library.get(first.id)).toEqual(first);
  expect(library.get(second.id)).toEqual({ ...second, name: 'pair' });
  const imageId = result.items[2].id;
  expect(library.get(imageId)).toMatchObject({
    type: 'image',
    encodings: {},
    image: (await fs.readFile(image)).toString('base64'),
  });
  expect(result.items[2]).toMatchObject({
    models: [],
    thumbnail: expect.stringMatching(/^data:image\/png;base64,/),
  });
  expect(await library.resolve({ libraryId: imageId, information: 1 }, model)).toMatchObject({
    pending: true,
  });
  const encode = vi.fn();
  expect(
    await library.resolve({ libraryId: first.id, information: 0.7 }, model, encode),
  ).toMatchObject({ encoding: encoded(1) });
  expect(encode).not.toHaveBeenCalled();
  expect(selectVibeFiles).not.toHaveBeenCalled();
  expect(commands['vibe.rename']({ id: first.id, name: ' renamed ' }).item.name).toBe('renamed');
  expect(() => commands['vibe.rename']({ id: first.id, name: ' ' })).toThrow();
  expect(library.list().map((v) => v.id)).toEqual([imageId, second.id, first.id]);
  expect(commands['vibe.delete']({ id: first.id }, { source: 'agent' })).toEqual({});
  expect(library.get(first.id)).toBeNull();
  expect(library.trashList()).toEqual([
    expect.objectContaining({
      id: first.id,
      name: 'renamed',
      deletedBy: 'agent',
      kind: 'vibe',
      vibe: { thumbnail: null, models: [model] },
    }),
  ]);
  expect((await commands['vibe.import']({ paths: [single] })).items).toEqual([]);
  library.restore(first.id);
  expect(library.get(first.id)).toEqual({ ...first, name: 'renamed' });
  expect(
    await library.resolve({ libraryId: first.id, information: 0.7 }, model, encode),
  ).toMatchObject({ encoding: encoded(1) });
  expect(encode).not.toHaveBeenCalled();
  expect(library.get(second.id)).toBeTruthy();
});

it('uses the injected dialog only when paths are omitted and leaves the library intact on cancellation', async () => {
  const file = path.join(directory, 'selected.naiv4vibe'),
    doc = document(3);
  await fs.writeFile(file, JSON.stringify(doc));
  selectVibeFiles.mockResolvedValueOnce(null).mockResolvedValueOnce([file]);
  expect(await commands['vibe.import']({})).toEqual({ items: [], skipped: [], canceled: true });
  expect(await commands['vibe.import']({})).toMatchObject({ items: [{ id: doc.id }], skipped: [] });
  expect(await commands['vibe.import']({ paths: [] })).toEqual({ items: [], skipped: [] });
  expect(selectVibeFiles).toHaveBeenCalledTimes(2);
});

it('joins multiple encoding variants to their library image and lists metadata-only sources once per image', async () => {
  const image = (
    await sharp({ create: { width: 4, height: 4, channels: 3, background: '#456789' } })
      .png()
      .toBuffer()
  ).toString('base64');
  const shared = {
    ...document(4),
    id: fingerprintVibe(image),
    type: 'image',
    image,
    thumbnail: 'data:image/png;base64,' + image,
  };
  shared.encodings['v4-5full'].other = {
    encoding: encoded(5),
    params: { information_extracted: 0.5 },
  };
  const onlyLibrary = document(6);
  library.save(shared);
  library.save(onlyLibrary);
  const cards = ['a', 'b'].map((id) => ({
    id,
    name: id,
    thumbnail_path: id + '.png',
    vibe_fingerprint: 'synthetic',
  }));
  const database = {
    vibeLibrary: library,
    loadLibraryCards: async () => cards,
    loadProject: (id) => ({
      metadata: {
        model,
        extra_json: JSON.stringify({
          reference_image_multiple:
            id === 'a'
              ? [encoded(4), encoded(5), encoded(7)]
              : [encoded(5), encoded(7), encoded(7)],
        }),
      },
    }),
  };
  const result = await materialCommands({ services: { database } })['material.vibes']();
  const sources = cards.map((c) => ({ id: c.id, name: c.name, thumbnail: c.thumbnail_path }));
  expect(result.items).toEqual([
    {
      id: onlyLibrary.id,
      name: onlyLibrary.name,
      models: [model],
      thumbnail: null,
      library: true,
      sources: [],
    },
    {
      id: shared.id,
      name: shared.name,
      models: [model],
      thumbnail: shared.thumbnail,
      library: true,
      sources,
    },
    {
      id: fingerprintVibe(encoded(7)),
      name: 'Vibe 1',
      models: [],
      thumbnail: null,
      library: false,
      sources,
    },
  ]);
});

it('excludes a trashed image from paid encoding cache without overwriting its recoverable variants', async () => {
  const bytes = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#123456' } })
    .png()
    .toBuffer();
  const image = (await sharp(bytes).rotate().removeAlpha().png().toBuffer()).toString('base64');
  const doc = {
    ...document(8),
    type: 'image',
    image,
    id: fingerprintVibe(image),
    thumbnail: 'data:image/png;base64,' + image,
  };
  doc.encodings['v4-5full'].known = {
    encoding: encoded(8),
    params: { information_extracted: 0.5 },
  };
  library.save(doc);
  library.trash(doc.id, 'ui');
  const ref = { libraryId: doc.id, thumbnail: doc.thumbnail, information: 0.5, name: 'synthetic' };
  expect(await library.resolve(ref, model)).toMatchObject({ pending: true });
  const encode = vi.fn().mockResolvedValue(encoded(9));
  expect(await library.resolve(ref, model, encode)).toEqual({ encoding: encoded(9) });
  expect(encode).toHaveBeenCalledOnce();
  expect(library.get(doc.id)).toBeNull();
  library.restore(doc.id);
  expect(library.get(doc.id)).toEqual(doc);
  expect(await library.resolve(ref, model, encode)).toMatchObject({ encoding: encoded(8) });
  expect(encode).toHaveBeenCalledOnce();
});
