// 素材回收站：删掉的常用块、角色、整套、随机池和 Vibe 都先到这里，可以恢复（doc/design.md 2.25）。
// 卡片和素材网格同一种（封面加名称和一行说明），说明写类型和什么时候删的；Agent 删的在封面角上标出来。
// 详情栏只读：封面、名称、删除时间和内容，底部"恢复"和"永久删除"，和图片库回收站一样。
import { BlurImg } from '../kit/blur';
import { Icon } from '../kit/controls';
import type { Material, TrashedMaterial, TrashKind } from '../shared/materials';
import { MaterialContent } from '../workbench/Insert';
import { TextCover, VibeThumb } from './MaterialGrid';
import { NOUN, SetContent, coverId, typeText, useExamples, type Vibe } from './parts';

export const TRASH_KINDS: TrashKind[] = ['block', 'character', 'set', 'pool', 'vibe'];

const DAY = 24 * 60 * 60 * 1000;
const startOfDay = (t: number) => {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

/** 卡片上：今天删除、昨天删除、3 天前删除，超过 30 天写日期 */
export function deletedAgo(iso: string, now = Date.now()) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '已删除';
  const days = Math.round((startOfDay(now) - startOfDay(t)) / DAY);
  if (days <= 0) return '今天删除';
  if (days === 1) return '昨天删除';
  if (days <= 30) return `${days} 天前删除`;
  const d = new Date(t);
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日删除`;
}

/** 详情栏上：具体到分钟 */
export function deletedAt(iso: string, now = Date.now()) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const year = d.getFullYear() === new Date(now).getFullYear() ? '' : `${d.getFullYear()} 年 `;
  return `${year}${d.getMonth() + 1} 月 ${d.getDate()} 日 ${hm} 删除`;
}

export const trashNoun = (t: TrashedMaterial) =>
  t.kind === 'block' && t.material?.negative ? '负面常用块' : NOUN[t.kind];

/** 回收站里的 Vibe 当成库里的 Vibe 画参考图 */
const vibeOf = (t: TrashedMaterial): Vibe => ({
  id: t.id,
  name: t.name,
  thumbnail: t.vibe?.thumbnail ?? null,
  library: true,
  models: t.vibe?.models || [],
  sources: [],
});

/** 搜索用：名称、标签和内容 */
export const trashText = (t: TrashedMaterial) => {
  const m = t.material;
  if (!m) return t.name;
  const blocks = [
    ...m.blocks,
    ...(m.negativeBlocks || []),
    ...(m.characters || []).flatMap((c) => [...c.blocks, ...c.negativeBlocks]),
  ];
  return [
    t.name,
    ...(m.labels || []),
    ...(m.entries || []).map((e) => e.text),
    ...blocks.map((b) => b.content),
  ].join('\n');
};

function Cover({ t, big }: { t: TrashedMaterial; big?: boolean }) {
  const m = t.material;
  const ex = useExamples(m?.examples || []);
  if (t.kind === 'vibe')
    return big ? (
      <div className="pic mdet-pic vibe" data-enter="fade">
        <VibeThumb v={vibeOf(t)} />
      </div>
    ) : (
      <div className="mcov pic">
        <VibeThumb v={vibeOf(t)} />
        {t.deletedBy === 'agent' && <span className="stack mtrash-by">Agent</span>}
      </div>
    );
  const cover = m ? ex.find((e) => e.id === coverId(m)) || ex[0] : undefined;
  if (big)
    return cover ? (
      <div className="pic mdet-pic" key={cover.id} data-enter="fade">
        <BlurImg image={cover.rec} path={cover.image} eye="md" alt="" draggable={false} />
      </div>
    ) : null;
  return (
    <div className="mtrash-cov">
      {cover ? (
        <div className="mcov pic">
          <BlurImg image={cover.rec} path={cover.thumb} eye={false} alt="" draggable={false} />
        </div>
      ) : m ? (
        <TextCover m={m} />
      ) : (
        <div className="mcov text" />
      )}
      {t.deletedBy === 'agent' && <span className="stack mtrash-by">Agent</span>}
    </div>
  );
}

export function TrashCard({
  t,
  on,
  fading,
  menuOpen,
  onSelect,
  onMenu,
}: {
  t: TrashedMaterial;
  on: boolean;
  fading: boolean;
  menuOpen: boolean;
  onSelect: () => void;
  onMenu: (at: [number, number]) => void;
}) {
  return (
    <div
      className={`mrow mcard mtrash ${on ? 'on' : ''} ${fading ? 'fading' : ''}`}
      data-key={`mt-${t.id}`}
      data-flip=""
      data-enter="fade"
    >
      <div
        className="mrow-h mcard-h"
        data-mat={t.id}
        data-trash-kind={t.kind}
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
        <Cover t={t} />
        <b className="mrow-name mcard-name">{t.name}</b>
        <span className="mcard-meta">
          {trashNoun(t)} · {deletedAgo(t.deletedAt)}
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

function Content({ m }: { m: Material }) {
  if (m.kind === 'set') return <SetContent m={m} />;
  if (m.kind === 'pool')
    return (
      <div className="mat-sub">
        <div className="mat-sub-h">
          <span className="label">条目 · {m.entries?.length || 0}</span>
        </div>
        {m.entries?.length ? (
          <ul className="mtrash-lines">
            {m.entries.map((e) => (
              <li key={e.id}>{e.text}</li>
            ))}
          </ul>
        ) : (
          <p className="help">还没有条目</p>
        )}
      </div>
    );
  const negative =
    m.kind === 'character' && m.negativeBlocks?.some((b) => b.type !== 'tags' || b.tags.length);
  return (
    <>
      <div className="mat-sub">
        <div className="mat-sub-h">
          <span className="label">内容</span>
        </div>
        <MaterialContent m={m} max={Infinity} />
      </div>
      {negative && (
        <div className="mat-sub">
          <div className="mat-sub-h">
            <span className="label">负面提示词</span>
          </div>
          <MaterialContent m={{ ...m, blocks: m.negativeBlocks! }} max={Infinity} />
        </div>
      )}
    </>
  );
}

export function TrashDetail({
  t,
  onRestore,
  onDelete,
}: {
  t: TrashedMaterial;
  onRestore: () => void;
  onDelete: () => void;
}) {
  const m = t.material;
  const meta = [
    m ? typeText(m) : trashNoun(t),
    deletedAt(t.deletedAt),
    t.deletedBy === 'agent' ? '由 Agent 删除' : '',
  ].filter(Boolean);
  return (
    <>
      <div className="scroll">
        <Cover t={t} big />
        <div className="caption dcap mdet-cap">
          <b className="lname mdet-name">{t.name}</b>
          <span className="meta">{meta.join(' · ')}</span>
        </div>
        <div className="mdet-body">
          {t.kind === 'pool' && (
            <p className="help">
              恢复之前，提示词里用到这个随机池的随机块在生成时会报错；恢复后照常抽取。
            </p>
          )}
          {t.kind === 'vibe' && (
            <p className="help">
              {t.vibe?.models.length
                ? '恢复后编码照常可用，再用不收费。已经生成的图片和版本不受影响。'
                : '还没编码。已经生成的图片和版本不受影响。'}
            </p>
          )}
          {m && <Content m={m} />}
        </div>
      </div>
      <div className="mdet-acts">
        <button className="btn quiet sm" onClick={onRestore}>
          <Icon name="arrow-go-back-line" />
          恢复
        </button>
        <span className="sp" />
        <button className="btn danger sm" onClick={onDelete}>
          永久删除
        </button>
      </div>
    </>
  );
}
