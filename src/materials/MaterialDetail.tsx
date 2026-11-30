// 素材的详情栏：网格里点一张卡片，右边显示它的全部内容。
// 从上到下：封面、名称和说明、标签、内容（可编辑的就地编辑）、示例图片（加、去掉、设为封面），底部是操作。
import { useEffect, useMemo, useRef, useState } from 'react';
import { BlurImg } from '../kit/blur';
import { Icon } from '../kit/controls';
import { useNotifications } from '../kit/toast';
import { invokeUI } from '../lib/commands';
import type { LibraryCard } from '../shared/types';
import type { Material } from '../shared/materials';
import { MaterialContent } from '../workbench/Insert';
import { PoolBody, poolChanged } from './PoolBody';
import { VibeThumb } from './MaterialGrid';
import {
  EditBox,
  NOUN,
  SetContent,
  coverId,
  labelsOf,
  typeText,
  useExamples,
  vibeMeta,
  type Part,
  type Vibe,
} from './parts';

export type MetaPatch = { labels?: string[]; examples?: string[]; cover?: string | null };

function Name({
  name,
  rename,
  onRename,
  onRenameDone,
}: {
  name: string;
  rename: string | null;
  onRename?: (text: string) => void;
  onRenameDone?: (save: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const renaming = rename !== null;
  useEffect(() => {
    if (renaming) {
      input.current?.focus();
      input.current?.select();
    }
  }, [renaming]);
  // 点到改名框以外：保存
  useEffect(() => {
    if (!renaming || !onRenameDone) return;
    const down = (e: PointerEvent) => {
      if (!(e.target instanceof Element) || !e.target.closest('.mrow-rename')) onRenameDone(true);
    };
    document.addEventListener('pointerdown', down, true);
    return () => document.removeEventListener('pointerdown', down, true);
  }, [renaming, onRenameDone]);
  if (renaming)
    return (
      <label className="field sm mrow-rename mdet-rename">
        <input
          ref={input}
          aria-label="名称"
          placeholder="名称"
          value={rename}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => onRename?.(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter') onRenameDone?.(true);
            if (e.key === 'Escape') onRenameDone?.(false);
          }}
        />
      </label>
    );
  return (
    <b
      className={`lname mdet-name ${onRename ? 'selectable' : ''}`}
      data-tip={onRename ? '重命名' : undefined}
      onClick={() => onRename?.(name)}
    >
      {name}
    </b>
  );
}

/** 标签（使用标签而非分组）：一项可以有几个，素材页顶部按它筛选 */
function Labels({
  labels,
  known,
  onChange,
}: {
  labels: string[];
  /** 这一类里已经用过的标签，按用得多少排好 */
  known: string[];
  onChange: (labels: string[]) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const q = (text || '').trim();
  const hints = known
    .filter((l) => !labels.includes(l) && (!q || l.toLowerCase().includes(q.toLowerCase())))
    .slice(0, 8);
  const add = (l: string) => {
    const name = l.trim();
    if (name && !labels.includes(name)) onChange([...labels, name]);
    setText('');
  };
  return (
    <div className="mdet-labels">
      <div className="mlabels">
        {labels.map((l) => (
          <span className="chip mlabel" key={l}>
            <b>{l}</b>
            <button
              className="btn quiet sm icon"
              aria-label={`去掉标签“${l}”`}
              onClick={() => onChange(labels.filter((x) => x !== l))}
            >
              <Icon name="close-line" />
            </button>
          </span>
        ))}
        {text === null ? (
          <button className="btn quiet sm mlabel-add" onClick={() => setText('')}>
            <Icon name="price-tag-3-line" />
            {labels.length ? '加标签' : '加标签，比如画风、场景、服饰'}
          </button>
        ) : (
          <label className="field sm mlabel-input">
            <input
              autoFocus
              aria-label="新标签"
              placeholder="标签名，回车加入"
              value={text}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setText(e.target.value)}
              onBlur={() => window.setTimeout(() => setText((t) => (t ? t : null)), 120)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (q) add(q);
                  else setText(null);
                }
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  setText(null);
                }
              }}
            />
          </label>
        )}
      </div>
      {text !== null && hints.length > 0 && (
        <div className="mlabel-hints" data-enter="fade">
          <span className="label">已有的</span>
          {hints.map((l) => (
            <button
              key={l}
              className="btn quiet sm"
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => add(l)}
            >
              {l}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** 从图片库挑示例图片：在示例下面原位展开，最近的图片按固定大小铺开，可以搜索 */
function ExamplePicker({
  have,
  onCancel,
  onAdd,
}: {
  have: string[];
  onCancel: () => void;
  onAdd: (ids: string[]) => void;
}) {
  const [q, setQ] = useState('');
  const [cards, setCards] = useState<LibraryCard[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    const t = window.setTimeout(
      () =>
        void invokeUI('library.search', { query: q.trim() || undefined, limit: 60 })
          .then((r) => live && setCards(r.items))
          .catch(() => live && setCards([])),
      q ? 200 : 0,
    );
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q]);
  const shown = (cards || []).filter((c) => !have.includes(c.id));
  return (
    <div className="mat-ex-pick" data-enter="fade">
      <div className="mat-ex-pick-h">
        <label className="field sm grow">
          <Icon name="search-line" />
          <input
            autoFocus
            aria-label="搜索图片"
            placeholder="搜索图片库：名称、Tag"
            value={q}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                if (q) setQ('');
                else onCancel();
              }
            }}
          />
        </label>
      </div>
      {cards && !shown.length ? (
        <span className="help">
          {q ? `没有找到包含“${q.trim()}”的图片。` : '图片库里还没有图片。'}
        </span>
      ) : (
        <div className="matex-grid">
          {shown.map((c) => {
            const on = picked.includes(c.id);
            return (
              <button
                key={c.id}
                className={`matex-c ${on ? 'on' : ''}`}
                aria-pressed={on}
                aria-label={c.name || '图片'}
                onClick={() =>
                  setPicked((p) => (p.includes(c.id) ? p.filter((x) => x !== c.id) : [...p, c.id]))
                }
              >
                <BlurImg
                  image={c}
                  path={c.thumbnail_path || c.image_path}
                  eye={false}
                  alt=""
                  draggable={false}
                />
                <span className="matex-on">
                  <Icon name="check-line" />
                </span>
              </button>
            );
          })}
        </div>
      )}
      <div className="mat-acts">
        <span className="help">最近的 60 张，搜索可以找更早的</span>
        <span className="sp" />
        <button className="btn quiet sm" onClick={onCancel}>
          取消
        </button>
        <button className="btn ink sm" disabled={!picked.length} onClick={() => onAdd(picked)}>
          {picked.length ? `添加 ${picked.length} 张` : '添加'}
        </button>
      </div>
    </div>
  );
}

function Examples({
  m,
  onMeta,
  onShowImage,
}: {
  m: Material;
  onMeta: (patch: MetaPatch) => void;
  onShowImage?: (id: string) => void;
}) {
  const ex = useExamples(m.examples);
  const cover = coverId(m);
  const [picking, setPicking] = useState(false);
  useEffect(() => setPicking(false), [m.id]);
  return (
    <div className="mat-sub mat-ex">
      <div className="mat-sub-h">
        <span className="label">示例图片{ex.length ? ` · ${ex.length}` : ''}</span>
      </div>
      <div className="mex-grid">
        {ex.map((e) => (
          <span className={`mex-it ${e.id === cover ? 'cover' : ''}`} key={e.id} data-enter="fade">
            <BlurImg
              image={e.rec}
              path={e.thumb}
              eye={false}
              alt=""
              draggable={false}
              data-tip="在图片库中查看"
              onClick={() => onShowImage?.(e.id)}
            />
            {e.id === cover ? (
              ex.length > 1 && <span className="mex-cover">封面</span>
            ) : (
              <button
                className="mex-act mex-setcover"
                data-tip="设为封面"
                aria-label="设为封面"
                onClick={() => onMeta({ cover: e.id })}
              >
                <Icon name="image-2-line" />
              </button>
            )}
            <button
              className="mex-act mat-ex-x"
              data-tip="从示例里去掉（图片还在图片库）"
              aria-label="去掉这张示例图片"
              onClick={() =>
                onMeta({
                  examples: m.examples.filter((x) => x !== e.id),
                  ...(e.id === m.cover ? { cover: null } : {}),
                })
              }
            >
              <Icon name="close-line" />
            </button>
          </span>
        ))}
        {!picking && (
          <button
            className="mat-ex-add mex-add"
            aria-label="添加示例图片"
            data-tip="从图片库添加示例图片"
            onClick={() => setPicking(true)}
          >
            <Icon name="add-line" />
          </button>
        )}
      </div>
      {!ex.length && !picking && (
        <span className="help">加几张用它生成的图，网格里就用第一张当封面，一眼认出是什么。</span>
      )}
      {picking && (
        <ExamplePicker
          have={m.examples}
          onCancel={() => setPicking(false)}
          onAdd={(ids) => {
            setPicking(false);
            onMeta({ examples: [...m.examples, ...ids] });
          }}
        />
      )}
    </div>
  );
}

/** 随机池：从常用块加条目。每块变成一条，内容是复制进来的，之后改常用块不影响池子 */
function BlockImport({
  m,
  blocks,
  onDone,
}: {
  m: Material;
  blocks: Material[];
  onDone: (item: Material | null) => void;
}) {
  const notify = useNotifications();
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const have = new Set((m.entries || []).map((e) => e.text));
  const query = q.trim().toLowerCase();
  const shown = blocks.filter(
    (b) =>
      !b.negative &&
      b.blocks[0] &&
      (!query || `${b.name}\n${b.blocks[0].content}`.toLowerCase().includes(query)),
  );
  const add = async () => {
    setBusy(true);
    let item: Material | null = null;
    let added = 0;
    try {
      for (const id of picked) {
        const b = blocks.find((x) => x.id === id);
        const text = b?.blocks[0]?.content.replace(/\s*\n+\s*/g, ' ').trim();
        if (!text || have.has(text)) continue;
        have.add(text);
        item = (await invokeUI('material.pool.entry.add', { id: m.id, text })).item;
        added++;
      }
      if (item) poolChanged();
      notify({ text: `已从常用块加入 ${added} 条`, tone: 'success' });
      onDone(item);
    } catch (e) {
      notify({ text: (e as Error).message, tone: 'error' });
      setBusy(false);
    }
  };
  return (
    <div className="mat-sub mpool-import" data-enter="fade">
      <div className="mat-sub-h">
        <span className="label">从常用块添加</span>
      </div>
      <label className="field sm">
        <Icon name="search-line" />
        <input
          autoFocus
          aria-label="搜索常用块"
          placeholder="搜索常用块的名称或内容"
          value={q}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              if (q) setQ('');
              else onDone(null);
            }
          }}
        />
      </label>
      <div className="mpool-list">
        {shown.length ? (
          shown.map((b) => {
            const on = picked.includes(b.id);
            const dup = have.has(b.blocks[0].content.replace(/\s*\n+\s*/g, ' ').trim());
            return (
              <button
                key={b.id}
                className={`pickrow mpool-row ${on ? 'on' : ''}`}
                disabled={dup}
                aria-pressed={on}
                data-tip={dup ? '池子里已经有这一条' : undefined}
                onClick={() =>
                  setPicked((p) => (p.includes(b.id) ? p.filter((x) => x !== b.id) : [...p, b.id]))
                }
              >
                <span className={`check ${on ? 'on' : ''}`}>
                  {on && <Icon name="check-line" />}
                </span>
                <span className="mpool-t">
                  <b>{b.name}</b>
                  <span className="mono">{b.blocks[0].content}</span>
                </span>
              </button>
            );
          })
        ) : (
          <span className="help">{query ? '没有匹配的常用块。' : '还没有常用块。'}</span>
        )}
      </div>
      <div className="mat-acts">
        <span className="help">内容复制进池子，之后改常用块不影响这里</span>
        <span className="sp" />
        <button className="btn quiet sm" onClick={() => onDone(null)}>
          取消
        </button>
        <button
          className={`btn ink sm ${busy ? 'loading' : ''}`}
          disabled={!picked.length || busy}
          onClick={() => void add()}
        >
          {picked.length ? `加入 ${picked.length} 条` : '加入'}
        </button>
      </div>
    </div>
  );
}

export function MaterialDetail({
  m,
  all,
  rename,
  onRename,
  onRenameDone,
  onMenu,
  onCopy,
  onSave,
  onPoolChange,
  onMeta,
  onShowImage,
}: {
  m: Material;
  all: Material[];
  rename: string | null;
  onRename: (text: string) => void;
  onRenameDone: (save: boolean) => void;
  onMenu: (at: [number, number]) => void;
  onCopy: () => void;
  /** 保存编辑：part 是 'self'（常用块本身）、角色的第几块或 'negative'；成功时返回 true */
  onSave: (part: Part, text: string, asNew: boolean) => Promise<boolean>;
  onPoolChange: (item: Material) => void;
  onMeta: (patch: MetaPatch) => void;
  onShowImage?: (id: string) => void;
}) {
  const ex = useExamples(m.examples);
  const cover = ex.find((e) => e.id === coverId(m)) || ex[0];
  const [edit, setEdit] = useState<{ part: Part; text: string } | null>(null);
  const [importing, setImporting] = useState(false);
  useEffect(() => {
    setEdit(null);
    setImporting(false);
  }, [m.id]);
  // 这一类里用过的标签，用得多的在前
  const known = useMemo(() => {
    const n = new Map<string, number>();
    for (const x of all)
      if (x.kind === m.kind) for (const l of labelsOf(x)) n.set(l, (n.get(l) || 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1]).map(([l]) => l);
  }, [all, m.kind]);
  const startEdit = (part: Part) =>
    setEdit({
      part,
      text:
        part === 'negative'
          ? (m.negativeBlocks || []).map((b) => b.content).join(', ')
          : (part === 'self' ? m.blocks[0] : m.blocks[part])?.content || '',
    });
  const editBox = (part: Part, tags: boolean) =>
    edit?.part === part ? (
      <EditBox
        text={edit.text}
        tags={tags}
        noun={NOUN[m.kind]}
        onChange={(text) => setEdit({ part, text })}
        onCancel={() => setEdit(null)}
        onSave={async (asNew) => {
          if (await onSave(part, edit.text.trim(), asNew)) setEdit(null);
        }}
      />
    ) : null;
  const editButton = (part: Part) =>
    edit ? null : (
      <button
        className="btn quiet sm icon"
        aria-label="编辑"
        data-tip="编辑"
        onClick={() => startEdit(part)}
      >
        <Icon name="edit-line" />
      </button>
    );

  const content = () => {
    if (m.kind === 'pool')
      return importing ? (
        <BlockImport
          m={m}
          blocks={all.filter((x) => x.kind === 'block')}
          onDone={(item) => {
            if (item) onPoolChange(item);
            setImporting(false);
          }}
        />
      ) : (
        <PoolBody m={m} onChange={onPoolChange} onImport={() => setImporting(true)} />
      );
    if (m.kind === 'set') return <SetContent m={m} />;
    if (m.kind === 'character')
      return (
        <>
          {m.blocks.map((b, i) => (
            <div className="mat-sub" key={i}>
              <div className="mat-sub-h">
                <span className="label">{b.type === 'tags' ? 'Tag 块' : '段落'}</span>
                {edit?.part !== i && editButton(i)}
              </div>
              {editBox(i, b.type === 'tags') || (
                <MaterialContent m={{ ...m, blocks: [b] }} max={Infinity} />
              )}
            </div>
          ))}
          <div className="mat-sub">
            <div className="mat-sub-h">
              <span className="label">负面提示词</span>
              {edit?.part !== 'negative' && editButton('negative')}
            </div>
            {editBox('negative', true) ||
              (m.negativeBlocks?.some((b) => b.type !== 'tags' || b.tags.length) ? (
                <MaterialContent m={{ ...m, blocks: m.negativeBlocks }} max={Infinity} />
              ) : (
                <p className="help">没有 Tag</p>
              ))}
          </div>
        </>
      );
    return (
      <div className="mat-sub">
        <div className="mat-sub-h">
          <span className="label">内容</span>
          {edit?.part !== 'self' && editButton('self')}
        </div>
        {editBox('self', m.blocks[0]?.type === 'tags') || <MaterialContent m={m} max={Infinity} />}
      </div>
    );
  };

  return (
    <>
      <div className="scroll">
        {cover && (
          <div className="pic mdet-pic" key={cover.id} data-enter="fade">
            <BlurImg
              image={cover.rec}
              path={cover.image}
              eye="md"
              alt=""
              draggable={false}
              data-tip="在图片库中查看"
              onClick={() => onShowImage?.(cover.id)}
            />
          </div>
        )}
        <div className="caption dcap mdet-cap">
          <Name name={m.name} rename={rename} onRename={onRename} onRenameDone={onRenameDone} />
          <span className="meta">
            {typeText(m)}
            {m.kind !== 'pool' && ` · 用过 ${m.uses} 次`}
          </span>
        </div>
        <Labels labels={labelsOf(m)} known={known} onChange={(labels) => onMeta({ labels })} />
        <div className="mdet-body">
          {content()}
          <Examples m={m} onMeta={onMeta} onShowImage={onShowImage} />
        </div>
      </div>
      <div className="mdet-acts">
        <button className="btn quiet sm" onClick={onCopy}>
          <Icon name="file-copy-line" />
          复制
        </button>
        <span className="sp" />
        <button
          className="btn quiet sm icon mmore"
          aria-label="更多"
          aria-haspopup="menu"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            onMenu([r.right, r.bottom + 4]);
          }}
        >
          <Icon name="more-2-line" />
        </button>
      </div>
    </>
  );
}

export function VibeDetail({
  v,
  rename,
  onRename,
  onRenameDone,
  onMenu,
  onShowImage,
}: {
  v: Vibe;
  rename: string | null;
  onRename?: (text: string) => void;
  onRenameDone?: (save: boolean) => void;
  onMenu?: (at: [number, number]) => void;
  onShowImage?: (id: string) => void;
}) {
  return (
    <>
      <div className="scroll">
        <div className="pic mdet-pic vibe" key={v.id} data-enter="fade">
          <VibeThumb v={v} />
        </div>
        <div className="caption dcap mdet-cap">
          <Name
            name={v.name}
            rename={rename}
            onRename={v.library ? onRename : undefined}
            onRenameDone={onRenameDone}
          />
          <span className="meta">{vibeMeta(v)}</span>
        </div>
        <div className="mdet-body">
          <p className="help">
            {!v.library
              ? '只在图片里读到过：图片里只保存了 Vibe 的编码，没有参考图本身。'
              : v.models.length
                ? '已经编码过，在这些模型上再用不收费。在工作台“参考”页签的“从 Vibe 库选择…”里加进来。'
                : '还没编码：第一次在 V4.5 上用时编码，2 Anlas，之后再用不收费。在工作台“参考”页签的“从 Vibe 库选择…”里加进来。'}
          </p>
          {v.sources.length > 0 && (
            <div className="mat-sub mat-ex">
              <div className="mat-sub-h">
                <span className="label">用过它的图片 · {v.sources.length}</span>
              </div>
              <div className="mex-grid">
                {v.sources.map((s) => (
                  <span className="mex-it" key={s.id}>
                    <BlurImg
                      image={{ id: s.id }}
                      path={s.thumbnail}
                      eye={false}
                      alt=""
                      draggable={false}
                      data-tip={`${s.name || '图片'} · 在图片库中查看`}
                      onClick={() => onShowImage?.(s.id)}
                    />
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
      {onMenu && (
        <div className="mdet-acts">
          <span className="sp" />
          <button
            className="btn quiet sm icon mmore"
            aria-label="更多"
            aria-haspopup="menu"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              onMenu([r.right, r.bottom + 4]);
            }}
          >
            <Icon name="more-2-line" />
          </button>
        </div>
      )}
    </>
  );
}
