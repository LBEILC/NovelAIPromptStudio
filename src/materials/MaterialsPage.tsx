// 素材页：网格加详情栏
// 左边五类；中间是这一类的卡片网格，上面搜索和标签筛选；右边详情栏显示选中那一项的全部内容。
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Icon, isMod } from '../kit/controls';
import { ContextMenu, type MenuEntry } from '../kit/menu';
import { FlipScope, dur, ms, useIndicator } from '../kit/motion';
import { useResizable } from '../kit/resize';
import { useNotifications } from '../kit/toast';
import { writeClipboardText } from '../lib/clipboard';
import { invokeUI } from '../lib/commands';
import { Swap } from '../settings/parts';
import type { Material } from '../shared/materials';
import { MaterialCard, VibeCard } from './MaterialGrid';
import { MaterialDetail, VibeDetail, type MetaPatch } from './MaterialDetail';
import { poolChanged } from './PoolBody';
import { Kind, NOUN, Part, TABS, UNDO_MS, Vibe, contentText, labelsOf, sp } from './parts';

const DETAIL_WIDTH_KEY = 'novelai-prompt-studio.materials-detail-width.v1';

type VibeRaw = {
  id: string;
  name: string;
  thumbnail?: string | null;
  library?: boolean;
  models?: string[];
  sources: Vibe['sources'];
};
const vibeOf = (v: VibeRaw): Vibe => ({
  id: v.id,
  name: v.name,
  thumbnail: v.thumbnail ?? null,
  library: !!v.library,
  models: v.models || [],
  sources: v.sources || [],
});

export function MaterialsPage({
  target,
  onShowImage,
}: {
  /** 要看的那一类，以及要选中的那一项（从工作台跳过来时） */
  target?: { kind: string; id?: string; n: number };
  onShowImage?: (id: string) => void;
}) {
  const notify = useNotifications();
  const [items, setItems] = useState<Material[]>([]);
  const [vibes, setVibes] = useState<Vibe[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [kind, setKind] = useState<Kind>('block');
  const [q, setQ] = useState('');
  const [label, setLabel] = useState('');
  const [sel, setSel] = useState('');
  const [rename, setRename] = useState<{ id: string; text: string } | null>(null);
  const [fading, setFading] = useState<string[]>([]);
  const [hidden, setHidden] = useState<string[]>([]);
  const [menu, setMenu] = useState<{ at: [number, number]; id: string } | null>(null);
  const side = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const detailCol = useRef<HTMLDivElement>(null);
  const deletes = useRef(new Map<string, number>());
  const scrollTo = useRef('');
  useIndicator(side, [kind]);
  const rz = useResizable(detailCol, {
    key: 'mdetail',
    edge: 'left',
    min: () => ms('--popover-w'),
    max: () => ms('--prompt-w'),
    def: () => ms('--detail-w'),
    storage: DETAIL_WIDTH_KEY,
    label: '详情栏宽度',
  });

  const reload = async () => {
    const [m, v] = await Promise.all([
      invokeUI('material.list', {}),
      invokeUI('material.vibes', {}),
    ]);
    setItems(m.items);
    setVibes(v.items.map(vibeOf));
    setLoaded(true);
  };
  useEffect(() => {
    void reload().catch((e) => notify({ text: (e as Error).message, tone: 'error' }));
  }, []);
  // 每次回到这一页都重新读一遍（工作台里可能刚存了新的）
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const io = new IntersectionObserver((es) => {
      if (es.some((e) => e.isIntersecting)) void reload().catch(() => {});
      else setMenu(null);
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  useEffect(() => {
    if (!target) return;
    const k = (['block', 'character', 'set', 'pool', 'vibe'] as Kind[]).includes(
      target.kind as Kind,
    )
      ? (target.kind as Kind)
      : 'block';
    setKind(k);
    setQ('');
    setLabel('');
    setRename(null);
    if (target.id) {
      setSel(target.id);
      scrollTo.current = target.id;
    }
  }, [target?.n]);
  useLayoutEffect(() => {
    const id = scrollTo.current;
    if (!id) return;
    const row = list.current?.querySelector(`[data-mat="${CSS.escape(id)}"]`);
    if (!row) return;
    scrollTo.current = '';
    row.scrollIntoView({ block: 'nearest', behavior: dur(1) ? 'smooth' : 'auto' });
  });

  const query = q.trim().toLowerCase();
  const ofKind = useMemo(
    () => items.filter((m) => m.kind === kind && !hidden.includes(m.id)),
    [items, kind, hidden],
  );
  // 这一类里的标签，按用的个数从多到少；筛选中的标签没人用了也留着，免得筛选条在手底下消失
  const labels = useMemo(() => {
    const n = new Map<string, number>();
    for (const m of ofKind) for (const l of labelsOf(m)) n.set(l, (n.get(l) || 0) + 1);
    if (label && !n.has(label)) n.set(label, 0);
    return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh'));
  }, [ofKind, label]);
  const shown = useMemo(
    () =>
      kind === 'vibe'
        ? vibes.filter(
            (v) =>
              !query ||
              `${v.name} ${v.sources.map((s) => s.name).join(' ')}`.toLowerCase().includes(query),
          )
        : ofKind.filter(
            (m) =>
              (!label || labelsOf(m).includes(label)) &&
              (!query ||
                `${m.name}\n${labelsOf(m).join(' ')}\n${contentText(m)}`
                  .toLowerCase()
                  .includes(query)),
          ),
    [ofKind, vibes, kind, query, label],
  );
  // 选中的不在结果里了（切换分类、搜索、删掉）：选第一项
  const current = shown.find((x) => x.id === sel) || shown[0];
  const currentId = current?.id || '';
  useEffect(() => {
    if (sel !== currentId && !fading.includes(sel)) setSel(currentId);
  }, [currentId]);

  // 换一批（切换分类、搜索、筛选标签）：结果真的变了才整块换内容
  const gen = useRef({ n: 0, key: '', sig: '' });
  const sig = shown.map((x) => x.id).join(',');
  const batch = `${kind}|${query}|${label}`;
  if (gen.current.key !== batch) {
    if (gen.current.sig !== `${kind}:${sig}`) gen.current.n++;
    gen.current.key = batch;
  }
  gen.current.sig = `${kind}:${sig}`;

  const count = (k: Kind) =>
    k === 'vibe'
      ? vibes.length
      : items.filter((m) => m.kind === k && !hidden.includes(m.id)).length;
  const switchTo = (k: Kind) => {
    if (k === kind) return;
    setKind(k);
    setLabel('');
    setRename(null);
  };

  // Ctrl K 聚焦搜索；方向键在网格里换选中的那一项
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!root.current?.getClientRects().length) return;
      if (isMod(e) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        search.current?.focus();
        search.current?.select();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  const gridKey = (e: React.KeyboardEvent) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    const t = e.target as HTMLElement;
    if (!t.matches('[data-mat]')) return;
    const cards = [...(list.current?.querySelectorAll<HTMLElement>('.mgrid [data-mat]') || [])];
    const i = cards.indexOf(t);
    if (i < 0) return;
    const top = cards[i].getBoundingClientRect().top;
    const perRow = Math.max(1, cards.filter((c) => c.getBoundingClientRect().top === top).length);
    const d = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -perRow, ArrowDown: perRow }[e.key]!;
    const next = cards[Math.max(0, Math.min(cards.length - 1, i + d))];
    e.preventDefault();
    next.focus();
    setSel(next.dataset.mat || '');
    next.scrollIntoView({ block: 'nearest' });
  };

  const commitRename = async (save: boolean) => {
    const r = rename;
    setRename(null);
    if (!r || !save) return;
    const name = r.text.trim();
    const v = vibes.find((x) => x.id === r.id);
    if (v) {
      if (!name || name === v.name) return;
      setVibes((all) => all.map((x) => (x.id === r.id ? { ...x, name } : x)));
      try {
        await invokeUI('vibe.rename', { id: r.id, name });
      } catch (e) {
        notify({ text: `重命名失败：${(e as Error).message}`, tone: 'error' });
        void reload();
      }
      return;
    }
    const m = items.find((x) => x.id === r.id);
    if (!m || !name || name === m.name) return;
    setItems((all) => all.map((x) => (x.id === r.id ? { ...x, name } : x)));
    try {
      await invokeUI('material.rename', { id: r.id, name });
      if (m.kind === 'pool') poolChanged();
    } catch (e) {
      notify({ text: `重命名失败：${(e as Error).message}`, tone: 'error' });
      void reload();
    }
  };
  const copy = (m: Material) =>
    void writeClipboardText(contentText(m)).then(
      () => notify({ text: `已复制「${m.name}」`, tone: 'success' }),
      (e) => notify({ text: `复制失败：${(e as Error).message}`, tone: 'error' }),
    );
  // 标签、示例图片、封面：先在界面上改，失败了再读回来
  const saveMeta = async (m: Material, patch: MetaPatch) => {
    setItems((all) =>
      all.map((x) =>
        x.id === m.id
          ? {
              ...x,
              ...(patch.labels ? { labels: patch.labels } : {}),
              ...(patch.examples ? { examples: patch.examples } : {}),
              ...(patch.cover !== undefined ? { cover: patch.cover || undefined } : {}),
            }
          : x,
      ),
    );
    try {
      const { item } = await invokeUI('material.meta', { id: m.id, ...patch });
      setItems((all) => all.map((x) => (x.id === m.id ? item : x)));
    } catch (e) {
      notify({ text: `保存失败：${(e as Error).message}`, tone: 'error' });
      void reload();
    }
  };
  // 编辑内容：保存是原地改（用过次数不变）；另存为新的放在原来那份后面并选中
  const saveEdit = async (m: Material, part: Part, text: string, asNew: boolean) => {
    try {
      const { item } = await invokeUI('material.update', {
        id: m.id,
        text,
        ...(part === 'negative'
          ? { negative: true }
          : typeof part === 'number'
            ? { block: part }
            : {}),
        ...(asNew ? { asNew: true } : {}),
      });
      if (asNew) {
        setItems((all) => {
          const next = [...all];
          next.splice(next.findIndex((x) => x.id === m.id) + 1, 0, item);
          return next;
        });
        setSel(item.id);
        scrollTo.current = item.id;
        notify({ text: `已另存为「${item.name}」`, tone: 'success' });
      } else {
        setItems((all) => all.map((x) => (x.id === m.id ? item : x)));
        notify({ text: '已保存', tone: 'success' });
      }
      return true;
    } catch (e) {
      notify({ text: `保存失败：${(e as Error).message}`, tone: 'error' });
      return false;
    }
  };
  // 删除：先淡出，再从网格里拿掉（其他卡片补位）；通知里可以撤销，几秒后才真的删
  const remove = (m: Material) => {
    setFading((f) => [...f, m.id]);
    window.setTimeout(() => {
      setFading((f) => f.filter((x) => x !== m.id));
      setHidden((h) => [...h, m.id]);
      const timer = window.setTimeout(() => {
        deletes.current.delete(m.id);
        void invokeUI('material.delete', { id: m.id })
          .then(() => {
            setItems((all) => all.filter((x) => x.id !== m.id));
            setHidden((h) => h.filter((x) => x !== m.id));
            if (m.kind === 'pool') poolChanged();
          })
          .catch((e) => {
            setHidden((h) => h.filter((x) => x !== m.id));
            notify({ text: `删除失败：${(e as Error).message}`, tone: 'error' });
          });
      }, UNDO_MS);
      deletes.current.set(m.id, timer);
      notify({
        text: `已删除${sp(NOUN[m.kind]).trimEnd()}「${m.name}」`,
        tone: 'success',
        duration: UNDO_MS,
        action: {
          label: '撤销',
          onClick: () => {
            clearTimeout(deletes.current.get(m.id));
            deletes.current.delete(m.id);
            setHidden((h) => h.filter((x) => x !== m.id));
            setSel(m.id);
          },
        },
      });
    }, dur(1));
  };
  // 离开软件前把还在等撤销的删掉
  useEffect(() => {
    const flush = () => {
      for (const [id, t] of deletes.current) {
        clearTimeout(t);
        void invokeUI('material.delete', { id });
      }
      deletes.current.clear();
    };
    window.addEventListener('beforeunload', flush);
    return () => window.removeEventListener('beforeunload', flush);
  }, []);

  // 新建随机池：起个不重名的名字，选中并进入改名
  const createPool = async () => {
    const names = new Set(items.filter((m) => m.kind === 'pool').map((m) => m.name));
    let name = '新的随机池',
      n = 2;
    while (names.has(name)) name = `新的随机池 ${n++}`;
    try {
      const { item } = await invokeUI('material.pool.create', { name });
      setItems((all) => [item, ...all]);
      setQ('');
      setLabel('');
      setSel(item.id);
      setRename({ id: item.id, text: item.name });
      scrollTo.current = item.id;
      poolChanged();
    } catch (e) {
      notify({ text: (e as Error).message, tone: 'error' });
    }
  };
  // 导入 Vibe：.naiv4vibe 或图片，系统的选择文件对话框在主进程里打开
  const importVibes = async () => {
    try {
      const r = await invokeUI('vibe.import', {});
      if (r.canceled) return;
      await reload();
      if (r.items[0]) {
        setSel(r.items[0].id);
        scrollTo.current = r.items[0].id;
      }
      const skipped = r.skipped.length
        ? `，${r.skipped.length} 个没有导入：${r.skipped[0].name} ${r.skipped[0].reason}`
        : '';
      if (r.items.length || skipped)
        notify({
          text: `已导入 ${r.items.length} 个 Vibe${skipped}`,
          tone: r.items.length ? 'success' : 'error',
        });
    } catch (e) {
      notify({ text: `导入失败：${(e as Error).message}`, tone: 'error' });
    }
  };
  const removeVibe = async (v: Vibe) => {
    try {
      await invokeUI('vibe.delete', { id: v.id });
      notify({ text: `已从 Vibe 库删除“${v.name}”`, tone: 'success' });
      await reload();
    } catch (e) {
      notify({ text: `删除失败：${(e as Error).message}`, tone: 'error' });
    }
  };

  const menuItem = menu && items.find((m) => m.id === menu.id);
  const menuVibe = menu && vibes.find((v) => v.id === menu.id);
  const lastMenu = useRef<Material | Vibe | null>(null);
  if (menuItem || menuVibe) lastMenu.current = menuItem || menuVibe || null;
  const menuItems = (x: Material | Vibe | null): MenuEntry[] => {
    if (!x) return [];
    if (!('kind' in x))
      return x.library
        ? [
            { label: '重命名', onSelect: () => setRename({ id: x.id, text: x.name }) },
            'sep',
            { label: '从 Vibe 库删除', danger: true, onSelect: () => void removeVibe(x) },
          ]
        : [];
    return [
      { label: '重命名', onSelect: () => setRename({ id: x.id, text: x.name }) },
      { label: '复制', onSelect: () => copy(x) },
      'sep',
      { label: '删除', danger: true, onSelect: () => remove(x) },
    ];
  };

  const empty = () => {
    const noun = sp(NOUN[kind]).trimEnd();
    if (query || label)
      return (
        <div className="empty">
          <h3>未找到匹配的{noun}</h3>
          <p>
            {query
              ? `${label ? `标签「${label}」中，` : ''}名称、标签和内容中均不包含「${q.trim()}」。`
              : `没有带标签「${label}」的${noun}。`}
          </p>
          <div className="acts">
            <button
              className="btn"
              onClick={() => {
                setQ('');
                setLabel('');
                search.current?.focus();
              }}
            >
              {query && label ? '清除搜索和筛选' : query ? '清除搜索' : '显示全部'}
            </button>
          </div>
        </div>
      );
    return (
      <div className="empty">
        <h3>暂无{noun}</h3>
        <p>
          {
            {
              block: '在工作台中打开块的菜单并选择「存为常用块」，即可在此处反复使用',
              character: '在工作台中打开角色的「更多」菜单并选择「存为角色」，即可在此处反复使用',
              set: '在工作台提示词栏顶部点击「整套」并选择「存为整套提示词」，即可将基础提示词、负面和所有角色一并保存，之后一键套用',
              pool: '随机池用于存放一组可互换的内容，每行一条，如画师串、动作、背景等。提示词中的随机块在每张图片生成前从中抽取',
              vibe: '生成时编码过的 Vibe 会保存在此处，也可导入 .naiv4vibe 文件或图片；导入含 Vibe 的图片后，其中用到的 Vibe 也会列在此处',
            }[kind]
          }
        </p>
        {(kind === 'pool' || kind === 'vibe') && (
          <div className="acts">
            {kind === 'pool' ? (
              <button className="btn ink" onClick={() => void createPool()}>
                新建随机池
              </button>
            ) : (
              <button className="btn ink" onClick={() => void importVibes()}>
                导入 Vibe…
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  const curMaterial = kind !== 'vibe' ? (current as Material | undefined) : undefined;
  const curVibe = kind === 'vibe' ? (current as Vibe | undefined) : undefined;

  return (
    <div className="body matp" ref={root}>
      <div className="side has-ind" ref={side} aria-label="素材分类" data-feature="materials">
        <i className="ind" />
        {TABS.map(([k, name, icon]) => (
          <div
            key={k}
            className={`it ${kind === k ? 'on' : ''}`}
            role="button"
            tabIndex={0}
            aria-current={kind === k ? 'true' : undefined}
            onClick={() => switchTo(k)}
            onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && switchTo(k)}
          >
            <Icon name={icon} />
            <span className="nm">{name}</span>
            <span className="n">{loaded ? count(k) : ''}</span>
          </div>
        ))}
      </div>
      <div className="col mat-col">
        <div className="col-h mtools">
          <label className="field grow">
            <Icon name="search-line" />
            <input
              ref={search}
              placeholder={`搜索${sp(NOUN[kind])}的名称${kind === 'vibe' ? '' : '、标签或内容'}`}
              aria-label="搜索素材"
              autoComplete="off"
              spellCheck={false}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && q) {
                  e.stopPropagation();
                  setQ('');
                }
              }}
            />
            {q && (
              <button
                className="btn quiet sm icon lq-x"
                aria-label="清除搜索"
                onClick={() => {
                  setQ('');
                  search.current?.focus();
                }}
              >
                <Icon name="close-line" />
              </button>
            )}
          </label>
          {kind === 'pool' && (
            <button className="btn sm" onClick={() => void createPool()}>
              <Icon name="add-line" />
              新建随机池
            </button>
          )}
          {kind === 'vibe' && (
            <button className="btn sm" onClick={() => void importVibes()}>
              <Icon name="upload-2-line" />
              导入 Vibe…
            </button>
          )}
        </div>
        {kind !== 'vibe' && labels.length > 0 && (
          <div className="mfilter" role="toolbar" aria-label="按标签筛选">
            <button
              className={`mf-it ${label ? '' : 'on'}`}
              aria-pressed={!label}
              onClick={() => setLabel('')}
            >
              全部<span className="n">{ofKind.length}</span>
            </button>
            {labels.map(([l, n]) => (
              <button
                key={l}
                className={`mf-it ${label === l ? 'on' : ''}`}
                aria-pressed={label === l}
                onClick={() => setLabel(label === l ? '' : l)}
              >
                {l}
                <span className="n">{n}</span>
              </button>
            ))}
          </div>
        )}
        <div className="scroll" ref={list}>
          <Swap k={String(gen.current.n)}>
            {!loaded ? null : shown.length ? (
              <>
                <FlipScope root={list}>
                  <div className="mlist mgrid" onKeyDown={gridKey}>
                    {kind === 'vibe'
                      ? (shown as Vibe[]).map((v) => (
                          <VibeCard
                            key={v.id}
                            v={v}
                            on={currentId === v.id}
                            menuOpen={menu?.id === v.id}
                            onSelect={() => setSel(v.id)}
                            onMenu={
                              v.library
                                ? (at) => setMenu(menu?.id === v.id ? null : { at, id: v.id })
                                : undefined
                            }
                          />
                        ))
                      : (shown as Material[]).map((m) => (
                          <MaterialCard
                            key={m.id}
                            m={m}
                            on={currentId === m.id}
                            fading={fading.includes(m.id)}
                            menuOpen={menu?.id === m.id}
                            onSelect={() => {
                              if (rename && rename.id !== m.id) void commitRename(true);
                              setSel(m.id);
                            }}
                            onMenu={(at) => setMenu(menu?.id === m.id ? null : { at, id: m.id })}
                          />
                        ))}
                  </div>
                </FlipScope>
                <div className="label lcount">
                  {shown.length} 个{sp(NOUN[kind]).trimEnd()}
                  {label && ` · 标签“${label}”`}
                </div>
              </>
            ) : (
              empty()
            )}
          </Swap>
        </div>
      </div>
      {current && (
        <div className="col detail mdetail" ref={detailCol} data-detail-id={current.id}>
          {rz.handle}
          <Swap k={`${kind}:${current.id}`} className="dswap">
            <div className="dframe">
              {curMaterial ? (
                <MaterialDetail
                  m={curMaterial}
                  all={items}
                  rename={rename?.id === curMaterial.id ? rename.text : null}
                  onRename={(text) => setRename({ id: curMaterial.id, text })}
                  onRenameDone={(save) => void commitRename(save)}
                  onMenu={(at) => setMenu({ at, id: curMaterial.id })}
                  onCopy={() => copy(curMaterial)}
                  onSave={(part, text, asNew) => saveEdit(curMaterial, part, text, asNew)}
                  onPoolChange={(item) =>
                    setItems((all) => all.map((x) => (x.id === item.id ? item : x)))
                  }
                  onMeta={(patch) => void saveMeta(curMaterial, patch)}
                  onShowImage={onShowImage}
                />
              ) : curVibe ? (
                <VibeDetail
                  v={curVibe}
                  rename={rename?.id === curVibe.id ? rename.text : null}
                  onRename={(text) => setRename({ id: curVibe.id, text })}
                  onRenameDone={(save) => void commitRename(save)}
                  onMenu={curVibe.library ? (at) => setMenu({ at, id: curVibe.id }) : undefined}
                  onShowImage={onShowImage}
                />
              ) : null}
            </div>
          </Swap>
        </div>
      )}
      <ContextMenu
        at={menuItem || menuVibe ? menu!.at : null}
        onClose={() => setMenu(null)}
        className="lsp"
        items={menuItems(lastMenu.current)}
      />
    </div>
  );
}
