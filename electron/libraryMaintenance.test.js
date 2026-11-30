import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';
import { it, expect, vi } from 'vitest';
import { createLibraryMaintenance } from './libraryMaintenance.js';
import { openDatabase } from './database.js';
import { blurredMedia } from './blurMedia.js';
import { createCardSync } from './cardSync.js';
import { openCommandSession } from './commands/session.js';
import { validateCommand } from './commands/registry.js';

it('retains a corrupt tab and index, and restores healthy drafts read-only', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-session-recovery-'));
  try {
    const db = new DatabaseSync(path.join(root, 'workbench.sqlite'));
    const good = {
      id: 'good',
      source: { type: 'file', path: '' },
      project: null,
      originalProject: null,
      displayName: 'synthetic',
    };
    const index = JSON.stringify({
      order: ['bad', 'good', 'absent'],
      activeTabId: 'bad',
      revision: 42,
      migrated: true,
    });
    db.exec(
      'CREATE TABLE tabs(id TEXT PRIMARY KEY,data TEXT); CREATE TABLE session(id INTEGER PRIMARY KEY,data TEXT)',
    );
    db.prepare('INSERT INTO tabs VALUES(?,?)').run('good', JSON.stringify(good));
    db.prepare('INSERT INTO tabs VALUES(?,?)').run('bad', '{');
    db.prepare('INSERT INTO session VALUES(1,?)').run(index);
    try {
      for (const contents of [index, 'null']) {
        db.prepare('UPDATE session SET data=?').run(contents);
        const store = await openCommandSession(root, vi.fn());
        expect(store.recoveryRequired).toBe(true);
        expect(await store.migrate({})).toMatchObject({ activeTabId: 'good', tabs: [good] });
        await expect(store.save({ version: 2, tabs: [], activeTabId: '' })).rejects.toThrow();
        expect(db.prepare('SELECT data FROM session').get().data).toBe(contents);
        expect(db.prepare("SELECT data FROM tabs WHERE id='bad'").get().data).toBe('{');
      }
    } finally {
      db.close();
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

it('rejects Agent and invalid scopes, snapshots source data and only regenerates owned derivatives', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-maintenance-'));
  const db = await openDatabase(root);
  try {
    const assets = path.join(root, 'assets'),
      id = randomUUID();
    for (const name of ['images', 'thumbnails', 'blurred'])
      await fs.mkdir(path.join(assets, name), { recursive: true });
    const source = path.join(assets, 'images', id + '.png'),
      target = path.join(assets, 'thumbnails', id + '.webp');
    const original = await sharp({
      create: { width: 32, height: 32, channels: 3, background: 'red' },
    })
      .png()
      .toBuffer();
    await fs.writeFile(source, original);
    await fs.writeFile(target, 'damaged');
    const unknown = path.join(assets, 'thumbnails', randomUUID() + '.webp');
    await fs.writeFile(unknown, 'keep');
    const blur = await blurredMedia(source, path.join(assets, 'blurred'));
    const image = {
      id,
      name: 'Synthetic',
      image_path: source,
      thumbnail_path: target,
      tags: [],
      metadata: {},
      prompt_structure: {},
    };
    db.insertProject(image);
    db.versions.ensure('synthetic-work', image);
    await db.loadLibraryCards();
    db.usage.add({ jobId: 'synthetic', images: 1, connection: 'official' });
    const emit = vi.fn();
    const { handlers: h } = createLibraryMaintenance({
      database: db,
      dataDirectory: root,
      assetsDirectory: () => assets,
      emit,
    });
    const jobState = async (jobId) => {
      let job;
      for (let i = 0; i < 2000; i++) {
        job = h['library.maintenance.status']({ jobId });
        if (['completed', 'partial', 'canceled', 'failed'].includes(job.phase)) return job;
        await new Promise((r) => setTimeout(r, 5));
      }
      throw Error('maintenance timed out');
    };
    for (const name of Object.keys(h))
      expect(() => validateCommand(name, {}, 'agent')).toThrow(/仅供/);
    for (const scopes of [[], ['images'], ['cards', 'cards']])
      expect(() =>
        validateCommand('library.cache.rebuild', { inspectionId: 'a', scopes }, 'ui'),
      ).toThrow();
    const check = () => h['library.health.inspect']({ depth: 'full' });
    const first = await check();
    expect(first).toMatchObject({
      projects: 1,
      cards: 1,
      orphanThumbnails: 1,
      blurred: 1,
      integrity: 'ok',
      invalid: { cards: 0, structures: 0, usage: 0, snapshots: 0 },
    });
    db.updateProjectName(id, 'new synthetic');
    expect(() =>
      h['library.cache.rebuild']({ inspectionId: first.inspectionId, scopes: ['cards'] }),
    ).toThrow();
    const canceled = h['library.cache.rebuild']({
      inspectionId: (await check()).inspectionId,
      scopes: ['cards'],
    });
    h['library.maintenance.cancel'](canceled);
    expect((await jobState(canceled.jobId)).phase).toBe('canceled');
    const vault = path.join(root, 'maintenance-backups');
    await fs.writeFile(vault, 'synthetic obstruction');
    const blocked = h['library.cache.rebuild']({
      inspectionId: (await check()).inspectionId,
      scopes: ['cards', 'thumbnails', 'blurred'],
    });
    expect(await jobState(blocked.jobId)).toMatchObject({
      phase: 'failed',
      reason: 'backup-unavailable',
      done: 0,
    });
    expect(await fs.readFile(target, 'utf8')).toBe('damaged');
    await fs.unlink(vault);
    const start = h['library.cache.rebuild']({
      inspectionId: (await check()).inspectionId,
      scopes: ['cards', 'thumbnails', 'blurred'],
    });
    const result = await jobState(start.jobId);
    expect(result).toMatchObject({
      phase: 'partial',
      backupId: start.jobId,
      skipped: expect.any(Number),
    });
    expect(
      emit.mock.calls.some(
        ([e]) => e.topic === 'library.maintenance-progress' && e.data.phase === 'backing-up',
      ),
    ).toBe(true);
    expect(await fs.readFile(source)).toEqual(original);
    expect(await fs.readFile(unknown, 'utf8')).toBe('keep');
    expect((await sharp(await fs.readFile(target)).metadata()).format).toBe('webp');
    expect(
      await fs.readFile(
        path.join(root, 'maintenance-backups', start.jobId, 'thumbnails', path.basename(target)),
        'utf8',
      ),
    ).toBe('damaged');
    await expect(fs.stat(blur)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(db.usage.list()).toHaveLength(1);
    expect(db.versions.list('synthetic-work')).toHaveLength(1);
    const saved = path.join(root, 'maintenance-backups', start.jobId);
    const backup = new DatabaseSync(path.join(saved, 'studio.sqlite'), { readOnly: true });
    try {
      const current = new DatabaseSync(db.filePath, { readOnly: true });
      try {
        for (const table of [
          'projects',
          'generation_metadata',
          'prompt_tags',
          'works',
          'work_versions',
          'version_images',
          'gallery_collections',
          'gallery_collection_projects',
          'tag_dictionary',
          'materials',
          'generation_usage',
        ])
          expect(current.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()).toEqual(
            backup.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all(),
          );
      } finally {
        current.close();
      }
      expect(backup.prepare('SELECT count(*) AS n FROM generation_usage').get().n).toBe(1);
    } finally {
      backup.close();
    }
    expect(await fs.readFile(path.join(saved, 'blurred', path.basename(blur)))).toBeTruthy();
  } finally {
    db.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

it('sends exactly the changed cards and ordered membership for each view and rejects stale baselines', () => {
  const sync = createCardSync(),
    tag = [{ tag: 'blue' }];
  const a = { id: 'a', filter_tags: tag, work_refs: [{ workId: 'shared', workName: 'old' }] },
    b = { id: 'b', filter_tags: tag, work_refs: [] };
  const first = sync('all', [a, b], undefined, {});
  const renamed = { ...a, work_refs: [{ workId: 'shared', workName: 'new' }] };
  const change = sync('all', [renamed, { ...b, work_refs: [] }], first.revision, {});
  expect(change.cards).toEqual([renamed]);
  expect(change.order).toBeUndefined();
  expect(sync('trash', [b], change.revision, {}).kind).toBe('full');
  const removed = sync('all', [renamed], change.revision, {});
  expect(removed).toMatchObject({ kind: 'delta', order: ['a'], cards: [] });
  expect(sync('all', [b, renamed], removed.revision, {})).toMatchObject({
    order: ['b', 'a'],
    cards: [b],
  });
  expect(sync('all', [renamed], first.revision, {}).kind).toBe('full');
});

it('honors cancellation at a committed card batch and the next read returns the complete library', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-cancel-cards-'));
  const db = await openDatabase(root);
  try {
    for (let i = 0; i < 60; i++)
      db.insertProject({ id: 'p' + i, tags: [], metadata: {}, prompt_structure: {} });
    let cancel = false;
    const progress = [];
    await db.rebuildCards(
      () => cancel,
      (batch) => {
        progress.push(batch);
        if (batch.done) cancel = true;
      },
    );
    expect(progress.at(-1)).toMatchObject({ total: 60, done: 25, rebuilt: 25 });
    expect(await db.loadLibraryCards()).toHaveLength(60);
  } finally {
    db.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}, 20_000);

it('only opens real maintenance backup directories inside the current profile from the UI', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-reveal-'));
  const dataDirectory = path.join(root, 'data');
  const vault = path.join(dataDirectory, 'maintenance-backups');
  const backupId = randomUUID();
  const directory = path.join(vault, backupId);
  const openDirectory = vi.fn().mockResolvedValue('');
  const name = 'library.maintenance.reveal-backup';
  const reveal = createLibraryMaintenance({ dataDirectory, openDirectory }).handlers[name];
  try {
    await fs.mkdir(directory, { recursive: true });
    expect(() => validateCommand(name, { backupId }, 'agent')).toThrow(
      expect.objectContaining({ code: 'forbidden' }),
    );
    for (const id of [
      '',
      '..',
      '../' + backupId,
      directory,
      'C:' + backupId,
      backupId + '/child',
      backupId + '.',
    ]) {
      expect(() => validateCommand(name, { backupId: id }, 'ui')).toThrow();
      await expect(reveal({ backupId: id })).rejects.toMatchObject({ code: 'invalid_input' });
    }
    await expect(reveal({ backupId: randomUUID() })).rejects.toMatchObject({ code: 'not_found' });
    const outside = path.join(root, 'outside');
    await fs.mkdir(outside);
    const linkId = randomUUID();
    await fs.symlink(outside, path.join(vault, linkId), 'junction');
    await expect(reveal({ backupId: linkId })).rejects.toMatchObject({ code: 'invalid_input' });
    const fileId = randomUUID();
    await fs.writeFile(path.join(vault, fileId), '');
    await expect(reveal({ backupId: fileId })).rejects.toMatchObject({ code: 'invalid_input' });
    expect(openDirectory).not.toHaveBeenCalled();
    await expect(reveal({ backupId })).resolves.toEqual({ ok: true });
    expect(openDirectory).toHaveBeenCalledExactlyOnceWith(await fs.realpath(directory));
    openDirectory.mockResolvedValue('unavailable');
    await expect(reveal({ backupId })).rejects.toMatchObject({ code: 'unavailable' });
    await fs.rename(vault, path.join(root, 'original'));
    await fs.symlink(path.join(root, 'original'), vault, 'junction');
    await expect(reveal({ backupId })).rejects.toMatchObject({ code: 'invalid_input' });
    expect(openDirectory).toHaveBeenCalledTimes(2);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

it('retires previous maintenance plans when SQLite cannot read the inspected database', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-inspection-'));
  const database = await openDatabase(root);
  const original = database.filePath;
  try {
    const { handlers } = createLibraryMaintenance({
      database,
      dataDirectory: root,
      assetsDirectory: () => root,
    });
    const inspect = handlers['library.health.inspect'];
    const before = await inspect({ depth: 'quick' });
    const copy = path.join(root, 'unreadable.sqlite');
    const bytes = Buffer.from('synthetic invalid database header'.repeat(32));
    await fs.writeFile(copy, bytes);
    database.filePath = copy;
    const after = await inspect({ depth: 'full' });
    expect(after).toMatchObject({ integrity: 'damaged', invalid: { cards: null } });
    for (const { inspectionId } of [before, after])
      expect(() => handlers['library.cache.rebuild']({ inspectionId, scopes: ['cards'] })).toThrow(
        expect.objectContaining({ code: 'conflict' }),
      );
    expect(await fs.readFile(copy)).toEqual(bytes);
    expect(await fs.readdir(root)).not.toContain('maintenance-backups');
  } finally {
    database.filePath = original;
    database.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
