import type { PromptBlock } from '../lib/promptDocument';
import type { PromptCharacter } from './types';

export interface Material {
  id: string;
  kind: 'block' | 'character' | 'pool' | 'set';
  entries?: import('../lib/randomPrompt').PoolEntry[];
  name: string;
  uses: number;
  blocks: PromptBlock[];
  character?: PromptCharacter;
  negative?: boolean;
  negativeBlocks?: PromptBlock[];
  /** 整套提示词（2.25）：blocks、negativeBlocks 是基础提示词和负面，这里是每个角色 */
  characters?: {
    character: PromptCharacter;
    blocks: PromptBlock[];
    negativeBlocks: PromptBlock[];
  }[];
  useCoords?: boolean;
  /** Exact spacing and tag annotations of the two base sections. */
  separators?: string[];
  negativeSeparators?: string[];
  tags?: import('./types').Tag[];
  negativeTags?: import('./types').Tag[];
  useOrder?: boolean;
  examples: string[];
  /** 用户自己加的标签（画风、场景、服饰……），一项可以有几个；素材页按它筛选 */
  labels?: string[];
  /** 封面用哪一张示例图（examples 里的 id）；不填或不在 examples 里时用第一张 */
  cover?: string;
}
export interface TidyChange {
  id: string;
  scope: string;
  block: number;
  before: string;
  after: string;
  type: 'tags' | 'paragraph';
  title: string;
  reason: string;
}

/** 回收站里的一项：常用块、角色、整套、随机池，或 Vibe 库里的一个 Vibe */
export type TrashKind = Material['kind'] | 'vibe';

export interface TrashedMaterial {
  /** 删除前的 id，恢复后不变 */
  id: string;
  kind: TrashKind;
  name: string;
  /** 移入回收站的时间（ISO） */
  deletedAt: string;
  /** 谁删的：界面里删的是 ui，命令行（Agent）删的是 agent */
  deletedBy: 'ui' | 'agent';
  /** kind 不是 vibe 时：删除前的完整素材，用来画卡片和详情 */
  material?: Material;
  /** kind 是 vibe 时：参考图和编码过的模型 */
  vibe?: { thumbnail: string | null; models: string[] };
}
