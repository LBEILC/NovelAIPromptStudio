// A batch undo can contain thousands of images. Record each committed removal
// alongside the project delete, then rewrite each affected legacy payload once.
// The same compaction replays an interrupted purge when the database is opened.
export function compactDetachedPurges(connection, limit = -1) {
  const removals = new Map();
  for (const { token, project_id } of connection
    .prepare(
      `SELECT token,project_id FROM detached_image_purges
    WHERE token IN (SELECT DISTINCT token FROM detached_image_purges LIMIT ?)`,
    )
    .iterate(limit)) {
    if (!removals.has(token)) removals.set(token, new Set());
    removals.get(token).add(project_id);
  }
  if (!removals.size) return false;
  const read = connection.prepare('SELECT payload FROM detached_images_undo WHERE token=?');
  const update = connection.prepare('UPDATE detached_images_undo SET payload=? WHERE token=?');
  const remove = connection.prepare('DELETE FROM detached_images_undo WHERE token=?');
  for (const [token, ids] of removals) {
    const row = read.get(token);
    if (!row) continue;
    const payload = JSON.parse(row.payload);
    if (ids.has(payload.origin)) payload.origin = null;
    payload.rows = payload.rows.filter((r) => !ids.has(r.project_id));
    if (payload.origin || payload.rows.length) update.run(JSON.stringify(payload), token);
    else remove.run(token);
  }
  connection
    .prepare('DELETE FROM detached_image_purges WHERE token IN (SELECT value FROM json_each(?))')
    .run(JSON.stringify([...removals.keys()]));
  return removals.size === limit;
}

// Index undo payloads once per purge. Writes are made by the command session's
// exclusive writer. Rebuild this plan after a rolled-back database transaction.
export function createProjectPurge(connection, origins) {
  const works = new Map();
  for (const { id, workId } of origins) {
    if (!works.has(id)) works.set(id, []);
    works.get(id).push(workId);
  }
  const byProject = new Map();
  const protectedVersions = new Map();
  for (const { token, payload } of connection
    .prepare('SELECT token,payload FROM detached_images_undo')
    .iterate()) {
    const { origin, rows } = JSON.parse(payload);
    const add = (id, version) => {
      if (!byProject.has(id)) byProject.set(id, []);
      byProject.get(id).push({ token, version });
      if (version) protectedVersions.set(version, (protectedVersions.get(version) || 0) + 1);
    };
    if (origin) add(origin);
    for (const r of rows) add(r.project_id, r.version_id);
  }
  // Include pre-existing empty deleted leaves, as single-image purges always did.
  let initial = connection
    .prepare('SELECT version_id FROM deleted_versions')
    .all()
    .map((r) => r.version_id);
  const removable =
    connection.prepare(`SELECT v.parent_id,json_extract(v.snapshot_json,'$.operation.maskId') AS mask
    FROM work_versions v JOIN deleted_versions d ON d.version_id=v.id WHERE v.id=?
    AND NOT EXISTS (SELECT 1 FROM version_images i WHERE i.version_id=v.id)
    AND NOT EXISTS (SELECT 1 FROM work_versions child WHERE child.parent_id=v.id)`);
  const mark = connection.prepare('INSERT OR IGNORE INTO detached_image_purges VALUES (?,?)');
  return (ids) => {
    const input = JSON.stringify(ids);
    const order = new Map(ids.map((id, i) => [id, i]));
    const affected = new Map();
    const candidates = new Set(initial);
    function affect(version, project) {
      candidates.add(version);
      if (!affected.has(version) || order.get(affected.get(version)) < order.get(project))
        affected.set(version, project);
    }
    if (initial)
      connection.exec(
        'DELETE FROM version_image_variants WHERE image_id NOT IN (SELECT id FROM version_images)',
      );
    initial = null;
    for (const id of ids) {
      for (const { token, version } of byProject.get(id) || []) {
        mark.run(token, id);
        if (version) {
          protectedVersions.set(version, protectedVersions.get(version) - 1);
          affect(version, id);
        }
      }
    }
    for (const workId of ids.flatMap((id) => works.get(id) || []))
      connection.prepare('INSERT OR IGNORE INTO removed_originals VALUES (?)').run(workId);
    const images =
      'SELECT id FROM version_images WHERE project_id IN (SELECT value FROM json_each(?))';
    for (const row of connection
      .prepare(
        'SELECT version_id,project_id FROM version_images WHERE project_id IN (SELECT value FROM json_each(?))',
      )
      .all(input))
      affect(row.version_id, row.project_id);
    for (const table of ['version_image_random', 'version_image_variants'])
      connection.prepare(`DELETE FROM ${table} WHERE image_id IN (${images})`).run(input);
    connection
      .prepare('DELETE FROM version_images WHERE project_id IN (SELECT value FROM json_each(?))')
      .run(input);
    const masks = new Map();
    const pending = [...candidates];
    while (pending.length) {
      const id = pending.pop();
      if (protectedVersions.get(id)) continue;
      const leaf = removable.get(id);
      if (!leaf) continue;
      connection.prepare('DELETE FROM work_versions WHERE id=?').run(id);
      connection.prepare('DELETE FROM deleted_versions WHERE version_id=?').run(id);
      const owner = affected.get(id) || ids[0];
      if (
        leaf.mask &&
        (!masks.has(leaf.mask) || order.get(owner) > order.get(masks.get(leaf.mask)))
      )
        masks.set(leaf.mask, owner);
      if (leaf.parent_id) {
        affect(leaf.parent_id, owner);
        pending.push(leaf.parent_id);
      }
    }
    return masks;
  };
}
