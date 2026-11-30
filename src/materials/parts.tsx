// 素材页共用的小部件：网格加详情栏
import { useEffect, useState } from 'react';
import { Kbd, isMod } from '../kit/controls';
import { invokeUI } from '../lib/commands';
import type { BlurImage } from '../kit/blur';
import type { PromptBlock } from '../lib/promptDocument';
import type { Material } from '../shared/materials';
import { MaterialContent, setSummary } from '../workbench/Insert';

export type Kind = 'block' | 'character' | 'set' | 'pool' | 'vibe';

/**
 * Vibe 页列的是 Vibe 库：编码过的、导入的 .naiv4vibe，以及只在图片里读到过的。
 * 旧的 material.vibes 只返回 id、name、sources，缺的字段按"只在图片里"补齐。
 */
export type Vibe = {
  id: string;
  name: string;
  thumbnail: string | null;
  /** 在 Vibe 库里（编码过或导入的）；false 是只在图片里读到过 */
  library: boolean;
  models: string[];
  sources: { id: string; name: string; thumbnail: string }[];
};

export const TABS: [Kind, string, string][] = [
  ['block', '常用块', 'stack-line'],
  ['character', '角色', 'user-3-line'],
  ['set', '整套', 'file-list-3-line'],
  ['pool', '随机池', 'dice-line'],
  ['vibe', 'Vibe', 'palette-line'],
];

export const NOUN: Record<Kind, string> = {
  block: '常用块',
  character: '角色',
  set: '整套提示词',
  vibe: 'Vibe',
  pool: '随机池',
};

// 名词前后接中文时，英文名词两边留空格（"搜索 Vibe 的名称"）
export const sp = (n: string) => (/^[A-Za-z]/.test(n) ? ` ${n} ` : n);

export type Part = 'self' | 'negative' | number;

export const UNDO_MS = 5000;

// ---------- 示例图片：按图片 id 读缩略图和名称，读过的记下来 ----------
/** thumb、image 是文件路径；rec 是图片记录，决定要不要模糊（2.37） */
export type Example = {
  id: string;
  thumb: string;
  image: string;
  rec: BlurImage;
  name: string;
  file: string;
};

export const exampleCache = new Map<string, Promise<Example | null>>();

export function loadExample(id: string) {
  let p = exampleCache.get(id);
  if (!p) {
    p = invokeUI('library.get', { id })
      .then(({ project }) =>
        project.deleted_at
          ? null
          : {
              id,
              thumb: project.thumbnail_path || project.image_path,
              image: project.image_path,
              rec: project as BlurImage,
              name: project.name || '',
              file: project.image_path.split(/[\\/]/).pop() || '',
            },
      )
      .catch(() => null);
    exampleCache.set(id, p);
  }
  return p;
}

export function useExamples(ids: string[]) {
  const [list, setList] = useState<Example[]>([]);
  const key = ids.join(',');
  useEffect(() => {
    let live = true;
    void Promise.all(ids.map(loadExample)).then(
      (rows) => live && setList(rows.filter((x): x is Example => !!x)),
    );
    return () => {
      live = false;
    };
  }, [key]);
  return list;
}

/** 封面：指定的那张（还在示例里），否则第一张示例图 */
export const coverId = (m: Material) =>
  m.cover && m.examples.includes(m.cover) ? m.cover : m.examples[0] || '';

export const labelsOf = (m: Material) => m.labels || [];

export const contentText = (m: Material) =>
  m.kind === 'pool'
    ? (m.entries || []).map((e) => e.text).join('\n')
    : [
        ...m.blocks,
        ...(m.negativeBlocks || []),
        ...(m.characters || []).flatMap((c) => [...c.blocks, ...c.negativeBlocks]),
      ]
        .map((b) => b.content)
        .join('\n\n');

export const typeText = (m: Material) => {
  if (m.kind === 'pool') return `${m.entries?.length || 0} 条`;
  if (m.kind === 'set') return setSummary(m);
  if (m.kind === 'character') {
    const neg = (m.negativeBlocks || []).reduce(
      (n, b) => n + (b.type === 'tags' ? b.tags.length : 0),
      0,
    );
    return `${m.blocks.length} 块${neg ? ` · 负面 ${neg} 个 Tag` : ''}`;
  }
  const b = m.blocks[0];
  return b?.type === 'tags' ? `${m.negative ? '负面 · ' : ''}Tag 块 · ${b.tags.length} 个` : '段落';
};

export const modelShort = (id: string) =>
  ({
    'nai-diffusion-4-full': 'V4',
    'nai-diffusion-4-curated-preview': 'V4 Curated',
    'nai-diffusion-4-5-full': 'V4.5',
    'nai-diffusion-4-5-curated': 'V4.5 Curated',
  })[id] || id;

export const vibeMeta = (v: Vibe) =>
  v.library
    ? v.models.length
      ? `已编码 · ${v.models.map(modelShort).join('、')}`
      : '还没编码'
    : `出自 ${v.sources.length} 张图片`;

const hasTags = (blocks: PromptBlock[] | undefined) =>
  !!blocks?.some((b) => b.type !== 'tags' || b.tags.length);

/** 整套提示词的内容：基础提示词、负面、每个角色（2.25），只看不改 */
export function SetContent({ m }: { m: Material }) {
  const part = (label: string, blocks: PromptBlock[] | undefined, empty: string, key?: number) => (
    <div className="mat-sub" key={key}>
      <div className="mat-sub-h">
        <span className="label">{label}</span>
      </div>
      {hasTags(blocks) ? (
        <MaterialContent m={{ ...m, blocks: blocks! }} max={Infinity} />
      ) : (
        <p className="help">{empty}</p>
      )}
    </div>
  );
  return (
    <>
      {part('基础提示词', m.blocks, '没有内容')}
      {part('负面提示词', m.negativeBlocks, '没有 Tag')}
      {(m.characters || []).flatMap((c, i) => [
        part(c.character.label, c.blocks, '没有内容', i * 2),
        hasTags(c.negativeBlocks)
          ? part(`${c.character.label} · 负面`, c.negativeBlocks, '', i * 2 + 1)
          : null,
      ])}
    </>
  );
}

/**
 * 编辑一块素材：素材是模板，插进提示词时复制一份，所以改这里只影响以后插入的地方；
 * 想保留原来的可以"另存为新的"。Ctrl Enter 保存，Esc 取消；Tag 写成 1.2::tag:: 带权重。
 */
export function EditBox({
  text,
  tags,
  noun,
  onChange,
  onCancel,
  onSave,
}: {
  text: string;
  tags: boolean;
  noun: string;
  onChange: (text: string) => void;
  onCancel: () => void;
  onSave: (asNew: boolean) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const ok = !!text.trim();
  const save = async (asNew: boolean) => {
    if (!ok || busy) return;
    setBusy(true);
    try {
      await onSave(asNew);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <label className={`field mat-edit ${tags ? 'mono' : ''}`}>
        <textarea
          autoFocus
          rows={tags ? 5 : 6}
          spellCheck={false}
          aria-label="素材内容"
          value={text}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              onCancel();
            } else if (e.key === 'Enter' && isMod(e)) {
              e.preventDefault();
              void save(false);
            }
          }}
        />
      </label>
      <span className="help">
        修改只影响以后插入的地方，已经用过的提示词和图片不变。
        {tags ? '' : '保存后译文需要重新生成。'}
      </span>
      <div className="mat-acts wrap">
        <span className="help key-hint">
          <Kbd keys="Mod Enter" />
          <span>保存</span>
          <Kbd keys="Esc" />
          <span>取消</span>
        </span>
        <span className="sp" />
        <button className="btn quiet sm" onClick={onCancel}>
          取消
        </button>
        <button className="btn sm" disabled={!ok || busy} onClick={() => void save(true)}>
          另存为新的{noun}
        </button>
        <button
          className={`btn ink sm ${busy ? 'loading' : ''}`}
          disabled={!ok || busy}
          data-tip={ok ? undefined : '内容不能为空'}
          onClick={() => void save(false)}
        >
          保存
        </button>
      </div>
    </>
  );
}
