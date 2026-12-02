// 放大、增强（doc/design.md 2.34，1.8）和变体（2.52）：舞台下面操作条上的三个按钮，各自一个小浮层。
// 放大不用调东西，只写结果尺寸和价格；增强选幅度（1–5）、放大档位（这张图能用的才列出来）和步数
// （默认取参数面板的步数）；变体只选张数（默认 3），强度和噪声固定为 0.8 / 0.1。
// 结果都是新的一版，接在这张图所在那一版下面；进度走生成队列。
import { useEffect, useState } from 'react';
import { Icon, Seg, Stepper } from '../kit/controls';
import { Pop } from '../kit/layer';
import { useNotifications } from '../kit/toast';
import { invokeUI } from '../lib/commands';
import type { EnhanceScale } from '../shared/generation';
import { FREE_STEPS, MEDIUM_FIXED, MODEL_CAPS, PARAMETER_LIMITS } from '../shared/params';
import type { ImageProject } from '../shared/types';
import { useGeneration } from '../state/generation';

type Op = 'upscale' | 'enhance' | 'variations';
type Estimate = Awaited<ReturnType<typeof invokeUI<'generate.estimate-op'>>>;
const SCALE_NAME: Record<string, string> = { '1': '1x', '1.5': '1.5x', '2': '2x', max: 'Max' };
const SCALE_TIP: Record<string, string> = {
  '1': '不放大',
  '1.5': '宽高各 1.5 倍',
  '2': '宽高各 2 倍',
  max: '尽可能放大到约 300 万像素',
};
/** 变体张数默认 3（和 NovelAI 网页一致），每张一次单图请求 */
const VARIATIONS_DEFAULT = 3;
const MAGNITUDE_TIP = ['强度 0.2', '强度 0.4', '强度 0.5', '强度 0.6', '强度 0.7，噪声 0.1'];

/** 参数面板上显示的步数（Medium 固定 14 步，和参数面板一致） */
export function draftSteps(params?: ImageProject['params']) {
  if (!params) return undefined;
  return MODEL_CAPS[params.model]?.effort && params.effort === 'Medium'
    ? MEDIUM_FIXED.steps
    : params.steps;
}

export function ImageOps({
  tabId,
  imageId,
  width,
  height,
  draftSteps,
  off,
  open,
  onOpen,
}: {
  tabId: string;
  imageId: string;
  width?: number;
  height?: number;
  /** 参数面板（草稿）当前的步数：增强默认用它 */
  draftSteps?: number;
  /** 图片文件找不到时不可用（和旁边几个按钮一样） */
  off?: string;
  open: Op | '';
  onOpen: (op: Op | '') => void;
}) {
  const notify = useNotifications();
  const relay = useGeneration().settings.connection === 'relay';
  const [magnitude, setMagnitude] = useState<'1' | '2' | '3' | '4' | '5'>('2');
  const [scale, setScale] = useState<string>('1.5');
  // 变体张数：同一次运行里记住上次选的
  const [count, setCount] = useState(VARIATIONS_DEFAULT);
  const [est, setEst] = useState<Estimate | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // 增强的步数：每次打开浮层都从参数面板的步数起算；在这里改的只用于这一次，不写回参数面板
  const [steps, setSteps] = useState<number | undefined>(draftSteps);
  // 后端返回 sourceSteps 才说明它认得 steps 入参；之前不发，免得命令校验拒绝
  const [stepsOk, setStepsOk] = useState(false);
  const sendSteps = open === 'enhance' && stepsOk && steps !== undefined ? { steps } : {};
  useEffect(() => {
    if (open === 'enhance') setSteps(draftSteps);
    // 只在打开时取一次；浮层开着时参数面板的变化不追
  }, [open, imageId]);
  const scaleValue = (s: string): EnhanceScale =>
    s === 'max' ? 'max' : (Number(s) as 1 | 1.5 | 2);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setError('');
    void invokeUI('generate.estimate-op', {
      tabId,
      imageId,
      op: open,
      ...(open === 'enhance'
        ? { magnitude: Number(magnitude) as 1 | 2 | 3 | 4 | 5, scale: scaleValue(scale) }
        : open === 'variations'
          ? { count }
          : {}),
      ...sendSteps,
    })
      .then((r) => {
        if (!live) return;
        setEst(r);
        if (open === 'enhance' && r.sourceSteps !== undefined) setStepsOk(true);
        // 这张图没有选中的档位（例如 2x）时退到能用的最大一档
        const list = (r.scales || []).map(String);
        if (open === 'enhance' && list.length && !list.includes(scale))
          setScale(list.includes('1.5') ? '1.5' : list[list.length - 1]);
      })
      .catch((e) => live && setError((e as Error).message));
    return () => {
      live = false;
    };
  }, [open, tabId, imageId, magnitude, scale, steps, stepsOk, count]);
  useEffect(() => {
    if (!open) setEst(null);
  }, [open]);
  const go = async () => {
    if (busy || !est || est.unavailable) return;
    setBusy(true);
    try {
      if (open === 'upscale') await invokeUI('generate.upscale', { tabId, imageId });
      else if (open === 'variations')
        await invokeUI('generate.variations', { tabId, imageId, count });
      else
        await invokeUI('generate.enhance', {
          tabId,
          imageId,
          magnitude: Number(magnitude) as 1 | 2 | 3 | 4 | 5,
          scale: scaleValue(scale),
          ...sendSteps,
        });
      onOpen('');
    } catch (e) {
      notify({ text: (e as Error).message, tone: 'error' });
    } finally {
      setBusy(false);
    }
  };
  const price = !est
    ? '…'
    : relay || est.relay
      ? '中转站按张计费'
      : est.free
        ? '免费'
        : open === 'variations' && est.count > 1 && est.perImage
          ? `${est.anlas} Anlas（每张 ${est.perImage}）`
          : `${est.anlas} Anlas`;
  const size = est?.width ? `${est.width} × ${est.height}` : '…';
  const fixed = !!est?.stepsFixed;
  const shownSteps = fixed ? MEDIUM_FIXED.steps : (steps ?? est?.steps ?? FREE_STEPS);
  const source = est?.sourceSteps;
  // 只有原本可能免费的尺寸才提醒步数超出免费范围（放大到 1.5x 以上本来就收费）
  const overFree =
    !fixed &&
    !relay &&
    !est?.relay &&
    shownSteps > FREE_STEPS &&
    !!est?.width &&
    est.width * est.height <= 1048576;
  const from = width && height ? `${width} × ${height}` : '';
  const button = (op: Op, icon: string, label: string) => (
    <button
      className={`btn quiet sm ${off ? 'is-off' : ''} ${open === op ? 'open' : ''}`}
      data-trigger={`op-${op}`}
      data-feature={`op-${op}`}
      aria-expanded={open === op}
      aria-label={label}
      {...(off
        ? { 'aria-disabled': true, 'data-tip': off, onClick: () => {} }
        : { 'data-tip': label, onClick: () => onOpen(open === op ? '' : op) })}
    >
      <Icon name={icon} />
      <span className="lbl">{label}</span>
    </button>
  );
  const foot = (label: string) => (
    <div className="row op-foot">
      <span className="op-price">
        <b>{price}</b>
        {est?.unavailable ? (
          <span className="help danger">{est.unavailable}</span>
        ) : error ? (
          <span className="help danger">{error}</span>
        ) : null}
      </span>
      <span className="sp" />
      <button
        className={`btn ink sm ${busy ? 'loading' : ''}`}
        disabled={busy || !est || !!est.unavailable}
        onClick={() => void go()}
      >
        {busy && <Icon name="loader-4-line" />}
        {label}
      </button>
    </div>
  );
  return (
    <>
      {button('upscale', 'expand-diagonal-line', '放大')}
      {button('enhance', 'magic-line', '增强')}
      {button('variations', 'stack-line', '变体')}
      <Pop
        open={open === 'upscale'}
        onClose={() => onOpen('')}
        anchor='[data-trigger="op-upscale"]'
        trigger='[data-trigger="op-upscale"]'
        place="above-left"
        enter="pop-up"
        className="popover op-pop"
        label="放大"
      >
        <div className="op-h">
          <b>放大</b>
          <span className="help">宽高各放大 2 倍，画面不变，结果为新版本</span>
        </div>
        <div className="op-size">
          {from && <span className="mono muted">{from}</span>}
          {from && <Icon name="arrow-right-line" />}
          <span className="mono">{size}</span>
        </div>
        {foot('放大')}
      </Pop>
      <Pop
        open={open === 'enhance'}
        onClose={() => onOpen('')}
        anchor='[data-trigger="op-enhance"]'
        trigger='[data-trigger="op-enhance"]'
        place="above-left"
        enter="pop-up"
        className="popover op-pop"
        label="增强"
      >
        <div className="op-h">
          <b>增强</b>
          <span className="help">
            使用此图所在版本的提示词和参数重新细化；步数默认与参数面板一致，Seed 随机，结果为新版本
          </span>
        </div>
        <div className="frow">
          <span className="label">幅度</span>
          <Seg
            label="幅度"
            items={(['1', '2', '3', '4', '5'] as const).map(
              (k, i) => [k, k, MAGNITUDE_TIP[i]] as const,
            )}
            value={magnitude}
            onChange={setMagnitude}
          />
        </div>
        <div className="frow">
          <span className="label">放大</span>
          <Seg
            label="放大"
            items={(est?.scales?.map(String) || [scale]).map(
              (k) => [k, SCALE_NAME[k] || k, SCALE_TIP[k] || ''] as const,
            )}
            value={scale}
            onChange={setScale}
          />
        </div>
        <div className="frow op-steps">
          <span className="label">步数</span>
          <span className="row">
            <Stepper
              label="步数"
              value={shownSteps}
              step={1}
              min={PARAMETER_LIMITS.steps.min}
              max={PARAMETER_LIMITS.steps.max}
              digits={0}
              fallback={FREE_STEPS}
              off={fixed}
              tip={`源图为 Medium，固定 ${MEDIUM_FIXED.steps} 步`}
              onChange={setSteps}
            />
            {!fixed && source !== undefined && source !== shownSteps && (
              <button
                className="btn quiet sm"
                data-tip="使用源图的步数"
                onClick={() => setSteps(source)}
              >
                原图 {source} 步
              </button>
            )}
          </span>
        </div>
        {overFree && <span className="help warn">超过 {FREE_STEPS} 步不在免费范围内</span>}
        <div className="op-size">
          {from && <span className="mono muted">{from}</span>}
          {from && <Icon name="arrow-right-line" />}
          <span className="mono">{size}</span>
        </div>
        {foot('增强')}
      </Pop>
      <Pop
        open={open === 'variations'}
        onClose={() => onOpen('')}
        anchor='[data-trigger="op-variations"]'
        trigger='[data-trigger="op-variations"]'
        place="above-left"
        enter="pop-up"
        className="popover op-pop"
        label="生成变体"
      >
        <div className="op-h">
          <b>生成变体</b>
          <span className="help">
            以此图为底图，使用其所在版本的提示词和参数生成相似的新图；强度 0.8、噪声 0.1，每张 Seed
            随机，结果为新版本
          </span>
        </div>
        <div className="frow">
          <span className="label">张数</span>
          <Stepper
            label="张数"
            value={count}
            step={1}
            min={1}
            max={100}
            digits={0}
            fallback={VARIATIONS_DEFAULT}
            onChange={(v) => setCount(Math.max(1, Math.round(v)))}
          />
        </div>
        <div className="op-size">
          {from && from !== size && <span className="mono muted">{from}</span>}
          {from && from !== size && <Icon name="arrow-right-line" />}
          <span className="mono">{size}</span>
          <span className="muted">· {count} 张</span>
        </div>
        {foot('生成变体')}
      </Pop>
    </>
  );
}
