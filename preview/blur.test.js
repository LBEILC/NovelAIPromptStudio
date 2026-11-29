import { expect, it, vi } from 'vitest';
import { maintenanceScenario } from './maintenance.mjs';
import { randomUUID } from 'node:crypto';
import { startServices } from './services.mjs';
import { createSession } from './session.mjs';
import { createPromptStructure } from '../src/lib/promptStructure.js';
import { parsePrompt } from '../src/lib/prompt.js';

it('runs blur commands and events through the preview adapter and real database', async () => {
  const services = await startServices([]),
    events = [];
  let session;
  try {
    session = await createSession(services, [], (event) => events.push(event), true);
    const metadata = { prompt_raw: 'nsfw', negative_prompt: '', extra_json: '{}' };
    session.database.insertProject({
      id: 'synthetic',
      name: 'Synthetic',
      metadata,
      tags: parsePrompt('nsfw'),
      prompt_structure: createPromptStructure(metadata),
    });
    expect((await session.call('library.cards')).find((c) => c.id === 'synthetic').nsfw.value).toBe(
      true,
    );
    await session.call('settings.blur.save', { settings: { mode: 'nsfw', quickAll: true } });
    expect(await session.call('settings.blur.get')).toMatchObject({ mode: 'nsfw', quickAll: true });
    expect(events.some((event) => event.type === 'blur')).toBe(true);
    await session.call('library.nsfw.mark', { ids: ['synthetic'], value: 'safe' });
    expect(events.at(-1)).toEqual({
      type: 'nsfw-changed',
      states: { synthetic: { value: false, source: 'manual' } },
    });
    await session.call('library.nsfw.mark', { ids: ['synthetic'], value: 'auto' });
    await session.call('settings.blur.save', { settings: { words: [] } });
    expect((await session.call('library.cards'))[0].nsfw).toEqual({ value: false, source: 'auto' });
    for (const scenario of ['real', 'problems']) {
      maintenanceScenario.value = scenario;
      try {
        const name = 'library.maintenance.reveal-backup';
        expect(await session.dispatch(name, { backupId: randomUUID() }, 'agent')).toMatchObject({
          ok: false,
          error: { code: 'forbidden' },
        });
        expect(await session.dispatch(name, { backupId: '../outside' })).toMatchObject({
          ok: false,
          error: { code: 'invalid_input' },
        });
        expect(await session.dispatch(name, { backupId: randomUUID() })).toMatchObject({
          ok: false,
          error: { code: 'not_found' },
        });
      } finally {
        maintenanceScenario.value = 'real';
      }
    }
    const check = await session.call('library.health.inspect', { depth: 'quick' });
    expect(check).toMatchObject({ projects: 1, depth: 'quick' });
    await expect(
      session.call('library.cache.rebuild', {
        inspectionId: check.inspectionId,
        scopes: ['source'],
      }),
    ).rejects.toThrow();
    const job = await session.call('library.cache.rebuild', {
      inspectionId: check.inspectionId,
      scopes: ['cards'],
    });
    await session.call('library.maintenance.cancel', job);
    await vi.waitFor(async () =>
      expect((await session.call('library.maintenance.status', job)).phase).toBe('canceled'),
    );
    expect(events.some((e) => e.topic === 'library.maintenance-progress')).toBe(true);
    expect(services.blocked).toEqual([]);
  } finally {
    await session?.close();
    await services.close();
  }
});
