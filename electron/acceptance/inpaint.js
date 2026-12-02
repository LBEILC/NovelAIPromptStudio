import { drawInpaintStroke, inpaintSyncChecks } from './agentImages.js';
import sharp from 'sharp';
import fs from 'node:fs/promises';
import { contextMenu, menuRoot, toastRoot } from './release186.js';
import path from 'node:path';
import { clipboard } from 'electron';
import { readNovelAIMetadata } from '../metadata.js';
import { createWorkbenchFixtures } from './workbenchFixtures.js';
import { RELAY_PRESETS } from '../../src/shared/relayPresets.ts';

async function externalImageChecks(h, call, directory) {
  async function openFile(name, color, trigger) {
    const file = path.join(directory, name);
    await sharp({ create: { width: 1500, height: 2001, channels: 3, background: color } })
      .jpeg()
      .toFile(file);
    const { tab } = await call('workbench.open', { path: file });
    await h.wait(
      `document.querySelector('img[data-stage]:not(.leaving)')?.getAttribute('src') === 'novelai-media://file?path='+encodeURIComponent(${JSON.stringify(file)}) && !!document.querySelector('[data-key="ver-${tab.versionId}"]')`,
    );
    await h.evaluate(`document.querySelector('[data-trigger="${trigger}"]').click()`);
    return tab;
  }
  const tab = await openFile('synthetic-direct-repaint.jpg', '#627b91', 'op-inpaint');
  const versions = async () => (await call('version.list', { tabId: tab.id })).versions;
  await h.wait('!!document.querySelector(".inpaint-ov:not(.leaving) .ip-mask")');
  await h.check(
    '外部原图可直接打开局部重绘，打开时仍未入库且没有错误通知',
    async () =>
      (await versions())[0].originState === 'file' &&
      !(await h.evaluate('!!document.querySelector(".toast .mark.danger")')),
  );
  await drawInpaintStroke(h);
  await h.click('重绘', 'document.querySelector(".inpaint-ov:not(.leaving)")');
  await h.until(async () => (await versions()).length === 2, '外部原图完成首次重绘');
  const [root, first] = await versions();
  const row = `document.querySelector('[data-key="ver-${first.id}"]')`;
  const visibleResult = `${row}?.textContent.includes('第 1 版') && ${row}?.textContent.includes('局部重绘') && document.querySelector('.stage-acts .saved')?.textContent.includes('已存入图片库')`;
  await h.wait(visibleResult);
  const saved = (await call('library.get', { id: root.project.id })).project;
  await h.check(
    '版本栏显示第 1 版局部重绘，原图已按新 ID 存入图片库',
    async () =>
      saved.id !== tab.project.id &&
      first.parentId === root.id &&
      first.operation.sourceProjectId === saved.id &&
      (await h.evaluate(visibleResult)),
  );
  await h.click('再次重绘', 'document.querySelector(".stage-acts")');
  await h.until(async () => (await versions()).length === 3, '再次重绘完成');
  const second = (await versions())[2];
  await h.check(
    '再次重绘直接生成原图的第二个子版本',
    async () =>
      second.parentId === root.id &&
      second.operation.kind === 'inpaint' &&
      second.operation.sourceProjectId === saved.id &&
      !(await h.evaluate('!!document.querySelector(".toast .mark.danger")')),
  );
  const other = await openFile('synthetic-direct-expand.jpg', '#7b9162', 'op-outpaint');
  await h.wait('!!document.querySelector(".outpaint-ov [data-outpaint-canvas]")');
  await h.check(
    '另一张外部原图可直接打开扩图编辑层',
    async () =>
      (await call('version.list', { tabId: other.id })).versions[0].originState === 'file' &&
      (await h.evaluate('!!document.querySelector(".outpaint-ov [data-outpaint-canvas]")')),
  );
  await h.click('取消', 'document.querySelector(".outpaint-ov")');
}

export async function inpaintChecks({ h, database, preferences, doubles, mode }) {
  h.category('局部重绘与扩图');
  const call = (name, input = {}) =>
    h.evaluate(
      `window.studio.invoke(${JSON.stringify(name)},${JSON.stringify(input)}).then(r=>{if(!r.ok)throw Error(r.error.message);return r.data})`,
    );
  await call('account.connection.save', { connection: 'official' });
  await call('account.save', { token: 'acceptance-token' });
  const [file] = await createWorkbenchFixtures(path.join(mode.root, 'repaint-input'), {
    sizes: [[832, 1216]],
    prompts: ['synthetic initial subject'],
  });
  const source = (await call('library.import', { path: file })).project;
  const opened = await call('workbench.open', { libraryId: source.id });
  const tabId = opened.tab.id;
  await call('params.set', {
    tabId,
    patch: { model: 'nai-diffusion-5-full', quality: 'None', uc: 'None' },
    dropReferences: true,
  });
  await inpaintSyncChecks(h, tabId);
  const versionsBefore = (await call('version.list', { tabId })).versions;
  const parent =
    database.versions.forImage(source.id, opened.tab.workId) ||
    versionsBefore.find((v) => !v.parentId && v.project.id === source.id);
  const rect = { x: 0, y: 0, width: 512, height: 512 };
  const saved = await fs.readFile(preferences.filePath);
  try {
    preferences.saveRelay({ baseUrl: RELAY_PRESETS[0].address, models: ['nai-diffusion-5-full'] });
    preferences.saveConnection('relay');
    const repaint = await call('generate.estimate-inpaint', { tabId, imageId: source.id, rect });
    const expand = await call('generate.estimate-outpaint', {
      tabId,
      imageId: source.id,
      edges: { left: 64, right: 0, top: 0, bottom: 0 },
    });
    await h.check(
      'TaleAPI 仅列基础模型时局部重绘和两种扩图均可用',
      () =>
        !repaint.unavailable &&
        !expand.whole.unavailable &&
        !expand.edges.unavailable &&
        repaint.model === 'nai-diffusion-5-full-inpainting',
    );
    preferences.saveRelay({ baseUrl: RELAY_PRESETS[0].address, models: [] });
    const missing = await call('generate.estimate-inpaint', { tabId, imageId: source.id, rect });
    await h.check(
      'TaleAPI 缺少基础模型时仍阻止局部重绘',
      () => missing.unavailable === '中转站不提供局部重绘所需的模型',
    );
  } finally {
    await fs.writeFile(preferences.filePath, saved);
    preferences.refreshSecretStore();
  }
  const mask = (
    await sharp(
      Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect x="192" y="192" width="128" height="128" fill="white"/></svg>',
      ),
    )
      .png()
      .toBuffer()
  ).toString('base64');
  const estimate = await call('generate.estimate-inpaint', { tabId, imageId: source.id, rect });
  const draftPrompt = 'synthetic revised inpaint prompt';
  await call('prompt.set', { tabId, scope: 'base:prompt', text: draftPrompt });
  const negative = 'synthetic revised defect',
    actor = 'synthetic revised actor',
    actorNegative = 'synthetic actor defect';
  await call('prompt.set', { tabId, scope: 'base:undesired', text: negative });
  const added = await call('character.add', { tabId });
  const id = added.tab.project.prompt_structure.characters.at(-1).id;
  await call('prompt.set', { tabId, scope: `character:${id}:prompt`, text: actor });
  await call('prompt.set', { tabId, scope: `character:${id}:undesired`, text: actorNegative });
  await h.check(
    '局部重绘按区域估价并返回实际模型',
    () =>
      !estimate.unavailable &&
      estimate.width === 1024 &&
      estimate.height === 1024 &&
      estimate.model === 'nai-diffusion-5-full-inpainting',
  );
  const job = await call('generate.inpaint', {
    tabId,
    imageId: source.id,
    rect,
    mask,
    strength: 1,
  });
  await h.until(
    async () =>
      ['completed', 'failed'].includes(
        (await call('generate.status', { id: job.id })).jobs[0].state,
      ),
    '局部重绘任务结束',
  );
  const finished = (await call('generate.status', { id: job.id })).jobs[0];
  await h.check(
    '局部重绘完成并新增来源图片的子版本',
    () =>
      finished.state === 'completed' &&
      finished.images.length === 1 &&
      database.versions.get(finished.versionId)?.parentId === parent.id &&
      database.versions.get(finished.versionId)?.operation.kind === 'inpaint',
  );
  const output = database.loadProject(finished.images[0]);
  await h.click('工作台', 'document.querySelector(".tb")');
  const stageMatches = async (job) => {
    const current = (await call('workbench.get', { tabId })).tab;
    const image = database.loadProject(job.images[0]);
    const stage = await h.evaluate(
      `document.querySelector('img[data-stage]')?.getAttribute('src') || ''`,
    );
    return (
      current.versionImageId === job.images[0] &&
      decodeURIComponent(stage)
        .replaceAll('\\', '/')
        .includes(image.image_path.replaceAll('\\', '/'))
    );
  };
  await h.until(() => stageMatches(finished), '局部重绘舞台切到新图');
  const inpaintStage = await stageMatches(finished);
  await h.wait(
    `document.querySelector('[data-key="ver-${finished.versionId}"]')?.textContent.includes('重绘提示词')`,
  );
  const snapshot = database.versions.get(finished.versionId);
  const matchesPrompt = (project) =>
    project.metadata.prompt_raw === draftPrompt &&
    project.metadata.negative_prompt === negative &&
    project.prompt_structure.characters.some(
      (c) => c.prompt_raw === actor && c.undesired_raw === actorNegative,
    ) &&
    project.metadata.width === 832 &&
    project.metadata.height === 1216;
  const selected = (await call('workbench.get', { tabId })).tab;
  await h.check(
    '重绘后当前版本、还原用快照与图库详情均记录本次草稿',
    () =>
      [snapshot.project, selected.originalProject, selected.project, output].every(matchesPrompt) &&
      selected.source.projectId === output.id,
  );
  const savedPath = path.join(mode.root, 'synthetic-repaint-result.png');
  doubles.saves.push({ canceled: false, filePath: savedPath });
  await h.click('另存为', 'document.querySelector(".wb-body")');
  await h.until(async () => (await fs.stat(savedPath).catch(() => null))?.size > 0, '重绘图另存为');
  const savedMetadata = await readNovelAIMetadata(savedPath);
  const dropped = await call('workbench.open', { path: savedPath, fresh: true });
  const imported = (await call('library.import', { path: savedPath })).project;
  await h.check(
    '另存为后，文件、工作台文件入口与图库重新导入均读回整图及本次提示词',
    () =>
      matchesPrompt({
        metadata: savedMetadata,
        prompt_structure: savedMetadata.prompt_structure_raw,
      }) &&
      matchesPrompt(dropped.tab.project) &&
      matchesPrompt(imported) &&
      JSON.parse(savedMetadata.extra_json).parsed.width === 832 &&
      JSON.parse(savedMetadata.extra_json).parsed.height === 1216,
  );
  await call('workbench.close', { tabId: dropped.tab.id });
  await contextMenu(h, `[data-tab="${tabId}"]`);
  await h.click('在图片库中显示', menuRoot);
  await h.wait(
    `document.querySelector(".col.detail")?.dataset.detailId===${JSON.stringify(output.id)}`,
  );
  await h.click('复制提示词', 'document.querySelector(".detail .bar")');
  await h.until(() => clipboard.readText().includes(actor), '图库复制重绘角色提示词');
  await h.check(
    '图库复制本次重绘的基础与角色正面提示词',
    () =>
      clipboard.readText().includes(draftPrompt) &&
      clipboard.readText().includes(actor) &&
      !clipboard.readText().includes(negative),
  );
  await h.click('在工作台打开', 'document.querySelector(".detail .bar")');
  await h.until(async () => await stageMatches(finished), '图库重新打开重绘图');
  await h.check('从图库打开后仍显示重绘版本的完整提示词', async () =>
    matchesPrompt((await call('workbench.get', { tabId })).tab.project),
  );
  await call('prompt.set', { tabId, scope: 'base:prompt', text: 'synthetic next draft' });
  await contextMenu(h, `[data-key="ver-${finished.versionId}"]`);
  await h.click('使用此次重绘的提示词', menuRoot);
  await h.until(
    async () =>
      (await call('workbench.get', { tabId })).tab.project.metadata.prompt_raw === draftPrompt,
    '应用重绘提示词',
  );
  await h.click('撤销', toastRoot);
  await h.until(
    async () =>
      (await call('workbench.get', { tabId })).tab.project.metadata.prompt_raw ===
      'synthetic next draft',
    '撤销重绘提示词',
  );
  await h.check(
    '091-20 重绘保留来源与操作草稿并可应用撤销',
    () =>
      database.versions.get(parent.id).project.metadata.prompt_raw ===
        'synthetic initial subject' &&
      snapshot.operation.prompt?.metadata.prompt_raw === draftPrompt,
  );
  const enhance = await call('generate.enhance', {
    tabId,
    imageId: source.id,
    magnitude: 1,
    scale: 1,
  });
  await h.until(
    async () => (await call('generate.status', { id: enhance.id })).jobs[0].state === 'completed',
    '草稿不同时增强完成',
  );
  const enhanced = (await call('generate.status', { id: enhance.id })).jobs[0];
  await h.until(() => stageMatches(enhanced), '增强舞台切到新图');
  await h.check(
    '091-21 草稿不同仍将重绘和增强结果选中并显示于舞台',
    async () => inpaintStage && (await stageMatches(enhanced)),
  );
  const original = await sharp(database.loadProject(source.id).image_path)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const painted = await sharp(output.image_path)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  await h.check(
    '重绘输出保持源图完整尺寸且选区内发生变化',
    () =>
      painted.info.width === original.info.width &&
      painted.info.height === original.info.height &&
      !painted.data.equals(original.data),
  );
  await h.check('重绘蒙版和羽化范围外像素逐字节保留', () => {
    for (let y = 0; y < original.info.height; y++)
      for (let x = 0; x < original.info.width; x++) {
        if (x >= 150 && x < 362 && y >= 150 && y < 362) continue;
        const offset = (y * original.info.width + x) * 4;
        if (
          !original.data
            .subarray(offset, offset + 4)
            .equals(painted.data.subarray(offset, offset + 4))
        )
          return false;
      }
    return true;
  });
  await externalImageChecks(h, call, mode.root);
}
