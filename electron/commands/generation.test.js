import '../fixtures/databaseTestBudget.js';
import { it, expect, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createCommands } from './index.js';
import { openDatabase } from '../database.js';
import { openPreferences } from '../preferences.js';
import { readWorkbenchImage } from '../workbench.js';
import { startFakeNovelAI } from '../fixtures/novelAIService.js';
import { createPromptStructure } from '../../src/lib/promptStructure.js';
import { parsePrompt } from '../../src/lib/prompt.js';

it('runs generation through the command boundary with agent confirmation and version persistence', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-generation-commands-'));
  const database = await openDatabase(root),
    service = await startFakeNovelAI();
  const preferences = openPreferences(root, {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(s),
    decryptString: (b) => b.toString(),
  });
  const raw = {
    model_name: 'nai-diffusion-5-full',
    prompt: 'rain, cloud',
    uc: 'lowres',
    steps: 28,
    width: 832,
    height: 1216,
    sampler: 'k_euler_ancestral',
    scale: 5,
  };
  const metadata = {
    prompt_raw: raw.prompt,
    negative_prompt: raw.uc,
    model: raw.model_name,
    width: 832,
    height: 1216,
    steps: 28,
    seed: '1',
    sampler: raw.sampler,
    guidance: 5,
    extra_json: JSON.stringify({ parsed: raw }),
  };
  const project = {
    id: 'synthetic',
    name: 'Synthetic',
    image_path: '/synthetic.png',
    thumbnail_path: '',
    metadata,
    tags: parsePrompt(raw.prompt),
    prompt_structure: createPromptStructure(metadata),
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  let count = 0;
  const terminalJobs = new Map();
  const waiters = new Map();
  const completed = (id) =>
    terminalJobs.has(id)
      ? Promise.resolve(terminalJobs.get(id))
      : new Promise((resolve) => waiters.set(id, resolve));
  const commands = await createCommands({
    directory: root,
    version: 'test',
    database,
    preferences,
    generationBaseUrl: service.url,
    busy: () => false,
    emit: (event) => {
      if (event.type === 'generation') {
        for (const job of event.data.jobs) {
          if (!['completed', 'failed'].includes(job.state)) continue;
          terminalJobs.set(job.id, job);
          waiters.get(job.id)?.(job);
          waiters.delete(job.id);
        }
      }
    },
    readImage: async () => project,
    readSource: async () => project,
    importImage: async (file) => {
      const image = {
        ...project,
        id: `image-${++count}`,
        image_path: file,
        tags: parsePrompt(raw.prompt),
        prompt_structure: createPromptStructure(metadata),
      };
      database.insertProject(image);
      return image;
    },
  });
  const call = async (name, input = {}, source = 'agent') => {
    const r = await commands.dispatch(name, input, source);
    if (!r.ok) throw Error(r.error.message);
    return r.data;
  };
  try {
    const loadCards = vi.spyOn(database, 'loadLibraryCards');
    expect(await call('trash.detached', {}, 'ui')).toEqual({ items: [] });
    expect(loadCards).not.toHaveBeenCalled();
    loadCards.mockRestore();
    await expect(call('account.save', { token: 'wrong' }, 'ui')).rejects.toThrow('保存失败');
    expect(preferences.generationSettings().hasToken).toBe(false);
    await call('account.save', { token: 'acceptance-token' }, 'ui');
    const opened = await call('workbench.open', { path: '/synthetic.png' }),
      tabId = opened.tab.id;
    await Promise.all([
      call('version.list', { tabId }, 'ui'),
      call('version.list', { tabId }, 'ui'),
      call('prompt.set', { tabId, scope: 'base:prompt', text: 'rain, snow' }, 'ui'),
    ]);
    expect((await call('workbench.get', { tabId })).tab.project.metadata.prompt_raw).toBe(
      'rain, snow',
    );
    const pending = await call('generate.start', { tabId, count: 2 });
    expect(pending.state).toBe('pending');
    expect(service.state.requests).toHaveLength(0);
    for (const name of [
      'generate.confirm',
      'generate.cancel',
      'generate.stop',
      'account.get',
      'settings.generation.save',
    ])
      expect((await commands.dispatch(name, {}, 'agent')).error.code).toBe('forbidden');
    await call('generate.confirm', { ids: [pending.id] }, 'ui');
    // Await the real queue completion event, not a one-second polling budget.
    const finished = await completed(pending.id);
    expect(finished.error || finished.state).toBe('completed');
    expect((await call('generate.status', { id: pending.id })).jobs[0].state).toBe('completed');
    expect(service.state.requests).toHaveLength(2);
    const usage = await call('usage.summary', { range: 'today' });
    expect(usage).toMatchObject({
      images: 2,
      requests: 2,
      agent: { images: 2 },
      byOperation: { generate: { images: 2 } },
    });
    expect((await call('generate.status')).settings.spentToday).toBe(usage.anlas);
    expect((await call('usage.daily', { days: 1 })).items[0].images).toBe(2);
    expect(service.state.maxActive).toBe(1);
    const tree = await call('version.list', { tabId });
    expect(tree.versions).toHaveLength(2);
    expect(tree.versions[1].source).toBe('agent');
    expect(tree.versions[1].images).toHaveLength(2);
    expect((await call('workbench.get', { tabId })).tab.project.image_path).toBe('/synthetic.png');
    await call(
      'settings.generation.save',
      { agentMode: 'direct', limitEnabled: true, dailyLimit: 0 },
      'ui',
    );
    service.state.tier = 0;
    await call('account.refresh', {}, 'ui');
    const capped = await call('generate.start', { tabId, count: 1 });
    expect(capped.state).toBe('pending');
    await call('generate.cancel', { ids: [capped.id] }, 'ui');
    await call(
      'account.relay.save',
      { baseUrl: service.url + '/v1', key: 'acceptance-token' },
      'ui',
    );
    await call('account.connection.save', { connection: 'relay' }, 'ui');
    const relayTest = await call('account.relay.test', {}, 'ui');
    expect(relayTest.ok).toBe(true);
    expect(relayTest.models).toContain('nai-diffusion-5-full');
    const estimate = await call('generate.estimate', { tabId, count: 1 });
    expect(estimate).toMatchObject({ anlas: 0, perImage: 0, free: false, count: 1, relay: true });
    await call('settings.generation.save', { dailyImageLimit: 1 }, 'ui');
    const relayJob = await call('generate.start', { tabId, count: 1 });
    const relayFinished = await completed(relayJob.id);
    expect(relayFinished.error || relayFinished.state).toBe('completed');
    expect((await call('generate.status', { id: relayJob.id })).jobs[0].state).toBe('completed');
    expect((await call('account.get', {}, 'ui')).settings.spentImagesToday).toBe(1);
    expect(await call('usage.summary')).toMatchObject({
      images: 1,
      anlas: null,
      connection: 'relay',
    });
    await expect(call('generate.start', { tabId, count: 1 })).rejects.toThrow('每日张数上限');
    await call('account.connection.save', { connection: 'official' }, 'ui');
    expect((await call('account.get', {}, 'ui')).settings.hasToken).toBe(true);
  } finally {
    await commands.close();
    await service.close();
    database.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

it('returns null models through the relay command when all model lists are unreadable', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-relay-models-'));
  const database = await openDatabase(root);
  const preferences = openPreferences(root, {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(value),
    decryptString: (value) => value.toString(),
  });
  let commands;
  try {
    commands = await createCommands({
      directory: root,
      version: 'test',
      database,
      preferences,
      fetcher: async () => Response.json({ error: 'File not found' }),
      busy: () => false,
      emit: () => {},
    });
    const input = { baseUrl: 'https://example.com/novelai', key: 'synthetic-key' };
    expect((await commands.dispatch('account.relay.save', input, 'ui')).ok).toBe(true);
    expect((await commands.dispatch('account.relay.test', {}, 'ui')).data).toEqual({
      ok: true,
      models: null,
      other: [],
    });
    expect(preferences.generationSettings().relay.models).toBeNull();
    const relay = async (operation, args) => {
      const result = await commands.dispatch('account.relay.' + operation, args, 'ui');
      if (!result.ok) throw Error(result.error.message);
      return result.data.settings.relay;
    };
    const first = preferences.generationSettings().relay.slot;
    const second = (await relay('save', { baseUrl: 'https://second.invalid', key: 'second-key' }))
      .slot;
    expect(first).toMatch(/^custom:/);
    expect(second).not.toBe(first);
    expect(preferences.relayKey()).toBe('second-key');
    expect((await relay('switch', { slot: first })).baseUrl).toBe(input.baseUrl);
    expect(preferences.relayKey()).toBe(input.key);
    const changed = { baseUrl: 'https://changed.invalid' };
    expect((await relay('save', { ...changed, slot: first })).slots).toHaveLength(2);
    expect((await relay('save', changed)).slot).toBe(first);
    const preset = await relay('save', {
      baseUrl: 'https://api.chr1.com',
      key: 'preset-key',
      slot: first,
    });
    expect(preset.slot).toBe('chr1');
    expect(preset.slots).toContainEqual(
      expect.objectContaining({ id: first, ...changed, custom: true, name: '' }),
    );
    for (const name of ['  Station  ', '']) {
      const renamed = await relay('rename', { slot: first, name });
      expect(renamed.slots.find((s) => s.id === first).name).toBe(name.trim());
    }
    for (const operation of ['remove', 'rename']) {
      const args = { slot: 'chr1', ...(operation === 'rename' ? { name: 'Preset' } : {}) };
      expect(await commands.dispatch('account.relay.' + operation, args, 'ui')).toMatchObject({
        ok: false,
        error: { code: 'invalid_input' },
      });
      expect(await commands.dispatch('account.relay.' + operation, args, 'agent')).toMatchObject({
        ok: false,
        error: { code: 'forbidden' },
      });
    }
    await relay('switch', { slot: second });
    await expect(relay('remove', { slot: second })).rejects.toThrow('先切到别的中转站再删除');
    expect((await relay('remove', { slot: first })).slots.map((s) => s.id)).not.toContain(first);
    expect(preferences.relayKey(first)).toBe('');
  } finally {
    await commands?.close();
    database.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
it('switches independent relay keys through commands, preserves cached models on failure, and sends the selected key', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-relay-switch-'));
  const database = await openDatabase(root),
    service = await startFakeNovelAI();
  const preferences = openPreferences(root, {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(s),
    decryptString: (b) => b.toString(),
  });
  const { relayFixtureUrl } = await import('../fixtures/novelAIService.js');
  let offline = false;
  const terminalJobs = new Map();
  const waiters = new Map();
  const completed = (id) =>
    terminalJobs.has(id)
      ? Promise.resolve(terminalJobs.get(id))
      : new Promise((resolve) => waiters.set(id, resolve));
  const commands = await createCommands({
    directory: root,
    version: 'test',
    database,
    preferences,
    busy: () => false,
    emit: (event) => {
      if (event.type !== 'generation') return;
      for (const job of event.data.jobs) {
        if (!['completed', 'failed'].includes(job.state)) continue;
        terminalJobs.set(job.id, job);
        waiters.get(job.id)?.(job);
        waiters.delete(job.id);
      }
    },
    importImage: async (file) => {
      const image = await readWorkbenchImage(file);
      database.insertProject(image);
      return image;
    },
    fetcher: (url, options) => {
      if (offline) throw Error('offline');
      return fetch(relayFixtureUrl(url, service.url), options);
    },
  });
  const call = async (name, input = {}) => {
    const r = await commands.dispatch(name, input, 'ui');
    if (!r.ok) throw Error(r.error.message);
    return r.data;
  };
  try {
    await expect(call('account.relay.save', { baseUrl: 'https://api.chr1.com' })).rejects.toThrow(
      '先填 Key',
    );
    await expect(call('account.relay.switch', { slot: 'chr1' })).rejects.toThrow('还没有保存 Key');
    for (const [baseUrl, key] of [
      ['https://api.chr1.com', 'acceptance-token'],
      ['https://api.hamubox.com/v1/novelai', 'acceptance-token-second'],
    ])
      await call('account.relay.save', { baseUrl, key });
    await call('account.relay.save', { baseUrl: 'https://api.chr1.com' });
    expect(preferences.relayKey()).toBe('acceptance-token');
    await call('account.connection.save', { connection: 'relay' });
    const opened = await call('workbench.new', { width: 64, height: 64 });
    for (const [slot, key] of [
      ['hamubox', 'acceptance-token-second'],
      ['chr1', 'acceptance-token'],
    ]) {
      await call('account.relay.switch', { slot });
      const job = await call('generate.start', { tabId: opened.tab.id, count: 1 });
      await expect(call('account.relay.switch', { slot: 'custom' })).rejects.toThrow('等生成完成');
      // Generation includes disk writes; assert the terminal event, not elapsed time.
      const finished = await completed(job.id);
      expect(finished.error || finished.state).toBe('completed');
      expect((await call('generate.status', { id: job.id })).jobs[0].state).toBe('completed');
      expect(service.state.requestKeys.at(-1)).toBe(`Bearer ${key}`);
      await expect.poll(() => preferences.generationSettings().relay.lastQuota).toBe(0.8);
      expect(await call('usage.summary')).toMatchObject({ images: 1, quota: 0.8 });
      expect((await call('usage.daily', { days: 1 })).items[0].quota).toBe(0.8);
    }
    offline = true;
    const switched = await call('account.relay.switch', { slot: 'hamubox' });
    expect(switched.settings.relay).toMatchObject({
      slot: 'hamubox',
      models: ['nai-diffusion-5-full', 'nai-diffusion-4-5-full', 'nai-diffusion-5-full-inpainting'],
    });
    for (const name of ['account.relay.switch', 'account.relay.usage'])
      expect((await commands.dispatch(name, {}, 'agent')).error.code).toBe('forbidden');
  } finally {
    await commands.close();
    await service.close();
    database.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
