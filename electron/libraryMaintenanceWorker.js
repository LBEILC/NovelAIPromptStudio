import { DatabaseSync } from 'node:sqlite';
import { parseStructure } from './recordShape.js';
import { validateStoredCard } from './cardPayload.js';
import { decodeUsageRow } from './usage.js';
import { parentPort, workerData } from 'node:worker_threads';
import { verifiedDatabaseSnapshot } from './backupDatabase.js';
function databaseHealth(file, full) {
  const damaged = {
    integrity: 'damaged',
    projects: 0,
    cards: 0,
    freePageBytes: 0,
    invalid: { cards: null, structures: null, usage: null, snapshots: null },
  };
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    if (full && db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') return damaged;
    const count = (table) => db.prepare('SELECT count(*) AS n FROM ' + table).get().n;
    const hasCards = !!db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='library_card_cache'")
      .get();
    const invalid = { cards: null, structures: null, usage: null, snapshots: null };
    if (full) {
      for (const [field, sql, decode] of [
        [
          'cards',
          hasCards ? 'SELECT project_id,payload FROM library_card_cache' : null,
          validateStoredCard,
        ],
        [
          'structures',
          'SELECT prompt_structure_json FROM generation_metadata',
          (r) => parseStructure(r.prompt_structure_json),
        ],
        ['usage', 'SELECT record_json,created_at,version_id FROM generation_usage', decodeUsageRow],
      ]) {
        invalid[field] = 0;
        if (sql)
          for (const row of db.prepare(sql).iterate()) {
            try {
              decode(row);
            } catch {
              invalid[field]++;
            }
          }
      }
      invalid.snapshots = 0;
      for (const [table, column] of [
        ['works', 'origin_json'],
        ['work_versions', 'snapshot_json'],
      ])
        invalid.snapshots += db
          .prepare(
            `SELECT count(*) AS n FROM ${table} WHERE CASE WHEN json_valid(${column}) THEN json_type(${column})!='object' ELSE 1 END`,
          )
          .get().n;
    }
    return {
      projects: count('projects'),
      cards: hasCards ? count('library_card_cache') : 0,
      invalid,
      freePageBytes:
        db.prepare('PRAGMA freelist_count').get().freelist_count *
        db.prepare('PRAGMA page_size').get().page_size,
      integrity: full ? 'ok' : 'unchecked',
    };
  } catch (error) {
    // SQLite may throw on a malformed page before integrity_check returns rows.
    const primary = error.errcode & 255;
    if (primary === 11 || primary === 26) return damaged; // SQLITE_CORRUPT / SQLITE_NOTADB
    throw error;
  } finally {
    db?.close();
  }
}

try {
  if (workerData.snapshot) {
    const db = new DatabaseSync(workerData.file, { readOnly: true });
    try {
      verifiedDatabaseSnapshot(db, workerData.snapshot);
    } finally {
      db.close();
    }
    parentPort.postMessage({ ok: true });
  } else
    parentPort.postMessage({ ok: true, value: databaseHealth(workerData.file, workerData.full) });
} catch {
  parentPort.postMessage({ ok: false });
}
