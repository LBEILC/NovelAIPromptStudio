// 角色位置（doc/design.md 2.26）：一块按作品宽高比显示的画布，所有角色的编号标记画在同一张图上。
// V5 点空白处放置选中的角色、拖动编号移动，任意一点；V4 和 V4.5 画布铺满 5×5 格，只能落在格心。
// 存的是用户放的那一点：V4 和 V4.5 上没有换格就不改它，切回 V5 还是原来的点。
import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { Seg } from '../kit/controls';
import {
  DEFAULT_POINT,
  freePosition,
  pointCell,
  pointText,
  readPoint,
  roundPoint,
  samePosition,
  snapPoint,
  type CharPoint,
} from '../shared/positions';
import type { ModelId } from '../shared/params';
import { Row } from './parameterControls';

type Guides = 'none' | 'thirds' | 'grid';
const GUIDE_KEY = 'nps.positionGuides';
const readGuides = (): Guides => {
  try {
    const v = globalThis.localStorage?.getItem(GUIDE_KEY);
    return v === 'none' || v === 'grid' ? v : 'thirds';
  } catch {
    return 'thirds';
  }
};
const LINES: Record<Guides, number[]> = {
  none: [],
  thirds: [1 / 3, 2 / 3],
  grid: [0.2, 0.4, 0.6, 0.8],
};
const CELLS = [1, 2, 3, 4, 5].flatMap((r) => ['A', 'B', 'C', 'D', 'E'].map((c) => `${c}${r}`));

export interface PositionChar {
  id: string;
  label: string;
}

export function PositionBoard({
  model,
  modelLabel,
  size,
  chars,
  positions,
  basePositions,
  baseAi,
  baseName,
  onPlace,
}: {
  model: ModelId;
  modelLabel: string;
  /** 实际发送的尺寸 */
  size: { width: number; height: number };
  chars: PositionChar[];
  /** 当前的位置记录（新的是点，旧草稿可能还是格号，读的时候换成格心） */
  positions: Record<string, unknown>;
  basePositions: Record<string, unknown>;
  baseAi: boolean;
  baseName: string;
  /** 写入位置；结束后（成功或失败）放下松手时先留着的那一点 */
  onPlace: (id: string, point: CharPoint) => Promise<unknown>;
}) {
  const free = freePosition(model);
  const stage = useRef<HTMLDivElement>(null);
  const [sel, setSel] = useState(chars[0]?.id || '');
  const [guides, setGuides] = useState<Guides>(readGuides);
  // 拖动中的点；松手后先留着，写完再放下，免得标记闪回原处。写入失败时回到原来的位置
  const [drag, setDrag] = useState<{ id: string; p: CharPoint; dx: number; dy: number } | null>(
    null,
  );
  const [hold, setHold] = useState<{ id: string; p: CharPoint } | null>(null);
  const selected = chars.some((c) => c.id === sel) ? sel : chars[0]?.id || '';

  const stored = (id: string) => readPoint(positions[id]) || DEFAULT_POINT;
  const baseOf = (id: string) => readPoint(basePositions[id]) || DEFAULT_POINT;
  const shown = (id: string): CharPoint => {
    const p = drag?.id === id ? drag.p : hold?.id === id ? hold.p : stored(id);
    return free ? p : snapPoint(p);
  };

  const pick = (e: PointerEvent, dx = 0, dy = 0): CharPoint => {
    const r = stage.current!.getBoundingClientRect();
    const p = roundPoint({
      x: (e.clientX - r.left) / r.width - dx,
      y: (e.clientY - r.top) / r.height - dy,
    });
    return free ? p : snapPoint(p);
  };
  // 只有真的换了位置才写：V4 和 V4.5 上落回同一格不改原来的点
  const place = (id: string, p: CharPoint) => {
    const s = stored(id);
    if (free ? p.x === s.x && p.y === s.y : samePosition(model, p, s)) return;
    const mine = { id, p };
    setHold(mine);
    void onPlace(id, p).finally(() => setHold((h) => (h === mine ? null : h)));
  };

  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !stage.current) return;
    const mk = (e.target as HTMLElement).closest<HTMLElement>('[data-char]');
    const id = mk?.dataset.char || selected;
    if (!id) return;
    e.preventDefault();
    setSel(id);
    stage.current.setPointerCapture(e.pointerId);
    if (mk) {
      // 按在编号上：记下按的位置和中心的偏移，拖动时不跳
      const r = stage.current.getBoundingClientRect();
      const cur = shown(id);
      const dx = (e.clientX - r.left) / r.width - cur.x,
        dy = (e.clientY - r.top) / r.height - cur.y;
      setDrag({ id, p: cur, dx, dy });
      mk.focus();
    } else setDrag({ id, p: pick(e), dx: 0, dy: 0 });
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (drag) setDrag({ ...drag, p: pick(e, drag.dx, drag.dy) });
  };
  const up = () => {
    if (!drag) return;
    place(drag.id, drag.p);
    setDrag(null);
  };

  const key = (id: string) => (e: KeyboardEvent<HTMLButtonElement>) => {
    const d: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const m = d[e.key];
    if (!m) return;
    e.preventDefault();
    setSel(id);
    // V5 每次 0.01，按住 Shift 0.1；V4 和 V4.5 每次一格
    const step = free ? (e.shiftKey ? 0.1 : 0.01) : 0.2;
    const cur = shown(id);
    const p = roundPoint({ x: cur.x + m[0] * step, y: cur.y + m[1] * step });
    place(id, free ? p : snapPoint(p));
  };

  const selCell = selected ? pointCell(shown(selected)) : '';
  const ar = size.width / size.height;
  return (
    <div className="posboard" data-feature="position-board">
      <div className="pos-wrap">
        <div
          ref={stage}
          className={`pos-stage ${free ? 'free' : 'cells'} ${drag ? 'dragging' : ''}`}
          style={{ '--ar': ar } as CSSProperties}
          data-model={free ? 'free' : 'grid'}
          aria-label={`角色位置画布，${size.width} × ${size.height}`}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={() => setDrag(null)}
        >
          {free ? (
            LINES[guides].map((t) => [
              <i key={`v${t}`} className="pos-line v" style={{ left: `${t * 100}%` }} />,
              <i key={`h${t}`} className="pos-line h" style={{ top: `${t * 100}%` }} />,
            ])
          ) : (
            <span className="pos-cells" aria-hidden>
              {CELLS.map((c) => (
                <i key={c} className={c === selCell ? 'on' : ''} />
              ))}
            </span>
          )}
          {chars.map((c, i) => {
            const p = shown(c.id);
            // 落在同一点的几个标记左右错开，都能看到、都能按住
            const same = chars.filter((o) => {
              const q = shown(o.id);
              return Math.abs(q.x - p.x) < 0.005 && Math.abs(q.y - p.y) < 0.005;
            });
            const k = same.findIndex((o) => o.id === c.id);
            const fan = same.length > 1 ? k - (same.length - 1) / 2 : 0;
            return (
              <button
                key={c.id}
                type="button"
                data-char={c.id}
                className={`pos-mk ${c.id === selected ? 'on' : ''} ${drag?.id === c.id ? 'drag' : ''}`}
                style={
                  { left: `${p.x * 100}%`, top: `${p.y * 100}%`, '--fan': fan } as CSSProperties
                }
                aria-label={`${c.label}：${pointText(model, p)}`}
                data-tip={`${c.label} · ${pointText(model, p)}`}
                onKeyDown={key(c.id)}
              >
                {i + 1}
              </button>
            );
          })}
        </div>
      </div>
      <div className="pos-tools">
        <span className="help">
          <span className="mono">
            {size.width} × {size.height}
          </span>
          {' · '}
          {free
            ? '点击画布放置选中的角色，拖动编号可移动'
            : `${modelLabel} 只能选 5×5 的格子，点击格子放置选中的角色`}
        </span>
        {free && (
          <Seg
            label="参考线"
            items={[
              ['none', '无'],
              ['thirds', '三分线'],
              ['grid', '网格'],
            ]}
            value={guides}
            onChange={(g) => {
              setGuides(g);
              try {
                globalThis.localStorage?.setItem(GUIDE_KEY, g);
              } catch {
                /* 记不住参考线不影响使用 */
              }
            }}
          />
        )}
      </div>
      {chars.map((c, i) => {
        const cur = shown(c.id);
        const was = baseOf(c.id);
        return (
          <div
            key={c.id}
            className={`pos-pick ${c.id === selected ? 'sel' : ''}`}
            onClick={() => setSel(c.id)}
          >
            <Row
              label={
                <span className="pos-name">
                  <b className="pos-no mono">{i + 1}</b>
                  {c.label}
                </span>
              }
              changed={baseAi || !samePosition(model, cur, was)}
              baseText={baseAi ? 'AI 选择' : pointText(model, was)}
              baseName={baseName}
              onReset={() => {
                const raw = readPoint(basePositions[c.id]);
                place(c.id, raw || DEFAULT_POINT);
              }}
            >
              <span className="mono pos-v">{pointText(model, cur)}</span>
            </Row>
          </div>
        );
      })}
    </div>
  );
}
