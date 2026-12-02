// 拖图到「填入提示词」以后的小框（doc/design.md 2.14「拖入图片」）：勾选要从图片填入当前作品的几项，
// 勾了的整项替换，没勾的不动；填入后通知里可以撤销。
import { useEffect, useState } from 'react';
import { CheckRow } from '../kit/controls';
import { Dialog, useAsk } from '../kit/dialog';
import { useNotifications } from '../kit/toast';
import { errorCode, invokeUI } from '../lib/commands';
import type { PromptImportPart } from '../shared/commands';
import type { ImageProject } from '../shared/types';
import { modelName, samplerName } from './parameterControls';

export interface PromptImportRequest {
  tabId: string;
  path: string;
  /** 图片的文件名，标题下面写从哪张图填入 */
  fileName: string;
  /** image.read 读出来的图片 */
  project: ImageProject;
  /** 当前作品：判断哪几项会被替换 */
  current: ImageProject | null;
}

interface Row {
  part: PromptImportPart;
  label: string;
  /** 图片里这一项的内容摘要；空字符串表示图片里没有 */
  detail: string;
  /** 默认勾选 */
  on: boolean;
}

const LABELS: Record<PromptImportPart, string> = {
  prompt: '基础提示词',
  undesired: '负面提示词',
  characters: '角色',
  params: '生成参数',
  size: '尺寸',
};

function rowsOf(project: ImageProject): Row[] {
  const m = project.metadata;
  const chars = project.prompt_structure?.characters || [];
  const p = project.params;
  return [
    { part: 'prompt', label: LABELS.prompt, detail: m?.prompt_raw?.trim() || '', on: true },
    {
      part: 'undesired',
      label: LABELS.undesired,
      detail: m?.negative_prompt?.trim() || '',
      on: true,
    },
    {
      part: 'characters',
      label: LABELS.characters,
      detail: chars.length
        ? `${chars.length} 个：${chars
            .map((c, i) =>
              /^Character \d+$/i.test(c.label) || !c.label ? `角色 ${i + 1}` : c.label,
            )
            .join('、')}`
        : '',
      on: true,
    },
    {
      part: 'params',
      label: LABELS.params,
      detail: p
        ? [modelName(p.model), `${p.steps} 步`, `引导强度 ${p.scale}`, samplerName(p.sampler)].join(
            ' · ',
          )
        : '',
      on: false,
    },
    {
      part: 'size',
      label: LABELS.size,
      detail: m?.width && m?.height ? `${m.width} × ${m.height}` : '',
      on: false,
    },
  ];
}

export function PromptImport({
  request,
  onClose,
}: {
  request: PromptImportRequest | null;
  onClose: () => void;
}) {
  const notify = useNotifications();
  const [dialog, ask] = useAsk();
  const rows = request ? rowsOf(request.project) : [];
  const [picked, setPicked] = useState<Set<PromptImportPart>>(new Set());
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (request)
      setPicked(
        new Set(
          rowsOf(request.project)
            .filter((r) => r.detail && r.on)
            .map((r) => r.part),
        ),
      );
  }, [request]);
  const toggle = (part: PromptImportPart, on: boolean) =>
    setPicked((s) => {
      const n = new Set(s);
      if (on) n.add(part);
      else n.delete(part);
      return n;
    });
  const apply = async () => {
    if (!request || !picked.size) return;
    const parts = rows.filter((r) => picked.has(r.part)).map((r) => r.part);
    const call = (dropReferences?: boolean) =>
      invokeUI('prompt.import', {
        tabId: request.tabId,
        path: request.path,
        parts,
        ...(dropReferences ? { dropReferences } : {}),
      });
    setBusy(true);
    try {
      let result;
      try {
        result = await call();
      } catch (e) {
        // 换模型会去掉新模型没有的参考：和参数页换模型一样先问（2.26）
        if (errorCode(e) !== 'needs_confirm') throw e;
        const to = modelName(request.project.params?.model);
        if (
          !(await ask({
            title: `切换到 ${to}？`,
            body: `${to} 不支持当前作品的部分参考图，填入生成参数后将移除这些参考`,
            ok: '填入',
          }))
        )
          return;
        result = await call(true);
      }
      onClose();
      const names = parts.map((p) => LABELS[p]).join('、');
      notify({
        text: [`已填入${names}`, ...(result.notes || [])].join('；'),
        ...(result.undoId
          ? {
              action: {
                label: '撤销',
                onClick: () =>
                  void invokeUI('workbench.undo', { undoId: result.undoId }).catch((e) =>
                    notify({ text: (e as Error).message, tone: 'error' }),
                  ),
              },
            }
          : {}),
      });
    } catch (e) {
      notify({ text: (e as Error).message, tone: 'error' });
    } finally {
      setBusy(false);
    }
  };
  const currentChars = request?.current?.prompt_structure?.characters?.length || 0;
  return (
    <>
      <Dialog
        open={!!request}
        onClose={onClose}
        className="pimp"
        label="填入提示词"
        data={{ 'data-dialog': 'prompt-import' }}
      >
        {request && (
          <>
            <h3>填入提示词</h3>
            <p>
              从「<span className="pimp-file">{request.fileName}</span>
              」填入当前作品。勾选的内容将替换当前作品中的对应部分
            </p>
            <div className="pimp-list">
              {rows.map((r) => (
                <div key={r.part} className={`pimp-item ${r.detail ? '' : 'off'}`}>
                  <CheckRow
                    on={!!r.detail && picked.has(r.part)}
                    onChange={(v) => r.detail && toggle(r.part, v)}
                  >
                    <b>{r.label}</b>
                    <small className={r.part === 'prompt' || r.part === 'undesired' ? 'mono' : ''}>
                      {r.detail ||
                        (r.part === 'characters' ? '图片中没有角色' : `图片中没有${r.label}`)}
                    </small>
                    {r.part === 'characters' && r.detail && currentChars > 0 && (
                      <small>将替换当前的 {currentChars} 个角色</small>
                    )}
                  </CheckRow>
                </div>
              ))}
            </div>
            <div className="acts">
              <button className="btn quiet" onClick={onClose}>
                取消
              </button>
              <button
                className={`btn ink ${busy ? 'loading' : ''} ${picked.size ? '' : 'is-off'}`}
                data-action="prompt-import-apply"
                aria-disabled={!picked.size || busy || undefined}
                onClick={() => !busy && void apply()}
              >
                填入
              </button>
            </div>
          </>
        )}
      </Dialog>
      {dialog}
    </>
  );
}
