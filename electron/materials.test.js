import { expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateMaterialTrash, migrateMaterials, createMaterialStore } from './materials.js';

it('backs up before migrating, preserves existing rows, persists materials and never overwrites a backup', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nai-material-migration-'));
  const file = path.join(root, 'studio.sqlite');
  let db = new DatabaseSync(file);
  try {
    db.exec(
      "CREATE TABLE app_meta(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE projects(id TEXT);INSERT INTO projects VALUES('synthetic')",
    );
    const before = fs.readFileSync(file);
    expect(() =>
      migrateMaterials(db, file, {
        copy: () => {
          throw Error('synthetic copy failure');
        },
      }),
    ).toThrow('synthetic copy failure');
    expect(
      db.prepare("SELECT name FROM sqlite_master WHERE name='materials'").get(),
    ).toBeUndefined();
    expect(fs.readFileSync(file)).toEqual(before);
    migrateMaterials(db, file);
    migrateMaterialTrash(db, file);
    const backup = path.join(root, 'studio.pre-materials.sqlite');
    expect(fs.readFileSync(backup)).toEqual(before);
    expect(db.prepare('SELECT id FROM projects').get().id).toBe('synthetic');
    const material = createMaterialStore(db).save({
      kind: 'block',
      name: 'Synthetic',
      blocks: [],
      examples: [],
    });
    db.close();
    db = new DatabaseSync(file);
    migrateMaterials(db, file);
    migrateMaterialTrash(db, file);
    expect(createMaterialStore(db).get(material.id).name).toBe('Synthetic');
    expect(fs.readFileSync(backup)).toEqual(before);
  } finally {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('backs up the legacy material and Vibe rows and rolls back both schemas if marking the upgrade fails', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-trash-migration-'));
  const file = path.join(root, 'studio.sqlite');
  const db = new DatabaseSync(file);
  try {
    db.exec(`CREATE TABLE projects(id TEXT);
      CREATE TABLE app_meta(key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE reference_vibes(id TEXT PRIMARY KEY, document_json TEXT NOT NULL);`);
    migrateMaterials(db, file);
    db.exec(`INSERT INTO materials VALUES('legacy','block','Synthetic',7,'{"labels":["old"]}','2026-01-01');
      INSERT INTO reference_vibes VALUES('v','{"id":"v","name":"Synthetic","encodings":{}}');
      CREATE TRIGGER reject_marker BEFORE INSERT ON app_meta WHEN NEW.key='materials_trash_v1' BEGIN SELECT RAISE(ABORT,'synthetic failure'); END;`);
    const before = fs.readFileSync(file);
    expect(() => migrateMaterialTrash(db, file)).toThrow('synthetic failure');
    const backup = path.join(root, 'studio.pre-materials-trash.sqlite');
    expect(fs.readFileSync(backup)).toEqual(before);
    for (const table of ['materials', 'reference_vibes']) {
      expect(
        db
          .prepare(`PRAGMA table_info(${table})`)
          .all()
          .map((c) => c.name),
      ).not.toContain('deleted_at');
      expect(db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n).toBe(1);
    }
    expect(
      db.prepare("SELECT 1 FROM app_meta WHERE key='materials_trash_v1'").get(),
    ).toBeUndefined();
    db.exec('DROP TRIGGER reject_marker');
    migrateMaterialTrash(db, file);
    expect(fs.readFileSync(backup)).toEqual(before);
    const files = fs.readdirSync(root);
    migrateMaterialTrash(db, file);
    expect(fs.readdirSync(root)).toEqual(files);
    // Backup restore may copy old app_meta rows into already upgraded tables.
    db.exec("DELETE FROM app_meta WHERE key='materials_trash_v1'");
    migrateMaterialTrash(db, file);
    for (const table of ['materials', 'reference_vibes'])
      expect(db.prepare(`SELECT deleted_at,deleted_by FROM ${table}`).all()).toEqual([
        { deleted_at: null, deleted_by: null },
      ]);
    expect(createMaterialStore(db).list()).toEqual([
      { id: 'legacy', name: 'Synthetic', kind: 'block', labels: ['old'], uses: 7 },
    ]);
    expect(db.prepare('SELECT document_json FROM reference_vibes').get().document_json).toBe(
      '{"id":"v","name":"Synthetic","encodings":{}}',
    );
  } finally {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
