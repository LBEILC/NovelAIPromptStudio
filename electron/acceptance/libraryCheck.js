import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { hashFile } from '../assets.js';

// Compare logical rows because VACUUM INTO may change physical pages and rowids.
function contents(file, includeCache = false) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const digest = createHash('sha256');
    for (const { name } of db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all()) {
      if (!includeCache && name === 'library_card_cache') continue;
      const quoted = '"' + name.replaceAll('"', '""') + '"';
      const rows = db
        .prepare('SELECT * FROM ' + quoted)
        .all()
        .map((row) => JSON.stringify(row))
        .sort();
      digest.update(JSON.stringify([name, rows]));
    }
    return digest.digest('hex');
  } finally {
    db.close();
  }
}

export async function libraryCheckFlow({ h, database, mode, commandHandlers }) {
  h.category('设置·检查图片库');
  await h.section('图片库');
  const root = `document.querySelector('[data-settings-section=storage]:not(.leaving) [data-feature=library-check]')`;
  const control = (selector) => `${root}?.querySelector(${JSON.stringify(selector)})`;
  const press = (selector) =>
    h.wait(
      `(()=>{const b=${control(selector)};if (!b || b.disabled) return false;b.click();return true})()`,
    );
  const checkResult = () =>
    h.wait(
      `!!${control('[data-library-check-result]')} && !${control('[data-library-check-phase=inspecting]')}`,
    );
  const inspect = async () => {
    await press('[data-library-check=inspect]');
    await checkResult();
  };
  const pickScopes = async (titles) => {
    for (const title of ['图片库列表', '缩略图', '模糊预览']) {
      await h.evaluate(
        `(()=>{const b=[...${root}.querySelectorAll('[role=checkbox]')].find(b=>b.textContent.startsWith(${JSON.stringify(title)})); if ((b.getAttribute('aria-checked')==='true') !== ${titles.includes(title)}) b.click()})()`,
      );
    }
  };
  const file = database.filePath;
  const vault = path.join(path.dirname(file), 'maintenance-backups');
  const backups = async () =>
    fs.readdir(vault).catch((e) => {
      if (e.code === 'ENOENT') return [];
      throw e;
    });
  await database.loadLibraryCards();
  const originals = database.backup
    .images()
    .map((r) => r.image_path)
    .filter(Boolean);
  const hashes = async (files) => JSON.stringify(await Promise.all(files.map(hashFile)));
  const originalBytes = await hashes(originals);
  const before = contents(file, true);
  const source = contents(file);
  const oldBackups = await backups();
  await inspect();
  await h.click('全面检查', root);
  await checkResult();
  await h.check(
    '快速及全面检查保留全部数据库行、原图内容及备份列表',
    async () =>
      originals.length > 0 &&
      contents(file, true) === before &&
      (await hashes(originals)) === originalBytes &&
      JSON.stringify(await backups()) === JSON.stringify(oldBackups),
  );
  await pickScopes(['图片库列表']);
  await press('[data-library-check=rebuild]');
  await h.wait(`!!${control('[data-library-check-done=completed]')}`);
  const [firstBackup] = (await backups()).filter((id) => !oldBackups.includes(id));
  const snapshot = path.join(vault, firstBackup, 'studio.sqlite');
  await h.check(
    '卡片整理的备份保存了整理前的全部行，整理后各源表与原图逐项一致',
    async () =>
      contents(snapshot, true) === before &&
      contents(file) === source &&
      (await hashes(originals)) === originalBytes,
  );

  // Leave a recoverable, missing cache row and pause between two real scopes.
  // Without a gate a small fixture can finish before Electron delivers the click.
  const writer = new DatabaseSync(file);
  if (process.platform === 'win32') writer.exec('PRAGMA journal_mode=PERSIST');
  const card = writer.prepare('SELECT project_id FROM library_card_cache LIMIT 1').get().project_id;
  const hasCard = () =>
    !!writer.prepare('SELECT 1 FROM library_card_cache WHERE project_id=?').get(card);
  const rebuild = database.rebuildCards;
  let release;
  const gate = new Promise((r) => {
    release = r;
  });
  let committed = false;
  try {
    writer.prepare('DELETE FROM library_card_cache WHERE project_id=?').run(card);
    const prior = await backups();
    await inspect();
    await pickScopes(['图片库列表', '缩略图']);
    database.rebuildCards = async (...args) => {
      await rebuild(...args);
      committed = true;
      await gate;
    };
    await press('[data-library-check=rebuild]');
    await h.until(() => committed, '等待卡片事务提交');
    const [id] = (await backups()).filter((id) => !prior.includes(id));
    const backup = new DatabaseSync(path.join(vault, id, 'studio.sqlite'), { readOnly: true });
    try {
      await h.check(
        '整理前备份保留缺失的卡片状态，当前库已重建该卡片',
        () =>
          !backup.prepare('SELECT 1 FROM library_card_cache WHERE project_id=?').get(card) &&
          hasCard(),
      );
    } finally {
      backup.close();
    }
    await h.click('取消', control('[data-library-check-phase=rebuilding]'));
    const status = () => commandHandlers['library.maintenance.status']({ jobId: id });
    await h.until(() => status().cancelRequested, '等待取消请求送达安全点');
    release();
    await h.wait(`!!${control('[data-library-check-done=canceled]')}`);
    const job = status();
    await h.check(
      '取消后保留已提交的卡片，后续缩略图仍待整理，原图和源表一致',
      async () =>
        job.rebuilt > 0 &&
        job.done < job.total &&
        hasCard() &&
        contents(file) === source &&
        (await hashes(originals)) === originalBytes,
    );
  } finally {
    release();
    database.rebuildCards = rebuild;
    writer.close();
  }

  // Damage only the root page of a disposable index. Ordinary project rows
  // stay readable, while SQLite reports corruption during a full inspection.
  const copy = path.join(mode.root, 'health-integrity.sqlite');
  database.backup.snapshot(copy);
  const fixture = new DatabaseSync(copy);
  let offset;
  try {
    fixture.exec(
      'CREATE TABLE fixture(n); INSERT INTO fixture VALUES(1); CREATE INDEX fixture_index ON fixture(n)',
    );
    const { rootpage } = fixture
      .prepare("SELECT rootpage FROM sqlite_master WHERE name='fixture_index'")
      .get();
    offset = (rootpage - 1) * fixture.prepare('PRAGMA page_size').get().page_size;
  } finally {
    fixture.close();
  }
  const handle = await fs.open(copy, 'r+');
  try {
    await handle.write(Buffer.from([0]), 0, 1, offset);
  } finally {
    await handle.close();
  }
  database.filePath = copy;
  try {
    await inspect();
    await h.click('全面检查', root);
    await h.wait(`!!${control('[data-library-check-result=damaged]')}`);
    await h.check(
      '数据库损坏时仅提供前往恢复，无法重新整理',
      `${control('[data-library-check-result=damaged]')}?.querySelector('button')?.textContent==='前往恢复' && !${control('[data-library-check=rebuild]')}`,
    );
    await h.click('前往恢复', root);
    await h.wait('!!document.querySelector("[data-settings-section=backup]:not(.leaving)")');
  } finally {
    database.filePath = file;
    await fs.rm(copy, { force: true });
  }
}
