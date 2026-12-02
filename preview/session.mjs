import fs from 'node:fs';
import { parsePrompt } from '../src/lib/prompt.js';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { openDatabase } from '../electron/database.js';
import { openPreferences } from '../electron/preferences.js';
import { createCommands } from '../electron/commands/index.js';
import { importLibraryFiles } from '../electron/importer.js';
import {
  readWorkbenchImage,
  applyWorkbenchStructure,
  applyWorkbenchLibraryDetails,
} from '../electron/workbench.js';
import { workbenchOriginalPaths } from '../electron/libraryMaintenance.js';
import { createPreviewHandlers } from './handlers.mjs';
import { createMaintenanceCommands, maintenanceScenario } from './maintenance.mjs';
import { createBackupManager } from '../electron/backup.js';
import { resolveExport } from '../electron/libraryExport.js';
import { CommandError, validateCommand } from '../electron/commands/registry.js';
import { pause } from './services.mjs';
import { hydrateParameters, normalizeSettings } from '../electron/params.js';
import { createChatGPT, chatGPTCommands } from '../electron/chatgpt.js';
import { createWorkbenchFixtures } from '../electron/acceptance/workbenchFixtures.js';
import { createRunTempDir } from '../scripts/lib/runTempDirs.mjs';

export async function createSession(services, images, emit, empty = false) {
  const failedOutpaintJobs = new Set();
  const directory = await createRunTempDir('nai-ui-preview-', 'preview');
  const assetsDirectory = path.join(directory, 'assets');
  fs.mkdirSync(assetsDirectory);
  const database = await openDatabase(directory);
  const keychain = { state: 'ok' };
  const preferences = openPreferences(
    directory,
    {
      isEncryptionAvailable: () => keychain.state !== 'denied',
      encryptString: (text) => Buffer.from(text),
      decryptString: (bytes) => {
        if (keychain.state !== 'ok') throw new Error('Preview secret unavailable');
        return bytes.toString();
      },
    },
    { defaultAssetsDirectory: assetsDirectory, platform: 'darwin' },
  );
  const setAI = (enabled) =>
    preferences.saveAISettings({
      provider: 'apiKey',
      baseUrl: services.aiUrl,
      model: enabled ? 'preview-model' : '',
      apiKey: enabled ? 'preview-key' : '',
      clearApiKey: !enabled,
    });
  preferences.completeOnboarding('preview');
  setAI(true);
  preferences.saveNovelAIToken('acceptance-token');
  preferences.saveAppearanceSettings({ themeMode: 'light', motion: 'full' });
  const allowedPath = (file) => {
    const resolved = fs.realpathSync(file);
    if (!resolved.startsWith(fs.realpathSync(directory) + path.sep))
      throw Error('预览仅允许访问本次临时目录');
    return resolved;
  };
  const readImage = (file) =>
    readWorkbenchImage(allowedPath(file), { enrichProjectTags: database.enrichProjectTags });
  const imported = async (files, draft) => {
    const result = await importLibraryFiles({
      filePaths: files,
      assetsDirectory,
      database,
      prepareProject: async (p) => database.enrichProjectTags(p),
    });
    if (draft)
      database.saveProjectPrompt(result.imported[0]?.id || result.duplicates[0]?.projectId, draft);
    return result;
  };
  let generationActive = false;
  const adapter = createPreviewHandlers({
    maintenanceBusy: () => generationActive || backup.restoring,
    protectedFiles: () => workbenchOriginalPaths(commands),
    database,
    preferences,
    dataDirectory: directory,
    assetsDirectory,
    readImage,
    emit,
    state: services.state,
  });
  const chatGPT = createChatGPT({
    preferences,
    emit,
    endpoints: services.chatgpt.endpoints,
    openExternal: (url) => services.chatgpt.openExternal(url, services.allowPort),
  });
  Object.assign(
    adapter.handlers,
    chatGPTCommands(chatGPT, preferences, async () => {}),
  );
  let demoVibe = 0;
  const commands = await createCommands({
    selectVibeFiles: async () => (images.length ? [images[demoVibe++ % images.length]] : null),
    directory,
    version: 'preview',
    database,
    preferences,
    generationBaseUrl: services.novel.url,
    handlers: adapter.handlers,
    busy: adapter.maintenance.busy,
    beforeCommand: async (name) => adapter.maintenance.guardCommand(name),
    emit: (event) => {
      if (event.type === 'generation')
        generationActive = event.data.jobs.some((j) => ['queued', 'generating'].includes(j.state));
      if (event.type === 'generation' && services.state.outpaintFailSecond)
        for (const job of event.data.jobs)
          if (
            job.operation === 'outpaint' &&
            job.state === 'generating' &&
            job.blockIndex === 2 &&
            !failedOutpaintJobs.has(job.id)
          ) {
            failedOutpaintJobs.add(job.id);
            services.novel.state.failNext = 500;
          }
      emit(event);
    },
    readImage,
    readSource: async (source) => {
      const library = source.type === 'library' ? database.loadProject(source.projectId) : null;
      const file = library?.image_path || source.path;
      return applyWorkbenchLibraryDetails(
        applyWorkbenchStructure(await readImage(file), database.loadWorkbenchStructure(file)),
        library,
      );
    },
    importImage: async (file, draft) => {
      allowedPath(file);
      const result = await imported([file], draft);
      const id = result.imported[0]?.id || result.duplicates[0]?.projectId;
      if (!id) throw Error(result.errors[0]?.error || '导入失败');
      return database.loadProject(id);
    },
    remember: (tab) => {
      if (tab.project && tab.source.path)
        database.rememberWorkbenchStructure(tab.source.path, tab.project.prompt_structure);
    },
  });
  commands.store.connectWriter();
  const sender = new EventEmitter();
  sender.id = 1;
  sender.isDestroyed = () => false;
  sender.send = (_, event) => emit(event);
  // 备份与恢复（1.7.0）：浏览器没有保存、打开文件的对话框，导出写进本次临时目录，选文件时用最近导出的那份
  const backups = path.join(directory, 'backups');
  const backup = createBackupManager({
    dataDirectory: directory,
    assetsDirectory,
    database,
    preferences,
    session: commands.store,
    version: 'preview',
    progress: (data) => emit({ type: 'progress', topic: 'backup.progress', data }),
  });
  const result = async (operation) => {
    try {
      return { ok: true, ...(await operation()) };
    } catch (error) {
      return { ok: false, error: error.name === 'AbortError' ? '操作已取消' : error.message };
    }
  };
  let exportController;
  Object.assign(adapter.handlers, {
    'library.export.estimate': (input) =>
      result(async () => {
        const { count, bytes, name } = await resolveExport(database, input);
        return { count, bytes, name };
      }),
    'library.export.cancel': () => {
      exportController?.abort();
      return { ok: true };
    },
    'library.export': async (input) => {
      if (exportController) throw new CommandError('busy', '正在导出图片');
      exportController = new AbortController();
      const signal = exportController.signal;
      try {
        const plan = await resolveExport(database, input);
        for (let done = 1; done <= plan.count; done++) {
          await pause(Math.max(1, Math.ceil(400 / plan.count)));
          if (signal.aborted) return { canceled: true };
          emit({
            type: 'progress',
            topic: 'library.export-progress',
            data: { done, total: plan.count },
          });
        }
        if (signal.aborted) return { canceled: true };
        return {
          ok: true,
          path: path.join(directory, plan.name + (input.format === 'zip' ? '.zip' : '')),
          count: plan.count,
          bytes: plan.bytes,
          skipped: plan.skipped,
        };
      } finally {
        exportController = undefined;
      }
    },
    'backup.estimate': () => result(() => backup.estimate()),
    'backup.status': () => backup.status(),
    'backup.cancel': () => backup.cancel(),
    'backup.export': (input) => {
      fs.mkdirSync(backups, { recursive: true });
      const day = new Date().toISOString().slice(0, 10);
      const file = path.join(backups, `NovelAI Prompt Studio 备份 ${day} ${Date.now()}.npsbackup`);
      return result(() => backup.export(file, input.includeLibrary));
    },
    'backup.inspect': (input) => {
      const latest = fs.existsSync(backups) ? fs.readdirSync(backups).sort().reverse()[0] : '';
      if (!input.path && !latest) return { ok: false, error: '预览里还没有导出过备份，先导出一份' };
      return result(() => backup.inspect(input.path || path.join(backups, latest)));
    },
    'backup.restore': (input) => result(() => backup.restore(input.path)),
    'backup.undo': () => result(() => backup.undo()),
  });
  // 检查图片库（#23）：预览面板选了异常场景时由 preview/maintenance.mjs 模拟；默认走真实命令。
  const maintenance = createMaintenanceCommands({ database, emit });
  const dispatch = async (name, input = {}, origin = 'ui') => {
    if (Object.hasOwn(maintenance, name) && maintenanceScenario.value !== 'real')
      try {
        validateCommand(name, input, origin);
        return { ok: true, data: await maintenance[name](input) };
      } catch (error) {
        return {
          ok: false,
          error: { code: error.code || 'invalid_input', message: error.message },
        };
      }
    return commands.dispatch(name, input, origin, sender);
  };
  const call = async (name, input = {}, origin = 'ui') => {
    const r = await dispatch(name, input, origin);
    if (!r.ok) throw Error(`${name}: ${r.error.message}`);
    if (r.data?.ok === false) throw Error(`${name}: ${r.data.error}`);
    return r.data;
  };
  const waitJob = async (id) => {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      const job = (await call('generate.status', { id })).jobs[0];
      if (job.state === 'completed') return job;
      if (['failed', 'cancelled', 'stopped'].includes(job.state)) throw Error(JSON.stringify(job));
      await pause(25);
    }
    throw Error('预览初始化生成超时');
  };
  try {
    for (const collection of database.listCollections())
      await call('collection.delete', { id: collection.id });
    if (!empty) {
      const copies = images.map((file, i) => {
        const target = path.join(directory, `demo-${i + 1}.png`);
        fs.copyFileSync(file, target);
        return target;
      });
      const result = await imported(copies);
      if (result.imported.length !== 14)
        throw Error(`需要14张演示图，实际导入${result.imported.length}`);
      const first = database.loadProject(result.imported[0].id);
      first.prompt_structure.base_prompt_raw = `nsfw, ${first.prompt_structure.base_prompt_raw || ''}`;
      first.metadata.prompt_raw = first.prompt_structure.base_prompt_raw;
      first.tags = parsePrompt(first.metadata.prompt_raw);
      database.saveProjectPrompt(first.id, first);
      const cards = await database.loadLibraryCards();
      // Isolated preview drafts exercise both parameter/reference capability groups.
      for (const [index, model] of [
        [1, 'nai-diffusion-4-5-full'],
        [2, 'nai-diffusion-5-full'],
      ]) {
        const project = hydrateParameters(database.loadProject(cards[index].id));
        project.params = normalizeSettings({ ...project.params, model });
        project.references = { vibes: [], precise: [] };
        if (index === 1)
          project.references.vibes = [
            {
              id: 'preview-image-vibe',
              name: '色彩参考',
              thumbnail: `data:image/png;base64,${fs.readFileSync(copies[0]).toString('base64')}`,
              file: null,
              strength: 0.6,
              information: 0.7,
              encode: 'new',
            },
            {
              id: 'preview-encoded-vibe',
              name: '编码参考',
              thumbnail: null,
              file: null,
              strength: 0.4,
              information: null,
              encode: null,
              model,
              encoding: Buffer.alloc(128, 1).toString('base64'),
            },
          ];
        database.saveProjectPrompt(project.id, project);
      }
      for (const [name, ids] of [
        ['本周精选', cards.slice(0, 4).map((c) => c.id)],
        ['构图研究', cards.slice(4, 7).map((c) => c.id)],
      ]) {
        const { collection } = await call('collection.create', {
          collection: { name, kind: 'manual' },
        });
        await call('collection.add', { collectionId: collection.id, ids });
      }
      await call('collection.create', {
        collection: {
          name: '人物画面',
          kind: 'smart',
          filters: { includeTags: ['1girl'], tagMatch: 'all' },
        },
      });
      await call('library.rename', { id: cards[0].id, name: '雨后微光' });
      for (const card of cards.slice(0, 3)) await call('workbench.open', { libraryId: card.id });
      const tabId = commands.store.get().tabs[0].id;
      await call('prompt.set-size', { tabId, width: 512, height: 768 });
      // Deliberate spelling errors make the real tidy validator produce reviewable proposals.
      await call('prompt.set', {
        tabId,
        scope: 'base:prompt',
        text: '1girl, blue hair, umbrela\n\nstanding, looking at veiwer\n\nsoft lighting, flim grain',
      });
      for (const [block, name] of [
        [0, '人物与雨伞'],
        [2, '柔光与胶片'],
      ])
        await call('material.save', { tabId, scope: 'base:prompt', block, name });
      let current = await call('workbench.get', { tabId });
      let character = current.document.scopes.find((s) => s.scope.characterId);
      if (!character) {
        await call('character.add', { tabId });
        current = await call('workbench.get', { tabId });
        character = current.document.scopes.find((s) => s.scope.characterId);
      }
      await call('material.save', { tabId, scope: character.scope.key, name: '雨中旅人' });
      // 素材页的网格要看得出样子，多存几块常用块，带标签；一部分有示例图片，一部分是文字卡
      {
        const seeded = [
          [
            '水彩厚涂',
            'watercolor (medium), thick painting, soft edges, pastel colors, paper texture',
            ['画风'],
            [3, 5],
          ],
          [
            '电影感光影',
            'cinematic lighting, rim light, depth of field, volumetric lighting, lens flare',
            ['画风', '光影'],
            [],
          ],
          [
            '雨夜街头',
            'night, rain, city street, neon lights, wet ground, reflection, puddle',
            ['场景'],
            [6],
          ],
          [
            '森林小径',
            'forest, path, sunlight filtering through trees, moss, ferns, dappled light',
            ['场景'],
            [],
          ],
          [
            '水手服',
            'serafuku, pleated skirt, red neckerchief, white thighhighs, loafers',
            ['服饰'],
            [8, 9, 10],
          ],
          ['回眸', 'looking back, from behind, over shoulder, hair flowing, wind', ['动作'], [11]],
          [
            '路灯下的构图',
            'A girl stands under a streetlight in the rain, holding a transparent umbrella, the city lights blurred behind her.',
            ['构图', '场景'],
            [],
          ],
        ];
        await call('prompt.set', {
          tabId,
          scope: 'base:prompt',
          text: seeded.map(([, text]) => text).join('\n\n'),
        });
        for (const [i, [name]] of seeded.entries())
          await call('material.save', { tabId, scope: 'base:prompt', block: i, name });
        await call('prompt.set', {
          tabId,
          scope: 'base:prompt',
          text: '1girl, blue hair, umbrela\n\nstanding, looking at veiwer\n\nsoft lighting, flim grain',
        });
        const saved = (await call('material.list')).items;
        for (const [name, , labels, examples] of seeded) {
          const item = saved.find((m) => m.name === name);
          await call('material.meta', {
            id: item.id,
            labels,
            examples: examples.map((i) => cards[i].id),
          });
        }
        for (const [name, labels, examples] of [
          ['人物与雨伞', ['角色'], [2, 4]],
          ['柔光与胶片', ['画风', '光影'], []],
        ]) {
          const item = saved.find((m) => m.name === name);
          if (item)
            await call('material.meta', {
              id: item.id,
              labels,
              examples: examples.map((i) => cards[i].id),
            });
        }
      }
      for (const [name, text] of [
        [
          '画师池',
          'artist:synthetic_amber\nartist:synthetic_cobalt\nartist:synthetic_jade\nartist:synthetic_silver\nartist:synthetic_violet',
        ],
        ['动作池', 'standing\nsitting\nwalking\nwaving'],
        ['背景池', 'forest\nbeach\ncity street\nmountain'],
      ]) {
        const { item } = await call('material.pool.create', { name });
        await call('material.pool.replace', { id: item.id, text });
      }
      // 素材回收站：由 Agent 删掉的一个随机池
      {
        const { item } = await call('material.pool.create', { name: '旧版服饰池' });
        await call('material.pool.replace', {
          id: item.id,
          text: 'school uniform\nsailor dress\nhoodie\nkimono',
        });
        await call('material.pool.delete', { id: item.id }, 'agent');
      }
      database.upsertTagDictionary(
        ['umbrella', 'film grain', 'standing'].map((tag, i) => ({
          tag,
          translation: ['雨伞', '胶片颗粒', '站立'][i],
          translation_source: 'ai',
          category: 'Subject',
          category_source: 'ai',
          has_translation: true,
          has_classification: true,
        })),
      );
      database.persist();
      await call('dictionary.set', { tag: 'umbrella', translation: '透明雨伞' });
      await call('account.refresh');
      const root = (await call('version.list', { tabId })).versions[0];
      services.novel.state.delay = 1;
      for (let i = 0; i < 2; i++) {
        await call('tag.set', {
          tabId,
          scope: 'base:prompt',
          block: 0,
          index: 1,
          text: i ? 'silver hair' : 'blue hair',
        });
        const job = await call('generate.start', { tabId, count: 1 });
        await waitJob(job.id);
      }
      await call('version.open', { tabId, versionId: root.id });
      for (let i = 0; i < 2; i++) {
        await call('tag.set', {
          tabId,
          scope: 'base:prompt',
          block: 0,
          index: 1,
          text: i ? 'green hair' : 'red hair',
        });
        const job = await call('generate.start', { tabId, count: 1 });
        await waitJob(job.id);
      }
      const branchRoot = (await call('version.list', { tabId })).versions.find(
        (v) => v.branchNumber === 1,
      );
      await call('version.open', { tabId, versionId: branchRoot.id });
      await call('prompt.set', {
        tabId,
        scope: 'base:prompt',
        text: 'synthetic nested branch, evening clouds',
      });
      await waitJob((await call('generate.start', { tabId, count: 1 })).id);
      // A separate linear work exercises single-version and descendant deletion.
      const linear = await call('workbench.new', { name: '主线三版', width: 64, height: 64 });
      for (let i = 1; i <= 3; i++) {
        await call('prompt.set', {
          tabId: linear.tab.id,
          scope: 'base:prompt',
          text: `synthetic cloud study ${i}`,
        });
        await waitJob((await call('generate.start', { tabId: linear.tab.id, count: 1 })).id);
      }
      const libraryOriginal = (await call('workbench.open', { libraryId: cards[3].id })).tab;
      for (let i = 1; i <= 2; i++) {
        await call('prompt.set', {
          tabId: libraryOriginal.id,
          scope: 'base:prompt',
          text: `synthetic library study ${i}`,
        });
        await waitJob((await call('generate.start', { tabId: libraryOriginal.id, count: 1 })).id);
      }
      // 一个作品里横图、竖图、方图都有（1.5.6：看翻看、小图条、多张预览在比例不同时的样子）
      const mixed = (await call('workbench.open', { libraryId: cards[5].id })).tab;
      for (const [i, [width, height]] of [
        [832, 1216],
        [1216, 832],
        [1216, 832],
        [1024, 1024],
        [832, 1216],
      ].entries()) {
        await call('prompt.set-size', { tabId: mixed.id, width, height });
        await call('prompt.set', {
          tabId: mixed.id,
          scope: 'base:prompt',
          text: `synthetic mixed ratio ${i + 1}`,
        });
        await waitJob((await call('generate.start', { tabId: mixed.id, count: 1 })).id);
      }
      const [externalFile] = await createWorkbenchFixtures(
        path.join(directory, 'external-original'),
        { sizes: [[512, 768]], seed: 49000 },
      );
      const external = (await call('workbench.open', { path: externalFile })).tab;
      for (let i = 1; i <= 2; i++) {
        await call('prompt.set', {
          tabId: external.id,
          scope: 'base:prompt',
          text: `synthetic external study ${i}`,
        });
        await waitJob((await call('generate.start', { tabId: external.id, count: 1 })).id);
      }
      const trash = structuredClone(database.loadProject(cards[13].id));
      trash.id = crypto.randomUUID();
      trash.tags.forEach((t) => (t.id = crypto.randomUUID()));
      trash.name = '回收站演示图';
      trash.content_hash = crypto.randomUUID();
      for (const key of ['image_path', 'thumbnail_path']) {
        const target = path.join(assetsDirectory, `trash-${key}.png`);
        fs.copyFileSync(trash[key], target);
        trash[key] = target;
      }
      database.insertProject(trash);
      await call('library.trash', { ids: [trash.id] });
      await call('prompt.set-size', { tabId, width: 512, height: 768 });
      await call('prompt.set', {
        tabId,
        scope: 'base:prompt',
        text: '1girl, green hair, umbrela\n\nstanding, looking at veiwer\n\nsoft lighting, flim grain',
      });
      const session = commands.store.get();
      session.activeTabId = tabId;
      await commands.store.save(session);
      services.novel.state.delay = 1500;
    }
    return {
      directory,
      database,
      preferences,
      commands,
      dispatch,
      call,
      allowedPath,
      setAI,
      setKeychain(state) {
        keychain.state = state;
        preferences.refreshSecretStore();
      },
      resetOnboarding() {
        const stored = JSON.parse(fs.readFileSync(preferences.filePath, 'utf8'));
        fs.writeFileSync(
          preferences.filePath,
          JSON.stringify({ ...stored, onboardingDone: false }),
        );
      },
      async setChatGPT(scenario) {
        await chatGPT.signOut();
        services.chatgpt.state.plan =
          scenario === 'codex-pro' ? 'pro' : scenario === 'free' ? 'free' : 'plus';
        services.chatgpt.state.error = null;
        preferences.saveAISettings({
          provider: 'chatgpt',
          introShown: true,
          codexMode: scenario.startsWith('codex'),
        });
        if (scenario !== 'signed-out') {
          try {
            await chatGPT.signIn();
            await chatGPT.models();
          } catch (error) {
            if (scenario !== 'free') throw error;
          }
          if (scenario.startsWith('codex')) await chatGPT.quota();
          if (scenario === 'limited') {
            services.chatgpt.state.error = 'subscription_sharing_usage_limit_exceeded';
            await chatGPT.complete([{ role: 'user', content: 'OK' }]).catch(() => {});
          }
        }
      },
      async close() {
        chatGPT.close();
        await commands.close();
        commands.store.closeWriter();
        await adapter.close();
        database.close();
        fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      },
    };
  } catch (error) {
    chatGPT.close();
    await commands.close();
    commands.store.closeWriter();
    await adapter.close();
    database.close();
    fs.rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}
