import fs from 'node:fs/promises';
import path from 'node:path';
import {
  assetReferences,
  deletionGroups,
  chunkSize,
  filesOf,
  unlinkAsset,
  yieldToIO,
} from './trashAssets.js';

const exists = (file) =>
  fs.access(file).then(
    () => true,
    () => false,
  );

export async function deleteLibraryImages(database, assetsDirectory, ids) {
  const results = { success: [], skipped: [], failed: [] };
  const kept = new Set();
  const outcomes = new Map();
  const unique = [...new Set(ids.map(String).filter(Boolean))];
  if (!unique.length) return { results, keptFiles: 0 };
  // Read target state independently so a damaged snapshot fails closed per trash
  // record while missing and live IDs retain their normal results.
  const byId = new Map(database.deletionTargets(unique).map((row) => [row.id, row]));
  const targets = [];
  for (const id of unique) {
    const row = byId.get(id);
    if (!row) results.skipped.push(id);
    else if (!row.deleted_at) outcomes.set(id, { id, error: '图片尚未进入回收站' });
    else targets.push(row);
  }
  const failed = async (row, error) => {
    const files = filesOf(row);
    const remaining = await Promise.all(files.map(exists));
    outcomes.set(row.id, {
      id: row.id,
      error: error instanceof Error ? error.message : String(error),
      remainingFiles: files.filter((_, i) => remaining[i]),
    });
  };
  const removedMasks = new Map();
  let commit, refs;
  async function commitRows(rows) {
    if (!rows.length) return;
    try {
      commit ||= database.createProjectDeletion();
      for (const [mask, id] of commit(rows.map((row) => row.id))) removedMasks.set(mask, id);
    } catch (error) {
      commit = undefined; // Discard the in-memory undo/pruning plan after rollback.
      if (rows.length === 1) await failed(rows[0], error);
      else {
        const half = Math.ceil(rows.length / 2);
        await commitRows(rows.slice(0, half));
        await commitRows(rows.slice(half));
      }
      return;
    }
    for (const row of rows) {
      refs.release(row);
      outcomes.set(row.id, null);
    }
  }
  try {
    if (targets.length) {
      refs = await assetReferences(database, assetsDirectory);
      const masks = database.versions.maskIds();
      const maskPaths = new Set(
        [...masks].map((mask) =>
          refs.keyOf(path.join(assetsDirectory, 'inpaint-masks', mask + '.png')),
        ),
      );
      commit = database.createProjectDeletion();
      for (let i = 0; i < targets.length; i += chunkSize) {
        await yieldToIO();
        for (const group of deletionGroups(
          targets.slice(i, i + chunkSize).map((row) => refs.projects.get(row.id)),
          refs,
        )) {
          const ready = await Promise.all(
            group.map(async (row) => {
              try {
                for (const file of filesOf(row)) {
                  const key = refs.keyOf(file);
                  if (refs.counts.get(key) > 1 || maskPaths.has(key)) kept.add(key);
                  else {
                    await unlinkAsset(assetsDirectory, file);
                    kept.delete(key);
                  }
                }
                return row;
              } catch (error) {
                await failed(row, error);
                return null;
              }
            }),
          );
          await commitRows(ready.filter(Boolean));
        }
      }
      try {
        while (database.versions.finishProjectPurge(chunkSize)) await yieldToIO();
      } catch (error) {
        for (const id of database.versions.pendingDetachedPurges()) {
          if (byId.has(id)) await failed(byId.get(id), error);
        }
      }
      const retained = database.versions.maskIds();
      for (const [mask, id] of removedMasks) {
        if (!masks.has(mask) || retained.has(mask)) continue;
        const file = path.join(assetsDirectory, 'inpaint-masks', mask + '.png');
        if (refs.counts.get(refs.keyOf(file)) > 0) continue;
        try {
          await unlinkAsset(assetsDirectory, file);
          kept.delete(refs.keyOf(file));
        } catch (error) {
          await failed(byId.get(id), error);
        }
      }
    }
  } catch (error) {
    const maskOwners = new Set(removedMasks.values());
    for (const row of targets)
      if (!outcomes.has(row.id) || maskOwners.has(row.id)) await failed(row, error);
  }
  for (const id of unique) {
    if (!outcomes.has(id)) continue;
    const failure = outcomes.get(id);
    if (failure) results.failed.push(failure);
    else results.success.push(id);
  }
  let keptFiles = 0;
  const paths = [...kept];
  for (let i = 0; i < paths.length; i += chunkSize)
    keptFiles += (await Promise.all(paths.slice(i, i + chunkSize).map(exists))).filter(
      Boolean,
    ).length;
  return { results, keptFiles };
}
