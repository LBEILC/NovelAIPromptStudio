import path from 'node:path';
import sharp from 'sharp';
import { createWorkbenchFixtures } from './workbenchFixtures.js';

export async function imageOperationChecks({ h, mode, doubles, database, generationService }) {
  const { evaluate: e, click, wait, check } = h;
  h.category('放大与图生图');
  const invoke = (name, input = {}) =>
    e(
      `window.studio.invoke(${JSON.stringify(name)},${JSON.stringify(input)}).then(r=>{if(!r.ok)throw Error(r.error.message);return r.data})`,
    );
  await invoke('account.connection.save', { connection: 'official' });
  await invoke('account.save', { token: 'acceptance-token' });
  const [file] = await createWorkbenchFixtures(path.join(mode.root, 'image-operations'), {
    sizes: [[832, 1216]],
    prompts: ['synthetic geometric shape'],
    parameters: [{ model: 'nai-diffusion-5-full' }],
  });
  await click('工作台', 'document.querySelector(".tb")');
  doubles.selections.push({ canceled: false, filePaths: [file] });
  await h.key('i', process.platform === 'darwin' ? { metaKey: true } : { ctrlKey: true });
  await wait(
    `window.studio.invoke('workbench.list',{}).then(r=>r.data.tabs.some(t=>t.id===r.data.activeTabId&&t.source.path===${JSON.stringify(file)}))`,
  );
  const tabId = (await invoke('workbench.list')).activeTabId;
  const current = async () => (await invoke('workbench.get', { tabId })).tab;
  const generated = async (action, count = 1) => {
    const before = new Set((await invoke('generate.status')).jobs.map((j) => j.id));
    const versionIds = new Set((await invoke('version.list', { tabId })).versions.map((v) => v.id));
    await action();
    await h.until(
      async () =>
        (await invoke('generate.status')).jobs.some(
          (j) =>
            j.tabId === tabId && !before.has(j.id) && ['completed', 'failed'].includes(j.state),
        ),
      '图片操作完成',
    );
    const job = (await invoke('generate.status')).jobs.find(
      (j) => j.tabId === tabId && !before.has(j.id),
    );
    await check(
      '图片操作成功且结果入库',
      () =>
        job.state === 'completed' &&
        job.images.length === count &&
        job.images.every((id) => !!database.loadProject(id)),
    );
    await wait(
      `document.querySelector('[data-key="ver-${job.versionId}"]')?.classList.contains('on') && document.querySelector('.stage .canvas img')?.naturalWidth>0`,
    );
    if (job.operation)
      await check('图片操作只新增一版并保留已有版本', async () => {
        const versions = (await invoke('version.list', { tabId })).versions;
        return (
          versions.length === versionIds.size + 1 &&
          !versionIds.has(job.versionId) &&
          [...versionIds].every((id) => versions.some((v) => v.id === id))
        );
      });
    return job;
  };
  // Tab/document transitions can retain the previous trigger in an inert tree.
  const controlEntry = `Array.from(document.querySelectorAll('[data-trigger="ctl-0"]')).find(n=>n.getClientRects().length&&!n.closest('[inert], [aria-hidden="true"], .leaving'))`;
  await wait(
    `!!(${controlEntry}) && document.querySelector('.doc')?.textContent.includes('synthetic geometric shape')`,
  );
  await h.key('Escape');
  await wait(`(${controlEntry})?.getAttribute('aria-expanded')==='false'`);
  await click('V5 控制词', 'document.querySelector(".doc")');
  const controlsOpen = `(${controlEntry})?.getAttribute('aria-expanded')==='true' && !!document.querySelector('[data-pop][aria-label="V5 控制词"]:not(.leaving)')`;
  await wait(controlsOpen, '当前作品的控制词面板打开');
  await check('V5 作品节入口打开控制词面板', controlsOpen);
  await h.key('Escape');
  await invoke('params.set', { tabId, patch: { model: 'nai-diffusion-4-5-full' } });
  await wait('!document.querySelector("[data-trigger=ctl-0]")');
  await check('V4.5 无控制词时隐藏入口', `!document.querySelector('[aria-label="V5 控制词"]')`);
  await invoke('params.set', { tabId, patch: { model: 'nai-diffusion-5-full' } });
  const source = await generated(() => click('生成', 'document.querySelector(".gen-bar")'));
  const sourceTab = await current();
  const selectSource = async () => {
    await e(`document.querySelector('[data-key="ver-${source.versionId}"]').click()`);
    await wait(
      `window.studio.invoke('workbench.get',{tabId:${JSON.stringify(tabId)}}).then(r=>r.data.tab.versionImageId===${JSON.stringify(sourceTab.versionImageId)})`,
    );
    await wait('document.querySelector(".stage .canvas img")?.naturalWidth===832');
  };
  await e(
    `document.querySelector('.stage .canvas img').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:400,clientY:300}))`,
  );
  await check(
    '舞台右键提供放大增强和底图入口',
    `['放大…','增强…','设为底图'].every(t=>[...document.querySelectorAll('[role=menuitem]')].some(n=>n.textContent.includes(t)))`,
  );
  await check(
    '舞台右键提供生成变体入口',
    `[...document.querySelectorAll('[role=menuitem]')].some(n=>n.textContent.includes('生成变体…'))`,
  );
  await h.key('Escape');
  await e('document.querySelector("[data-trigger=op-upscale]").click()');
  await wait(
    'document.querySelector(".op-pop:not(.leaving)")?.textContent.includes("1664 × 2432")',
  );
  await check(
    '放大浮层显示原尺寸结果尺寸和价格',
    `['832 × 1216','1664 × 2432','1 Anlas'].every(t=>document.querySelector('.op-pop:not(.leaving)').textContent.includes(t))`,
  );
  const up = await generated(() =>
    click('放大', 'document.querySelector(".op-pop:not(.leaving)")'),
  );
  await check('放大新增版本有标签且文件宽高翻倍', async () => {
    const size = await sharp(database.loadProject(up.images[0]).image_path).metadata();
    return (
      size.width === 1664 &&
      size.height === 2432 &&
      (await e(
        `document.querySelector('[data-key="ver-${up.versionId}"] .src')?.textContent==='放大'`,
      ))
    );
  });
  await h.screenshot('076-upscale');
  await selectSource();
  await click('参数');
  const editSteps = async (scope, value) => {
    await click('步数', `document.querySelector(${JSON.stringify(scope)})`);
    await h.input(`${scope} input[aria-label="步数"]`, String(value));
    await h.key('Enter');
  };
  await editSteps('.pdoc', 32);
  await h.until(async () => (await current()).project.params.steps === 32, '参数面板保存步数');
  await e('document.querySelector("[data-trigger=op-enhance]").click()');
  await wait('document.querySelector(".op-pop:not(.leaving)")?.textContent.includes("Max")');
  const pop = '.op-pop:not(.leaving)';
  const shownSteps = `document.querySelector('${pop} [aria-label="步数"]')?.textContent`;
  const resetButton = `[...document.querySelectorAll('${pop} button')].some(n=>n.textContent.trim()==='原图 28 步')`;
  await check(
    '增强初始显示参数面板的 32 步，并提供原图 28 步按钮',
    `${shownSteps}==='32' && ${resetButton}`,
  );
  await click('原图 28 步', `document.querySelector('${pop}')`);
  await check('恢复原图步数后显示 28 步并隐藏恢复按钮', `${shownSteps}==='28' && !${resetButton}`);
  await editSteps(pop, 32);
  await check(
    '增强提供幅度一到五及 V5 Max 档',
    `['1','2','3','4','5'].every(t=>[...document.querySelectorAll('.op-pop [aria-label="幅度"] [role=radio]')].some(n=>n.textContent===t)) && document.querySelector('.op-pop').textContent.includes('Max')`,
  );
  await click('Max', 'document.querySelector(".op-pop:not(.leaving)")');
  await wait(
    'document.querySelector(".op-pop:not(.leaving)")?.textContent.includes("1467 × 2144")',
  );
  await check(
    '增强 Max 显示结果尺寸',
    'document.querySelector(".op-pop:not(.leaving)").textContent.includes("1467 × 2144")',
  );
  const enhanced = await generated(() =>
    click('增强', 'document.querySelector(".op-pop:not(.leaving)")'),
  );
  await check(
    '增强新增版本带增强标签',
    `document.querySelector('[data-key="ver-${enhanced.versionId}"] .src')?.textContent==='增强'`,
  );
  await check('增强按 32 步保存新版本，参数面板保留 32 步', async () => {
    const version = database.versions.get(enhanced.versionId);
    return (
      enhanced.operationDetails?.steps === 32 &&
      version.project.params.steps === 32 &&
      (await current()).project.params.steps === 32
    );
  });
  await selectSource();
  await e('document.querySelector("[data-trigger=op-variations]").click()');
  const variationReady = `document.querySelector('${pop} .op-foot button:enabled')?.textContent.trim()==='生成变体'`;
  await wait(variationReady);
  await check(
    '变体默认三张、显示估价且可生成',
    `document.querySelector('${pop} [aria-label="张数"]')?.textContent.trim()==='3' && !!document.querySelector('${pop} .op-price b')?.textContent.trim() && ${variationReady}`,
  );
  const varied = await generated(() => click('生成变体', `document.querySelector('${pop}')`), 3);
  await check('三张变体归入源版本下带变体标签的新版本', async () => {
    const version = database.versions.get(varied.versionId);
    return (
      version.parentId === source.versionId &&
      version.images.length === 3 &&
      (await e(
        `document.querySelector('[data-key="ver-${varied.versionId}"] .src')?.textContent==='变体'`,
      ))
    );
  });
  await selectSource();
  await click('参考');
  await click('使用当前图片');
  await wait('!!document.querySelector(".base-row")');
  await check(
    '底图显示默认强度和噪声',
    'document.querySelector(".base-row [aria-label=强度]")?.getAttribute("aria-valuenow")==="0.7" && document.querySelector(".base-row [aria-label=噪声]")?.getAttribute("aria-valuenow")==="0"',
  );
  await e(
    `document.querySelector('.base-row [aria-label="强度"]').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true}))`,
  );
  await h.until(
    async () => Math.abs((await current()).project.references.base.strength - 0.69) < 1e-9,
    '底图强度保存',
  );
  const img2img = await generated(() => click('生成', 'document.querySelector(".gen-bar")'));
  await check(
    '调整底图后生成带图生图标签且请求使用新强度',
    async () =>
      generationService.state.requests.at(-1).action === 'img2img' &&
      Math.abs(generationService.state.requests.at(-1).parameters.strength - 0.69) < 1e-9 &&
      (await e(
        `document.querySelector('[data-key="ver-${img2img.versionId}"] .src')?.textContent==='图生图'`,
      )),
  );
  await click('移除底图');
  await wait('!document.querySelector(".base-row")');
  const plain = await generated(() => click('生成', 'document.querySelector(".gen-bar")'));
  await check(
    '移除底图后生成没有操作标签且不发送底图',
    async () =>
      generationService.state.requests.at(-1).action !== 'img2img' &&
      !generationService.state.requests.at(-1).parameters.image &&
      (await e(`!document.querySelector('[data-key="ver-${plain.versionId}"] .src')`)),
  );
  await selectSource();
  const redraw = `[...document.querySelectorAll('.ip-bar button')].find(n=>n.textContent.trim()==='重绘')`;
  const openInpaint = async () => {
    await e('document.querySelector("[data-trigger=op-inpaint]").click()');
    await wait(
      '!!document.querySelector(".inpaint-ov:not(.leaving) .ip-mask") && document.querySelector(".ip-stage")?.getBoundingClientRect().width>0',
    );
  };
  const dragInpaint = async (from, to) => {
    // Separate dispatches let React commit the dragged rectangle before pointerup.
    for (const [type, point] of [
      ['pointerdown', from],
      ['pointermove', to],
      ['pointerup', to],
    ]) {
      await e(`(() => {
        const r=document.querySelector('.ip-stage').getBoundingClientRect();
        document.querySelector('.ip-canvas').dispatchEvent(new PointerEvent(${JSON.stringify(type)}, {
          bubbles:true, button:0, buttons:${type === 'pointerup' ? 0 : 1},
          clientX:r.left+r.width*${point[0]}, clientY:r.top+r.height*${point[1]}
        }));
      })()`);
    }
  };
  await openInpaint();
  await check(
    '局部重绘打开时无涂抹不能提交并显示提示',
    `!!document.querySelector('.inpaint-ov') && (${redraw})?.getAttribute('aria-disabled')==='true' && document.querySelector('.ip-bar').textContent.includes('请涂抹需要重绘的区域')`,
  );
  await dragInpaint([0.45, 0.45], [0.55, 0.55]);
  await wait(
    `!!document.querySelector('.ip-rect:not(.manual)') && (${redraw})?.getAttribute('aria-disabled')!=='true'`,
  );
  await check(
    '直接涂抹自动出框并显示原图区域生成尺寸和免费价格',
    `!!document.querySelector('.ip-rect:not(.manual)') && ['原图区域','生成','免费'].every(t=>document.querySelector('.ip-bar').textContent.includes(t)) && (${redraw})?.getAttribute('aria-disabled')!=='true'`,
  );
  await h.screenshot('078-inpaint-auto');
  const painted = await generated(() => click('重绘', 'document.querySelector(".ip-bar")'));
  await wait('!document.querySelector(".inpaint-ov")');
  await check('重绘关闭编辑层并新增局部重绘版本且保持源图实际尺寸', async () => {
    const size = await sharp(database.loadProject(painted.images[0]).image_path).metadata();
    return (
      size.width === 832 &&
      size.height === 1216 &&
      (await e(
        `!document.querySelector('.inpaint-ov') && document.querySelector('[data-key="ver-${painted.versionId}"] .src')?.textContent==='局部重绘' && document.querySelector('.stage .canvas img')?.naturalWidth===832 && document.querySelector('.stage .canvas img')?.naturalHeight===1216 && !!document.querySelector('[aria-label="再次重绘"]') && !!document.querySelector('[aria-label="与修改前对比"]')`,
      ))
    );
  });
  const again = await generated(() => click('再次重绘'));
  await check('再次重绘直接新增同一源版本下的局部重绘兄弟版本', async () => {
    const versions = (await invoke('version.list', { tabId })).versions;
    const a = versions.find((v) => v.id === painted.versionId);
    const b = versions.find((v) => v.id === again.versionId);
    return (
      a.parentId === source.versionId &&
      b.parentId === a.parentId &&
      (await e(
        `!document.querySelector('.inpaint-ov') && document.querySelector('[data-key="ver-${again.versionId}"] .src')?.textContent==='局部重绘'`,
      ))
    );
  });
  await click('与修改前对比');
  await wait('!!document.querySelector(".cmp-ov:not(.leaving)")');
  await check(
    '修前对比显示两张图的标签和局部重绘范围',
    `document.querySelectorAll('.cmp-ov .cmp-tag').length===2 && document.querySelector('.cmp-diff')?.textContent.includes('局部重绘：框在')`,
  );
  await click('滑块', 'document.querySelector(".cmp-ov")');
  await wait('!!document.querySelector(".cmp-cut")');
  await check('对比可切换到滑块模式', '!!document.querySelector(".cmp-cut")');
  await h.screenshot('078-compare');
  await h.key('Escape');
  await wait('!document.querySelector(".cmp-ov")');
  await check('Esc 关闭对比', '!document.querySelector(".cmp-ov")');
  const sourceThumb = `[data-key="ths-${source.versionId}"] img`;
  await wait(`!!document.querySelector(${JSON.stringify(sourceThumb)})`);
  await e(
    `document.querySelector(${JSON.stringify(sourceThumb)}).dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:300,clientY:250}))`,
  );
  await check(
    '非当前版本缩略图右键提供与当前图片对比',
    `[...document.querySelectorAll('[role=menuitem]')].some(n=>n.textContent.includes('与当前图片对比'))`,
  );
  await click('与当前图片对比');
  await wait('!!document.querySelector(".cmp-ov:not(.leaving)")');
  await check('版本缩略图菜单打开对比', '!!document.querySelector(".cmp-ov:not(.leaving)")');
  await h.key('Escape');
  await wait('!document.querySelector(".cmp-ov")');
  await openInpaint();
  await click('框：拖出需要重绘的范围');
  await click('自由', 'document.querySelector(".inpaint-ov")');
  await dragInpaint([0.2, 0.2], [0.7, 0.65]);
  await wait(
    `!!document.querySelector('.ip-rect.manual') && document.querySelector('[role=radio][aria-label="笔刷：涂抹需要重绘的区域"]')?.getAttribute('aria-checked')==='true'`,
  );
  await check(
    '自由拖框生成手动范围并自动切回笔刷',
    `!!document.querySelector('.ip-rect.manual') && document.querySelector('[role=radio][aria-label="笔刷：涂抹需要重绘的区域"]')?.getAttribute('aria-checked')==='true'`,
  );
  await h.screenshot('078-inpaint-manual');
  await h.key('Escape');
  await wait('!document.querySelector(".inpaint-ov")');
  await e(
    `document.querySelector('.stage .canvas img').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:400,clientY:300}))`,
  );
  await check(
    '舞台图片右键提供局部重绘入口',
    `[...document.querySelectorAll('[role=menuitem]')].some(n=>n.textContent.includes('局部重绘…'))`,
  );
  await h.key('Escape');
  await click('图片库', 'document.querySelector(".tb")');
  await click('全部图片', 'document.querySelector(".libp")');
  await wait('!!document.querySelector(".card")');
  await e(
    `document.querySelector('.card').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:300,clientY:250}))`,
  );
  await click('在工作台用作底图');
  await click('工作台', 'document.querySelector(".tb")');
  await click('参考');
  await wait('!!document.querySelector(".base-row")');
  await check(
    '图片库右键把图片设为当前标签页底图',
    async () =>
      (await invoke('workbench.list')).activeTabId === tabId &&
      !!(await current()).project.references.base,
  );
  await h.screenshot('076-base-image');
}
