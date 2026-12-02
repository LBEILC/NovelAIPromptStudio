import { it, expect } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { WorkbenchConnection } from '../../src/lib/workbenchConnection';
import { createCommands } from './index.js';
import { openDatabase } from '../database.js';
import { openPreferences } from '../preferences.js';
import { readWorkbenchImage } from '../workbench.js';
import { startFakeNovelAI } from '../fixtures/novelAIService.js';
import { createEmbeddedVibeDocument } from '../vibes.js';
import { createPromptStructure } from '../../src/lib/promptStructure.js';

it('edits parameters and references through Agent commands, with revision, undo, model constraints and durable cache', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-params-'));
  const database = await openDatabase(directory),
    service = await startFakeNovelAI();
  const file = path.join(directory, 'synthetic.png');
  await sharp({ create: { width: 64, height: 64, channels: 3, background: '#335577' } })
    .png()
    .toFile(file);
  const metadata = {
    model: 'nai-diffusion-5-full',
    width: 832,
    height: 1216,
    prompt_raw: 'synthetic shape',
    negative_prompt: 'synthetic defect',
    extra_json: '{}',
  };
  const project = {
    id: 'synthetic',
    image_path: file,
    thumbnail_path: file,
    name: 'Synthetic',
    tags: [],
    metadata,
    prompt_structure: createPromptStructure(metadata),
  };
  const preferences = openPreferences(directory, {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(s),
    decryptString: (b) => b.toString(),
  });
  const events = [],
    finishes = new Map();
  project.nsfw = database.nsfw.state(project);
  let onFinished;
  let imported = 0;
  const commands = await createCommands({
    directory,
    database,
    preferences,
    generationBaseUrl: service.url,
    version: 'test',
    busy: () => false,
    readImage: async () => project,
    readSource: async (source) =>
      source.type === 'library' ? database.loadProject(source.projectId) : project,
    importImage: async (source) => {
      const image = await readWorkbenchImage(source);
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
          }
    },
  });
  const call = async (name, input = {}, source = 'agent') => {
    const result = await commands.dispatch(name, input, source);
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    return result.data;
  };
  const waitJob = async (id) => {
    if (!finishes.has(id))
      await new Promise((resolve) => {
        onFinished = resolve;
      });
    return finishes.get(id);
  };
  try {
    const opened = await call('workbench.open', { path: file }),
      tabId = opened.tab.id;
    expect(opened.tab.project.params.model).toBe('nai-diffusion-5-full');
    // Acknowledgements update the connection without rerendering the editor.
    // UI patches must work even when the rendered tab still has revision zero.
    const connection = new WorkbenchConnection(
      (name, input) => commands.dispatch(name, input, 'ui'),
      () => {},
      (message) => {
        throw Error(message);
      },
    );
    connection.hydrate(await call('workbench.session', {}, 'ui'));
    try {
      for (const [name, patch, verify] of [
        ['params.set', { patch: { steps: 27 } }, (t) => t.project.params.steps === 27],
        [
          'reference.set-base',
          { path: file, strength: 0.45 },
          (t) => t.project.references.base.strength === 0.45,
        ],
      ]) {
        const staleRevision = connection.current.tabs[0].revision;
        connection.update((session) => ({
          ...session,
          tabs: session.tabs.map((tab) => ({
            ...tab,
            project: {
              ...tab.project,
              metadata: { ...tab.project.metadata, prompt_raw: `synthetic typing ${name}` },
            },
          })),
        }));
        await connection.flush();
        expect(connection.current.tabs[0].revision).toBeGreaterThan(staleRevision);
        const changed = await call(name, { tabId, ...patch }, 'ui');
        expect(verify(changed.tab)).toBe(true);
        const rejected = await commands.dispatch(
          name,
          { tabId, ...patch, expectedRevision: staleRevision },
          'agent',
        );
        expect(rejected).toMatchObject({ ok: false, error: { code: 'conflict' } });
        connection.hydrate(await call('workbench.session', {}, 'ui'));
      }
      await call('reference.remove', { tabId, id: 'base' }, 'ui');
    } finally {
      connection.dispose();
    }

    const sizeBefore = (await call('workbench.get', { tabId })).tab.project.metadata;
    await expect(call('prompt.set-size', { tabId, width: 2048, height: 2048 })).rejects.toThrow(
      '面积最大 1536×2048',
    );
    expect((await call('workbench.get', { tabId })).tab.project.metadata).toEqual(sizeBefore);
    await expect(call('prompt.set-size', { tabId, width: 2112, height: 1536 })).rejects.toThrow(
      '面积最大 1536×2048',
    );
    expect(
      (await call('generate.estimate', { tabId, width: 2112, height: 1536, count: 1 })).unavailable,
    ).toBe('面积最大 1536×2048');
    expect(
      (await call('generate.estimate', { tabId, width: 2048, height: 2048, count: 1 })).unavailable,
    ).toBe('面积最大 1536×2048');
    expect(
      (await call('generate.estimate', { tabId, width: 2048, height: 1536, count: 1 })).unavailable,
    ).toBeUndefined();
    const changed = await call('params.set', {
      tabId,
      expectedRevision: (await call('workbench.get', { tabId })).revision,
      patch: { effort: 'Medium', steps: 50, sampler: 'k_euler', uc: 'None' },
    });
    expect(changed.tab.project.params).toMatchObject({
      effort: 'Medium',
      steps: 14,
      sampler: 'k_euler_ancestral',
      uc: 'Heavy',
    });
    // Medium 锁住的值界面上显示锁定，不另发通知
    expect(changed.notes).toEqual([]);
    expect((await call('workbench.list')).tabs[0].dirty).toBe(true);
    const undoId = events.findLast((e) => e.undoId).undoId;
    expect(
      (await commands.dispatch('params.set', { tabId, expectedRevision: 0, patch: { steps: 25 } }))
        .error.code,
    ).toBe('conflict');
    await call('workbench.undo', { undoId }, 'ui');
    expect((await call('workbench.get', { tabId })).tab.project.params.effort).toBe('High');
    await call('params.set', { tabId, patch: { quality: 'Light', uc: 'Furry Focus' } });
    const downgraded = await call('params.set', {
      tabId,
      patch: { model: 'nai-diffusion-4-full' },
    });
    expect(downgraded.tab.project.params).toMatchObject({
      quality: 'Standard',
      uc: 'Heavy',
      effort: null,
      noise: 'karras',
    });
    expect(downgraded.notes).toEqual([
      '质量 Tag 已改为 Standard（V4 Full 不支持 Light）',
      '负面预设已改为 Heavy（V4 Full 不支持 Furry Focus）',
    ]);
    await call('params.set', { tabId, patch: { model: 'nai-diffusion-5-full' } });
    for (let i = 0; i < 7; i++) await call('character.add', { tabId });
    expect(
      (await commands.dispatch('params.set', { tabId, patch: { model: 'nai-diffusion-4-5-full' } }))
        .error.code,
    ).toBe('invalid_input');
    const chars = (await call('workbench.get', { tabId })).tab.project.prompt_structure.characters;
    for (const c of chars) await call('character.remove', { tabId, characterId: c.id });
    await call('params.set', { tabId, patch: { model: 'nai-diffusion-4-5-full' } });
    const added = await call('reference.add-vibe', { tabId, path: file }),
      id = added.tab.project.references.vibes[0].id;
    expect(
      (await commands.dispatch('reference.add-precise', { tabId, path: file })).error.code,
    ).toBe('invalid_input');
    const beforeConfirm = await call('workbench.get', { tabId });
    expect(
      (await commands.dispatch('params.set', { tabId, patch: { model: 'nai-diffusion-5-full' } }))
        .error.code,
    ).toBe('needs_confirm');
    expect((await call('workbench.get', { tabId })).revision).toBe(beforeConfirm.revision);
    expect(
      (await commands.dispatch('reference.set', { tabId, id, strength: 1.1 })).error.code,
    ).toBe('invalid_input');
    expect(
      (await commands.dispatch('params.set', { tabId, patch: { invented: true } })).error.code,
    ).toBe('invalid_input');
    await call('reference.set', { tabId, id, strength: 0.4 });
    await call('account.save', { token: 'acceptance-token' }, 'ui');
    expect((await call('generate.estimate', { tabId, count: 2 })).parts.encode).toBe(2);
    expect(service.state.encodes).toHaveLength(0);
    const pending = await call('generate.start', { tabId, count: 2 });
    expect(pending.state).toBe('pending');
    expect(service.state.encodes).toHaveLength(0);
    await call('generate.confirm', { ids: [pending.id] }, 'ui');
    expect((await waitJob(pending.id)).state).toBe('completed');
    expect(service.state.encodes).toHaveLength(1);
    expect(service.state.requests).toHaveLength(2);
    expect((await call('generate.estimate', { tabId, count: 1 })).parts.encode).toBe(0);
    const versions = (await call('version.list', { tabId })).versions;
    expect(
      versions.every((v) => v.project.params && v.project.references && v.project.keptParameters),
    ).toBe(true);
    const library = (await call('vibe.library')).items;
    expect(library).toHaveLength(1);
    await call('reference.remove', { tabId, id });
    const fromLibrary = await call('reference.add-vibe', { tabId, libraryId: library[0].id });
    expect(fromLibrary.tab.project.references.vibes[0]).toMatchObject({
      libraryId: library[0].id,
      encode: null,
    });
    const extra = createEmbeddedVibeDocument({
      encoding: Buffer.alloc(128, 47).toString('base64'),
      model: 'nai-diffusion-4-5-full',
    });
    const single = path.join(directory, 'synthetic-encoded.naiv4vibe');
    await fs.writeFile(single, JSON.stringify(extra));
    await call('vibe.import', { paths: [single] }, 'ui');
    const selected = await call('reference.add-vibe', { tabId, libraryId: extra.id });
    await call('vibe.delete', { id: extra.id }, 'agent');
    expect((await call('material.trash.list')).items).toContainEqual(
      expect.objectContaining({ id: extra.id, kind: 'vibe', deletedBy: 'agent' }),
    );
    expect((await call('material.vibes', {}, 'ui')).items.some((v) => v.id === extra.id)).toBe(
      false,
    );
    expect(
      await commands.dispatch('reference.add-vibe', { tabId, libraryId: extra.id }, 'agent'),
    ).toMatchObject({ error: { code: 'not_found' } });
    expect(
      await commands.dispatch('vibe.rename', { id: extra.id, name: 'new' }, 'agent'),
    ).toMatchObject({ error: { code: 'not_found' } });
    expect((await call('vibe.library')).items).toEqual(library);
    expect((await call('workbench.get', { tabId })).tab.project.references.vibes).toEqual(
      selected.tab.project.references.vibes,
    );
    expect((await call('generate.estimate', { tabId, count: 1 })).parts.encode).toBe(0);
    expect(await call('material.restore', { ids: [extra.id] })).toMatchObject({
      items: [{ kind: 'vibe', id: extra.id }],
    });
    expect((await call('vibe.library')).items.some((v) => v.id === extra.id)).toBe(true);
    expect((await call('material.vibes', {}, 'ui')).items.some((v) => v.id === extra.id)).toBe(
      true,
    );
    await call('vibe.delete', { id: extra.id }, 'ui');
    expect(
      await call('material.trash.delete-permanently', { ids: [extra.id, library[0].id] }, 'ui'),
    ).toEqual({ deleted: 1 });
    const dropped = await call('params.set', {
      tabId,
      patch: { model: 'nai-diffusion-5-full' },
      dropReferences: true,
    });
    expect(dropped.tab.project.references).toEqual({ vibes: [], precise: [], base: null });
    await call('params.set', { tabId, patch: { effort: 'Medium' } });
    const precise = await call('reference.add-precise', { tabId, path: file });
    const ref = precise.tab.project.references.precise[0];
    expect(precise.notes).toEqual(['精确参考须使用 High，Effort 已改为 High']);
    expect(precise.tab.project.params.effort).toBe('High');
    await expect(call('params.set', { tabId, patch: { effort: 'Medium' } })).rejects.toThrow(
      '使用精确参考时仅支持 High',
    );
    expect(
      (await call('reference.set', { tabId, id: ref.id, type: 'costume', strength: 4.2 })).tab
        .project.references.precise[0],
    ).toMatchObject({ type: 'costume', strength: 4.2 });
    await call('reference.set', { tabId, id: ref.id, strength: 2.5 });
    const clamped = await call('params.set', { tabId, patch: { model: 'nai-diffusion-4-5-full' } });
    expect(clamped.notes).toContain('1 个精确参考的强度超过 1，已改为 1');
    expect(clamped.tab.project.references.precise[0]).toMatchObject({
      type: 'costume',
      strength: 1,
    });
    for (const patch of [{ strength: 1.2 }, { type: 'costume' }])
      await expect(call('reference.set', { tabId, id: ref.id, ...patch })).rejects.toThrow(
        'invalid_input',
      );
    expect(
      (await call('params.set', { tabId, patch: { model: 'nai-diffusion-5-full' } })).tab.project
        .references.precise,
    ).toEqual(clamped.tab.project.references.precise);
    await expect(
      call('params.set', { tabId, patch: { model: 'nai-diffusion-4-full' } }),
    ).rejects.toThrow('needs_confirm');
    expect(
      (
        await call('params.set', {
          tabId,
          patch: { model: 'nai-diffusion-4-full' },
          dropReferences: true,
        })
      ).tab.project.references.precise,
    ).toEqual([]);
    await expect(call('reference.add-precise', { tabId, path: file })).rejects.toThrow(
      '此模型不支持添加参考图',
    );
    for (const model of ['nai-diffusion-4-5-full', 'nai-diffusion-5-curated']) {
      await call('params.set', { tabId, patch: { model } });
      const result = await call('reference.add-precise', { tabId, path: file });
      expect(result.notes).toEqual([]);
      await call('reference.remove', { tabId, id: result.tab.project.references.precise[0].id });
    }

    database.insertProject({
      ...project,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    const placeholderProject = {
      ...project,
      id: 'placeholder-fixture',
      image_path: path.join(directory, 'placeholder.png'),
      metadata: {
        ...metadata,
        extra_json: JSON.stringify({ parsed: { director_reference_strengths: [0.8] } }),
      },
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    await fs.copyFile(file, placeholderProject.image_path);
    database.insertProject(placeholderProject);
    const restored = (await call('workbench.open', { libraryId: placeholderProject.id })).tab;
    const placeholder = restored.project.references.precise[0];
    expect(placeholder.thumbnail).toBeNull();
    expect(
      (await call('params.set', { tabId: restored.id, patch: { effort: 'Medium' } })).tab.project
        .params.effort,
    ).toBe('Medium');
    const filled = (
      await call('reference.set-image', { tabId: restored.id, id: placeholder.id, path: file })
    ).tab.project;
    expect(filled.params.effort).toBe('High');
    expect(filled.references.precise[0]).toEqual({
      ...placeholder,
      thumbnail: expect.stringMatching(/^data:image/),
    });
    database.saveProjectPrompt(project.id, dropped.tab.project);
    expect(database.loadProject(project.id).params).toEqual(dropped.tab.project.params);
    const cachedId = library[0].id;
    await commands.close();
    database.close();
    const reopened = await openDatabase(directory);
    expect(reopened.vibeLibrary.list()[0].id).toBe(cachedId);
    expect(reopened.loadProject(project.id).params.model).toBe('nai-diffusion-5-full');
    reopened.close();
  } finally {
    await commands.close();
    await service.close();
    database.close();
    await fs.rm(directory, { recursive: true, force: true });
  }
}, 20000);
