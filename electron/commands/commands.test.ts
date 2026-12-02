import { openPreferences } from '../preferences.js';
import { WorkbenchConnection } from '../../src/lib/workbenchConnection';
import type { InvokeCommand } from '../../src/shared/commands';
import '../fixtures/databaseTestBudget.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import { createCommands } from './index.js';
import { commandRegistry, validateCommand } from './registry.js';
import { openCommandSession, mergeSession } from './session.js';
import { openDatabase } from '../database.js';
import { createWorkbenchTab, serializeWorkbenchSession } from '../../src/lib/workbenchSession.js';
import {
  createPromptStructure,
  syncProjectPromptMetadata,
  promptSnapshot,
} from '../../src/lib/promptStructure.js';
import { parsePrompt } from '../../src/lib/prompt.js';
import type { ImageProject } from '../../src/shared/types';
import type { CommandSession, WorkbenchCommandEvent } from '../../src/shared/commands';

const roots: string[] = [];
const databases: Awaited<ReturnType<typeof openDatabase>>[] = [];
afterEach(async () => {
  for (const db of databases.splice(0)) db.close();
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});
async function temporary() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nai-commands-'));
  roots.push(root);
  return root;
}
function fixture(): ImageProject {
  const metadata = {
    prompt_raw: 'blue hair, standing\n\nA traveler is waiting beside the quiet window.',
    negative_prompt: 'lowres',
    model: 'synthetic',
    seed: '1',
    width: 64,
    height: 64,
    steps: 28,
    sampler: '',
    guidance: 6,
    generation_mode: 'text_to_image' as const,
  };
  return syncProjectPromptMetadata({
    id: 'synthetic-image',
    name: 'Synthetic',
    image_path: '/synthetic.png',
    thumbnail_path: '',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    metadata,
    prompt_structure: createPromptStructure(metadata),
    tags: parsePrompt(metadata.prompt_raw),
  }) as ImageProject;
}
async function setup(withPreferences = false) {
  const directory = await temporary(),
    database = await openDatabase(path.join(directory, 'data'));
  databases.push(database);
  database.insertProject(fixture());
  database.createCollection({ id: 'collection', name: 'Synthetic collection', kind: 'manual' });
  const events: WorkbenchCommandEvent[] = [];
  let busy = false;
  const commands = await createCommands({
    directory,
    version: 'test',
    database,
    preferences: withPreferences
      ? openPreferences(directory, {
          isEncryptionAvailable: () => true,
          encryptString: (value: string) => Buffer.from(value),
          decryptString: (value: Buffer) => value.toString(),
        })
      : undefined,
    busy: () => busy,
    readImage: async () => database.enrichProjectTags(fixture()),
    readSource: async () => database.enrichProjectTags(fixture()),
    importImage: async (_path, draft) =>
      draft ? database.saveProjectPrompt('synthetic-image', draft) : fixture(),
    emit: (event) => {
      if (event.type === 'workbench') events.push(event);
    },
  });
  const call = async (name: string, input: unknown = {}, origin: 'ui' | 'agent' = 'agent') => {
    const result = await commands.dispatch(name, input, origin);
    if (!result.ok) throw Error(JSON.stringify(result.error));
    return result.data as any;
  };
  return {
    ...commands,
    call,
    directory,
    database,
    events,
    setBusy: (value: boolean) => {
      busy = value;
    },
  };
}

describe('command contract', () => {
  it('returns forbidden for secret.copy from CLI without invoking the clipboard handler', async () => {
    const commands = await setup();
    try {
      expect(
        await commands.dispatch('secret.copy', { kind: 'novelai-token' }, 'agent'),
      ).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    } finally {
      await commands.close();
    }
  });
  it('keeps sensitive command families UI-only', () => {
    for (const [name, definition] of Object.entries(commandRegistry)) {
      if (/^(settings\.|trash\.|ai\.|agent\.)/.test(name) || name === 'dictionary.remove') {
        expect(definition.uiOnly, name).toBe(true);
        try {
          validateCommand(name, {}, 'agent');
          throw Error('Command unexpectedly allowed');
        } catch (error) {
          expect(error).toMatchObject({ code: 'forbidden' });
        }
      }
    }
  });
  it('allows reversible material, library and collection operations through the Agent registry', () => {
    for (const [name, input] of [
      ['material.rename', { id: 'm', name: 'new' }],
      ['material.meta', { id: 'm', labels: ['label'] }],
      ['material.delete', { id: 'm' }],
      ['vibe.rename', { id: 'v', name: 'new' }],
      ['vibe.delete', { id: 'v' }],
      ['material.trash.list', {}],
      ['material.restore', { ids: ['m'] }],
      ['collection.create', { collection: { name: 'new' } }],
      ['collection.update', { id: 'c', patch: { name: 'new' } }],
      ['library.restore', { ids: ['image'] }],
    ] as const)
      expect(validateCommand(name, input, 'agent')).toBe(name);
    for (const name of [
      'material.trash.delete-permanently',
      'trash.delete-permanently',
      'work.discard-detached',
      'collection.delete',
      'material.update',
      'vibe.import',
    ])
      expect(() => validateCommand(name, {}, 'agent')).toThrow(
        expect.objectContaining({ code: 'forbidden' }),
      );
  });

  it('creates and updates a smart collection through Agent commands', async () => {
    const app = await setup();
    try {
      const { collection } = await app.call('collection.create', {
        collection: { kind: 'smart', name: 'Test rules', filters: { query: 'first' } },
      });
      const patch = { name: 'Updated rules', filters: { query: 'second' } };
      expect(await app.call('collection.update', { id: collection.id, patch })).toMatchObject({
        ok: true,
        collection: { id: collection.id, ...patch },
      });
      expect(await app.dispatch('collection.delete', { id: collection.id }, 'agent')).toMatchObject(
        { ok: false, error: { code: 'forbidden' } },
      );
    } finally {
      await app.close();
    }
  });

  it('preserves trashed material content and ordering across restart, and purges only eligible rows', async () => {
    const app = await setup();
    const db = app.database;
    const value = {
      kind: 'block',
      name: 'Synthetic',
      blocks: [],
      examples: ['synthetic-image'],
      cover: 'synthetic-image',
      labels: ['fixture'],
    };
    const first = db.materials.save(value);
    const { id } = db.materials.save({ ...value, name: 'Second' });
    const last = db.materials.save({ ...value, name: 'Third' });
    db.materials.used(id);
    const before = db.materials.list();
    try {
      await app.call('material.delete', { id });
      expect((await app.call('material.list')).items).toEqual([last, first]);
      expect((await app.call('material.trash.list')).items).toEqual([
        expect.objectContaining({ id, deletedBy: 'agent', material: before[1] }),
      ]);
      for (const [name, input] of [
        ['material.insert', { id, tabId: 'test' }],
        ['material.rename', { id, name: 'new' }],
        ['material.meta', { id, labels: [] }],
      ] as const)
        expect(await app.dispatch(name, input, 'agent')).toMatchObject({
          error: { code: 'not_found' },
        });
      expect(await app.dispatch('material.update', { id, text: 'new' }, 'ui')).toMatchObject({
        error: { code: 'not_found' },
      });
      expect(() => db.materials.used(id)).toThrow(expect.objectContaining({ code: 'not_found' }));
      expect(
        await app.dispatch('material.restore', { ids: ['missing', id] }, 'agent'),
      ).toMatchObject({ data: { items: [{ id, kind: 'block', name: 'Second' }] } });
      expect(db.materials.list()).toEqual(before);
      expect(await app.dispatch('material.restore', { ids: [id] }, 'agent')).toMatchObject({
        error: { code: 'not_found' },
      });
      db.materials.trash(id, 'ui');
      db.materials.trash(first.id, 'ui');
      const purge = (input: object) =>
        app.dispatch('material.trash.delete-permanently', input, 'ui');
      expect(await app.dispatch('material.trash.delete-permanently', {}, 'agent')).toMatchObject({
        error: { code: 'forbidden' },
      });
      expect(await purge({ ids: [] })).toMatchObject({ data: { deleted: 0 } });
      expect(await purge({ ids: [id, last.id] })).toMatchObject({ data: { deleted: 1 } });
      expect(db.materials.getAny(id)).toBeUndefined();
      expect(db.materials.trashList()[0].id).toBe(first.id);
      expect(await purge({})).toMatchObject({ data: { deleted: 1 } });
      expect(db.materials.getAny(first.id)).toBeUndefined();
      expect(db.materials.get(last.id)).toEqual(last);
      db.materials.trash(last.id, 'agent');
    } finally {
      await app.close();
    }
    db.close();
    const reopened = await openDatabase(path.join(app.directory, 'data'));
    databases.push(reopened);
    expect(reopened.materials.get(last.id)).toBeUndefined();
    expect(reopened.materials.trashList()).toMatchObject([
      { id: last.id, deletedBy: 'agent', material: last },
    ]);
  });

  it('passes the UI caller to native handlers but refuses the same handler to agents', async () => {
    const directory = await temporary();
    const database = await openDatabase(path.join(directory, 'data'));
    databases.push(database);
    const calls: unknown[] = [];
    const commands = await createCommands({
      directory,
      version: 'test',
      database,
      busy: () => false,
      readImage: async () => fixture(),
      readSource: async () => fixture(),
      importImage: async () => fixture(),
      handlers: {
        'settings.ai.get': (_input, caller) => {
          calls.push(caller);
          return {
            baseUrl: '',
            model: '',
            hasApiKey: false,
            encryptionAvailable: true,
            provider: 'chatgpt' as const,
            chatgpt: {
              mode: 'official' as const,
              signedIn: false,
              email: null,
              model: '',
              introShown: false,
              quota: null,
              limited: null,
            },
          };
        },
      },
    });
    const sender = { id: 42 } as Electron.WebContents;
    expect(await commands.dispatch('settings.ai.get', {}, 'agent')).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
    expect(calls).toHaveLength(0);
    expect(await commands.dispatch('settings.ai.get', {}, 'ui', sender)).toMatchObject({
      ok: true,
    });
    expect(calls).toEqual([{ source: 'ui', sender }]);
  });
  it('ranks exact, prefix and whole-word suggestion matches first', async () => {
    const app = await setup();
    await app.call('dictionary.set-many', {
      entries: ['aqua zqxv', 'zqxvlike', 'pants under zqxv', 'zqxv lift', 'zqxv'].map((tag) => ({
        tag,
        translation: '测试',
      })),
      expectedRevision: (await app.call('app.status')).revision,
    });
    expect(
      (await app.call('dictionary.suggest', { query: 'zqxv' })).items.map(
        (item: { tag: string }) => item.tag,
      ),
    ).toEqual(['zqxv', 'zqxvlike', 'zqxv lift', 'aqua zqxv', 'pants under zqxv']);
  });
  it('validates nested batches before applying any changes and rejects stale revisions', async () => {
    const app = await setup();
    const initial = (await app.call('app.status')).revision;
    for (const entries of [
      [],
      [{ tag: 'synthetic' }],
      [{ tag: 'synthetic', category: 'invalid' }],
      [{ tag: 'synthetic', translation: '译文', extra: true }],
    ]) {
      expect(await app.dispatch('dictionary.set-many', { entries })).toMatchObject({
        ok: false,
        error: { code: 'invalid_input' },
      });
    }
    const changed = await app.call('dictionary.set-many', {
      entries: [{ tag: 'synthetic', translation: '测试', category: 'Body' }],
      expectedRevision: initial,
    });
    expect(changed.items[0]).toMatchObject({ translation: '测试', category: 'Body' });
    expect(
      await app.dispatch('dictionary.set-many', {
        entries: [{ tag: 'synthetic', translation: '失效' }],
        expectedRevision: initial,
      }),
    ).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(
      (await app.call('dictionary.list', { query: 'synthetic', all: true })).items[0].translation,
    ).toBe('测试');
    expect(
      (await app.call('dictionary.suggest', { query: 'synthetic' })).items[0].translation,
    ).toBe('测试');
    expect(await app.call('dictionary.suggest', { query: ' ' })).toEqual({ items: [] });
    expect(
      await app.dispatch('library.rename-many', {
        changes: [
          { id: 'synthetic-image', name: '新名称' },
          { id: 'missing', name: '不存在' },
        ],
      }),
    ).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect((await app.call('library.get', { id: 'synthetic-image' })).project.name).toBe(
      'Synthetic',
    );
    const renamed = await app.call('library.rename-many', {
      changes: [{ id: 'synthetic-image', name: '新名称' }],
      expectedRevision: changed.revision,
    });
    expect(renamed.previous[0].name).toBe('Synthetic');
    expect((await app.call('library.get', { id: 'synthetic-image' })).project.name).toBe('新名称');
    await app.call('library.rename-many', {
      changes: renamed.previous,
      expectedRevision: renamed.revision,
    });
    expect((await app.call('library.get', { id: 'synthetic-image' })).project.name).toBe(
      'Synthetic',
    );
  });
  for (const [name, definition] of Object.entries(commandRegistry))
    it(`${name} validates input before execution`, () => {
      for (const input of [{ unexpected: true }, null, []]) {
        try {
          validateCommand(name, input, 'ui');
          throw Error('Invalid input unexpectedly allowed');
        } catch (error) {
          expect(error).toMatchObject({ code: 'invalid_input' });
        }
      }
      if (definition.required?.length) expect(() => validateCommand(name, {}, 'ui')).toThrow();
      if (definition.uiOnly) expect(() => validateCommand(name, {}, 'agent')).toThrow(/仅供/);
    });
  it('executes workbench and prompt commands through the dispatcher and saves to the library', async () => {
    const app = await setup();
    expect((await app.call('app.status')).libraryCount).toBe(1);
    expect(
      (await app.call('image.read', { path: '/synthetic.png' })).document.scopes[0].blocks.length,
    ).toBe(2);
    const opened = await app.call('workbench.open', { path: '/synthetic.png' }),
      tabId = opened.tab.id;
    expect(
      (await app.call('workbench.open', { libraryId: 'synthetic-image' })).tab.source.type,
    ).toBe('library');
    expect((await app.call('workbench.list')).tabs).toHaveLength(2);
    let revision = opened.revision;
    const edit = async (name: string, input = {}) => {
      const result = await app.call(name, { tabId, expectedRevision: revision, ...input });
      revision = result.revision;
      return result;
    };
    await edit('prompt.set', {
      scope: 'base:prompt',
      text: 'blue hair, standing\n\nA traveler waits beside the quiet window.',
    });
    await edit('block.set-text', { scope: 'base:prompt', block: 0, text: 'blue hair, sitting' });
    await edit('block.set-type', { scope: 'base:prompt', block: 1, type: 'tags' });
    await edit('tag.add', { scope: 'base:prompt', block: 0, text: 'soft light', before: 1 });
    await edit('tag.set', {
      scope: 'base:prompt',
      block: 0,
      index: 0,
      text: 'red hair',
      weight: 1.25,
    });
    await edit('tag.remove', { scope: 'base:prompt', block: 0, index: 1 });
    let changed = await edit('character.add', { name: 'Synthetic character' });
    await edit('character.remove', {
      characterId: changed.tab.project.prompt_structure.characters[0].id,
    });
    expect((await app.call('prompt.copy', { tabId })).text).toContain('red hair');
    expect((await app.call('workbench.get', { tabId })).revision).toBe(revision);
    const saved = await app.call('workbench.save-to-library', {
      tabId,
      expectedRevision: revision,
    });
    expect(saved.project.metadata.prompt_raw).toContain('red hair');
    expect((await app.call('library.search', { query: 'red hair' })).total).toBe(1);
    expect((await app.call('library.get', { id: 'synthetic-image' })).project.tags[0].weight).toBe(
      1.25,
    );
    await app.call('workbench.close', { tabId, expectedRevision: saved.revision });
    expect((await app.call('workbench.list')).tabs).toHaveLength(1);
  });
  it('executes library, collection and dictionary commands through the dispatcher', async () => {
    const app = await setup();
    await app.call('library.import', { path: '/synthetic.png' });
    await app.call('library.rename', { id: 'synthetic-image', name: 'Renamed' });
    expect((await app.call('collection.list')).items.some((c: any) => c.id === 'collection')).toBe(
      true,
    );
    await app.call('collection.add', { collectionId: 'collection', ids: ['synthetic-image'] });
    expect((await app.call('library.search', { collectionId: 'collection' })).total).toBe(1);
    await app.call('collection.remove', { collectionId: 'collection', ids: ['synthetic-image'] });
    expect((await app.call('library.search', { collectionId: 'collection' })).total).toBe(0);
    await app.call('dictionary.set', { tag: 'red hair', translation: '红发', category: 'Body' });
    expect((await app.call('dictionary.lookup', { tags: ['red hair'] })).items[0].translation).toBe(
      '红发',
    );
    await app.call('dictionary.set', { tag: 'red hair', translation: '' });
    expect((await app.call('dictionary.lookup', { tags: ['red hair'] })).items[0].translation).toBe(
      '',
    );
    await app.call('library.trash', { ids: ['synthetic-image'] });
    expect((await app.call('library.search', { view: 'trash' })).total).toBe(1);
    expect((await app.call('library.search', {})).total).toBe(0);
  });
  it('rejects stale revisions, invalid targets and forbidden capabilities without mutation', async () => {
    const app = await setup();
    const opened = await app.call('workbench.open', { path: '/synthetic.png' });
    const tabId = opened.tab.id;
    await app.call('tag.set', {
      tabId,
      scope: 'base:prompt',
      block: 0,
      index: 0,
      text: 'green hair',
      expectedRevision: 0,
    });
    const before = app.store.get();
    const conflict = await app.dispatch('tag.set', {
      tabId,
      scope: 'base:prompt',
      block: 0,
      index: 0,
      text: 'lost',
      expectedRevision: 0,
    });
    expect(conflict).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(
      await app.dispatch('tag.set', { tabId, scope: 'missing', block: 0, index: 0, text: 'lost' }),
    ).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(
      await app.dispatch('tag.set', {
        tabId,
        scope: 'base:prompt',
        block: 0,
        index: 0,
        weight: NaN,
      }),
    ).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    for (const name of [
      'library.delete',
      'library.permanent-delete',
      'trash.empty',
      'settings.set',
      'preferences.get',
      'keys.read',
      'keys.set',
      'generation.create',
      'workbench.commit',
      'workbench.undo',
    ])
      expect(await app.dispatch(name, {})).toMatchObject({
        ok: false,
        error: { code: 'forbidden' },
      });
    app.setBusy(true);
    expect(await app.dispatch('workbench.close', { tabId })).toMatchObject({
      ok: false,
      error: { code: 'app_busy' },
    });
    expect(app.store.get()).toEqual(before);
  });
  it('protects the actively edited block while permitting another block and supports undo', async () => {
    const app = await setup();
    const {
      tab: { id: tabId },
    } = await app.call('workbench.open', { path: '/synthetic.png' });
    await app.call(
      'workbench.editing',
      { targets: [{ tabId, scope: 'base:prompt', block: 0 }] },
      'ui',
    );
    expect(
      await app.dispatch('tag.remove', { tabId, scope: 'base:prompt', block: 0, index: 0 }),
    ).toMatchObject({ ok: false, error: { code: 'conflict' } });
    const before = app.store.get().tabs[0].project;
    await app.call('block.set-text', {
      tabId,
      scope: 'base:prompt',
      block: 1,
      text: 'Another synthetic paragraph.',
    });
    const undoId = app.events.at(-1)!.undoId;
    await app.call('workbench.undo', { undoId }, 'ui');
    expect(app.store.get().tabs[0].project).toEqual(before);
  });
  it('persists confirmed commands across reopen and refuses stale UI replacement', async () => {
    const app = await setup();
    await app.call('workbench.open', { path: '/synthetic.png' });
    const base = app.store.get(),
      next = structuredClone(base);
    next.tabs[0].project!.name = 'local';
    await app.call('tag.set', {
      tabId: base.tabs[0].id,
      scope: 'base:prompt',
      block: 0,
      index: 0,
      text: 'changed',
    });
    expect(() => mergeSession(app.store.get(), base, next)).toThrow(/新的修改/);
    const conflict = await app.dispatch('workbench.commit', { base, next }, 'ui');
    expect(conflict).toMatchObject({
      ok: false,
      error: {
        code: 'conflict',
        details: { session: app.store.get() },
      },
    });
    const undoId = app.events.at(-1)!.undoId;
    await app.call('workbench.commit', { base: app.store.get(), next }, 'ui');
    const undo = await app.dispatch('workbench.undo', { undoId }, 'ui');
    expect(undo).toMatchObject({
      ok: false,
      error: { code: 'conflict', message: '内容已有新的修改，请重新读取后再改' },
    });
    const reopened = await openCommandSession(app.directory, async () => fixture());
    expect(reopened.get().tabs[0].project?.name).toBe('local');
    expect(reopened.get().tabs[0].revision).toBe(2);
  });
});

describe('legacy workbench migration', () => {
  for (const version of [1, 2])
    it(`imports v${version} once, retaining exact old input and drafts`, async () => {
      const root = await temporary(),
        image = fixture(),
        tab = { ...createWorkbenchTab(image), revision: 0 };
      const session = { version: 2, tabs: [tab], activeTabId: tab.id } as CommandSession;
      const raw =
        version === 2
          ? serializeWorkbenchSession(session)
          : JSON.stringify({
              sourcePath: '/synthetic.png',
              draft: promptSnapshot(image),
              updatedAt: image.updated_at,
            });
      const input = version === 2 ? { legacyV2: raw } : { legacyV1: raw };
      const store = await openCommandSession(root, async () => image);
      const migrated = await store.migrate(input);
      expect(migrated.tabs).toHaveLength(1);
      expect(migrated.tabs[0].project?.metadata.prompt_raw).toBe(image.metadata.prompt_raw);
      expect(
        JSON.parse(await fs.readFile(path.join(root, 'workbench-migration-backup.json'), 'utf8')),
      ).toEqual(input);
      await store.save({ version: 2, tabs: [], activeTabId: '' });
      expect((await store.migrate(input)).tabs).toHaveLength(0);
    });
  it('retains missing-file drafts and leaves malformed migration retryable', async () => {
    const root = await temporary(),
      store = await openCommandSession(root, async () => {
        throw Error('missing');
      });
    await expect(store.migrate({ legacyV2: 'not json' })).rejects.toThrow();
    const image = fixture();
    const raw = JSON.stringify({
      sourcePath: '/missing.png',
      draft: promptSnapshot(image),
      updatedAt: image.updated_at,
    });
    const migrated = await store.migrate({ legacyV1: raw });
    expect(migrated.tabs[0].error).toBeTruthy();
    expect(migrated.tabs[0].project?.metadata.prompt_raw).toContain('blue hair');
  });
});

describe('calendar import-day scope', () => {
  it('counts all, manual, smart and trash scopes without applying unrelated UI filters', async () => {
    const app = await setup();
    for (const [id, day, model] of [
      ['second', 2, 'other'],
      ['third', 2, 'synthetic'],
    ] as const)
      app.database.insertProject({
        ...fixture(),
        id,
        created_at: new Date(2026, 0, day, 12).toISOString(),
        metadata: { ...fixture().metadata, model },
      });
    app.database.createCollection({
      id: 'smart',
      name: 'Synthetic scope',
      kind: 'smart',
      filters: { models: ['synthetic'] },
    });
    await app.call('collection.add', { collectionId: 'collection', ids: ['second'] });
    const read = (collectionId?: string, view = 'all') =>
      app.call('library.import-days', { month: '2026-01', view, collectionId }, 'ui');
    expect((await read()).days).toEqual({ '2026-01-01': 1, '2026-01-02': 2 });
    expect((await read('collection')).days).toEqual({ '2026-01-02': 1 });
    expect((await read('smart')).days).toEqual({ '2026-01-01': 1, '2026-01-02': 1 });
    await app.call('library.trash', { ids: ['third'] });
    expect((await read()).days).toEqual({ '2026-01-01': 1, '2026-01-02': 1 });
    expect((await read(undefined, 'trash')).days).toEqual({ '2026-01-02': 1 });
    expect(
      (await app.dispatch('library.import-days', { month: '2026-01', query: 'unmatched' }, 'ui'))
        .ok,
    ).toBe(false);
  });
});

it('filters legacy prompt blocks only in suggestions and returns normalized writes', async () => {
  const app = await setup();
  const legacy = new DatabaseSync(app.database.filePath);
  if (process.platform === 'win32') legacy.exec('PRAGMA journal_mode=PERSIST');
  const entries = [
    ['synthetic, landscape', 'synthetic, landscape'],
    ['synthetic\nlandscape', 'synthetic\nlandscape'],
    ['synthetic\rlandscape', 'synthetic\rlandscape'],
    ['synthetic\uFF0Clandscape', 'synthetic\uFF0Clandscape'],
    ['synthetic display', 'synthetic, display'],
    ['synthetic valid', 'synthetic valid'],
  ];
  try {
    const insert = legacy.prepare(`INSERT INTO tag_dictionary
      (tag, display_tag, translation, category, has_translation, updated_at)
      VALUES (?, ?, 'legacy', 'Scene', 1, '2026-01-01')`);
    for (const [tag, display] of entries) insert.run(tag, display);
    const before = legacy.prepare('SELECT * FROM tag_dictionary ORDER BY tag').all();
    expect(
      (await app.call('dictionary.suggest', { query: 'synthetic' })).items.map(
        (item: { tag: string }) => item.tag,
      ),
    ).toEqual(['synthetic valid']);
    expect(
      (await app.call('dictionary.list', { query: 'synthetic', all: true })).items,
    ).toHaveLength(entries.length);
    expect(legacy.prepare('SELECT * FROM tag_dictionary ORDER BY tag').all()).toEqual(before);
    expect(
      (
        await app.call('dictionary.set', {
          tag: '1.85::synthetic coat::',
          translation: 'Synthetic translation',
        })
      ).items,
    ).toMatchObject([{ tag: 'synthetic coat' }]);
    expect(
      (
        await app.call('dictionary.set-many', {
          entries: [
            { tag: '{synthetic hat}', translation: 'Synthetic translation' },
            { tag: 'synthetic, rejected', translation: 'Synthetic translation' },
          ],
        })
      ).items,
    ).toMatchObject([{ tag: 'synthetic hat' }]);
    expect(
      (
        await app.call('dictionary.set', {
          tag: 'synthetic, rejected',
          translation: 'Synthetic translation',
        })
      ).items,
    ).toEqual([]);
  } finally {
    legacy.close();
    await app.close();
  }
});

describe('derived workbench state', () => {
  it.each(['nsfw', 'nude', 'remove', 'mark', 'words'])(
    'keeps saving after %s changes',
    async (kind) => {
      const app = await setup(true);
      await app.call('workbench.open', { path: '/synthetic.png' });
      const errors = vi.fn();
      const connection = new WorkbenchConnection(
        ((name, input) => app.dispatch(name, input, 'ui')) as InvokeCommand,
        () => {},
        errors,
      );
      const edit = async (text: string) => {
        connection.update((session) => ({
          ...session,
          tabs: session.tabs.map((tab) => ({
            ...tab,
            project: syncProjectPromptMetadata({
              ...tab.project!,
              prompt_structure: createPromptStructure({
                ...tab.project!.metadata,
                prompt_raw: text,
              }),
            }) as ImageProject,
          })),
        }));
        await connection.flush();
      };
      try {
        connection.hydrate(await app.call('workbench.session', {}, 'ui'));
        if (kind === 'remove') await edit('synthetic, nsfw');
        if (kind === 'mark' || kind === 'words') {
          if (kind === 'mark')
            await app.call('library.nsfw.mark', { ids: ['synthetic-image'], value: 'nsfw' }, 'ui');
          else await app.call('settings.blur.save', { settings: { words: ['standing'] } }, 'ui');
          // The renderer receives the recalculated state, while stored state is older.
          connection.receive({
            type: 'workbench',
            session: await app.call('workbench.session', {}, 'ui'),
            source: 'ui',
          });
        }
        const text = kind === 'nsfw' || kind === 'nude' ? `synthetic, ${kind}` : 'synthetic';
        await edit(text);
        await edit(`${text}, smile`);
        await edit(`${text}, smile, standing`);
        expect(app.store.get().tabs[0].project!.metadata.prompt_raw).toBe(
          `${text}, smile, standing`,
        );
        expect(app.store.get().tabs[0].project).not.toHaveProperty('nsfw');
        expect(errors).not.toHaveBeenCalled();
        const reopened = await openCommandSession(app.directory, async () => fixture());
        expect(reopened.get().tabs[0].project).toEqual(app.store.get().tabs[0].project);
      } finally {
        connection.dispose();
        await app.close();
      }
    },
  );
  it('ignores mismatched derived state when editing and closing but preserves real conflicts and rebase', async () => {
    const app = await setup();
    await app.call('workbench.open', { path: '/synthetic.png' });
    const base = await app.call('workbench.session', {}, 'ui');
    const current = structuredClone(base);
    delete current.tabs[0].project.nsfw;
    const next = structuredClone(base);
    next.tabs[0].project.name = 'local';
    expect(mergeSession(current, base, next).tabs[0].project?.name).toBe('local');
    expect(mergeSession(current, base, { ...base, tabs: [] }).tabs).toEqual([]);
    const results: boolean[] = [];
    const connection = new WorkbenchConnection(
      (async (name, input) => {
        const result = await app.dispatch(name, input, 'ui');
        if (name === 'workbench.commit') results.push(result.ok);
        return result;
      }) as InvokeCommand,
      () => {},
      vi.fn(),
    );
    connection.notify = vi.fn();
    try {
      connection.hydrate(base);
      await app.call('tag.set', {
        tabId: base.tabs[0].id,
        scope: 'base:prompt',
        block: 0,
        index: 0,
        text: 'agent',
      });
      connection.update(next);
      await connection.flush();
      expect(results).toEqual([false, true]);
      expect(app.store.get().tabs[0].project?.name).toBe('local');
      expect(connection.notify).toHaveBeenCalledOnce();
    } finally {
      connection.dispose();
      await app.close();
    }
  });
});

it('normalizes refreshed Vibe encodings while preserving user reference changes', async () => {
  const app = await setup();
  await app.call('workbench.open', { path: '/synthetic.png' });
  const current = app.store.get();
  const project = current.tabs[0].project!;
  project.params!.model = 'nai-diffusion-4-full';
  project.references!.vibes = [
    {
      id: 'reference',
      libraryId: 'cached',
      file: 'old',
      encoding: 'old',
      model: 'nai-diffusion-4-full',
      information: 1,
      strength: 0.6,
    },
  ] as any;
  app.database.vibeLibrary.save({
    id: 'cached',
    encodings: { v4full: { one: { encoding: 'fresh', params: { information_extracted: 1 } } } },
  });
  const base = structuredClone(current);
  base.tabs[0].project = app.database.vibeLibrary.refresh(base.tabs[0].project);
  const next = structuredClone(base);
  next.tabs[0].project!.name = 'edited';
  const merged = mergeSession(current, base, next, app.database.vibeLibrary.refresh);
  expect(merged.tabs[0].project!.references!.vibes[0].encoding).toBe('fresh');
  expect(merged.tabs[0].project!.name).toBe('edited');
  current.tabs[0].project!.references!.vibes[0].strength = 0.8;
  expect(() => mergeSession(current, base, next, app.database.vibeLibrary.refresh)).toThrow();
  await app.close();
});

it('sends one changed tab and preserves closed draft positions and selection across batches', async () => {
  const app = await setup();
  const tabs = ['a', 'b', 'c'].map((id) => ({
    ...createWorkbenchTab(fixture()),
    id,
    identity: id,
  }));
  await app.store.save({ version: 2, tabs, activeTabId: 'b' });
  await app.call('tag.set', {
    tabId: 'b',
    scope: 'base:prompt',
    block: 0,
    index: 0,
    text: 'draft',
  });
  await app.call('tag.set', {
    tabId: 'c',
    scope: 'base:prompt',
    block: 0,
    index: 0,
    text: 'other',
  });
  expect(app.events.at(-1)!.session.tabs.map((t) => t.id)).toEqual(['c']);
  const original = app.store.get();
  const invoke = vi.fn(async (name, input) => app.dispatch(name, input, 'ui'));
  const connection = new WorkbenchConnection(
    invoke as InvokeCommand,
    () => {},
    () => {},
  );
  connection.hydrate(original);
  connection.update((s) => ({
    ...s,
    tabs: s.tabs.map((t) => (t.id === 'b' ? { ...t, displayName: 'changed' } : t)),
  }));
  await connection.flush();
  expect(invoke.mock.calls[0][1].next.tabs.map((t: { id: string }) => t.id)).toEqual(['b']);
  const before = app.store.get();
  const first = await app.call('workbench.close-tabs', { tabIds: ['a', 'b'] }, 'ui');
  await app.call('workbench.close', { tabId: 'c' });
  await app.call('workbench.reopen', {}, 'ui');
  expect(app.store.get().tabs.map((t) => t.id)).toEqual(['c']);
  await app.call('workbench.reopen', { undoId: first.undoId }, 'ui');
  expect(app.store.get()).toEqual(before);
  await app.call('workbench.close', { tabId: 'b' });
  await app.store.save({
    ...before,
    tabs: [...before.tabs.filter((t) => t.id !== 'b'), { ...before.tabs[1], id: 'new-b' }],
  });
  await app.call('workbench.reopen', {}, 'ui');
  expect(app.store.get().activeTabId).toBe('new-b');
  expect(app.store.get().tabs).toHaveLength(3);
  connection.dispose();
  await app.close();
});

it('keeps empty works until eviction and clears retained works on exit', async () => {
  const app = await setup(true);
  let first, last;
  for (let i = 0; i < 21; i++) {
    const { tab } = await app.call('workbench.new', { width: 64, height: 64 }, 'ui');
    const batch = await app.call('workbench.close-tabs', { tabIds: [tab.id] }, 'ui');
    if (!i) first = { workId: tab.workId, undoId: batch.undoId };
    if (i === 19) expect(app.database.versions.work(first!.workId)).toBeTruthy();
    last = tab.workId;
  }
  expect(app.database.versions.work(first!.workId)).toBeFalsy();
  expect(await app.call('workbench.reopen', { undoId: first!.undoId }, 'ui')).toEqual({
    reopened: 0,
  });
  expect(app.database.versions.work(last)).toBeTruthy();
  await app.close();
  expect(app.database.versions.work(last)).toBeFalsy();
});

it('migrates v3, restores a portable v3 backup and writes only the edited tab row', async () => {
  const directory = await temporary();
  const tabs = ['a', 'b'].map((id) => ({ ...createWorkbenchTab(fixture()), id }));
  const legacy = {
    version: 3,
    revision: 4,
    migrated: true,
    session: { version: 2, activeTabId: 'a', tabs },
  };
  await fs.writeFile(path.join(directory, 'workbench-session.json'), JSON.stringify(legacy));
  const store = await openCommandSession(directory, async () => fixture());
  expect(store.get()).toMatchObject(legacy.session);
  expect(
    JSON.parse(
      await fs.readFile(path.join(directory, 'workbench-v3-migration-backup.json'), 'utf8'),
    ),
  ).toEqual(legacy);
  store.connectWriter();
  const db = new DatabaseSync(path.join(directory, 'workbench.sqlite'));
  try {
    db.exec(
      'CREATE TABLE writes(id); CREATE TRIGGER trace AFTER INSERT ON tabs BEGIN INSERT INTO writes VALUES(new.id); END',
    );
    const session = store.get();
    session.tabs[1].displayName = 'edited';
    await store.save(session);
    expect(db.prepare('SELECT id FROM writes').all()).toEqual([{ id: 'b' }]);
    db.exec(
      "CREATE TRIGGER fail_index BEFORE INSERT ON session BEGIN SELECT RAISE(ABORT,'synthetic write failure'); END",
    );
    const interrupted = store.get();
    interrupted.tabs[0].displayName = 'unconfirmed';
    await expect(store.save(interrupted)).rejects.toThrow('synthetic write failure');
    expect(store.get()).toEqual(session);
    expect((await openCommandSession(directory, async () => fixture())).get()).toEqual(session);
    db.exec('DROP TRIGGER fail_index');
    await store.restoreBackup(legacy);
    expect((await openCommandSession(directory, async () => fixture())).get()).toMatchObject(
      legacy.session,
    );
  } finally {
    db.close();
    store.closeWriter();
  }
});

it('counts non-start versions with the same visibility as the version panel', async () => {
  const app = await setup(true);
  try {
    const { tab } = await app.call('workbench.new', { width: 64, height: 64 }, 'ui');
    const root = (await app.call('version.list', { tabId: tab.id })).versions[0];
    app.database.versions.append({
      workId: tab.workId,
      parentId: root.id,
      project: root.project,
      source: 'agent',
      image: fixture(),
      seed: 1,
      versionId: undefined,
      operation: undefined,
      random: undefined,
      variant: undefined,
    });
    const list = (await app.call('version.list', { tabId: tab.id })).versions;
    const session = await app.call('workbench.session', {}, 'ui');
    expect(session.tabs[0].versionCount).toBe(1);
    expect(session.tabs[0].versionCount).toBe(
      list.filter((v: { isStart: boolean }) => !v.isStart).length,
    );
  } finally {
    await app.close();
  }
});
