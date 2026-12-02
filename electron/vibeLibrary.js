import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { MODEL_ORDER } from '../src/shared/params.ts';
import sharp from 'sharp';
import { modelKey, fingerprintVibe } from './vibes.js';

export const MAX_REFERENCE_IMAGE_BYTES = 100 * 1024 * 1024;

export async function referenceImage(source) {
  const input = source.startsWith('data:')
    ? Buffer.from(source.split(',')[1], 'base64')
    : await fs.readFile(source);
  if (input.length > MAX_REFERENCE_IMAGE_BYTES) throw new Error('参考图过大');
  return sharp(input).rotate().removeAlpha().png().toBuffer();
}
// Official V5 buckets in ascending aspect ratio, mirrored around the square.
const portraitBucketWidths = [
  256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 320, 320, 320, 320, 320, 320,
  320, 320, 320, 384, 384, 384, 384, 384, 384, 448, 448, 448, 448, 512, 512, 512, 512, 576, 576,
  576, 640, 640, 704, 704, 768, 768, 832, 896, 960,
];
const portraitBuckets = portraitBucketWidths.map((width, i) => [width, 4096 - i * 64]);
const buckets = [
  ...portraitBuckets,
  [1024, 1024],
  ...portraitBuckets.toReversed().map(([w, h]) => [h, w]),
];
export async function preciseImage(source, model) {
  const image = await referenceImage(source),
    { width, height } = await sharp(image).metadata();
  if (model?.startsWith('nai-diffusion-5-')) {
    const ratio = Math.log(width / height);
    const distance = ([w, h]) => Math.abs(ratio - Math.log(w / h));
    const [w, h] = buckets.reduce((best, b) => (distance(b) < distance(best) ? b : best));
    if (width === w && height === h) return image.toString('base64');
    const scale = Math.max(w / width, h / height);
    const scaledW = Math.max(w, Math.round(width * scale)),
      scaledH = Math.max(h, Math.round(height * scale));
    return (
      await sharp(image)
        .resize(scaledW, scaledH, { fit: 'fill' })
        .extract({
          left: Math.floor((scaledW - w) / 2),
          top: Math.floor((scaledH - h) / 2),
          width: w,
          height: h,
        })
        .png()
        .toBuffer()
    ).toString('base64');
  }
  const [w, h] = [
    [1024, 1536],
    [1536, 1024],
    [1472, 1472],
  ].sort(
    (a, b) => Math.abs(a[0] / a[1] - width / height) - Math.abs(b[0] / b[1] - width / height),
  )[0];
  return (
    await sharp(image)
      .resize(w, h, { fit: 'contain', background: '#000000', kernel: 'lanczos3' })
      .png()
      .toBuffer()
  ).toString('base64');
}
function variantInformation(doc, variant) {
  return (
    variant.params?.information_extracted ??
    (doc.type === 'encoding' ? doc.importInfo?.information_extracted : null) ??
    null
  );
}

export function describeVibe(doc) {
  const models = MODEL_ORDER.filter(
    (model) => Object.keys(doc.encodings[modelKey(model)] || {}).length > 0,
  );
  return {
    id: doc.id,
    name: doc.name,
    thumbnail: doc.thumbnail || null,
    createdAt:
      typeof doc.createdAt === 'number' ? new Date(doc.createdAt).toISOString() : doc.createdAt,
    models,
    informations: Object.fromEntries(
      models.map((model) => [
        model,
        Object.values(doc.encodings[modelKey(model)])
          .map((v) => variantInformation(doc, v))
          .filter((n) => n !== null),
      ]),
    ),
  };
}

export function createVibeLibrary(connection) {
  // Additive table: historical retired vibe tables and old library records remain untouched.
  connection.exec(
    'CREATE TABLE IF NOT EXISTS reference_vibes (id TEXT PRIMARY KEY, document_json TEXT NOT NULL, deleted_at TEXT, deleted_by TEXT)',
  );
  const get = (id) => {
    const row = connection
      .prepare('SELECT document_json FROM reference_vibes WHERE id=? AND deleted_at IS NULL')
      .get(id);
    return row ? JSON.parse(row.document_json) : null;
  };
  const save = (document) =>
    connection
      .prepare(
        'INSERT INTO reference_vibes(id,document_json) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET document_json=excluded.document_json WHERE reference_vibes.deleted_at IS NULL',
      )
      .run(document.id, JSON.stringify(document));
  function* documents() {
    for (const row of connection
      .prepare(
        'SELECT document_json FROM reference_vibes WHERE deleted_at IS NULL ORDER BY rowid DESC',
      )
      .iterate())
      yield JSON.parse(row.document_json);
  }
  const variant = (doc, model, information) =>
    Object.values(doc?.encodings?.[modelKey(model)] || {}).find(
      (v) => variantInformation(doc, v) === information,
    );
  return {
    get,
    save,
    variant,
    refresh(project) {
      if (!project?.references) return project;
      return {
        ...project,
        references: {
          ...project.references,
          vibes: project.references.vibes.map((ref) => {
            const id =
              ref.libraryId ||
              (ref.thumbnail?.startsWith('data:')
                ? fingerprintVibe(ref.thumbnail.split(',')[1])
                : null);
            const doc = id && get(id),
              cached = variant(doc, project.params.model, ref.information);
            return cached
              ? {
                  ...ref,
                  libraryId: doc.id,
                  encode: null,
                  file: `${doc.id}.naiv4vibe`,
                  encoding: cached.encoding,
                  model: project.params.model,
                }
              : ref;
          }),
        },
      };
    },
    documents,
    list: () => Array.from(documents(), describeVibe),
    isTrashed: (id) =>
      !!connection
        .prepare('SELECT 1 FROM reference_vibes WHERE id=? AND deleted_at IS NOT NULL')
        .get(id),
    trashList: () =>
      Array.from(
        connection
          .prepare(
            'SELECT * FROM reference_vibes WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC',
          )
          .iterate(),
        (row) => {
          const { id, name, thumbnail, models } = describeVibe(JSON.parse(row.document_json));
          return {
            id,
            kind: 'vibe',
            name,
            vibe: { thumbnail, models },
            deletedAt: row.deleted_at,
            deletedBy: row.deleted_by,
          };
        },
      ),
    trash: (id, by) =>
      connection
        .prepare(
          'UPDATE reference_vibes SET deleted_at=?, deleted_by=? WHERE id=? AND deleted_at IS NULL',
        )
        .run(new Date().toISOString(), by, id).changes,
    restore(id) {
      if (
        connection
          .prepare(
            'UPDATE reference_vibes SET deleted_at=NULL, deleted_by=NULL WHERE id=? AND deleted_at IS NOT NULL',
          )
          .run(id).changes
      )
        return { id, kind: 'vibe', name: get(id).name };
    },
    purge(id) {
      return id === undefined
        ? connection.prepare('DELETE FROM reference_vibes WHERE deleted_at IS NOT NULL').run()
            .changes
        : connection
            .prepare('DELETE FROM reference_vibes WHERE id=? AND deleted_at IS NOT NULL')
            .run(id).changes;
    },
    async resolve(ref, model, encode) {
      let doc = ref.libraryId ? get(ref.libraryId) : null;
      if (!doc && ref.thumbnail) {
        const image = (await referenceImage(ref.thumbnail)).toString('base64'),
          id = fingerprintVibe(image);
        doc = get(id) || {
          identifier: 'novelai-vibe-transfer',
          version: 1,
          type: 'image',
          id,
          image,
          thumbnail: `data:image/png;base64,${image}`,
          name: ref.name,
          createdAt: new Date().toISOString(),
          encodings: {},
          source: { type: 'image', referenceId: ref.id },
          importInfo: { model, information_extracted: ref.information, strength: ref.strength },
        };
      }
      const cached = variant(doc, model, ref.information);
      if (cached)
        return { encoding: cached.encoding, libraryId: doc.id, file: `${doc.id}.naiv4vibe` };
      if (!ref.encode && ref.encoding && ref.model === model) return { encoding: ref.encoding };
      if (!doc?.image || ref.information === null)
        throw new Error('参考图没有适用于此模型的编码或原图');
      if (!encode) return { pending: true, cacheKey: `${doc.id}:${model}:${ref.information}` };
      const wasStored = !!connection
        .prepare('SELECT 1 FROM reference_vibes WHERE id=?')
        .get(doc.id);
      const encoding = await encode({
        image: doc.image,
        model,
        information_extracted: ref.information,
      });
      if (!encoding) throw new Error('未返回 Vibe 编码');
      const key = crypto
        .createHash('sha256')
        .update(`information_extracted:${ref.information}`)
        .digest('hex');
      const latest = get(doc.id);
      if (wasStored && !latest) return { encoding };
      doc = latest || doc;
      doc.encodings[modelKey(model)] ??= {};
      doc.encodings[modelKey(model)][key] = {
        encoding,
        params: { information_extracted: ref.information },
      };
      if (!save(doc).changes) return { encoding };
      return { encoding, libraryId: doc.id, file: `${doc.id}.naiv4vibe` };
    },
  };
}
