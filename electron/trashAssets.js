import path from 'node:path';
import fs from 'node:fs/promises';
import { resolveManagedAsset } from './assetFiles.js';

export const chunkSize = 64;
export const yieldToIO = () => new Promise((resolve) => setImmediate(resolve));
const identity = (file) =>
  process.platform === 'win32' ? path.resolve(file).toLowerCase() : path.resolve(file);
export const filesOf = (row) => [...new Set([row.thumbnail_path, row.image_path].filter(Boolean))];

// Count the library row and its live version link separately. Both go away on
// successful deletion, but the link still protects the files of its own row.
export async function assetReferences(database, root) {
  const owners = database.versions.assetOwners();
  // A managed subdirectory can be a junction to another managed directory.
  // Resolve each distinct parent once so both spellings protect the same entry.
  const parents = new Map();
  const directories = new Set([path.resolve(root), path.resolve(root, 'inpaint-masks')]);
  for (const rows of [owners.projects, owners.roots]) {
    for (const row of rows)
      for (const file of filesOf(row)) directories.add(path.dirname(path.resolve(file)));
  }
  const dirs = [...directories];
  for (let i = 0; i < dirs.length; i += chunkSize) {
    await Promise.all(
      dirs.slice(i, i + chunkSize).map(async (dir) => {
        const real = await fs.realpath(dir).catch(() => dir);
        parents.set(identity(dir), real);
      }),
    );
  }
  const keyOf = (file) => {
    const absolute = path.resolve(file);
    const parent = path.dirname(absolute);
    return identity(path.join(parents.get(identity(parent)) || parent, path.basename(absolute)));
  };
  const counts = new Map();
  const projects = new Map();
  function change(row, delta) {
    for (const key of new Set(filesOf(row).map(keyOf)))
      counts.set(key, (counts.get(key) || 0) + delta);
  }
  for (const row of owners.projects) {
    projects.set(row.id, row);
    change(row, 1 + row.versionOwner);
  }
  for (const snapshot of owners.roots) change(snapshot, 1);
  return { projects, counts, keyOf, release: (row) => change(row, -(1 + row.versionOwner)) };
}

// The last owner may unlink only after the earlier owners' SQL commit succeeds.
// Independent records (including unrelated shared pairs) still commit together.
export function deletionGroups(rows, { counts, keyOf }) {
  const pending = new Map();
  const groups = [];
  for (const row of rows) {
    const keys = [...new Set(filesOf(row).map(keyOf))];
    let group = 0;
    for (const key of keys) {
      const previous = pending.get(key);
      if (previous && counts.get(key) === previous.released + 1 + row.versionOwner)
        group = Math.max(group, previous.group + 1);
    }
    (groups[group] ||= []).push(row);
    for (const key of keys) {
      const previous = pending.get(key);
      pending.set(key, {
        released: (previous?.released || 0) + 1 + row.versionOwner,
        group: Math.max(group, previous?.group || 0),
      });
    }
  }
  return groups;
}

export async function checkedManagedPath(root, file) {
  const target = resolveManagedAsset(root, file);
  // A junction/symlink in a child directory must not redirect the unlink.
  const parent = path.dirname(target);
  if (identity(parent) !== identity(root)) {
    const [realRoot, realParent] = await Promise.all([fs.realpath(root), fs.realpath(parent)]);
    const relative = path.relative(realRoot, realParent);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative))
      throw Error('文件路径不在图片存放位置中');
    return path.join(realParent, path.basename(target));
  }
  return target;
}

export async function unlinkAsset(root, file) {
  try {
    await fs.unlink(await checkedManagedPath(root, file));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
