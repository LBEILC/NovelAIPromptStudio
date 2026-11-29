import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import sharp from 'sharp';
import { blurredFileName } from './blurMedia.js';
import { hashFile } from './assets.js';
import { Worker } from 'node:worker_threads';
import { CommandError, isMaintenanceBackupId } from './commands/registry.js';

const uuidWebp = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.webp$/i;
const blurWebp = /^[a-f0-9]{64}\.webp$/;
const key = (p) => (process.platform === 'linux' ? path.resolve(p) : path.resolve(p).toLowerCase());
const missing = (e) => e.code === 'ENOENT';
async function stat(file) {
  try {
    return await fs.lstat(file);
  } catch (e) {
    if (!missing(e)) throw e;
    return null;
  }
}
async function entries(root, scope) {
  const directory = path.join(root, scope);
  const info = await stat(directory);
  if (!info) return [];
  if (!info.isDirectory() || info.isSymbolicLink()) throw Error('unsafe-directory');
  return (await fs.readdir(directory, { withFileTypes: true }))
    .filter((e) => e.isFile())
    .map((e) => e.name);
}
function databaseTask(workerData) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./libraryMaintenanceWorker.js', import.meta.url), {
      workerData,
    });
    worker.once('message', (message) =>
      message.ok
        ? resolve(message.value)
        : reject(Error(workerData.snapshot ? 'backup-unavailable' : '检查数据库失败')),
    );
    worker.once('error', reject);
    worker.once('exit', () => reject(Error('数据库检查进程已退出')));
  });
}

async function inventory(database, root) {
  const images = database.backup.images();
  const protectedPaths = new Set(images.filter((p) => p.image_path).map((p) => key(p.image_path)));
  const thumbnails = await entries(root, 'thumbnails');
  const blurred = await entries(root, 'blurred');
  const referenced = new Set(),
    targets = [];
  let missingThumbnails = 0,
    skippedThumbnails = 0;
  const seen = new Set();
  for (const row of images) {
    if (!row.thumbnail_path) {
      missingThumbnails++;
      skippedThumbnails++;
      continue;
    }
    const file = path.resolve(row.thumbnail_path);
    referenced.add(key(file));
    if (seen.has(key(file))) continue;
    seen.add(key(file));
    const existing = await stat(file);
    if (!existing?.isFile()) missingThumbnails++;
    // Only the importer's UUID pair in the managed directories proves ownership.
    if (
      !uuidWebp.test(path.basename(file)) ||
      !row.image_path ||
      key(path.dirname(file)) !== key(path.join(root, 'thumbnails')) ||
      key(path.dirname(row.image_path)) !== key(path.join(root, 'images')) ||
      path.parse(file).name !== path.parse(row.image_path).name ||
      protectedPaths.has(key(file)) ||
      (existing && !existing.isFile()) ||
      !(await stat(row.image_path))?.isFile()
    ) {
      skippedThumbnails++;
      continue;
    }
    targets.push({ scope: 'thumbnails', file, source: row.image_path, existing: !!existing });
  }
  const knownBlur = new Set();
  let skippedBlurred = 0,
    reclaimableBlurredBytes = 0;
  if (blurred.length)
    for (const p of new Set(
      images.flatMap((r) => [r.image_path, r.thumbnail_path]).filter(Boolean),
    )) {
      try {
        const info = await fs.stat(p, { bigint: true });
        if (info.isFile()) knownBlur.add(blurredFileName(path.resolve(p), info));
      } catch (e) {
        if (!missing(e)) throw e;
      }
    }
  for (const name of blurred.filter((n) => blurWebp.test(n))) {
    const file = path.join(root, 'blurred', name);
    if (!knownBlur.has(name) || protectedPaths.has(key(file)) || referenced.has(key(file))) {
      skippedBlurred++;
      continue;
    }
    reclaimableBlurredBytes += (await stat(file))?.size || 0;
    targets.push({ scope: 'blurred', file, existing: true });
  }
  return {
    targets,
    summary: {
      thumbnails: thumbnails.length,
      missingThumbnails,
      orphanThumbnails: thumbnails.filter(
        (n) => !referenced.has(key(path.join(root, 'thumbnails', n))),
      ).length,
      blurred: blurred.filter((n) => blurWebp.test(n)).length,
      reclaimableBlurredBytes,
      skippedBlurred,
      skippedThumbnails,
    },
  };
}
export function workbenchOriginalPaths(runtime) {
  if (runtime.store.recoveryRequired) throw Error('unsafe-directory');
  return [...runtime.store.snapshot().tabs, ...runtime.retainedTabs()].flatMap((t) => [
    t.source?.path,
    t.project?.image_path,
    t.originalProject?.image_path,
  ]);
}
export function createLibraryMaintenance({
  database,
  assetsDirectory,
  dataDirectory,
  openDirectory,
  busy = () => false,
  protectedFiles = () => [],
  emit = () => {},
}) {
  let inspection, active, running;
  const jobs = new Map();
  const notify = (job) =>
    emit({ type: 'progress', topic: 'library.maintenance-progress', data: { ...job } });
  const lookup = (id) => {
    const job = jobs.get(id);
    if (!job) throw new CommandError('not_found', '维护任务不存在');
    return job;
  };
  const change = (job, fields) => {
    Object.assign(job, fields);
    notify(job);
  };
  async function run(job, plan, scopes) {
    const canceled = () => job.cancelRequested;
    const backupDirectory = path.join(dataDirectory, 'maintenance-backups', job.jobId);
    try {
      if (canceled()) return;
      if (
        plan.revision !== database.maintenanceRevision() ||
        plan.root !== assetsDirectory() ||
        busy()
      )
        throw Error('stale-inspection');
      change(job, { phase: 'backing-up' });
      await fs.mkdir(backupDirectory, { recursive: true });
      const snapshot = path.join(backupDirectory, 'studio.sqlite');
      await databaseTask({ file: database.filePath, snapshot });
      const selected = plan.targets.filter((t) => scopes.includes(t.scope));
      const protectedPaths = new Set();
      if (selected.length) {
        for (const p of protectedFiles()) if (p) protectedPaths.add(key(p));
        for (const row of database.backup.images())
          if (row.image_path) protectedPaths.add(key(row.image_path));
        // Original paths in historic snapshots remain user data even inside a cache directory.
        for (const p of database.versions.referencedPaths({ includeThumbnails: false }))
          protectedPaths.add(key(p));
      }
      const safe = [];
      for (const t of selected) {
        if (canceled()) return;
        if (protectedPaths.has(key(t.file))) {
          job.skipped++;
          continue;
        }
        const parent = path.dirname(t.file);
        const dir = await stat(parent);
        if (dir && !dir.isDirectory()) throw Error('unsafe-directory');
        const info = await stat(t.file);
        if (info && !info.isFile()) throw Error('unsafe-directory');
        if (!!info !== t.existing) throw Error('stale-inspection');
        if (info) {
          const to = path.join(backupDirectory, t.scope, path.basename(t.file));
          await fs.mkdir(path.dirname(to), { recursive: true });
          await fs.copyFile(t.file, to, fs.constants.COPYFILE_EXCL);
          t.digest = await hashFile(to);
          if (t.digest !== (await hashFile(t.file))) throw Error('backup-unavailable');
        }
        safe.push(t);
      }
      if (plan.revision !== database.maintenanceRevision()) throw Error('stale-inspection');
      change(job, {
        phase: 'rebuilding',
        backupId: job.jobId,
        total: safe.length + (scopes.includes('cards') ? plan.storage.projects : 0),
      });
      if (!canceled() && scopes.includes('cards')) {
        await database.rebuildCards(canceled, (batch) =>
          change(job, {
            total: safe.length + batch.total,
            done: job.done + batch.done,
            rebuilt: job.rebuilt + batch.rebuilt,
            skipped: job.skipped + batch.skipped,
          }),
        );
      }
      const beforeFiles = database.maintenanceRevision();
      for (const target of safe) {
        if (canceled()) break;
        if (
          plan.root !== assetsDirectory() ||
          busy() ||
          database.maintenanceRevision() !== beforeFiles
        )
          throw Error('stale-inspection');
        const parent = await stat(path.dirname(target.file));
        if (parent && !parent.isDirectory()) throw Error('unsafe-directory');
        if (protectedFiles().some((p) => p && key(p) === key(target.file))) {
          change(job, { done: job.done + 1, skipped: job.skipped + 1 });
          continue;
        }
        const info = await stat(target.file);
        if (
          !!info !== target.existing ||
          (info && (!info.isFile() || (await hashFile(target.file)) !== target.digest))
        ) {
          change(job, { done: job.done + 1, skipped: job.skipped + 1 });
          continue;
        }
        if (target.scope === 'blurred')
          await fs.unlink(target.file); // Generated on the next blurred-media request.
        else {
          const dir = path.dirname(target.file);
          await fs.mkdir(dir, { recursive: true });
          const temporary = path.join(dir, randomUUID() + '.tmp');
          try {
            await sharp(await fs.readFile(target.source))
              .rotate()
              .resize(480, 480, { fit: 'inside', withoutEnlargement: true })
              .webp({ quality: 82 })
              .toFile(temporary);
            if (
              database.maintenanceRevision() !== beforeFiles ||
              protectedFiles().some((p) => p && key(p) === key(target.file))
            )
              throw Error('stale-inspection');
            await fs.rename(temporary, target.file);
          } catch {
            job.skipped++;
            change(job, { done: job.done + 1 });
            continue;
          } finally {
            await fs.rm(temporary, { force: true });
          }
        }
        change(job, {
          done: job.done + 1,
          rebuilt: job.rebuilt + Number(target.scope === 'thumbnails'),
          cleared: job.cleared + Number(target.scope === 'blurred'),
        });
      }
      job.phase = job.skipped ? 'partial' : 'completed';
    } catch (error) {
      change(job, {
        phase: job.done ? 'partial' : 'failed',
        reason: ['stale-inspection', 'unsafe-directory', 'backup-unavailable'].includes(
          error.message,
        )
          ? error.message
          : job.backupId
            ? 'rebuild-failed'
            : 'backup-unavailable',
      });
    } finally {
      if (canceled()) job.phase = 'canceled';
      job.canCancel = false;
      active = undefined;
      notify(job);
    }
  }
  return {
    busy: () => !!active,
    guardCommand(name) {
      if (
        active &&
        (['storage.change', 'backup.restore', 'backup.undo', 'trash.delete-permanently'].includes(
          name,
        ) ||
          name.startsWith('import.') ||
          /^generate\.(start|queue|resume|retry|inpaint|outpaint|enhance|upscale)$/.test(name))
      )
        throw new CommandError('app_busy', '图库正在维护');
    },
    async close() {
      if (active) active.cancelRequested = true;
      await running;
    },
    handlers: {
      'library.health.inspect': async ({ depth = 'quick' }) => {
        if (active || busy()) throw new CommandError('app_busy', '图库正在使用');
        const root = assetsDirectory(),
          revision = database.maintenanceRevision();
        const storage = await databaseTask({ file: database.filePath, full: depth === 'full' });
        if (storage.integrity === 'damaged') {
          inspection = undefined;
          return {
            inspectionId: randomUUID(),
            depth,
            ...storage,
            thumbnails: 0,
            missingThumbnails: 0,
            orphanThumbnails: 0,
            blurred: 0,
            reclaimableBlurredBytes: 0,
            skippedBlurred: 0,
            skippedThumbnails: 0,
          };
        }
        const { summary, targets } = await inventory(database, root);
        if (root !== assetsDirectory() || revision !== database.maintenanceRevision())
          throw new CommandError('conflict', '图库已变化，请重新检查');
        const inspectionId = randomUUID();
        inspection = { inspectionId, revision, root, targets, summary, storage };
        return { inspectionId, depth, ...storage, ...summary };
      },
      'library.cache.rebuild': ({ inspectionId, scopes }) => {
        if (active || busy()) throw new CommandError('app_busy', '已有操作正在进行');
        if (
          !inspection ||
          inspection.inspectionId !== inspectionId ||
          inspection.storage.integrity === 'damaged' ||
          inspection.root !== assetsDirectory() ||
          inspection.revision !== database.maintenanceRevision()
        )
          throw new CommandError('conflict', '检查已失效，请重新检查');
        if (
          !Array.isArray(scopes) ||
          !scopes.length ||
          new Set(scopes).size !== scopes.length ||
          scopes.some((s) => !['cards', 'thumbnails', 'blurred'].includes(s))
        )
          throw new CommandError('invalid_input', '缓存范围无效');
        const plan = inspection;
        inspection = undefined;
        const job = {
          jobId: randomUUID(),
          inspectionId,
          phase: 'queued',
          done: 0,
          total: 0,
          rebuilt: 0,
          cleared: 0,
          skipped:
            (scopes.includes('thumbnails')
              ? plan.summary.skippedThumbnails + plan.summary.orphanThumbnails
              : 0) + (scopes.includes('blurred') ? plan.summary.skippedBlurred : 0),
          canCancel: true,
          cancelRequested: false,
        };
        active = job;
        if (jobs.size >= 16) jobs.delete(jobs.keys().next().value);
        jobs.set(job.jobId, job);
        running = yieldTurn().then(() => run(job, plan, scopes));
        return { jobId: job.jobId };
      },
      'library.maintenance.reveal-backup': async ({ backupId }) => {
        if (!isMaintenanceBackupId(backupId))
          throw new CommandError('invalid_input', '备份编号无效');
        const root = await fs.realpath(dataDirectory);
        const vault = path.join(root, 'maintenance-backups');
        const directory = path.join(vault, backupId);
        for (const entry of [vault, directory]) {
          const info = await stat(entry);
          if (!info) throw new CommandError('not_found', '备份目录不存在');
          if (!info.isDirectory() || path.relative(entry, await fs.realpath(entry)) !== '')
            throw new CommandError('invalid_input', '备份目录无效');
        }
        if (await openDirectory(directory))
          throw new CommandError('unavailable', '无法打开备份目录');
        return { ok: true };
      },
      'library.maintenance.status': ({ jobId }) => ({ ...lookup(jobId) }),
      'library.maintenance.cancel': ({ jobId }) => {
        const job = lookup(jobId);
        if (job.canCancel) change(job, { cancelRequested: true, canCancel: false });
        return { ...job };
      },
    },
  };
}
