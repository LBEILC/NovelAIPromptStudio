// 素材网格：一项一张卡片，封面在上，下面只有名称和一行说明。
// 有示例图的用封面图；没有的是一张"文字卡"：把内容排在一张纸上（Tag 用等宽字体、分类色），
// 看得出是什么，又不在列表里铺长文本。完整内容在右边的详情栏里看。
// 保留验收用的钩子：.mrow 是一张卡片，[data-mat] 是能点的那一块，"更多"在 .mrow 里面。
import { BlurImg } from '../kit/blur';
import { Icon } from '../kit/controls';
import { catKey } from '../kit/categories';
import type { PromptBlock } from '../lib/promptDocument';
import type { Material } from '../shared/materials';
import { coverId, typeText, useExamples, vibeMeta, type Vibe } from './parts';

/** 文字卡上放多少个 Tag、几行条目：放满一张卡片就够了，再多也看不见 */
const TEXT_TAGS = 48;
const TEXT_LINES = 14;

function TagText({ block }: { block: PromptBlock }) {
  if (block.type !== 'tags') return <p className="mcov-prose">{block.content}</p>;
  const tags = block.tags.slice(0, TEXT_TAGS);
  return (
    <p className="mcov-tags">
      {tags.map((t, i) => (
        <span key={i} data-tc={catKey(t.category)}>
          {t.weight !== 1 ? `${t.weight}::${t.tag}::` : t.tag}
          {i < tags.length - 1 ? ', ' : ''}
        </span>
      ))}
    </p>
  );
}

/** 没有示例图时的封面 */
export function TextCover({ m }: { m: Material }) {
  if (m.kind === 'pool') {
    const entries = m.entries || [];
    return (
      <div className="mcov text pool">
        {entries.length ? (
          <ul className="mcov-lines">
            {entries.slice(0, TEXT_LINES).map((e) => (
              <li key={e.id}>{e.text}</li>
            ))}
          </ul>
        ) : (
          <span className="mcov-empty">还没有条目</span>
        )}
        <Icon name="dice-line" className="mcov-mark" />
      </div>
    );
  }
  const first = m.blocks.find((b) => b.type !== 'tags' || b.tags.length);
  return (
    <div className={`mcov text ${m.negative ? 'neg' : ''}`}>
      {first ? <TagText block={first} /> : <span className="mcov-empty">没有内容</span>}
      {m.kind === 'character' && <Icon name="user-3-line" className="mcov-mark" />}
      {m.kind === 'set' && <Icon name="file-list-3-line" className="mcov-mark" />}
    </div>
  );
}

export function MaterialCard({
  m,
  on,
  fading,
  menuOpen,
  onSelect,
  onMenu,
}: {
  m: Material;
  on: boolean;
  fading: boolean;
  menuOpen: boolean;
  onSelect: () => void;
  onMenu: (at: [number, number]) => void;
}) {
  const ex = useExamples(m.examples);
  const cover = ex.find((e) => e.id === coverId(m)) || ex[0];
  return (
    <div
      className={`mrow mcard ${on ? 'on' : ''} ${fading ? 'fading' : ''}`}
      data-key={`mr-${m.id}`}
      data-flip=""
      data-enter="fade"
    >
      <div
        className="mrow-h mcard-h"
        data-mat={m.id}
        role="button"
        tabIndex={0}
        aria-pressed={on}
        onClick={onSelect}
        onKeyDown={(e) => {
          if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            onSelect();
          }
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          onSelect();
          onMenu([e.clientX, e.clientY]);
        }}
      >
        {cover ? (
          <div className="mcov pic">
            <BlurImg image={cover.rec} path={cover.thumb} eye={false} alt="" draggable={false} />
            {ex.length > 1 && <span className="stack">{ex.length}</span>}
          </div>
        ) : (
          <TextCover m={m} />
        )}
        <b className="mrow-name mcard-name">{m.name}</b>
        <span className="mcard-meta">
          {typeText(m)}
          {m.kind !== 'pool' && m.uses > 0 && ` · 用过 ${m.uses} 次`}
        </span>
      </div>
      <button
        className={`btn quiet sm icon mmore ${menuOpen ? 'is-hover' : ''}`}
        aria-label="更多"
        aria-haspopup="menu"
        onClick={(e) => {
          e.stopPropagation();
          onSelect();
          const r = e.currentTarget.getBoundingClientRect();
          onMenu([r.right, r.bottom + 4]);
        }}
      >
        <Icon name="more-2-line" />
      </button>
    </div>
  );
}

/** Vibe 的参考图：库里存的是 data: 地址，只在图片里读到的用那张图的缩略图 */
export function VibeThumb({ v }: { v: Vibe }) {
  const src = v.thumbnail || v.sources[0]?.thumbnail || '';
  if (!src)
    return (
      <span className="mcov-ph">
        <Icon name="palette-line" />
      </span>
    );
  return src.startsWith('data:') ? (
    <img src={src} alt="" draggable={false} />
  ) : (
    <BlurImg
      image={v.sources[0] ? { id: v.sources[0].id } : null}
      path={src}
      eye={false}
      alt=""
      draggable={false}
    />
  );
}

export function VibeCard({
  v,
  on,
  menuOpen,
  onSelect,
  onMenu,
}: {
  v: Vibe;
  on: boolean;
  menuOpen: boolean;
  onSelect: () => void;
  onMenu?: (at: [number, number]) => void;
}) {
  return (
    <div className={`mrow mcard ${on ? 'on' : ''}`} data-key={`mr-${v.id}`} data-flip="">
      <div
        className="mrow-h mcard-h"
        data-mat={v.id}
        role="button"
        tabIndex={0}
        aria-pressed={on}
        onClick={onSelect}
        onKeyDown={(e) => {
          if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            onSelect();
          }
        }}
        onContextMenu={(e) => {
          if (!onMenu) return;
          e.preventDefault();
          onSelect();
          onMenu([e.clientX, e.clientY]);
        }}
      >
        <div className="mcov pic">
          <VibeThumb v={v} />
          {!v.library && <span className="stack">只在图片里</span>}
        </div>
        <b className="mrow-name mcard-name">{v.name}</b>
        <span className="mcard-meta">{vibeMeta(v)}</span>
      </div>
      {onMenu && (
        <button
          className={`btn quiet sm icon mmore ${menuOpen ? 'is-hover' : ''}`}
          aria-label="更多"
          aria-haspopup="menu"
          onClick={(e) => {
            e.stopPropagation();
            onSelect();
            const r = e.currentTarget.getBoundingClientRect();
            onMenu([r.right, r.bottom + 4]);
          }}
        >
          <Icon name="more-2-line" />
        </button>
      )}
    </div>
  );
}
