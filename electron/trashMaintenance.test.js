import './fixtures/databaseTestBudget.js';
import { it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from './database.js';
import { openPreferences } from './preferences.js';
import { createBlankProject } from './workbench.js';
import { createTrashMaintenance, trashSize, trashSummary } from './trashMaintenance.js';
import { deleteLibraryImages } from './deleteLibraryImages.js';

async function fixture(run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-trash-maintenance-'));
  const database = await openDatabase(directory);
  const preferences = openPreferences(
    directory,
    { isEncryptionAvailable: () => false },
    { defaultAssetsDirectory: directory },
  );
  const sql = new DatabaseSync(database.filePath);
  if (process.platform === 'win32') sql.exec('PRAGMA journal_mode=PERSIST');
  const image = (id, age, file = id) => {
    const project = {
      ...createBlankProject(),
      id,
      image_path: path.join(directory, `${file}.png`),
      thumbnail_path: path.join(directory, `${file}.webp`),
    };
    fs.writeFileSync(project.image_path, 'image');
    fs.writeFileSync(project.thumbnail_path, 'thumb');
    database.insertProject(project);
    database.trashProjects([id]);
    sql
      .prepare('UPDATE projects SET deleted_at=? WHERE id=?')
      .run(new Date(new Date(2026, 9, 26, 12).getTime() - age * 86400000).toISOString(), id);
    return database.loadProject(id);
  };
  try {
    await run({ database, preferences, directory, image, sql });
  } finally {
    sql.close();
    database.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
it('defaults off, sweeps expired items at startup and once each local day, preserving shared files', () =>
  fixture(async ({ database, preferences, directory, image }) => {
    const old = image('old', 31),
      recent = image('recent', 29),
      boundary = image('boundary', 30),
      retained = image('retained', 35);
    database.versions.ensure('synthetic-retaining-work', retained);
    let date = new Date(2026, 9, 26, 12),
      busy = false;
    const maintenance = createTrashMaintenance({
      services: { database, preferences, busy: () => busy },
      now: () => date,
    });
    try {
      expect(preferences.librarySettings().trashAutoCleanup).toBe(false);
      await maintenance.start();
      expect(database.loadProject(old.id)).toBeDefined();
      expect(await trashSize(database, directory)).toEqual({
        bytes: 30,
        count: 4,
        sizeKnown: true,
      });
      preferences.saveLibrarySettings({ trashAutoCleanup: true });
      busy = true;
      await maintenance.run();
      expect(database.loadProject(old.id)).toBeDefined();
      busy = false;
      await maintenance.run();
      expect(database.loadProject(old.id)).toBeNull();
      expect(fs.existsSync(old.image_path)).toBe(false);
      expect(database.loadProject(retained.id)).toBeNull();
      expect(fs.existsSync(retained.image_path)).toBe(true);
      expect(database.loadProject(recent.id)).toBeDefined();
      expect(database.loadProject(boundary.id)).toBeDefined();
      date = new Date(2026, 9, 26, 13);
      await maintenance.run();
      expect(database.loadProject(boundary.id)).toBeDefined();
      date = new Date(2026, 9, 27, 12);
      await maintenance.run();
      expect(database.loadProject(boundary.id)).toBeNull();
      expect(database.loadProject(recent.id)).toBeDefined();
      preferences.saveLibrarySettings({ trashAutoCleanup: false });
      date = new Date(2026, 10, 1, 12);
      await maintenance.run();
      expect(database.loadProject(recent.id)).toBeDefined();
    } finally {
      await maintenance.close();
    }
  }));
it('counts a shared trash file once and matches the actual bytes freed by permanent deletion', () =>
  fixture(async ({ database, directory, image }) => {
    image('a', 40, 'shared');
    image('b', 40, 'shared');
    const size = await trashSize(database, directory);
    expect(size).toEqual({ bytes: 10, count: 2, sizeKnown: true });
    const result = await deleteLibraryImages(
      database,
      directory,
      database.loadTrashSummary().map((p) => p.id),
    );
    expect(result.results.success).toHaveLength(2);
    expect(fs.existsSync(path.join(directory, 'shared.png'))).toBe(false);
    expect(await trashSize(database, directory)).toEqual({ bytes: 0, count: 0, sizeKnown: true });
  }));
it('changing cleanup preserves custom storage and moving storage preserves cleanup', () =>
  fixture(async ({ preferences, directory }) => {
    const custom = path.join(directory, 'custom');
    preferences.saveLibrarySettings({ assetsDirectory: custom });
    preferences.saveLibrarySettings({ trashAutoCleanup: true });
    expect(preferences.librarySettings()).toMatchObject({
      assetsDirectory: custom,
      trashAutoCleanup: true,
    });
    preferences.saveLibrarySettings({ assetsDirectory: directory });
    expect(preferences.librarySettings()).toMatchObject({
      assetsDirectory: directory,
      trashAutoCleanup: true,
    });
  }));

it('keeps a shared file through an internal junction and removes it with its last owner', () =>
  fixture(async ({ database, directory, image, sql }) => {
    const real = path.join(directory, 'originals');
    const alias = path.join(directory, 'alias');
    await fs.promises.mkdir(real);
    await fs.promises.symlink(real, alias, process.platform === 'win32' ? 'junction' : 'dir');
    const file = path.join(real, 'sample');
    await fs.promises.writeFile(file, 'shared');
    const update = sql.prepare("UPDATE projects SET image_path=?,thumbnail_path='' WHERE id=?");
    image('first', 1);
    image('last', 1);
    update.run(file, 'first');
    update.run(path.join(alias, 'sample'), 'last');
    expect(await trashSize(database, directory)).toEqual({ count: 2, bytes: 6, sizeKnown: true });
    expect((await deleteLibraryImages(database, directory, ['first'])).keptFiles).toBe(1);
    expect(await fs.promises.readFile(file, 'utf8')).toBe('shared');
    expect((await deleteLibraryImages(database, directory, ['last'])).results.success).toEqual([
      'last',
    ]);
    expect(fs.existsSync(file)).toBe(false);
  }));

it('compacts a shared legacy undo only once across multiple purge transactions', () =>
  fixture(async ({ database, directory, sql }) => {
    const ids = Array.from({ length: 192 }, (_, i) => 'synthetic-' + i);
    const all = [...ids, 'survivor'];
    sql
      .prepare(
        `INSERT INTO projects(id,name,image_path,thumbnail_path,created_at,updated_at,deleted_at)
      SELECT value,value,'','','','','deleted' FROM json_each(?)`,
      )
      .run(JSON.stringify(all));
    sql.prepare("INSERT INTO detached_images_undo VALUES ('batch',?)").run(
      JSON.stringify({
        workId: 'synthetic-work',
        origin: null,
        rows: all.map((project_id) => ({ project_id, version_id: 'synthetic-version' })),
      }),
    );
    sql.exec(`CREATE TABLE undo_writes(n);
      CREATE TRIGGER count_undo_writes AFTER UPDATE ON detached_images_undo BEGIN INSERT INTO undo_writes VALUES(1); END`);
    const result = await deleteLibraryImages(database, directory, ids);
    expect(result.results.success).toEqual(ids);
    expect(sql.prepare('SELECT COUNT(*) AS n FROM undo_writes').get().n).toBe(1);
    expect(
      JSON.parse(
        sql.prepare("SELECT payload FROM detached_images_undo WHERE token='batch'").get().payload,
      ).rows,
    ).toEqual([{ project_id: 'survivor', version_id: 'synthetic-version' }]);
    expect(database.versions.pendingDetachedPurges()).toEqual([]);
  }));

it('reports damaged snapshots per target before unlinking any files', () =>
  fixture(async ({ database, directory, image, sql }) => {
    const a = image('target', 10);
    const live = image('survivor', 10);
    database.updateProjects([live.id], { deleted: false });
    database.versions.ensure('synthetic-work', live);
    sql.exec("UPDATE work_versions SET snapshot_json='invalid'");
    const result = await deleteLibraryImages(database, directory, [a.id, 'missing', live.id]);
    expect(result.results).toMatchObject({
      success: [],
      skipped: ['missing'],
      failed: [
        { id: a.id, remainingFiles: [a.thumbnail_path, a.image_path] },
        { id: live.id, error: '图片尚未进入回收站' },
      ],
    });
    expect(fs.existsSync(a.image_path)).toBe(true);
  }));

it('removes a mask only after its last version is purged and attributes mask unlink errors', () =>
  fixture(async ({ database, directory, image, sql }) => {
    const mask = 'b'.repeat(64);
    const bad = 'd'.repeat(64);
    const maskDir = path.join(directory, 'inpaint-masks');
    await fs.promises.mkdir(maskDir);
    const file = path.join(maskDir, mask + '.png');
    await fs.promises.writeFile(file, 'mask');
    await fs.promises.mkdir(path.join(maskDir, bad + '.png'));
    for (const [id, maskId] of [
      ['a', mask],
      ['b', mask],
      ['c', bad],
    ]) {
      const p = image(id, 1);
      const root = database.versions.ensure('synthetic-' + id, createBlankProject());
      const v = database.versions.append({
        workId: root.workId,
        parentId: root.id,
        project: p,
        image: p,
        source: 'user',
        seed: 1,
      });
      sql
        .prepare(
          "UPDATE work_versions SET snapshot_json=json_set(snapshot_json,'$.operation.maskId',?) WHERE id=?",
        )
        .run(maskId, v.id);
      sql.prepare("INSERT INTO deleted_versions VALUES (?,'synthetic')").run(v.id);
    }
    expect((await deleteLibraryImages(database, directory, ['a'])).results.success).toEqual(['a']);
    expect(await fs.promises.readFile(file, 'utf8')).toBe('mask');
    const result = await deleteLibraryImages(database, directory, ['b', 'c']);
    expect(result.results).toMatchObject({
      success: ['b'],
      failed: [{ id: 'c', remainingFiles: [] }],
    });
    expect(fs.existsSync(file)).toBe(false);
  }));

it('retains failed owners, tolerates missing files and preserves the legacy summary total', () =>
  fixture(async ({ database, directory, image, sql }) => {
    const first = image('first', 1);
    const second = image('second', 2);
    sql.prepare('UPDATE projects SET image_path=? WHERE id=?').run(first.image_path, second.id);
    expect((await trashSummary(database)).totalBytes).toBe(20);
    await fs.promises.rm(first.thumbnail_path);
    expect(await trashSize(database, directory)).toEqual({ count: 2, bytes: 10, sizeKnown: true });
    expect((await trashSummary(database)).totalBytes).toBeNull();
    await fs.promises.mkdir(first.thumbnail_path);
    expect(await trashSize(database, directory)).toEqual({ count: 2, bytes: 5, sizeKnown: false });
    const result = await deleteLibraryImages(database, directory, [first.id, second.id]);
    expect(result.results.success).toEqual([second.id]);
    expect(result.results.failed).toMatchObject([
      { id: first.id, remainingFiles: [first.thumbnail_path, first.image_path] },
    ]);
    expect(result.keptFiles).toBe(1);
    expect(await fs.promises.readFile(first.image_path, 'utf8')).toBe('image');
  }));

it('isolates a database rollback before releasing a shared file, then safely retries', () =>
  fixture(async ({ database, directory, image, sql }) => {
    const a = image('blocked', 1, 'shared');
    const b = image('other-owner', 2, 'shared');
    const live = image('live', 1);
    const independent = image('independent', 1);
    database.updateProjects([live.id], { deleted: false });
    sql.exec(
      "CREATE TRIGGER reject_delete BEFORE DELETE ON projects WHEN OLD.id='blocked' BEGIN SELECT RAISE(ABORT,'synthetic failure'); END",
    );
    const result = await deleteLibraryImages(database, directory, [
      a.id,
      b.id,
      'missing',
      live.id,
      independent.id,
      a.id,
    ]);
    expect(result).toEqual({
      keptFiles: 2,
      results: {
        success: [b.id, independent.id],
        skipped: ['missing'],
        failed: [
          {
            id: a.id,
            error: 'synthetic failure',
            remainingFiles: [a.thumbnail_path, a.image_path],
          },
          { id: live.id, error: '图片尚未进入回收站' },
        ],
      },
    });
    sql.exec('DROP TRIGGER reject_delete');
    expect((await deleteLibraryImages(database, directory, [a.id])).results.success).toEqual([
      a.id,
    ]);
    expect(fs.existsSync(b.image_path)).toBe(false);
    expect(fs.existsSync(live.image_path)).toBe(true);
  }));

it('never unlinks through a child directory redirected outside the managed root', () =>
  fixture(async ({ database, directory, image, sql }) => {
    const root = path.join(directory, 'assets');
    const outside = path.join(directory, 'external');
    await fs.promises.mkdir(root);
    await fs.promises.mkdir(outside);
    const link = path.join(root, 'link');
    await fs.promises.symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
    const target = path.join(outside, 'synthetic.png');
    await fs.promises.writeFile(target, 'safe');
    image('outside', 1);
    for (const file of [target, path.join(link, 'synthetic.png')]) {
      sql
        .prepare("UPDATE projects SET thumbnail_path='', image_path=? WHERE id='outside'")
        .run(file);
      const result = await deleteLibraryImages(database, root, ['outside']);
      expect(result.results.failed).toMatchObject([{ id: 'outside', remainingFiles: [file] }]);
      expect(await fs.promises.readFile(target, 'utf8')).toBe('safe');
    }
  }));
