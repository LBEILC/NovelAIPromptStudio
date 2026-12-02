import { expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createWorkbenchFixtures } from '../electron/acceptance/workbenchFixtures.js';
import { startServices } from './services.mjs';
import { createSession } from './session.mjs';

it('seeds material metadata and imports a demo image through the real Vibe library', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'preview-materials-'));
  const images = await createWorkbenchFixtures(directory, {
    sizes: Array.from({ length: 14 }, (_, i) => [64 + i, 64]),
  });
  const services = await startServices(images);
  let session;
  try {
    session = await createSession(services, images, () => {});
    const material = session.database.materials.list().find((m) => m.name === '水彩厚涂');
    expect(material.labels).toEqual(['画风']);
    expect(material.examples).toHaveLength(2);
    expect(material.examples.every((id) => session.database.hasProject(id))).toBe(true);
    const added = await session.call('vibe.import');
    expect(added).toMatchObject({ items: [{ models: [] }], skipped: [] });
    const { id } = added.items[0];
    expect(session.database.vibeLibrary.get(id)).toMatchObject({ type: 'image', encodings: {} });
    expect((await session.call('material.vibes')).items).toContainEqual(
      expect.objectContaining({ id, library: true }),
    );
    await session.call('vibe.delete', { id });
    expect(session.database.vibeLibrary.get(id)).toBeNull();
    const {
      items: [vibe, pool],
    } = await session.call('material.trash.list');
    expect(vibe).toMatchObject({ id, kind: 'vibe', deletedBy: 'ui' });
    expect(pool).toMatchObject({ kind: 'pool', name: '旧版服饰池', deletedBy: 'agent' });
    expect(session.database.materials.getAny(pool.id)).toEqual(pool.material);
    await session.call('material.restore', { ids: [id, pool.id] }, 'agent');
    expect(session.database.materials.get(pool.id)).toEqual(pool.material);
    expect(session.database.vibeLibrary.get(id).type).toBe('image');
  } finally {
    await session?.close();
    await services.close();
    await fs.rm(directory, { recursive: true, force: true });
  }
}, 30000);
