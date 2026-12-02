import fs from 'node:fs/promises';
import {
  assetReferences,
  checkedManagedPath,
  chunkSize,
  deletionGroups,
  filesOf,
  yieldToIO,
} from './trashAssets.js';
import { deleteLibraryImages } from './deleteLibraryImages.js';
import { localDay } from './usage.js';

export async function trashSize(database, assetsDirectory) {
  const projects = database.loadTrashSummary();
  if (!projects.length) return { count: 0, bytes: 0, sizeKnown: true };
  const refs = await assetReferences(database, assetsDirectory);
  let bytes = 0,
    sizeKnown = true;
  const counted = new Set();
  async function measure(row) {
    for (const file of filesOf(row)) {
      const key = refs.keyOf(file);
      if (refs.counts.get(key) > 1 || counted.has(key)) continue;
      try {
        const stat = await fs.stat(await checkedManagedPath(assetsDirectory, file));
        if (!stat.isFile()) throw Error('资源不是文件');
        counted.add(key);
        bytes += stat.size;
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        sizeKnown = false;
        return false;
      }
    }
    return true;
  }
  for (let i = 0; i < projects.length; i += chunkSize) {
    await yieldToIO();
    const rows = projects.slice(i, i + chunkSize).map((row) => refs.projects.get(row.id));
    for (const group of deletionGroups(rows, refs)) {
      const valid = await Promise.all(group.map(measure));
      group.forEach((row, index) => {
        if (valid[index]) refs.release(row);
      });
    }
  }
  return { bytes, count: projects.length, sizeKnown };
}

export async function trashSummary(database) {
  const projects = database.loadTrashSummary();
  let totalBytes = 0;
  for (let i = 0; i < projects.length; i += chunkSize) {
    // This legacy total includes both fields of every record, including duplicates.
    const files = projects.slice(i, i + chunkSize).flatMap((p) => [p.image_path, p.thumbnail_path]);
    const stats = await Promise.all(files.map((file) => fs.stat(file).catch(() => null)));
    if (stats.some((stat) => !stat))
      return { ok: true, projects, count: projects.length, totalBytes: null };
    for (const stat of stats) totalBytes += stat.size;
  }
  return { ok: true, projects, count: projects.length, totalBytes };
}

export function createTrashMaintenance({
  services,
  emit = () => {},
  now = () => new Date(),
  exclusive = (action) => action(),
}) {
  const { database, preferences } = services;
  let timer, running, lastDay;
  const assets = () =>
    services.assetsDirectory?.() || preferences.librarySettings().assetsDirectory;
  async function sweep() {
    if (!preferences || !preferences.librarySettings().trashAutoCleanup || services.busy?.())
      return;
    const time = now(),
      day = localDay(time);
    if (lastDay === day) return;
    const cutoff = time.getTime() - 30 * 24 * 60 * 60 * 1000;
    const ids = database
      .loadTrashSummary()
      .filter((p) => Date.parse(p.deleted_at) < cutoff)
      .map((p) => p.id);
    if (!ids.length) {
      lastDay = day;
      return;
    }
    const result = services.handlers?.['trash.delete-permanently']
      ? await services.handlers['trash.delete-permanently']({ ids }, { source: 'ui' })
      : await deleteLibraryImages(database, assets(), ids);
    if (result.ok === false || result.results.failed.length) return result;
    lastDay = day;
    if (result.results.success.length) emit({ libraryChanged: true });
    return result;
  }
  const run = () =>
    running ||
    (running = exclusive(sweep).finally(() => {
      running = null;
    }));
  return {
    run,
    async start() {
      await run();
      // A busy import/migration is retried later; successful sweeps run once per local day.
      timer = setInterval(() => {
        void run().catch((error) => console.warn('Trash cleanup failed:', error.message));
      }, 60000);
      timer.unref?.();
    },
    async close() {
      clearInterval(timer);
      await running;
    },
    handlers: {
      'trash.size': () => trashSize(database, assets()),
      'settings.library.get': () => preferences.librarySettings(),
      'settings.library.save': async (input) => {
        const settings = preferences.saveLibrarySettings(input);
        if (settings.trashAutoCleanup) await run();
        else lastDay = undefined;
        return settings;
      },
    },
  };
}
