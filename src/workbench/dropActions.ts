// 向已打开标签页的工作台拖图时分区选择动作（doc/design.md 2.14「拖入图片」）：
// 左边大块新建作品（默认），右边一列用于当前作品；不可用的变淡并写明原因。
import {
  MAX_PRECISE,
  MAX_VIBES,
  MODEL_CAPS,
  PRECISE_COST,
  VIBE_ENCODE_COST,
  type ModelId,
} from '../shared/params';
import type { ImageProject } from '../shared/types';
import { modelName } from './parameterControls';

export type DropZone = 'new' | 'prompt' | 'base' | 'vibe' | 'precise';

/** 拖动状态：installFileDrop 给的 zone 是指针下的分区，fileCount 是拖着的文件数（拖动途中拿不到文件名） */
export interface DragState {
  active: boolean;
  valid?: boolean;
  zone?: string;
  fileCount?: number;
}

export interface DropOption {
  zone: Exclude<DropZone, 'new'>;
  label: string;
  icon: string;
  /** 可用时的说明 */
  hint: string;
  /** 不可用的原因；可用时是空字符串 */
  off: string;
}

const left = (used: number, max: number, count: number) =>
  used >= max ? `最多 ${max} 个` : used + count > max ? `最多还能添加 ${max - used} 个` : '';

export function dropOptions(
  project: ImageProject | null | undefined,
  relay: boolean,
  fileCount = 1,
): DropOption[] {
  const count = Math.max(1, fileCount || 1);
  const many = count > 1;
  const params = project?.params;
  const model = params?.model;
  const caps = model ? MODEL_CAPS[model as ModelId] : undefined;
  const refs = project?.references || { vibes: [], precise: [] };
  const name = modelName(model);
  const noParams = '此作品没有生成参数';
  return [
    {
      zone: 'prompt',
      label: '填入提示词',
      icon: 'file-text-line',
      hint: '选择要填入的内容',
      off: !project ? '此标签页没有内容' : many ? '只能从一张图片填入' : '',
    },
    {
      zone: 'base',
      label: '用作底图',
      icon: 'image-2-line',
      hint: refs.base ? '替换当前底图' : '按这张图片生成（图生图）',
      off: !params
        ? noParams
        : !caps?.img2img
          ? `${name} 不支持底图`
          : many
            ? '底图只能用一张图片'
            : '',
    },
    {
      zone: 'vibe',
      label: '添加为 Vibe',
      icon: 'contrast-drop-2-line',
      hint: relay ? '' : `首次编码 ${VIBE_ENCODE_COST} Anlas`,
      off: !params
        ? noParams
        : !caps?.references
          ? `${name} 不支持 Vibe`
          : refs.precise.length
            ? '不可与精确参考同时使用'
            : relay
              ? '中转站不支持编码新图片'
              : left(refs.vibes.length, MAX_VIBES, count),
    },
    {
      zone: 'precise',
      label: '添加为精确参考',
      icon: 'user-star-line',
      hint: relay ? '指定角色、画风或服装' : `每张加收 ${PRECISE_COST} Anlas`,
      off: !params
        ? noParams
        : !caps?.precise
          ? `${name} 不支持精确参考`
          : refs.vibes.length
            ? '不可与 Vibe 同时使用'
            : left(refs.precise.length, MAX_PRECISE, count),
    },
  ];
}

/** 指针所在的分区；不在任何分区上（空隙、遮罩外圈）算新建作品 */
export function hoveredZone(state: DragState): DropZone {
  const z = state.zone as DropZone;
  return z && ['prompt', 'base', 'vibe', 'precise'].includes(z) ? z : 'new';
}
