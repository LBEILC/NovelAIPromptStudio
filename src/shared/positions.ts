// 角色位置的坐标规则（doc/design.md 2.26「角色位置」）。界面和命令层共用这一份。
// 坐标是归一化的：左上 (0, 0)，右下 (1, 1)。V5 可以放在任意一点；V4 和 V4.5 只有 5×5 的格心，
// 发送前按官方客户端的规则换成格心（每一轴 floor(5 × v)，边界 0.2 归下一格，1 归最后一格）。

import type { ModelId } from './params';

/** 一个角色的位置 */
export interface CharPoint {
  x: number;
  y: number;
}
/** 5×5 的格号，A1 到 E5（列 A–E 从左到右，行 1–5 从上到下）。旧草稿存的是它 */
export type GridCell = `${'A' | 'B' | 'C' | 'D' | 'E'}${1 | 2 | 3 | 4 | 5}`;

/** 每一轴的五个格心，照官方客户端的字面值，不用浮点算式重建 */
export const GRID_CENTERS = [0.1, 0.3, 0.5, 0.7, 0.9] as const;
const COLS = 'ABCDE';
/** 新放置的点保留到 0.001（官方客户端的指针精度） */
export const POINT_STEP = 0.001;
/** 没有位置记录的角色放在正中 */
export const DEFAULT_POINT: CharPoint = { x: 0.5, y: 0.5 };

/** 能放在任意一点的模型（V5）；其余只能选 5×5 的格子 */
export const freePosition = (model: ModelId | string | null | undefined) =>
  typeof model === 'string' && model.startsWith('nai-diffusion-5-');
/** 手动指定位置至少要几个角色：V5 一个，V4 和 V4.5 两个（和官方客户端一致） */
export const minPositionCharacters = (model: ModelId | string | null | undefined) =>
  freePosition(model) ? 1 : 2;

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
/** 限制在 [0, 1] 并保留到 0.001 */
export const roundPoint = (p: CharPoint): CharPoint => ({
  x: Math.round(clamp01(p.x) * 1000) / 1000,
  y: Math.round(clamp01(p.y) * 1000) / 1000,
});
const axis = (v: number) =>
  Math.min(4, Math.max(0, Math.floor(5 * (Number.isFinite(v) ? v : 0.5))));
/** 点落在哪一格 */
export const pointCell = (p: CharPoint): GridCell =>
  `${COLS[axis(p.x)]}${axis(p.y) + 1}` as GridCell;
/** 格心 */
export const cellCenter = (cell: GridCell): CharPoint => ({
  x: GRID_CENTERS[COLS.indexOf(cell[0])],
  y: GRID_CENTERS[Number(cell[1]) - 1],
});
/** 点所在格的格心 */
export const snapPoint = (p: CharPoint): CharPoint => cellCenter(pointCell(p));

const isNum = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
/**
 * 读一条位置记录：新的是 { x, y }，旧草稿是格号（按格心解释，不丢信息）。认不出的返回 null。
 * 合法的点原样保留精度，只在用户移动以后才按 0.001 取整。
 */
export function readPoint(v: unknown): CharPoint | null {
  if (typeof v === 'string') return /^[A-E][1-5]$/.test(v) ? cellCenter(v as GridCell) : null;
  if (v && typeof v === 'object') {
    const { x, y } = v as Record<string, unknown>;
    if (isNum(x) && isNum(y) && x >= 0 && x <= 1 && y >= 0 && y <= 1) return { x, y };
  }
  return null;
}
/** 这个模型实际发送的点：V5 原样，V4 和 V4.5 换成格心 */
export const sentPoint = (model: ModelId | string | null | undefined, p: CharPoint): CharPoint =>
  freePosition(model) ? p : snapPoint(p);
/** 两个点在这个模型上发送出去是不是同一个位置 */
export const samePosition = (
  model: ModelId | string | null | undefined,
  a: CharPoint,
  b: CharPoint,
) => {
  const sa = sentPoint(model, a),
    sb = sentPoint(model, b);
  return sa.x === sb.x && sa.y === sb.y;
};
/** 界面上的写法：V5 是 "0.237, 0.684"，V4 和 V4.5 是格号 "B4" */
export const pointText = (model: ModelId | string | null | undefined, p: CharPoint) =>
  freePosition(model) ? `${p.x.toFixed(3)}, ${p.y.toFixed(3)}` : pointCell(p);
