import '../fixtures/databaseTestBudget.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createCommands } from './index.js';
import { openDatabase } from '../database.js';
import { openPreferences } from '../preferences.js';
import { readWorkbenchImage } from '../workbench.js';
import { startFakeNovelAI } from '../fixtures/novelAIService.js';

describe('Agent queue control', () => {
  let directory, database, service, commands, services, tabId;
  const call = async (name, input = {}, source = 'agent') => {
    const r = await commands.dispatch(name, input, source);
    if (!r.ok) throw Error(r.error.message);
    return r.data;
  };
  const ui = (name, input) => call(name, input, 'ui');
  const allow = (enabled) => ui('settings.generation.save', { agentQueueControl: enabled });
  const job = async (id) => (await call('generate.status', { id })).jobs[0];
  const start = (count, source) => call('generate.start', { tabId, count }, source);
  const assertDisabled = async () => {
    for (const [name, input] of [
      ['generate.pause', {}],
      ['generate.resume', {}],
      ['generate.cancel', { ids: ['missing'] }],
      ['generate.stop', { id: 'missing' }],
    ]) {
      expect(await commands.dispatch(name, input, 'agent')).toMatchObject({
        ok: false,
        error: {
          code: 'forbidden',
          message: 'Agent 管理队列未开启：请在「设置 → Agent」中打开「允许 Agent 管理队列」',
        },
      });
    }
  };
  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-queue-control-'));
    database = await openDatabase(directory);
    service = await startFakeNovelAI();
    const preferences = openPreferences(directory, {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(s),
      decryptString: (b) => b.toString(),
    });
    services = {
      directory,
      database,
      preferences,
      generationBaseUrl: service.url,
      busy: () => false,
      importImage: async (file) => {
        const image = await readWorkbenchImage(file);
        database.insertProject(image);
        return image;
      },
    };
    commands = await createCommands(services);
    await ui('account.save', { token: 'acceptance-token' });
    tabId = (await ui('workbench.new', { width: 64, height: 64 })).tab.id;
  });
  afterEach(async () => {
    service.state.resume?.();
    await commands.close();
    await service.close();
    database.close();
    await fs.rm(directory, { recursive: true, force: true });
  });

  it('requires current UI permission, cancels actual jobs atomically and preserves undo', async () => {
    expect(await call('generate.status')).toMatchObject({
      agentControl: null,
      settings: { agentQueueControl: false },
    });
    await assertDisabled();
    expect(
      await commands.dispatch('settings.generation.save', { agentQueueControl: true }, 'agent'),
    ).toMatchObject({ error: { code: 'forbidden' } });
    await allow(true);
    expect((await call('generate.status')).settings.agentQueueControl).toBe(true);
    expect((await ui('generate.pause')).agentControl).toBeNull();
    const queued = await start(1, 'ui');
    const pending = await start(1, 'agent');
    expect(pending.state).toBe('pending');
    await expect(call('generate.cancel', { ids: [queued.id, 'missing'] })).rejects.toThrow(
      '生成任务不存在',
    );
    expect((await job(queued.id)).state).toBe('queued');
    const canceled = await call('generate.cancel', { ids: [queued.id, queued.id, pending.id] });
    expect(canceled.undo.map((j) => j.id)).toEqual([queued.id, pending.id]);
    expect(canceled.agentControl).toMatchObject({
      action: 'cancel',
      jobIds: [queued.id, pending.id],
    });
    expect(new Date(canceled.agentControl.at).toISOString()).toBe(canceled.agentControl.at);
    for (const id of [queued.id, pending.id])
      expect(canceled.jobs.find((j) => j.id === id)).toMatchObject({
        state: 'canceled',
        endedBy: 'agent',
      });
    expect((await call('generate.cancel', { ids: [queued.id] })).agentControl).toEqual(
      canceled.agentControl,
    );
    const restored = await ui('generate.restore', { id: queued.id });
    expect(restored.agentControl).toEqual(canceled.agentControl);
    expect(await job(queued.id)).toMatchObject({ state: 'queued', source: 'user' });
    expect(await job(queued.id)).not.toHaveProperty('endedBy');
    const userCancel = await ui('generate.cancel', { ids: [queued.id] });
    expect(userCancel.agentControl).toEqual(canceled.agentControl);
    expect(await job(queued.id)).not.toHaveProperty('endedBy');
    expect((await call('generate.pause')).agentControl.id).not.toBe(canceled.agentControl.id);
    for (const [name, input] of [
      ['confirm', { ids: [pending.id] }],
      ['set-count', { id: queued.id, count: 2 }],
      ['skip', { id: queued.id }],
      ['defer', { id: queued.id, deferred: true }],
      ['move', { id: queued.id }],
      ['restore', { id: queued.id }],
      ['retry', { id: pending.id }],
    ])
      expect(await commands.dispatch('generate.' + name, input, 'agent')).toMatchObject({
        error: { code: 'forbidden' },
      });
    // The renderer can finish preparing an Agent request after the user revokes access.
    services.prepareUI = async () => {
      delete services.prepareUI;
      await allow(false);
    };
    expect(await commands.dispatch('generate.resume', {}, 'agent')).toMatchObject({
      error: { code: 'forbidden' },
    });
    expect((await call('generate.status')).paused).toBe(true);
    await assertDisabled();
  });

  it('resumes restored user work under its original spending rules and stops after the in-flight image', async () => {
    await allow(true);
    expect(await call('generate.pause')).toMatchObject({
      paused: true,
      agentControl: { action: 'pause', jobIds: [] },
    });
    service.state.tier = 0;
    await ui('account.refresh');
    await ui('settings.generation.save', {
      agentMode: 'direct',
      limitEnabled: true,
      dailyLimit: 0,
    });
    const capped = await start(1, 'agent');
    expect(capped).toMatchObject({ state: 'pending', limitReached: true });
    await call('generate.cancel', { ids: [capped.id] });
    const queued = await start(2, 'ui');
    await commands.close();
    commands = await createCommands(services);
    expect(await call('generate.status')).toMatchObject({
      paused: true,
      agentControl: null,
      settings: { agentQueueControl: true },
    });
    expect(await job(capped.id)).toMatchObject({ state: 'canceled', endedBy: 'agent' });
    service.state.holdAt = 1;
    const resumed = await call('generate.resume');
    expect(resumed).toMatchObject({
      paused: false,
      agentControl: { action: 'resume', jobIds: [] },
    });
    await service.waitForHold();
    expect((await call('generate.cancel', { ids: [queued.id] })).agentControl).toEqual(
      resumed.agentControl,
    );
    expect((await call('generate.stop', { id: queued.id })).agentControl).toMatchObject({
      action: 'stop',
      jobIds: [queued.id],
    });
    service.state.resume();
    await expect
      .poll(async () => (await job(queued.id)).state, { timeout: 10000 })
      .toBe('canceled');
    expect(await job(queued.id)).toMatchObject({ endedBy: 'agent', completed: 1 });
    expect(service.state.requests).toHaveLength(1);
    await call('generate.pause');
    const next = await start(1, 'ui');
    await call('generate.resume');
    await expect.poll(async () => (await job(next.id)).state, { timeout: 10000 }).toBe('completed');
    expect(service.state.requests).toHaveLength(2);
  });
});
