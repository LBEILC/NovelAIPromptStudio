import { withWorkbenchState, draftExpression, sessionExpression } from './workbenchState.js';
import { randomPoolUI } from './release186.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createEmbeddedVibeDocument } from '../vibes.js';
import { createPromptStructure } from '../../src/lib/promptStructure.js';

export async function materialsChecks({ h, mode, database, preferences }) {
  h = withWorkbenchState(h);
  h.category('内置AI与素材');
  const { evaluate: e, click, input, key, wait, check } = h;
  const previous = preferences.publicSettings();
  preferences.saveAISettings({ baseUrl: mode.baseUrl, model: 'materials-acceptance' });
  const source = {
    ...database.loadLibrary()[0],
    id: 'materials-fixture',
    name: 'Synthetic materials fixture',
    content_hash: 'materials-fixture',
    tags: [],
    prompt_structure: createPromptStructure({
      prompt_raw: 'flim grain\n\numbrela\n\n1.2::blue hair::',
    }),
  };
  database.insertProject(source);
  const originalNames = database.loadLibrary().map((p) => [p.id, p.name, p.has_custom_name]);
  const originalMaterials = new Set(
    [...database.materials.list(), ...database.materials.trashList()].map((m) => m.id),
  );
  const command = async (name, args) =>
    e(
      `window.studio.invoke(${JSON.stringify(name)},${JSON.stringify(args)}).then(r=>{if(!r.ok)throw Error(r.error.message);return r.data})`,
    );
  const dialog = 'document.querySelector("[role=dialog]:not(.leaving *)")';
  const block = 'document.querySelector(".blk[data-wb-scope=\\"base:prompt\\"]")';
  const raw = `(${draftExpression}).prompt_structure.base_prompt_raw`;
  const release = () => fetch(mode.baseUrl.replace('/v1', '/control/ai-continue'));
  let cleanupTab = '';
  let targetTab = '';
  let importedVibe;
  const screenshot = h.screenshot;
  if (process.env.NPS_COMPARE_033) {
    const output = path.resolve('.codex-runs/033-states');
    await fs.mkdir(output, { recursive: true });
    h.screenshot = async (name) => {
      await fs.writeFile(
        path.join(output, `${name}.json`),
        JSON.stringify({
          session: await e(sessionExpression),
          materials: database.materials.list(),
          library: database.loadLibrary(),
          size: h.window.getContentSize(),
        }),
      );
      await screenshot(name);
    };
  }
  try {
    await h.reload();
    await randomPoolUI({ h });
    await click('工作台', 'document.querySelector(".tb")');
    const originalTabs = (await command('workbench.list', {})).tabs.map((t) => t.id);
    const opened = await command('workbench.open', { libraryId: source.id });
    if (!originalTabs.includes(opened.tab.id)) cleanupTab = opened.tab.id;
    await command('prompt.set', {
      tabId: opened.tab.id,
      scope: 'base:prompt',
      text: 'flim grain\n\numbrela\n\n1.2::blue hair::',
    });
    await wait('!!document.querySelector("[aria-label=整理]")');
    await click('整理');
    await h.screenshot('033-tidy-consent');
    await click('开始整理', dialog);
    await wait('!!document.querySelector(".prop-bar:not(.leaving) .progress")');
    await h.screenshot('033-tidy-running');
    await release();
    await wait('document.querySelectorAll("[data-proposal]").length===2');
    await check(
      '整理命令丢弃改动数值权重的提案',
      'document.querySelectorAll("[data-proposal]").length===2',
    );
    await click('接受此处');
    await h.screenshot('033-tidy-partial');
    await click('放弃其余');
    await wait(`${raw}==='film grain\\n\\numbrela\\n\\n1.2::blue hair::'`);
    await check(
      '接受与放弃的提案按决定写回草稿',
      `${raw}==='film grain\\n\\numbrela\\n\\n1.2::blue hair::'`,
    );
    await h.screenshot('033-tidy-finished');
    await click('撤销', 'document.querySelector(".toast:not(.leaving)")');
    await wait(`${raw}.startsWith('flim grain')`);
    await check('提案收尾通知撤销恢复草稿', `${raw}.startsWith('flim grain')`);
    await click('整理');
    await wait('!!document.querySelector(".prop-bar:not(.leaving) .progress")');
    await click('取消', 'document.querySelector(".prop-bar:not(.leaving)")');
    await release();
    await check('取消整理不写回草稿', `${raw}.startsWith('flim grain')`);
    await click('块操作', block);
    await click('存为常用块…');
    await input('[aria-label="常用块名称"]', '合成常用块');
    await h.screenshot('033-material-save');
    await key('Enter');
    await wait('!document.querySelector(".saveblk-pop:not(.leaving)")');
    await click('常用块', 'document.querySelector(".blk-gap")');
    await h.screenshot('033-material-insert');
    await e(
      'document.querySelector(".ins-row .ir-t").dispatchEvent(new MouseEvent("mouseover",{bubbles:true}))',
    );
    await h.screenshot('033-material-content-preview');
    await e(
      'document.querySelector(".ins-row img")?.dispatchEvent(new MouseEvent("mouseover",{bubbles:true}))',
    );
    await h.screenshot('033-material-image-preview');
    await key('ArrowDown', {}, 'document.querySelector(".ins-pop input")');
    await key('Enter', {}, 'document.querySelector(".ins-pop input")');
    await wait(`${raw}.split('flim grain').length===3`);
    await check('保存常用块后可插入且用过次数增加', async () =>
      database.materials.list().some((x) => x.name === '合成常用块' && x.uses === 1),
    );
    await click('添加角色');
    await wait(`(${draftExpression}).prompt_structure.characters.length>0`);
    const s = await e(sessionExpression);
    const active = s.tabs.find((t) => t.id === s.activeTabId);
    const character = active.project.prompt_structure.characters.at(-1);
    await command('prompt.set', { tabId: active.id, scope: 'base:undesired', text: 'fog, grain' });
    const listBlocks = async () =>
      (await command('material.list', {})).items.filter((m) => m.kind === 'block');
    const beforeBlocks = await listBlocks();
    await click(
      '更多',
      'document.querySelector("[data-key=neg-h] [data-menu-key^=neg-]").parentElement',
    );
    await click('存为常用块…');
    await wait('document.activeElement?.getAttribute("aria-label")==="常用块名称"');
    await key('Enter');
    await wait('!document.querySelector(".saveblk-pop:not(.leaving)")');
    const blocks = await listBlocks();
    const negative = blocks.find((m) => !beforeBlocks.some((old) => old.id === m.id));
    await check(
      '基础负面节回车保存一个负面常用块',
      () => blocks.length === beforeBlocks.length + 1 && negative?.negative === true,
    );
    await click(
      '更多',
      `document.querySelector('[data-key="ch-${character.id}"] [data-menu-key^=neg-]').parentElement`,
    );
    await click('插入常用块…');
    const options =
      '[...document.querySelectorAll(".ins-pop:not(.leaving) [data-insrow]")].map(n=>n.dataset.insrow)';
    const negatives = blocks.filter((m) => m.negative).map((m) => m.id);
    await wait(`${options}.includes(${JSON.stringify(negative.id)})`);
    await check(
      '角色负面浮层只列负面常用块',
      `${options}.every(id=>${JSON.stringify(negatives)}.includes(id)) && ${options}.length>0`,
    );
    await e(`document.querySelector('[data-insrow="${negative.id}"]').click()`);
    const inserted = `(${draftExpression}).prompt_structure.characters.find(c=>c.id===${JSON.stringify(character.id)}).undesired_raw==="fog, grain"`;
    await wait(inserted);
    await check('插入的两个 Tag 写入角色负面提示词', inserted);
    await click('常用块', 'document.querySelector(".blk-gap")');
    const positiveId = beforeBlocks.find((m) => m.name === '合成常用块').id;
    await wait(`${options}.includes(${JSON.stringify(positiveId)})`);
    await check(
      '正面常用块浮层显示正面素材并排除负面素材',
      `${options}.every(id=>!${JSON.stringify(negatives)}.includes(id)) && ${options}.includes(${JSON.stringify(positiveId)})`,
    );
    await key('Escape');
    await command('material.delete', { id: negative.id });
    await command('prompt.set', {
      tabId: active.id,
      scope: `character:${character.id}:prompt`,
      text: 'standing',
    });
    await command('prompt.set', {
      tabId: active.id,
      scope: `character:${character.id}:undesired`,
      text: 'lowres',
    });
    await click(
      '角色操作',
      `document.querySelector('[data-menu-key="char-${character.id}"]').parentElement`,
    );
    await click('存为角色…');
    await click('从素材添加角色');
    await wait('!!document.querySelector(".ins-pop:not(.leaving) [role=option]")');
    await h.screenshot('033-character-insert');
    await e('document.querySelector(".ins-pop:not(.leaving) [role=option]").click()');
    await wait(`(${draftExpression}).prompt_structure.characters.length===2`);
    await check(
      '角色从素材加回且保留负面提示词',
      `(${draftExpression}).prompt_structure.characters.at(-1).undesired_raw==='lowres'`,
    );
    await click('整套提示词');
    await click('存为整套提示词…');
    await input('[aria-label="整套提示词名称"]', '合成整套');
    await key('Enter');
    await h.until(
      () => database.materials.list().some((m) => m.name === '合成整套'),
      '整套保存落库',
    );
    const set = database.materials.list().find((m) => m.name === '合成整套');
    const sourceRaw = await e(raw);
    const target = await command('workbench.new', {
      width: 384,
      height: 576,
      params: { steps: 19 },
    });
    targetTab = target.tab.id;
    await command('prompt.set', {
      tabId: targetTab,
      scope: 'base:prompt',
      text: 'synthetic target',
    });
    await wait(`${raw}==='synthetic target'`);
    const beforeSet = await e(draftExpression);
    await click('整套提示词');
    const option = `document.querySelector('[data-insrow="${set.id}"]')`;
    await wait(`!!${option}`);
    await e(`${option}.click()`);
    await wait(`${raw}===${JSON.stringify(sourceRaw)}`);
    const applied = await e(draftExpression);
    await check(
      '跨标签页套用整套恢复提示词和角色并保留目标参数',
      () =>
        applied.prompt_structure.base_prompt_raw === sourceRaw &&
        applied.prompt_structure.characters.length === set.characters.length &&
        JSON.stringify(applied.params) === JSON.stringify(beforeSet.params) &&
        applied.metadata.width === 384 &&
        applied.metadata.height === 576,
    );
    await click(
      '撤销',
      'Array.from(document.querySelectorAll(".toast:not(.leaving)")).find(t=>t.textContent.includes("已套用"))',
    );
    await wait(`${raw}==='synthetic target'`);
    await check(
      '套用通知撤销后恢复目标提示词和角色',
      `JSON.stringify((${draftExpression}).prompt_structure)===${JSON.stringify(JSON.stringify(beforeSet.prompt_structure))}`,
    );
    const vibeDoc = createEmbeddedVibeDocument({
      encoding: Buffer.alloc(128, 34).toString('base64'),
      name: '合成编码参考',
      model: 'nai-diffusion-4-5-full',
    });
    const vibeFile = path.join(mode.root, 'synthetic-reference.naiv4vibe');
    await fs.writeFile(vibeFile, JSON.stringify(vibeDoc));
    [importedVibe] = (await command('vibe.import', { paths: [vibeFile] })).items;
    await click('素材', 'document.querySelector(".tb")');
    const side = 'document.querySelector(".matp .side")';
    await click('常用块', side);
    await wait('!!document.querySelector("[data-mat]")');
    await h.screenshot('033-materials-blocks');
    await e('document.querySelector("[data-mat]").click()');
    await wait('!!document.querySelector(".mdetail .mdet-name")');
    await h.screenshot('033-materials-expanded');
    const savedBlock = (await command('material.list', {})).items.find(
      (m) => m.name === '合成常用块',
    );
    const materialRow = (id) => `document.querySelector('[data-mat="${id}"]').parentElement`;
    const detail = 'document.querySelector(".mdetail")';
    await e(`document.querySelector('[data-mat="${savedBlock.id}"]').click()`);
    await click('编辑', detail);
    await input('[aria-label="素材内容"]', '1.2::red hair::, standing');
    await click('保存', detail);
    await wait('!document.querySelector("[aria-label=素材内容]")');
    const editedBlock = (await command('material.list', {})).items.find(
      (m) => m.id === savedBlock.id,
    );
    await check(
      '编辑常用块保存内容且用过次数不变',
      () =>
        editedBlock.blocks[0].content === '1.2::red hair::, standing' &&
        editedBlock.uses === savedBlock.uses,
    );
    await h.screenshot('040-material-edited');
    await click('编辑', detail);
    await input('[aria-label="素材内容"]', 'smile, outdoors');
    await click('另存为新的常用块', detail);
    await wait('!document.querySelector("[aria-label=素材内容]")');
    const copiedList = (await command('material.list', {})).items;
    const copy = copiedList.find((m) => m.name === '合成常用块 副本');
    await check(
      '另存常用块新增副本且原内容不变',
      () =>
        !!copy &&
        copy.blocks[0].content === 'smile, outdoors' &&
        copy.uses === 0 &&
        JSON.stringify(copiedList.find((m) => m.id === savedBlock.id)) ===
          JSON.stringify(editedBlock) &&
        copiedList.findIndex((m) => m.id === copy.id) ===
          copiedList.findIndex((m) => m.id === savedBlock.id) + 1,
    );
    await h.screenshot('040-material-copied');
    await e(`document.querySelector('[data-mat="${copy.id}"]').click()`);
    await e(`${detail}.querySelector('.mlabel-add').click()`);
    await input('[aria-label="新标签"]', '合成筛选');
    await key('Enter');
    await click('合成筛选', 'document.querySelector(".mfilter")');
    await wait(
      `document.querySelectorAll('.mgrid [data-mat]').length===1 && !!document.querySelector('[data-mat="${copy.id}"]')`,
    );
    await check(
      '详情栏添加标签后可筛选到唯一的对应常用块',
      async () =>
        database.materials.get(copy.id)?.labels?.includes('合成筛选') &&
        (await e(
          `document.querySelectorAll('.mgrid [data-mat]').length===1 && !!document.querySelector('[data-mat="${copy.id}"]')`,
        )),
    );

    await click('随机池', side);
    await click('新建随机池');
    await input('.mrow-rename input', '合成常用块池');
    await key('Enter');
    await h.until(
      () => database.materials.list().some((m) => m.name === '合成常用块池'),
      '随机池名称保存',
    );
    const pool = database.materials.list().find((m) => m.name === '合成常用块池');
    await click('从常用块添加…', detail);
    for (const m of [editedBlock, copy]) {
      await e(
        `Array.from(document.querySelectorAll('.mpool-row')).find(row=>row.querySelector('b').textContent===${JSON.stringify(m.name)}).click()`,
      );
    }
    await click('加入 2 条', detail);
    await wait('document.querySelectorAll(".mdetail .pool-it").length===2');
    await check(
      '从常用块加入两条后池中保留两块的内容和顺序',
      () =>
        JSON.stringify(database.materials.get(pool.id).entries.map((entry) => entry.text)) ===
        JSON.stringify([editedBlock.blocks[0].content, copy.blocks[0].content]),
    );
    await click('添加示例图片', detail);
    await input('[aria-label="搜索图片"]', source.name);
    await click(source.name, 'document.querySelector(".matex-grid")');
    await click('添加 1 张', detail);
    await wait(`!!document.querySelector('[data-mat="${pool.id}"] .mcov.pic')`);
    await check(
      '从图片库添加示例后卡片显示图片封面并保存图片 ID',
      async () =>
        JSON.stringify(database.materials.get(pool.id).examples) === JSON.stringify([source.id]) &&
        (await e(`!!document.querySelector('[data-mat="${pool.id}"] .mcov.pic')`)),
    );
    await click('常用块', side);
    await click('更多', materialRow(copy.id));
    const inTrash = (id) => database.materials.trashList().some((m) => m.id === id);
    const card = (id) => `document.querySelector('[data-mat="${id}"]')`;
    const trashedCard = (id) => `document.querySelector('.mtrash [data-mat="${id}"]')`;
    const trashActions = 'document.querySelector(".mdetail .mdet-acts")';
    await click('移入回收站');
    await wait(`!${card(copy.id)}`);
    await check('副本已移入回收站', () => !database.materials.get(copy.id) && inTrash(copy.id));
    await click('更多', materialRow(savedBlock.id));
    await click('重命名');
    await input('[aria-label="名称"]', '合成改名');
    await h.screenshot('033-materials-rename');
    await key('Enter');
    await wait('!document.querySelector("[aria-label=名称]")');
    await click('更多', materialRow(savedBlock.id));
    await click('移入回收站');
    await wait(`!${card(savedBlock.id)}`);
    await click(
      '撤销',
      'Array.from(document.querySelectorAll(".toast:not(.leaving)")).find(t=>t.textContent.includes("合成改名"))',
    );
    await wait(`!!${card(savedBlock.id)}`);
    await check(
      '撤销删除恢复素材列表与数据',
      () => database.materials.get(savedBlock.id)?.name === '合成改名' && !inTrash(savedBlock.id),
    );
    await click('更多', materialRow(savedBlock.id));
    await click('移入回收站');
    await wait(`!${card(savedBlock.id)}`);
    await click('回收站', side);
    await wait(`!!${trashedCard(savedBlock.id)}`);
    await e(`${trashedCard(savedBlock.id)}.click()`);
    await click('永久删除', trashActions);
    await click('永久删除', dialog);
    await wait(`!${trashedCard(savedBlock.id)}`);
    await check(
      '确认永久删除后素材和回收站中都没有该项',
      () => !inTrash(savedBlock.id) && !database.materials.getAny(savedBlock.id),
    );
    await e(`${trashedCard(copy.id)}.click()`);
    await click('恢复', trashActions);
    await wait(`!${trashedCard(copy.id)}`);
    await click('常用块', side);
    await wait(`!!${card(copy.id)}`);
    await check(
      '回收站恢复的副本回到常用块网格和列表',
      async () =>
        (await command('material.list', {})).items.some((m) => m.id === copy.id) &&
        !inTrash(copy.id),
    );
    await click('角色', 'document.querySelector(".matp .side")');
    await h.screenshot('033-materials-characters');
    await click('整套', 'document.querySelector(".matp .side")');
    const setRow = `document.querySelector('[data-mat="${set.id}"]')`;
    await wait(`!!${setRow}`);
    await e(`${setRow}.click()`);
    const setSections = `${detail}.innerText`;
    await wait(`${setSections}.includes('基础提示词')`);
    await check(
      '整套素材展开可见基础提示词和角色分节',
      `${setSections}.includes('基础提示词') && ${setSections}.includes(${JSON.stringify(set.characters[0].character.label)})`,
    );
    await h.screenshot('135-material-set');
    await click('Vibe', 'document.querySelector(".matp .side")');
    await check(
      '导入的 Vibe 在素材网格和 Vibe 库里可见且带原编码',
      async () =>
        (await e(
          `document.querySelector('[data-mat="${vibeDoc.id}"]')?.textContent.includes('合成编码参考')`,
        )) &&
        (await command('vibe.library', {})).items.some(
          (v) => v.id === vibeDoc.id && v.models.includes(vibeDoc.importInfo.model),
        ) &&
        database.vibeLibrary.get(vibeDoc.id).encodings['v4-5full'].unknown.encoding ===
          vibeDoc.encodings['v4-5full'].unknown.encoding,
    );
    await h.screenshot('033-materials-vibes');
    await click('图片库', 'document.querySelector(".tb")');
    await wait('!!document.querySelector(".detail .dacts")');
    await click('根据提示词起名', 'document.querySelector(".detail .dacts")');
    await h.screenshot('033-name-consent');
    await click('开始起名', dialog);
    await h.screenshot('033-name-running');
    await release();
    await wait('!!document.querySelector(".lnm-row")');
    await h.screenshot('033-name-results');
    await input('[aria-label="建议的名称"]', '合成建议');
    await click('全部接受', dialog);
    await wait('!document.querySelector("[role=dialog]:not(.leaving *)")');
    await check('名称建议接受后写入图片库', () =>
      database.loadLibrary().some((p) => p.name.startsWith('合成建议')),
    );
    const names = database.loadLibrary().map((p) => [p.id, p.name]);
    await click('根据提示词起名', 'document.querySelector(".detail .dacts")');
    await wait('!!document.querySelector(".lnm-run")');
    await release();
    await wait('!!document.querySelector(".lnm-row")');
    await click('放弃', dialog);
    await check(
      '放弃名称建议不改名',
      () =>
        JSON.stringify(database.loadLibrary().map((p) => [p.id, p.name])) === JSON.stringify(names),
    );
    await h.section('NovelAI 账号');
    await h.screenshot('033-fix-no-token-settings');
    const hasToken = Boolean(preferences.novelAIToken());
    await check(
      hasToken ? '已保存令牌时账号页显示余额与用量' : '没有令牌时账号页隐藏余额与用量',
      `(()=>{const text=document.querySelector("[data-settings-section=novelai]").innerText;return text.includes("余额")===${hasToken}&&text.includes("用量")===${hasToken}})()`,
    );
  } finally {
    await release();
    if (importedVibe) {
      database.vibeLibrary.trash(importedVibe.id, 'ui');
      database.vibeLibrary.purge(importedVibe.id);
    }
    preferences.saveAISettings(previous);
    for (const [id, name, custom] of originalNames)
      database.updateProjectName(id, name, custom, true);
    for (const material of database.materials.list())
      if (!originalMaterials.has(material.id)) database.materials.trash(material.id, 'ui');
    for (const material of database.materials.trashList())
      if (!originalMaterials.has(material.id)) database.materials.purge(material.id);
    if (targetTab) await command('workbench.close', { tabId: targetTab });
    if (cleanupTab) await command('workbench.close', { tabId: cleanupTab });
    database.deleteProject(source.id);
  }
}
