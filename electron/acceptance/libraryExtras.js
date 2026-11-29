import { collectionContext } from './libraryFinish.js';
/** Additional library behaviors run with both motion settings and both themes. */
import { filterGalleryProjects, galleryFilterOptions } from '../../src/lib/galleryFilters.js';
export async function extraLibraryChecks({
  h,
  database,
  doubles,
  reduced,
  selectCard,
  waitDetail,
  all,
  settled,
  click,
  input,
}) {
  const { evaluate: e, wait, key, check } = h;
  const scope = 'document.querySelector(".libp")';
  const side = 'document.querySelector(".libp .side")';
  const dialog = 'document.querySelector("[role=dialog]:not(.leaving *)")';
  const bar = 'document.querySelector(".ldock .selbar:not(.leaving)")';
  const grid = 'document.querySelector(".lgrid")';
  const mod = process.platform === 'darwin' ? { metaKey: true } : { ctrlKey: true };
  await all();
  await click('筛选', scope);
  const projects = database.loadLibrary('all');
  const options = galleryFilterOptions(projects).tags;
  const common = options.find((option) => option.value === '1girl');
  const other = options.find(
    (option) =>
      option.value !== common.value &&
      option.count < common.count &&
      filterGalleryProjects(projects, { includeTags: [common.value, option.value] }).length > 0,
  );
  if (!other) throw Error('包含方式验收需要两个不同覆盖范围的真实 Tag');
  const includeTags = [common.value, other.value];
  for (const tag of includeTags) {
    await input('input[aria-label="包含的 Tag"]', tag);
    await key('Enter');
    await settled();
  }
  await check(
    '包含全部要求同时命中全部包含的 Tag',
    `document.querySelector('.lcount')?.textContent.trim().split('，')[0].endsWith('${filterGalleryProjects(projects, { includeTags, tagMatch: 'all' }).length} 张')===true`,
    undefined,
    'once',
  );
  await click('包含任意一个');
  await check(
    '包含任意一个接受任一包含的 Tag',
    `document.querySelector('.lcount')?.textContent.trim().split('，')[0].endsWith('${filterGalleryProjects(projects, { includeTags, tagMatch: 'any' }).length} 张')===true`,
    undefined,
    'once',
  );
  await key('Escape');
  await click('清除', scope);
  await click('新建收藏集', side);
  await input('input[aria-label="收藏集名称"]', `012多选${reduced}`);
  await key('Enter', {}, 'document.activeElement');
  await wait('!document.querySelector("input[aria-label=收藏集名称]")');
  const collection = database.listCollections().find((c) => c.name === `012多选${reduced}`);
  await wait(
    `document.querySelector('.libp .side .it.on[data-key="sv-${collection?.id}"]') && document.querySelector('.libp .empty h3')?.textContent === '收藏集为空'`,
  );
  await check(
    '侧栏新建普通收藏集并进入空集合',
    () => !!collection && collection.member_ids.length === 0,
    undefined,
    'once',
  );
  await all();
  await check(
    '新建确认后的失焦不会重复创建收藏集',
    () => database.listCollections().filter((c) => c.name === `012多选${reduced}`).length === 1,
    undefined,
    'once',
  );
  await selectCard(0);
  await selectCard(1, mod);
  const selected = await e(
    '[...document.querySelectorAll(".card.picked")].map(c=>c.dataset.groupId.replace("project:",""))',
  );
  await click('加入收藏集', bar);
  await click(collection.name, 'document.querySelector(".popover:not(.leaving)")');
  await h.until(
    () =>
      selected.every((id) =>
        database
          .listCollections()
          .find((c) => c.id === collection.id)
          .member_ids.includes(id),
      ),
    '多选加入收藏集',
  );
  await check(
    '多选操作条将所选图片加入收藏集',
    () =>
      selected.length === 2 &&
      selected.every((id) =>
        database
          .listCollections()
          .find((c) => c.id === collection.id)
          .member_ids.includes(id),
      ),
    undefined,
    'once',
  );
  await key('Escape');
  await click(collection.name, side);
  await wait(
    `document.querySelectorAll('.card').length===2 && [...document.querySelectorAll('.card')].every(card=>${JSON.stringify(selected)}.includes(card.dataset.groupId.replace("project:","")))`,
    '普通收藏集成员已加载',
  );
  await check(
    '切换普通收藏集只显示成员，侧栏数量准确',
    `(()=>{const cards=[...document.querySelectorAll('.card')];return cards.length===2&&cards.every(c=>${JSON.stringify(selected)}.includes(c.dataset.groupId.replace("project:","")))&&document.querySelector('[data-key="sv-${collection.id}"] .n').textContent==='2'})()`,
    undefined,
    'once',
  );
  await check(
    '普通收藏集管理收进侧栏右键菜单',
    '!document.querySelector(".library-collection-row") && !document.querySelector(".libp .side .library-collection-actions")',
    undefined,
    'both',
  );
  await collectionContext(h, collection.id, '重命名');
  await input('input[aria-label="收藏集名称"]', `012多选改名${reduced}`);
  await key('Enter', {}, 'document.activeElement');
  await wait('!document.querySelector("input[aria-label=收藏集名称]")');
  await check(
    '普通收藏集重命名持久化',
    () =>
      database.listCollections().find((c) => c.id === collection.id).name ===
      `012多选改名${reduced}`,
    undefined,
    'once',
  );
  await key('a', mod, grid);
  await click('移出此收藏集', bar);
  await wait('!!document.querySelector(".libp .empty")');
  await check(
    '多选移出收藏集保留原图片',
    () =>
      database.listCollections().find((c) => c.id === collection.id).member_ids.length === 0 &&
      selected.every((id) => !!database.loadProject(id)),
    undefined,
    'once',
  );
  await collectionContext(h, collection.id, '删除');
  await click('取消', dialog);
  await check(
    '取消删除收藏集保留集合',
    () => database.listCollections().some((c) => c.id === collection.id),
    undefined,
    'once',
  );
  await collectionContext(h, collection.id, '删除');
  await click('删除', dialog);
  await wait('!document.querySelector("[role=dialog]:not(.leaving *)")');
  await h.until(
    () => !database.listCollections().some((item) => item.id === collection.id),
    '普通收藏集删除已写入数据库',
  );
  await check(
    '普通收藏集删除不删除图片',
    () =>
      !database.listCollections().some((c) => c.id === collection.id) &&
      selected.every((id) => !!database.loadProject(id)),
    undefined,
    'once',
  );
  await all();
  await selectCard(0);
  await waitDetail();
  const id = await e('document.querySelector(".col.detail").dataset.detailId');
  const original = database.loadProject(id).name;
  await click('重命名', 'document.querySelector(".detail .dacts")');
  await input('.lname-edit input', original + ' 012');
  await key('Enter', {}, 'document.activeElement');
  await h.until(() => database.loadProject(id).name === original + ' 012', '图片重命名');
  await wait('!document.querySelector(".lname-edit input")');
  await waitDetail();
  await check(
    '图片重命名同步到数据库和详情',
    () => database.loadProject(id).name === original + ' 012',
    undefined,
    'once',
  );
  const calls = doubles.calls.length;
  await click('在文件夹中显示', 'document.querySelector(".detail .dacts")');
  await h.until(() => doubles.calls.length > calls, '显示文件');
  await check(
    '在文件夹中显示指向图库副本',
    () =>
      doubles.calls
        .slice(calls)
        .some(
          (c) => c.kind === 'showItemInFolder' && c.value === database.loadProject(id).image_path,
        ),
    undefined,
    'once',
  );
  await waitDetail();
  await click('重命名', 'document.querySelector(".detail .dacts")');
  await input('.lname-edit input', original);
  await key('Enter', {}, 'document.activeElement');
  await h.until(() => database.loadProject(id).name === original, '恢复测试名称');
  await selectCard(0);
  await selectCard(1, mod);
  const trashed = await e(
    '[...document.querySelectorAll(".card.picked")].map(c=>c.dataset.groupId.replace("project:",""))',
  );
  await click('移入回收站', bar);
  await h.until(() => trashed.every((id) => database.loadProject(id).deleted_at), '多选移入');
  await check(
    '多选操作条批量移入回收站',
    () => trashed.length === 2 && trashed.every((id) => !!database.loadProject(id).deleted_at),
    undefined,
    'once',
  );
  await h.checkSoon(
    '多张回收通知使用数量文案',
    'document.querySelector(".toasts").textContent.includes("已将 2 张移入回收站")',
    undefined,
    undefined,
    undefined,
    'once',
  );
  await click('回收站', side);
  // Select only the two new trash records; leave pre-existing trash untouched.
  for (const id of trashed) {
    await wait(`!!document.querySelector('.card[data-group-id="project:${id}"]')`);
    await e(
      `document.querySelector('.card[data-group-id="project:${id}"]').dispatchEvent(new MouseEvent('click',{bubbles:true,...${JSON.stringify(mod)}}))`,
    );
  }
  await click('恢复', bar);
  await h.until(() => trashed.every((id) => !database.loadProject(id).deleted_at), '多选恢复');
  await check(
    '回收站多选操作条批量恢复',
    () => trashed.every((id) => !database.loadProject(id).deleted_at),
    undefined,
    'once',
  );
  await all();
  await selectCard(0);
  await waitDetail();
  await key(' ', {}, grid);
  await wait('!!document.querySelector(".viewer-ov")');
  const viewer = 'document.querySelector(".viewer-ov")';
  await click('下一张', viewer);
  const next = await e('document.querySelector(".viewer-bar > .mono").textContent');
  await click('上一张', viewer);
  await check(
    '大图上一张和下一张按钮切换图片',
    'document.querySelector(".viewer-bar > .mono").textContent!==' + JSON.stringify(next),
    undefined,
    'once',
  );
  await key('Escape', {}, viewer);
  await click('在工作台打开', 'document.querySelector(".col.detail")');
  await wait('document.querySelector(".tb [aria-current=page]")?.textContent.trim()==="工作台"');
  await check(
    '关闭大图后从详情栏在工作台打开',
    '!document.querySelector(".viewer-ov")',
    undefined,
    'once',
  );
  await click('图片库', 'document.querySelector(".tb")');
  await wait(
    `document.querySelector('.tb [aria-current=page]')?.textContent.trim()==='图片库' && !document.querySelector('.app-page-surface.leaving') && document.querySelector('.gallery-search input')?.checkVisibility()`,
    '图片库换页完成后再使用搜索快捷键',
  );
  await key('k', mod, scope);
  await wait('document.activeElement.matches(".gallery-search input")');
  await check(
    'Mod+K 聚焦图片库搜索',
    'document.activeElement.matches(".gallery-search input")',
    undefined,
    'once',
  );
}
