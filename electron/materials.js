import { CommandError } from './commands/registry.js';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { validatePoolName } from '../src/lib/randomPrompt.ts';

const migration = 'materials_v1';
function backupBeforeMigration(connection, filePath, label, copy) {
  if (connection.prepare("SELECT 1 FROM sqlite_master WHERE name='projects'").get()) {
    const first = path.join(path.dirname(filePath), `studio.pre-${label}.sqlite`);
    const backup = fs.existsSync(first)
      ? path.join(path.dirname(filePath), `studio.pre-${label}-${crypto.randomUUID()}.sqlite`)
      : first;
    const temporary = `${backup}.${crypto.randomUUID()}.tmp`;
    try {
      copy(filePath, temporary, fs.constants.COPYFILE_EXCL);
      const fd = fs.openSync(temporary, 'r+');
      try {
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.linkSync(temporary, backup);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }
}

export function migrateMaterials(connection, filePath, { copy = fs.copyFileSync } = {}) {
  if (connection.prepare('SELECT 1 FROM app_meta WHERE key=?').get(migration)) return;
  backupBeforeMigration(connection, filePath, 'materials', copy);
  connection.exec('SAVEPOINT materials_migration');
  try {
    connection.exec(`CREATE TABLE materials (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL,
      uses INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL, created_at TEXT NOT NULL)`);
    connection.prepare('INSERT INTO app_meta(key,value) VALUES (?,?)').run(migration, '1');
    connection.exec('RELEASE materials_migration');
  } catch (error) {
    connection.exec('ROLLBACK TO materials_migration; RELEASE materials_migration');
    throw error;
  }
}
export function migrateMaterialTrash(connection, filePath, { copy = fs.copyFileSync } = {}) {
  const key = 'materials_trash_v1';
  if (connection.prepare('SELECT 1 FROM app_meta WHERE key=?').get(key)) return;
  backupBeforeMigration(connection, filePath, 'materials-trash', copy);
  connection.exec('SAVEPOINT materials_trash_migration');
  try {
    connection.exec(
      'CREATE TABLE IF NOT EXISTS reference_vibes (id TEXT PRIMARY KEY, document_json TEXT NOT NULL)',
    );
    // Restoring an older backup copies its metadata into the current table schema.
    for (const table of ['materials', 'reference_vibes']) {
      const columns = connection
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map((c) => c.name);
      for (const column of ['deleted_at', 'deleted_by']) {
        if (!columns.includes(column))
          connection.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
      }
    }
    connection.prepare('INSERT INTO app_meta(key,value) VALUES (?,?)').run(key, '1');
    connection.exec('RELEASE materials_trash_migration');
  } catch (error) {
    connection.exec('ROLLBACK TO materials_trash_migration; RELEASE materials_trash_migration');
    throw error;
  }
}

export function createMaterialStore(connection) {
  // Ordering lives in the existing JSON payload so older databases need no migration.
  const rows = (includeDeleted = false) =>
    connection
      .prepare(
        `SELECT * FROM materials ${includeDeleted ? '' : 'WHERE deleted_at IS NULL'} ORDER BY COALESCE(json_extract(payload,'$._order'),0),created_at DESC,id`,
      )
      .all();
  const decode = (row) =>
    row && {
      ...publicPayload(row.payload),
      id: row.id,
      kind: row.kind,
      name: row.name,
      uses: row.uses,
    };
  const publicPayload = (payload) => {
    const { _order, ...value } = JSON.parse(payload);
    return value;
  };
  const validatePool = (value, id) => {
    if (value.kind !== 'pool') return;
    validatePoolName(value.name);
    if (rows().some((row) => row.kind === 'pool' && row.id !== id && row.name === value.name))
      throw new Error('随机池名称已存在');
    const ids = new Set();
    if (!Array.isArray(value.entries)) throw new Error('随机池条目无效');
    for (const entry of value.entries) {
      if (
        typeof entry.id !== 'string' ||
        !entry.id ||
        ids.has(entry.id) ||
        typeof entry.text !== 'string' ||
        !entry.text.trim() ||
        !Number.isFinite(entry.chance) ||
        entry.chance <= 0
      )
        throw new Error('随机池条目无效');
      ids.add(entry.id);
    }
  };
  return {
    list: () => rows().map(decode),
    get: (id) =>
      decode(
        connection.prepare('SELECT * FROM materials WHERE id=? AND deleted_at IS NULL').get(id),
      ),
    getAny: (id) => decode(connection.prepare('SELECT * FROM materials WHERE id=?').get(id)),
    trashList: () =>
      connection
        .prepare('SELECT * FROM materials WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC')
        .all()
        .map((row) => ({
          id: row.id,
          kind: row.kind,
          name: row.name,
          deletedAt: row.deleted_at,
          deletedBy: row.deleted_by,
          material: decode(row),
        })),
    save(value) {
      validatePool(value);
      const id = crypto.randomUUID();
      connection
        .prepare('INSERT INTO materials(id,kind,name,payload,created_at) VALUES (?,?,?,?,?)')
        .run(
          id,
          value.kind,
          value.name,
          JSON.stringify({
            ...value,
            _order: connection
              .prepare(
                "SELECT COALESCE(MIN(COALESCE(json_extract(payload,'$._order'),0)),0)-1 AS next FROM materials",
              )
              .get().next,
          }),
          new Date().toISOString(),
        );
      return this.get(id);
    },
    update(id, value, asNew = false) {
      const existing = rows(asNew);
      const index = existing.findIndex((row) => row.id === id && !row.deleted_at);
      if (index < 0) throw new CommandError('not_found', '素材不存在');
      validatePool(value, id);
      const payload = JSON.parse(existing[index].payload);
      if (!asNew) {
        connection
          .prepare('UPDATE materials SET payload=? WHERE id=?')
          .run(JSON.stringify({ ...value, _order: payload._order }), id);
        return this.get(id);
      }
      const names = new Set(existing.map((row) => row.name));
      const base = `${existing[index].name} 副本`;
      let name = base,
        number = 2;
      while (names.has(name)) name = `${base} ${number++}`;
      connection.exec('SAVEPOINT material_copy');
      try {
        const copy = this.save({ ...value, name });
        existing.splice(
          index + 1,
          0,
          connection.prepare('SELECT * FROM materials WHERE id=?').get(copy.id),
        );
        const write = connection.prepare('UPDATE materials SET payload=? WHERE id=?');
        existing.forEach((row, order) =>
          write.run(
            JSON.stringify({
              ...JSON.parse(row.payload),
              _order: order,
            }),
            row.id,
          ),
        );
        connection.exec('RELEASE material_copy');
        return this.get(copy.id);
      } catch (error) {
        connection.exec('ROLLBACK TO material_copy; RELEASE material_copy');
        throw error;
      }
    },
    rename(id, name) {
      const item = this.get(id);
      if (!item) throw new CommandError('not_found', '素材不存在');
      validatePool({ ...item, name }, id);
      connection.prepare('UPDATE materials SET name=? WHERE id=?').run(name, id);
      return this.get(id);
    },
    used(id) {
      if (
        !connection
          .prepare('UPDATE materials SET uses=uses+1 WHERE id=? AND deleted_at IS NULL')
          .run(id).changes
      )
        throw new CommandError('not_found', '素材不存在');
    },
    trash(id, by) {
      return connection
        .prepare(
          'UPDATE materials SET deleted_at=?, deleted_by=? WHERE id=? AND deleted_at IS NULL',
        )
        .run(new Date().toISOString(), by, id).changes;
    },
    restore(id) {
      const row = connection
        .prepare('SELECT id,kind,name FROM materials WHERE id=? AND deleted_at IS NOT NULL')
        .get(id);
      if (!row) return;
      let name = row.name;
      if (row.kind === 'pool') {
        const taken = connection.prepare(
          "SELECT 1 FROM materials WHERE kind='pool' AND deleted_at IS NULL AND name=?",
        );
        for (let n = 2; taken.get(name); n++) name = `${row.name} ${n}`;
      }
      connection
        .prepare('UPDATE materials SET name=?,deleted_at=NULL,deleted_by=NULL WHERE id=?')
        .run(name, id);
      return { ...this.get(id), ...(name !== row.name ? { renamedFrom: row.name } : {}) };
    },
    purge(id) {
      return id === undefined
        ? connection.prepare('DELETE FROM materials WHERE deleted_at IS NOT NULL').run().changes
        : connection.prepare('DELETE FROM materials WHERE id=? AND deleted_at IS NOT NULL').run(id)
            .changes;
    },
  };
}
