import { expect, it } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import { createWorkbenchFixtures } from '../acceptance/workbenchFixtures.js';
import { openDatabase } from '../database.js';
import { openPreferences } from '../preferences.js';
import { readWorkbenchImage } from '../workbench.js';
import { createCommands } from './index.js';

const demoPath = path.resolve('demo/images/final/夜间书店-01.png');
const test = it.extend({
  workbench: async ({}, use) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-prompt-import-'));
    const database = await openDatabase(directory);
    const events = [];
    const demo = await readWorkbenchImage(demoPath);
    const commands = await createCommands({
      directory,
      database,
      preferences: openPreferences(directory, {
        isEncryptionAvailable: () => true,
        encryptString: (value) => Buffer.from(value),
        decryptString: (value) => value.toString(),
      }),
      version: 'test',
      busy: () => false,
      readSource: (source) => readWorkbenchImage(source.path),
      readImage: (file) => (file === demoPath ? structuredClone(demo) : readWorkbenchImage(file)),
      emit: (event) => events.push(event),
    });
    const call = async (name, input) => {
      const result = await commands.dispatch(name, input, 'ui');
      if (!result.ok) throw Error(JSON.stringify(result.error));
      return result.data;
    };
    try {
      const [file, v5] = await createWorkbenchFixtures(directory, {
        sizes: [
          [128, 64],
          [64, 128],
        ],
        prompts: ['synthetic original', 'synthetic replacement'],
        parameters: [
          {
            v4_prompt: {
              use_coords: true,
              caption: {
                base_caption: 'synthetic original',
                char_captions: [
                  { char_caption: 'synthetic first', centers: [{ x: 0.1, y: 0.9 }] },
                  { char_caption: 'synthetic second', centers: [{ x: 0.9, y: 0.1 }] },
                ],
              },
            },
          },
          { model: 'nai-diffusion-5-full', steps: 34 },
        ],
      });
      const { tab } = await call('workbench.open', { path: file });
      const input = { tabId: tab.id, path: demoPath };
      await use({
        commands,
        events,
        directory,
        tab,
        input,
        call,
        demo,
        file,
        v5,
        get: () => call('workbench.get', { tabId: tab.id }),
        fill: (parts, extra) => call('prompt.import', { ...input, parts, ...extra }),
      });
    } finally {
      await commands.close();
      database.close();
      await fs.rm(directory, { recursive: true, force: true });
    }
  },
});

for (const [part, key] of [
  ['prompt', 'prompt_raw'],
  ['undesired', 'negative_prompt'],
])
  test(`importing ${part} matches prompt.set and preserves every other part`, async ({
    workbench: w,
  }) => {
    const before = await w.get();
    const text = w.demo.metadata[key];
    expect(text).not.toBe(before.tab.project.metadata[key]);
    const result = await w.fill([part]);
    expect(result.tab.project.metadata[key]).toBe(text);
    expect(result.notes).toEqual([]);
    expect(result.undoId).toBeTruthy();
    await w.call('workbench.undo', { undoId: result.undoId });
    expect((await w.get()).tab.project).toEqual(before.tab.project);
    const set = await w.call('prompt.set', { tabId: w.tab.id, scope: `base:${part}`, text });
    expect(result.tab.project).toEqual(set.tab.project);
    const blocks = (doc) =>
      doc.scopes.flatMap((s) => s.blocks.map((b) => [s.scope.key, b.type, b.raw]));
    expect(blocks(result.document)).toEqual(blocks(set.document));
  });

test('replaces character identities, content and position keys and can clear them', async ({
  workbench: w,
}) => {
  const before = w.tab.project;
  const {
    tab: { project },
  } = await w.fill(['characters']);
  const source = w.demo.prompt_structure.characters;
  const characters = project.prompt_structure.characters;
  expect(characters).toHaveLength(source.length);
  expect(characters.length).toBeGreaterThan(0);
  for (const [i, character] of characters.entries()) {
    expect(character).toEqual({ ...source[i], id: character.id });
    expect(character.id).not.toBe(source[i].id);
    expect(before.prompt_structure.characters.map((c) => c.id)).not.toContain(character.id);
  }
  const positions = Object.fromEntries(
    characters.map((c, i) => [c.id, w.demo.params.positions[source[i].id]]),
  );
  expect(project).toEqual({
    ...before,
    params: { ...before.params, positions },
    prompt_structure: { ...before.prompt_structure, characters },
  });
  const cleared = await w.fill(['characters'], { path: w.v5 });
  expect(cleared.tab.project.prompt_structure.characters).toEqual([]);
  expect(cleared.tab.project.params.positions).toEqual({});
});

test('size alone replaces both dimensions and leaves the rest of the project intact', async ({
  workbench: w,
}) => {
  const before = w.tab.project;
  const { width, height } = w.demo.metadata;
  const result = await w.fill(['size']);
  expect(result.tab.project).toEqual({
    ...before,
    metadata: { ...before.metadata, width, height },
  });
});

test('model conflict is atomic and only explicit confirmation removes the incompatible Vibe', async ({
  workbench: w,
}) => {
  await w.call('reference.add-vibe', { tabId: w.tab.id, path: w.file });
  const before = await w.get();
  const input = { ...w.input, path: w.v5, parts: ['params'] };
  w.events.length = 0;
  expect(await w.commands.dispatch('prompt.import', input, 'ui')).toMatchObject({
    ok: false,
    error: { code: 'needs_confirm' },
  });
  expect((await w.get()).tab).toEqual(before.tab);
  expect(w.events).toHaveLength(0);
  const result = await w.call('prompt.import', { ...input, dropReferences: true });
  const source = await readWorkbenchImage(w.v5);
  expect(result.tab.project.params).toEqual({
    ...source.params,
    positions: before.tab.project.params.positions,
    aiPositions: before.tab.project.params.aiPositions,
  });
  expect(result.tab.project.params.model).toBe('nai-diffusion-5-full');
  expect(result.tab.project.references).toEqual({ ...before.tab.project.references, vibes: [] });
  expect(result.notes.join(' ')).toContain('已移除 1 个 Vibe');
  await w.call('workbench.undo', { undoId: result.undoId });
  expect((await w.get()).tab.project).toEqual(before.tab.project);
});

test('a multi-part UI import persists one revision and emits one undo for the complete change', async ({
  workbench: w,
}) => {
  const before = await w.get();
  const versions = () => w.call('version.list', { tabId: w.tab.id });
  const history = await versions();
  expect(history.versions.length).toBeGreaterThan(0);
  w.events.length = 0;
  const result = await w.fill(['size', 'params', 'prompt', 'undesired', 'characters'], {
    expectedRevision: before.revision,
  });
  expect(result.revision).toBe(before.revision + 1);
  expect(result.tab.originalProject).toEqual(before.tab.originalProject);
  expect(result.tab.versionCount).toBe(before.tab.versionCount);
  expect((await versions()).versions).toEqual(history.versions);
  const p = result.tab.project;
  expect(p.params.aiPositions).toBe(w.demo.params.aiPositions);
  expect(p.params.positions).toEqual({
    [p.prompt_structure.characters[0].id]: Object.values(w.demo.params.positions)[0],
  });
  expect(p.metadata).toMatchObject({
    prompt_raw: w.demo.metadata.prompt_raw,
    negative_prompt: w.demo.metadata.negative_prompt,
    width: w.demo.metadata.width,
    height: w.demo.metadata.height,
  });
  expect(result.undoId).toBeTruthy();
  expect(w.events).toEqual([
    expect.objectContaining({ source: 'ui', tabId: w.tab.id, undoId: result.undoId }),
  ]);
  await w.call('workbench.undo', { undoId: result.undoId });
  expect((await w.get()).tab.project).toEqual(before.tab.project);
});

test('invalid selections, missing metadata, invalid size and stale revisions cannot partially edit a tab', async ({
  workbench: w,
}) => {
  const plain = path.join(w.directory, 'plain.png');
  await sharp({ create: { width: 64, height: 64, channels: 3, background: 'white' } })
    .png()
    .toFile(plain);
  const [oversize] = await createWorkbenchFixtures(w.directory, {
    prefix: 'large',
    sizes: [[2048, 2048]],
  });
  const before = await w.get();
  w.events.length = 0;
  for (const [patch, error] of [
    [{ parts: [] }, { code: 'invalid_input' }],
    [{ parts: ['seed'] }, { code: 'invalid_input' }],
    [{ parts: ['prompt', 'seed'] }, { code: 'invalid_input' }],
    [{ path: plain }, { code: 'invalid_input', message: '这张图片没有提示词信息' }],
    [
      { parts: ['prompt', 'size'], path: oversize },
      { code: 'invalid_input', message: '面积最大 1536×2048' },
    ],
    [{ expectedRevision: before.revision + 1 }, { code: 'conflict' }],
    [{ tabId: 'absent' }, { code: 'not_found' }],
  ])
    expect(
      await w.commands.dispatch('prompt.import', { ...w.input, parts: ['prompt'], ...patch }, 'ui'),
    ).toMatchObject({ ok: false, error });
  expect(
    await w.commands.dispatch('prompt.import', { ...w.input, parts: ['prompt'] }, 'agent'),
  ).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  expect((await w.get()).tab).toEqual(before.tab);
  expect(w.events).toHaveLength(0);
});
