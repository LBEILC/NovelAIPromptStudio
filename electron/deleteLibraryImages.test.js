import './fixtures/databaseTestBudget.js';
import { expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from './database.js';
import { trashSize } from './trashMaintenance.js';
import { deleteLibraryImages } from './deleteLibraryImages.js';

it('sizes and empties a large trash while the event loop continues servicing timers', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-bulk-trash-'));
  const db = await openDatabase(dir);
  const sql = new DatabaseSync(db.filePath);
  const ids = [];
  const mask = 'a'.repeat(64);
  try {
    if (process.platform === 'win32') sql.exec('PRAGMA journal_mode=PERSIST');
    sql.exec('BEGIN');
    const project = sql.prepare(
      'INSERT INTO projects(id,name,image_path,thumbnail_path,created_at,updated_at,deleted_at) VALUES (?,?,?,?,?,?,?)',
    );
    const work = sql.prepare("INSERT INTO works VALUES (?, ?, NULL, '')");
    const version = sql.prepare(
      "INSERT INTO work_versions VALUES (?, ?, NULL, 1, ?, 0, ?, 'user', '')",
    );
    for (let i = 0; i < 2500; i++) {
      const id = 'synthetic-' + i;
      const file = path.join(dir, String(i % 250 === 0 ? 0 : i));
      project.run(id, id, file, file, '', '', i < 1500 ? 'deleted' : '');
      await fs.writeFile(file, 'x');
      if (i < 1500) ids.push(id);
      if (i % 5 === 0) {
        const snapshot = JSON.stringify({
          image_path: file,
          operation: { maskId: mask },
          metadata: { prompt_raw: 'synthetic '.repeat(200) },
        });
        work.run(id, snapshot);
        version.run(id, id, id, snapshot);
      }
    }
    sql.exec('COMMIT');
    await fs.mkdir(path.join(dir, 'inpaint-masks'));
    const maskPath = path.join(dir, 'inpaint-masks', mask + '.png');
    await fs.writeFile(maskPath, 'mask');
    const owners = vi.spyOn(db.versions, 'assetOwners');
    const masks = vi.spyOn(db.versions, 'maskIds');
    const createDeletion = db.createProjectDeletion;
    let commits = 0;
    vi.spyOn(db, 'createProjectDeletion').mockImplementation(() => {
      const commit = createDeletion();
      return (batch) => {
        commits++;
        return commit(batch);
      };
    });
    const start = performance.now();
    const size = await trashSize(db, dir);
    const sized = performance.now();
    const gaps = [];
    let last = sized;
    const tick = () => {
      const now = performance.now();
      gaps.push(now - last);
      last = now;
    };
    const timer = setInterval(tick, 10);
    let result;
    try {
      result = await deleteLibraryImages(db, dir, ids);
      tick();
    } finally {
      clearInterval(timer);
    }
    const elapsed = last - sized;
    console.log('Trash benchmark (ms)', {
      size: Math.round(sized - start),
      purge: Math.round(elapsed),
      maxTimerGap: Math.round(Math.max(...gaps)),
      ticks: gaps.length - 1,
    });
    expect(owners).toHaveBeenCalledTimes(2);
    expect(masks).toHaveBeenCalledTimes(2);
    expect(commits).toBeLessThanOrEqual(32);
    expect(size).toEqual({ bytes: 1200, count: 1500, sizeKnown: true });
    expect(result.results).toEqual({ success: ids, skipped: [], failed: [] });
    expect(db.loadTrashSummary()).toEqual([]);
    expect(sql.prepare('SELECT count(*) AS n FROM projects').get().n).toBe(1000);
    expect(await fs.readFile(maskPath, 'utf8')).toBe('mask');
    expect(await fs.readFile(path.join(dir, '0'), 'utf8')).toBe('x');
    await expect(fs.stat(path.join(dir, '1'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(sized - start).toBeLessThan(5000);
    expect(elapsed).toBeLessThan(8000);
    expect(gaps.length).toBeGreaterThan(2);
    expect(Math.max(...gaps)).toBeLessThan(500);
  } finally {
    sql.close();
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
}, 180000);
