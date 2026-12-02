import { it, expect } from 'vitest';
import '../fixtures/databaseTestBudget.js';
import { deleteLibraryImages } from '../deleteLibraryImages.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { createCommands } from './index.js';
import { openDatabase } from '../database.js';
import { openPreferences } from '../preferences.js';
import { readWorkbenchImage } from '../workbench.js';
import { startFakeNovelAI } from '../fixtures/novelAIService.js';
import { createPromptStructure } from '../../src/lib/promptStructure.js';
import { prepareBaseImage } from '../baseImage.js';

it.each([
  ['nai-diffusion-5-full', 21],
  ['nai-diffusion-5-curated', 21],
  ['nai-diffusion-4-5-full', 14],
  ['nai-diffusion-4-5-curated', 14],
  ['nai-diffusion-5-full-medium', 12],
])('prices three independent variations of %s with and without Opus', async (model, perImage) => {
  const { call, file, service, close } = await setup({
    width: 832,
    height: 1216,
    metadata: { model, steps: 23 },
  });
  try {
    const { tab } = await call('workbench.open', { path: file });
    const input = { tabId: tab.id, imageId: tab.project.id, op: 'variations' };
    await call('account.save', { token: 'acceptance-token' }, 'ui');
    for (const tier of [0, 3]) {
      service.state.tier = tier;
      await call('account.refresh', {}, 'ui');
      const base = tier ? 0 : perImage * 3;
      expect(await call('generate.estimate-op', input)).toMatchObject({
        width: 832,
        height: 1216,
        count: 3,
        perImage,
        anlas: base,
        free: !!tier,
        parts: { base, precise: 0, vibeExtra: 0, encode: 0 },
      });
    }
  } finally {
    await close();
  }
});

it.each([
  [{ model: 'nai-diffusion-4-full' }, undefined, '此模型不支持生成变体'],
  [{ model: 'unknown' }, undefined, '此模型不支持生成变体'],
  [{ model: '' }, undefined, '此模型不支持生成变体'],
  [
    { model: 'nai-diffusion-5-full-medium' },
    { precise: [{ thumbnail: 'missing.png' }], vibes: [] },
    'V5 Medium 搭配精确参考时无法生成变体',
  ],
  [
    {},
    { precise: [{ thumbnail: 'missing.png' }], vibes: [] },
    '此图所在版本的参考图已丢失，无法生成变体',
  ],
  [
    { model: 'nai-diffusion-4-5-full' },
    { precise: [], vibes: [{ libraryId: 'missing' }] },
    '此图所在版本的参考图已丢失，无法生成变体',
  ],
  [{ prompt_raw: '__Synthetic__' }, undefined, '此图的随机块抽取结果已丢失，无法生成变体'],
])(
  'rejects unavailable variations before enqueue (%j, %j)',
  async (metadata, references, reason) => {
    const { call, file, close } = await setup({ metadata, references });
    try {
      const { tab } = await call('workbench.open', { path: file });
      await call('account.save', { token: 'acceptance-token' }, 'ui');
      const input = { tabId: tab.id, imageId: tab.project.id, count: 4 };
      expect(await call('generate.estimate-op', { ...input, op: 'variations' })).toMatchObject({
        unavailable: reason,
        count: 4,
        free: false,
      });
      await expect(call('generate.variations', input)).rejects.toThrow(reason);
      expect((await call('generate.status')).jobs).toHaveLength(0);
    } finally {
      await close();
    }
  },
);

it('checks input ranges, aggregate balance and relay availability and quota before enqueue', async () => {
  const { call, file, service, commands, close } = await setup({
    width: 832,
    height: 1216,
    metadata: { steps: 23 },
  });
  try {
    const { tab } = await call('workbench.open', { path: file });
    const input = { tabId: tab.id, imageId: tab.project.id, count: 3 };
    for (const count of [0, 101, 1.5]) {
      for (const [name, extra] of [
        ['generate.estimate-op', { op: 'variations' }],
        ['generate.variations', {}],
      ]) {
        expect(await commands.dispatch(name, { ...input, ...extra, count }, 'agent')).toMatchObject(
          { ok: false, error: { code: 'invalid_input' } },
        );
      }
    }
    service.state.balance = 62;
    service.state.tier = 0;
    await call('account.save', { token: 'acceptance-token' }, 'ui');
    await expect(call('generate.variations', input)).rejects.toThrow('Anlas 不足');
    await call('account.relay.save', { baseUrl: service.url, key: 'acceptance-token' }, 'ui');
    await call('account.connection.save', { connection: 'relay' }, 'ui');
    await call('settings.generation.save', { limitEnabled: true, dailyImageLimit: 2 }, 'ui');
    await expect(call('generate.variations', input)).rejects.toThrow('已达到每日张数上限');
    service.state.models = ['nai-diffusion-4-5-full'];
    await call('account.refresh', {}, 'ui');
    const reason = '中转站不支持图生图，无法生成变体';
    expect(await call('generate.estimate-op', { ...input, op: 'variations' })).toMatchObject({
      relay: true,
      count: 3,
      unavailable: reason,
    });
    await expect(call('generate.variations', input)).rejects.toThrow(reason);
    expect((await call('generate.status')).jobs).toHaveLength(0);
  } finally {
    await close();
  }
});

it('rechecks the current price and balance when a queued batch starts or retries', async () => {
  const { call, file, waitJob, service, close } = await setup({
    width: 832,
    height: 1216,
    metadata: { steps: 23 },
  });
  try {
    await call('account.save', { token: 'acceptance-token' }, 'ui');
    const { tab } = await call('workbench.open', { path: file });
    await call('generate.pause', {}, 'ui');
    const job = await call(
      'generate.variations',
      { tabId: tab.id, imageId: tab.project.id, count: 3 },
      'ui',
    );
    expect(job.estimate).toBe(0);
    await expect(call('generate.set-count', { id: job.id, count: 101 }, 'ui')).rejects.toThrow(
      '张数无效',
    );
    service.state.tier = 0;
    service.state.balance = 21;
    await call('generate.resume', {}, 'ui');
    const partial = await waitJob(job.id);
    expect(partial).toMatchObject({ state: 'failed', completed: 1, error: 'Anlas 不足' });
    expect(service.state.requests).toHaveLength(1);
    service.state.tier = 3;
    await call('generate.retry', { id: job.id }, 'ui');
    expect(await waitJob(job.id)).toMatchObject({
      state: 'completed',
      completed: 3,
      versionId: partial.versionId,
    });
    expect(service.state.requests).toHaveLength(3);
  } finally {
    await close();
  }
});

it('waits for confirmation before encoding and sends one image per variation at fitted dimensions', async () => {
  const { call, file, waitJob, database, service, close } = await setup({
    width: 130,
    height: 185,
    metadata: { model: 'nai-diffusion-4-5-full', seed: '77' },
    references: {
      vibes: [
        {
          id: 'ref',
          information: 1,
          strength: 0.5,
          thumbnail:
            'data:image/png;base64,' +
            (
              await sharp({ create: { width: 16, height: 16, channels: 3, background: '#220011' } })
                .png()
                .toBuffer()
            ).toString('base64'),
        },
      ],
      precise: [],
    },
  });
  try {
    const { tab } = await call('workbench.open', { path: file });
    await call('account.save', { token: 'acceptance-token' }, 'ui');
    const input = { tabId: tab.id, imageId: tab.project.id, count: 3 };
    expect(await call('generate.estimate-op', { ...input, op: 'variations' })).toMatchObject({
      width: 128,
      height: 192,
      parts: { encode: 2 },
    });
    const pending = await call('generate.variations', input);
    expect(pending).toMatchObject({ operation: 'variations', state: 'pending', count: 3 });
    expect((await call('generate.status')).jobs).toHaveLength(1);
    expect(service.state.requests).toHaveLength(0);
    expect(service.state.encodes).toHaveLength(0);
    await call('generate.confirm', { ids: [pending.id] }, 'ui');
    const done = await waitJob(pending.id);
    expect(done.error || done.state).toBe('completed');
    expect(service.state.requests).toHaveLength(3);
    expect(service.state.encodes).toHaveLength(1);
    const image = await prepareBaseImage(file, 128, 192, 'nai-diffusion-4-5-full');
    for (const request of service.state.requests) {
      expect(request).toMatchObject({
        action: 'img2img',
        parameters: {
          n_samples: 1,
          image,
          strength: 0.8,
          noise: 0.1,
          width: 128,
          height: 192,
          extra_noise_seed: request.parameters.seed - 1,
        },
      });
    }
    const seeds = service.state.requests.map((r) => String(r.parameters.seed));
    expect(new Set([...seeds, '77']).size).toBe(4);
    const version = database.versions.get(done.versionId);
    const root = database.versions.get(pending.parentId);
    expect(version.images.map((i) => i.seed)).toEqual(seeds);
    expect(version).toMatchObject({
      parentId: pending.parentId,
      project: { metadata: { width: 128, height: 192 } },
      operation: {
        kind: 'variations',
        sourceProjectId: root.project.id,
        generated: { width: 128, height: 192, model: 'nai-diffusion-4-5-full' },
      },
    });
    expect(database.versions.list(done.workId)).toHaveLength(2);
    expect(database.usage.list().map((r) => r.operation)).toEqual(Array(3).fill('variations'));
  } finally {
    await close();
  }
});

it('replays the selected second image and its draws after partial failure, and retries only missing slots', async () => {
  const { call, file, waitJob, database, service, close } = await setup();
  try {
    const { tab } = await call('workbench.open', { path: file });
    const tabId = tab.id;
    await call('account.save', { token: 'acceptance-token' }, 'ui');
    const { item } = await call('material.pool.create', { name: 'Shapes' });
    await call('material.pool.replace', {
      id: item.id,
      text: 'synthetic circle\nsynthetic square',
    });
    await call('prompt.set', { tabId, scope: 'base:prompt', text: '__Shapes__' });
    await call('params.set', { tabId, patch: { steps: 24 } });
    service.state.images = await Promise.all(
      ['#112233', '#554433'].map((background) =>
        sharp({ create: { width: 64, height: 64, channels: 3, background } })
          .png()
          .toBuffer(),
      ),
    );
    const source = await waitJob((await call('generate.start', { tabId, count: 2 }, 'ui')).id);
    const parent = database.versions.get(source.versionId);
    const selected = parent.images[1];
    const input = { tabId, imageId: selected.projectId, count: 3 };
    const { width, height } = database.loadProject(selected.projectId).metadata;
    const base = await prepareBaseImage(
      database.loadProject(selected.projectId).image_path,
      width,
      height,
      'nai-diffusion-5-full',
    );
    expect(base).not.toBe(
      await prepareBaseImage(
        database.loadProject(parent.images[0].projectId).image_path,
        width,
        height,
        'nai-diffusion-5-full',
      ),
    );
    const draw = selected.random.blocks[0].text;
    await call('material.pool.delete', { id: item.id });
    await call('prompt.set', { tabId, scope: 'base:prompt', text: 'synthetic new draft' });
    await call('params.set', { tabId, patch: { steps: 32 } });
    service.state.failNext = 500;
    const failed = await waitJob((await call('generate.variations', input, 'ui')).id);
    expect(failed).toMatchObject({ state: 'failed', completed: 0 });
    expect(database.versions.list(source.workId)).toHaveLength(2);
    service.state.failAt = service.state.requests.length + 2;
    const partial = await waitJob((await call('generate.variations', input, 'ui')).id);
    expect(partial).toMatchObject({ state: 'failed', completed: 1 });
    const child = database.versions.get(partial.versionId);
    expect(child.images).toHaveLength(1);
    expect(child).toMatchObject({
      parentId: parent.id,
      project: { metadata: { prompt_raw: draw } },
      operation: { prompt: { metadata: { prompt_raw: draw } } },
    });
    const sent = service.state.requests.length;
    await call('generate.retry', { id: partial.id }, 'ui');
    const done = await waitJob(partial.id);
    expect(done).toMatchObject({ state: 'completed', completed: 3, versionId: child.id });
    expect(service.state.requests).toHaveLength(sent + 2);
    for (const r of service.state.requests.slice(2))
      expect(r).toMatchObject({ input: draw, parameters: { image: base, steps: 24 } });
    expect(database.versions.get(child.id).images).toHaveLength(3);
    const sibling = await waitJob(
      (await call('generate.variations', { ...input, count: 1 }, 'ui')).id,
    );
    expect(sibling.versionId).not.toBe(child.id);
    expect(database.versions.get(sibling.versionId).parentId).toBe(parent.id);
    expect((await call('workbench.get', { tabId })).tab.project.metadata.prompt_raw).toBe(
      'synthetic new draft',
    );
  } finally {
    await close();
  }
});

async function setup({ metadata: overrides, references, width = 64, height = 64 } = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-params-'));
  const database = await openDatabase(directory),
    service = await startFakeNovelAI();
  const file = path.join(directory, 'synthetic.png');
  await sharp({ create: { width, height, channels: 3, background: '#335577' } })
    .png()
    .toFile(file);
  const metadata = {
    model: 'nai-diffusion-5-full',
    width: 832,
    height: 1216,
    prompt_raw: 'synthetic shape',
    negative_prompt: 'synthetic defect',
    extra_json: '{}',
    ...overrides,
  };
  const project = {
    id: 'synthetic',
    image_path: file,
    thumbnail_path: file,
    name: 'Synthetic',
    tags: [],
    metadata,
    references,
    prompt_structure: createPromptStructure(metadata),
  };
  const preferences = openPreferences(directory, {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(s),
    decryptString: (b) => b.toString(),
  });
  const events = [],
    finishes = new Map();
  let onFinished;
  let imported = 0;
  const services = {
    directory,
    assetsDirectory: () => directory,
    database,
    preferences,
    generationBaseUrl: service.url,
    version: 'test',
    busy: () => false,
    readImage: async () => project,
    readSource: async (source) => {
      if (source.type === 'library') return database.loadProject(source.projectId);
      return source.path === file ? project : readWorkbenchImage(source.path);
    },
    importImage: async (source) => {
      const copy = path.join(directory, `saved-${imported}${path.extname(source)}`);
      await fs.copyFile(source, copy);
      const image = await readWorkbenchImage(copy);
      image.id = `generated-${++imported}`;
      database.insertProject(image);
      return image;
    },
    emit: (event) => {
      events.push(event);
      if (event.type === 'generation')
        for (const job of event.data.jobs)
          if (['completed', 'failed'].includes(job.state)) {
            finishes.set(job.id, job);
            onFinished?.();
          } else finishes.delete(job.id);
    },
  };
  let commands = await createCommands(services);
  const restart = async (beforeOpen) => {
    await commands.close();
    await beforeOpen?.();
    commands = await createCommands(services);
  };
  const call = async (name, input = {}, source = 'agent') => {
    const result = await commands.dispatch(name, input, source);
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    return result.data;
  };
  const waitJob = async (id) => {
    if (!finishes.has(id))
      await new Promise((resolve) => {
        onFinished = () => {
          if (finishes.has(id)) resolve();
        };
      });
    return finishes.get(id);
  };
  const close = async () => {
    await commands.close();
    database.close();
    await service.close();
    await fs.rm(directory, { recursive: true, force: true });
  };
  return { call, waitJob, commands, database, service, directory, file, restart, close };
}

const paintRect = { x: 0, y: 0, width: 128, height: 128 };
async function openExternal(call, directory, format, width, height, type = 'file') {
  const file = path.join(directory, `external.${format}`);
  await sharp({ create: { width, height, channels: 3, background: '#446688' } }).toFile(file);
  const { tab } = await call(
    'workbench.open',
    type === 'file' ? { path: file } : { source: { type, path: file } },
    'ui',
  );
  const mask = (
    await sharp({
      create: {
        width: paintRect.width,
        height: paintRect.height,
        channels: 3,
        background: 'white',
      },
    })
      .png()
      .toBuffer()
  ).toString('base64');
  await call('account.save', { token: 'acceptance-token' }, 'ui');
  return { tab, input: { tabId: tab.id, imageId: tab.project.id, rect: paintRect, mask } };
}

it.each([
  ['file', 'jpg', 1500, 2001],
  ['file', 'webp', 3000, 2000],
  ['clipboard', 'png', 513, 517],
])(
  'directly repaints a %s %s original and accepts its previous ID',
  async (type, format, width, height) => {
    const { call, waitJob, database, directory, close } = await setup();
    try {
      const { tab, input } = await openExternal(call, directory, format, width, height, type);
      expect(tab.project.metadata).toMatchObject({ prompt_raw: '', width, height });
      await call('inpaint.sync', input, 'ui');
      const result = await waitJob((await call('generate.inpaint', input, 'ui')).id);
      expect(result.error || result.state).toBe('completed');
      const [root, child] = (await call('version.list', { tabId: tab.id })).versions;
      const saved = root.project.id;
      expect(saved).not.toBe(input.imageId);
      expect(root).toMatchObject({
        isStart: false,
        originState: 'library',
        project: { savedFromId: input.imageId },
      });
      expect(child).toMatchObject({
        id: result.versionId,
        number: 1,
        parentId: root.id,
        operation: { kind: 'inpaint', sourceProjectId: saved },
      });
      expect((await database.loadLibraryCards()).map((p) => p.id).sort()).toEqual(
        [saved, ...result.images].sort(),
      );
      expect(await call('inpaint.get', { tabId: tab.id })).toMatchObject({
        active: true,
        imageId: saved,
      });
      const estimate = (imageId) =>
        call('generate.estimate-inpaint', { tabId: tab.id, imageId, rect: paintRect }, 'ui');
      const price = await estimate(saved);
      expect(price.unavailable).toBeUndefined();
      expect(await estimate(input.imageId)).toMatchObject({
        anlas: price.anlas,
        width: price.width,
        height: price.height,
      });
      expect(
        await call('generate.estimate-inpaint', {
          tabId: tab.id,
          imageId: input.imageId,
          useCurrent: true,
        }),
      ).toMatchObject({ anlas: price.anlas });
      const other = (await call('work.open-from-image', { versionId: root.id, imageId: saved }))
        .tab;
      await expect(
        call(
          'generate.estimate-inpaint',
          { tabId: other.id, imageId: input.imageId, rect: paintRect },
          'ui',
        ),
      ).rejects.toThrow('图片不在此作品中');
    } finally {
      await close();
    }
  },
);

it('rebinds pending and paused operations and their base image across a restart', async () => {
  const { call, waitJob, database, directory, restart, close } = await setup();
  try {
    const { tab, input } = await openExternal(call, directory, 'jpg', 512, 512);
    const tabId = tab.id;
    await call('version.open', { tabId, versionId: tab.versionId, imageId: input.imageId });
    await call('generate.pause', {}, 'ui');
    await call('inpaint.sync', input, 'ui');
    const paint = await call('generate.inpaint', { tabId, useCurrent: true });
    const scale = await call('generate.upscale', { tabId, imageId: input.imageId }, 'ui');
    await call('generate.defer', { id: scale.id, deferred: true }, 'ui');
    await call('reference.set-base', { tabId, imageId: input.imageId });
    const base = await call('generate.start', { tabId, count: 1 });
    await call('generate.confirm', { ids: [paint.id] }, 'ui');
    expect(await database.loadLibraryCards()).toHaveLength(0);
    await call('generate.resume', {}, 'ui');
    expect((await waitJob(paint.id)).state).toBe('completed');
    const root = database.versions.list(tab.workId)[0];
    expect((await call('workbench.get', { tabId })).tab.versionImageId).toBe(root.project.id);
    await restart();
    const status = async (id) => (await call('generate.status', { id })).jobs[0];
    expect(await status(scale.id)).toMatchObject({
      state: 'queued',
      deferred: true,
      operationDetails: { sourceProjectId: root.project.id },
    });
    expect(await status(base.id)).toMatchObject({
      state: 'pending',
      project: { references: { base: { projectId: root.project.id } } },
    });
    const estimate = await call(
      'generate.estimate-inpaint',
      { tabId, imageId: input.imageId, rect: paintRect },
      'ui',
    );
    expect(estimate.unavailable).toBeUndefined();
    await call('generate.defer', { id: scale.id, deferred: false }, 'ui');
    await call('generate.confirm', { ids: [base.id] }, 'ui');
    await call('generate.resume', {}, 'ui');
    for (const { id } of [paint, scale, base]) {
      const result = await waitJob(id);
      expect(result.error || result.state).toBe('completed');
      expect(database.versions.get(result.versionId)).toMatchObject({
        parentId: root.id,
        operation: { sourceProjectId: root.project.id },
      });
    }
    expect(await database.loadLibraryCards()).toHaveLength(4);
  } finally {
    await close();
  }
});

it('canceling a pending repaint leaves the original outside the library', async () => {
  const { call, database, directory, service, close } = await setup();
  try {
    const { tab, input } = await openExternal(call, directory, 'jpg', 256, 256);
    await call('inpaint.sync', input, 'ui');
    const pending = await call('generate.inpaint', { tabId: tab.id, useCurrent: true });
    expect(pending.state).toBe('pending');
    await call('generate.cancel', { ids: [pending.id] }, 'ui');
    expect(database.versions.list(tab.workId)[0].project.id).toBe(input.imageId);
    expect(await database.loadLibraryCards()).toHaveLength(0);
    expect(service.state.requests).toHaveLength(0);
  } finally {
    await close();
  }
});

it('keeps pending operations and late editor updates on the saved original after an explicit save', async () => {
  const { call, waitJob, database, directory, restart, close } = await setup();
  try {
    const { tab, input } = await openExternal(call, directory, 'jpg', 256, 256);
    const tabId = tab.id;
    const pending = await call('generate.upscale', { tabId, imageId: input.imageId });
    const queueFile = path.join(directory, 'generation-queue.json');
    await restart();
    const beforeSave = await fs.readFile(queueFile);
    const { project } = await call('workbench.save-to-library', { tabId });
    expect(
      (await call('generate.status', { id: pending.id })).jobs[0].operationDetails.sourceProjectId,
    ).toBe(project.id);
    // Recover the crash window between saving the SQLite root and replacing the queue file.
    await restart(() => fs.writeFile(queueFile, beforeSave));
    expect((await call('generate.status', { id: pending.id })).jobs[0]).toMatchObject({
      state: 'pending',
      operationDetails: { sourceProjectId: project.id },
    });
    await call('inpaint.sync', input, 'ui');
    expect((await call('inpaint.get', { tabId })).imageId).toBe(project.id);
    await call('generate.resume', {}, 'ui');
    const paint = await waitJob((await call('generate.inpaint', input, 'ui')).id);
    expect(paint.error || paint.state).toBe('completed');
    expect(database.versions.get(paint.versionId).operation.sourceProjectId).toBe(project.id);
    expect(await database.loadLibraryCards()).toHaveLength(2);
  } finally {
    await close();
  }
});

it('keeps base images and image operation versions durable through command flows', async () => {
  const { call, waitJob, commands, database, service, directory, file, close } = await setup();
  try {
    const opened = await call('workbench.open', { path: file }),
      tabId = opened.tab.id;
    await call('reference.set-base', { tabId, path: file, strength: 0.4, noise: 0.1 });
    const base = (await call('reference.set-base', { tabId, path: file })).tab.project.references
      .base;
    expect(base).toMatchObject({ strength: 0.4, noise: 0.1 });
    expect(base.path).not.toBe(file);
    await expect(call('reference.set-base', { tabId, strength: 1 })).rejects.toThrow(
      '底图参数无效',
    );
    await call('account.save', { token: 'acceptance-token' }, 'ui');
    const job = await call('generate.start', { tabId, count: 1, fixedSeed: true, seed: 0 }, 'ui');
    const completed = await waitJob(job.id);
    expect(completed.state).toBe('completed');
    expect(service.state.requests.at(-1)).toMatchObject({
      action: 'img2img',
      parameters: { seed: 1, extra_noise_seed: 0, strength: 0.4, noise: 0.1 },
    });
    const version = (await call('version.list', { tabId })).versions.find(
      (v) => v.id === completed.versionId,
    );
    expect(version.operation).toMatchObject({ kind: 'img2img', strength: 0.4, noise: 0.1 });
    expect(version.project.references.base.path).toBe(base.path);
    expect((await call('workbench.get', { tabId })).tab.project.references.base).toBeTruthy();
    await call('reference.remove', { tabId, id: 'base' });
    expect((await call('workbench.get', { tabId })).tab.project.references.base).toBeNull();
    await call('params.set', { tabId, patch: { steps: 31 } });
    const sourceId = completed.images[0];
    const enhanceInput = { tabId, imageId: sourceId, magnitude: 2, scale: 1 };
    const estimateInput = { ...enhanceInput, op: 'enhance' };
    expect(await call('generate.estimate-op', { ...estimateInput, steps: 28 })).toMatchObject({
      free: true,
      anlas: 0,
    });
    const paid = await call('generate.estimate-op', { ...estimateInput, steps: 29 });
    expect(paid.free).toBe(false);
    expect(paid.anlas).toBeGreaterThan(0);
    for (const [name, args] of [
      ['generate.estimate-op', estimateInput],
      ['generate.enhance', enhanceInput],
    ]) {
      for (const steps of [0, 51, 1.5]) {
        expect(await commands.dispatch(name, { ...args, steps }, 'agent')).toMatchObject({
          ok: false,
          error: { code: 'invalid_input' },
        });
      }
    }
    const estimate = await call(
      'generate.estimate-op',
      { tabId, imageId: sourceId, op: 'upscale', steps: 40 },
      'ui',
    );
    expect(estimate).toMatchObject({ width: 1664, height: 2432, anlas: 1 });
    for (const field of ['steps', 'sourceSteps', 'stepsFixed'])
      expect(estimate).not.toHaveProperty(field);
    const up = await waitJob(
      (await call('generate.upscale', { tabId, imageId: sourceId }, 'ui')).id,
    );
    expect(up.state).toBe('completed');
    const upVersion = database.versions.get(up.versionId);
    expect(upVersion.parentId).toBe(version.id);
    expect(upVersion.operation).toMatchObject({ kind: 'upscale', sourceProjectId: sourceId });
    const upImage = database.loadProject(up.images[0]);
    expect(upImage.metadata).toMatchObject({ width: 1664, height: 2432 });
    expect(
      (await database.loadLibraryCards()).find((card) => card.id === upImage.id).metadata,
    ).toMatchObject({ width: 1664, height: 2432 });
    expect(upImage.metadata.extra_json).toBe(database.loadProject(sourceId).metadata.extra_json);
    const maxPrice = await call(
      'generate.estimate-op',
      { tabId, imageId: sourceId, op: 'enhance', magnitude: 2, scale: 'max' },
      'ui',
    );
    expect(maxPrice).toMatchObject({ width: 1467, height: 2144, scales: [1, 1.5, 'max'] });
    // 草稿和源版本不一样时（增强用源版本的提示词）：完成后舞台照样换成新图，草稿的改动保留
    await call('prompt.set', { tabId, scope: 'base:prompt', text: 'synthetic shape, edited' });
    const enhanced = await waitJob(
      (
        await call(
          'generate.enhance',
          { tabId, imageId: sourceId, magnitude: 2, scale: 'max', steps: 40 },
          'ui',
        )
      ).id,
    );
    expect(enhanced.error || enhanced.state).toBe('completed');
    expect(enhanced.operationDetails.steps).toBe(40);
    expect(service.state.requests.at(-1).parameters.steps).toBe(40);
    const enhancedVersion = database.versions.get(enhanced.versionId);
    expect(enhancedVersion.parentId).toBe(version.id);
    expect(enhancedVersion.operation).toMatchObject({
      kind: 'enhance',
      sourceProjectId: sourceId,
      strength: 0.4,
      noise: 0,
      magnitude: 2,
      scale: 'max',
      steps: 40,
      prompt: { params: { steps: 40 } },
    });
    expect(enhancedVersion.project.params.steps).toBe(40);
    expect(database.versions.get(version.id).project.params.steps).toBe(
      version.project.params.steps,
    );
    expect(enhancedVersion.project.metadata.seed).toBe(
      String(service.state.requests.at(-1).parameters.seed),
    );
    expect(database.loadProject(enhanced.images[0]).metadata).toMatchObject({
      width: 1467,
      height: 2144,
    });
    const afterEnhance = (await call('workbench.get', { tabId })).tab;
    expect(afterEnhance.originalProject.params.steps).toBe(40);
    expect(afterEnhance.project.params.steps).toBe(31);
    expect(afterEnhance.versionId).toBe(enhanced.versionId);
    expect(afterEnhance.versionImageId).toBe(enhanced.images[0]);
    expect(afterEnhance.project.image_path).toBe(
      database.loadProject(enhanced.images[0]).image_path,
    );
    // 增强出来的图更大，但草稿的生成尺寸不跟着变（只有扩图改草稿尺寸）
    expect(afterEnhance.project.metadata).toMatchObject({ width: 832, height: 1216 });
    expect(afterEnhance.project.metadata.prompt_raw).toContain('edited');
    const deletion = await call('version.delete', { versionId: enhanced.versionId, only: true });
    await call('branch.restore', { undo: deletion.undo });
    expect(database.versions.get(enhanced.versionId).operation).toEqual(enhancedVersion.operation);
    const rect = { x: 128, y: 128, width: 512, height: 512 };
    const mask = (
      await sharp(
        Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect x="192" y="192" width="128" height="128" fill="white"/></svg>',
        ),
      )
        .png()
        .toBuffer()
    ).toString('base64');
    const inpaintInput = { tabId, imageId: sourceId, rect, strength: 0.4 };
    await call('params.set', { tabId, patch: { steps: 31 } });
    await call('reference.set-base', { tabId, path: file });
    const estimateInpaint = await call('generate.estimate-inpaint', inpaintInput, 'ui');
    expect(estimateInpaint).toMatchObject({
      width: 1024,
      height: 1024,
      scale: 2,
      model: 'nai-diffusion-5-full-inpainting',
      ignored: ['base'],
      free: false,
    });
    expect(
      await call(
        'generate.estimate-inpaint',
        {
          ...inpaintInput,
          imageId: up.images[0],
          rect: { x: 0, y: 0, width: 1536, height: 2304 },
          fullSize: true,
        },
        'ui',
      ),
    ).toMatchObject({ unavailable: '重绘尺寸超过上限' });
    const outside = await commands.dispatch(
      'generate.estimate-inpaint',
      { ...inpaintInput, rect: { ...rect, x: 1000 } },
      'ui',
    );
    expect(outside.error.code).toBe('invalid_input');
    const empty = (
      await sharp({
        create: {
          width: 512,
          height: 512,
          channels: 4,
          background: { r: 0, g: 0, b: 0, alpha: 0 },
        },
      })
        .png()
        .toBuffer()
    ).toString('base64');
    await expect(call('generate.inpaint', { ...inpaintInput, mask: empty }, 'ui')).rejects.toThrow(
      '请先涂抹',
    );
    const draftBefore = (await call('workbench.get', { tabId })).tab.project;
    const inpainted = await waitJob(
      (await call('generate.inpaint', { ...inpaintInput, mask }, 'ui')).id,
    );
    expect(inpainted.state).toBe('completed');
    const afterInpaint = (await call('workbench.get', { tabId })).tab;
    expect(afterInpaint.versionImageId).toBe(inpainted.images[0]);
    expect(afterInpaint.project.image_path).toBe(
      database.loadProject(inpainted.images[0]).image_path,
    );
    expect(afterInpaint.project.metadata.prompt_raw).toBe(draftBefore.metadata.prompt_raw);
    const usage = database.usage.list();
    expect(usage.map((record) => record.operation)).toEqual([
      'img2img',
      'upscale',
      'enhance',
      'inpaint',
    ]);
    expect(
      usage.every((record) => record.images === 1 && !record.estimated && record.versionId),
    ).toBe(true);
    expect(usage.at(-1)).toMatchObject({
      width: 1024,
      height: 1024,
      model: 'nai-diffusion-5-full-inpainting',
    });
    const summary = await call('usage.summary', { range: 'today' });
    expect(summary.images).toBe(4);
    expect((await call('generate.status')).settings.spentToday).toBe(summary.anlas);
    const paintedVersion = database.versions.get(inpainted.versionId);
    expect(paintedVersion.parentId).toBe(version.id);
    expect(paintedVersion.project.params).toEqual(draftBefore.params);
    expect(paintedVersion.project.metadata).toMatchObject({
      prompt_raw: draftBefore.metadata.prompt_raw,
      width: 832,
      height: 1216,
    });
    expect(afterInpaint.originalProject.metadata).toEqual(paintedVersion.project.metadata);
    expect(paintedVersion.operation).toMatchObject({
      kind: 'inpaint',
      sourceProjectId: sourceId,
      rect,
      strength: 0.4,
      fullSize: false,
      generated: { width: 1024, height: 1024, model: 'nai-diffusion-5-full-inpainting' },
      prompt: {
        metadata: draftBefore.metadata,
        params: draftBefore.params,
        prompt_structure: draftBefore.prompt_structure,
      },
    });
    expect(service.state.requests.at(-1)).toMatchObject({
      action: 'infill',
      parameters: { steps: 31, img2img: { strength: 0.4, color_correct: true } },
    });
    const maskFile = path.join(
      directory,
      'inpaint-masks',
      `${paintedVersion.operation.maskId}.png`,
    );
    expect(await fs.readFile(maskFile)).toEqual(Buffer.from(mask, 'base64'));
    const sourcePixels = await sharp(database.loadProject(sourceId).image_path)
      .ensureAlpha()
      .raw()
      .toBuffer();
    const painted = database.loadProject(inpainted.images[0]);
    expect(painted.metadata).toMatchObject({ width: 832, height: 1216 });
    expect(JSON.parse(painted.metadata.extra_json).parsed).toMatchObject({
      prompt: service.state.requests.at(-1).input,
      width: 832,
      height: 1216,
    });
    expect(paintedVersion.project.metadata.extra_json).toBe(painted.metadata.extra_json);
    const resultPixels = await sharp(painted.image_path).ensureAlpha().raw().toBuffer();
    expect(resultPixels.subarray(0, 832 * 128 * 4)).toEqual(
      sourcePixels.subarray(0, 832 * 128 * 4),
    );
    expect(resultPixels.equals(sourcePixels)).toBe(false);
    const paintDeletion = await call('version.delete', {
      versionId: inpainted.versionId,
      only: true,
    });
    await call('branch.restore', { undo: paintDeletion.undo });
    expect(database.versions.get(inpainted.versionId).operation).toEqual(paintedVersion.operation);
    await call('version.delete', { versionId: inpainted.versionId, only: true });
    const purged = await deleteLibraryImages(database, directory, inpainted.images);
    expect(purged.results.success).toEqual(inpainted.images);
    await expect(fs.stat(maskFile)).rejects.toMatchObject({ code: 'ENOENT' });
    await call('account.relay.save', { baseUrl: service.url, key: 'acceptance-token' }, 'ui');
    await call('account.connection.save', { connection: 'relay' }, 'ui');
    const blocked = await call(
      'generate.estimate-op',
      { tabId, imageId: sourceId, op: 'upscale' },
      'ui',
    );
    expect(blocked).toMatchObject({ relay: true, unavailable: '中转站不提供放大所需的模型' });
    expect(await call('generate.estimate-inpaint', inpaintInput, 'ui')).toMatchObject({
      relay: true,
      model: 'nai-diffusion-5-full-inpainting',
    });
    await call('params.set', { tabId, patch: { model: 'nai-diffusion-5-curated' } });
    expect(await call('generate.estimate-inpaint', inpaintInput, 'ui')).toMatchObject({
      relay: true,
      unavailable: '中转站不提供局部重绘所需的模型',
    });
  } finally {
    await close();
  }
});

it.each([
  { effort: 'High', steps: undefined, expected: 23 },
  { effort: 'High', steps: 40, expected: 40 },
  { effort: 'Medium', steps: 40, expected: 14 },
])(
  'uses the source effort $effort and optional override $steps throughout enhancement',
  async ({ effort, steps, expected }) => {
    const { call, waitJob, database, service, close } = await setup();
    try {
      const { tab } = await call('workbench.new', { width: 832, height: 1216 }, 'ui');
      const tabId = tab.id;
      await call('params.set', {
        tabId,
        patch: { model: 'nai-diffusion-5-full', effort, steps: 23 },
      });
      await call('prompt.set', { tabId, scope: 'base:prompt', text: 'synthetic shape' });
      await call('account.save', { token: 'acceptance-token' }, 'ui');
      const source = await waitJob((await call('generate.start', { tabId, count: 1 }, 'ui')).id);
      expect(source.state).toBe('completed');
      const sourceSteps = effort === 'Medium' ? 14 : 23;
      const input = { tabId, imageId: source.images[0], magnitude: 2, scale: 1 };
      const estimate = { ...input, op: 'enhance' };
      const override = steps === undefined ? {} : { steps };
      expect(await call('generate.estimate-op', { ...estimate, ...override })).toMatchObject({
        sourceSteps,
        steps: expected,
        stepsFixed: effort === 'Medium',
      });
      const enhanced = await waitJob(
        (await call('generate.enhance', { ...input, ...override }, 'ui')).id,
      );
      expect(enhanced.state).toBe('completed');
      expect(service.state.requests.at(-1).parameters.steps).toBe(expected);
      expect(enhanced.operationDetails).toMatchObject({
        steps: expected,
        prompt: { params: { steps: expected } },
      });
      expect(database.versions.get(enhanced.versionId).project.params.steps).toBe(expected);
      expect(database.versions.get(source.versionId).project.params.steps).toBe(sourceSteps);
      const current = (await call('workbench.get', { tabId })).tab;
      expect(current.originalProject.params.steps).toBe(expected);
      expect(current.project.params.steps).toBe(sourceSteps);
    } finally {
      await close();
    }
  },
);
