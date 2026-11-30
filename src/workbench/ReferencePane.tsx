import { useEffect, useRef, useState } from 'react';
import { Icon, Seg, Slider, Switch } from '../kit/controls';
import { MenuPop, type MenuEntry } from '../kit/menu';
import { invokeUI } from '../lib/commands';
import { BlurImg } from '../kit/blur';
import { useNotifications } from '../kit/toast';
import type { CommandTab } from '../shared/commands';
import {
  MAX_PRECISE,
  MAX_VIBES,
  MODEL_CAPS,
  PRECISE_COST,
  keepsOutfit,
  preciseKind,
  preciseType,
  type PreciseKind,
  VIBE_ENCODE_COST,
  VIBE_EXTRA_COST,
  VIBE_EXTRA_FREE,
  type ModelId,
  type PreciseReference,
  type PreciseReferenceType,
  type VibeLibraryItem,
  type VibeReference,
} from '../shared/params';
import type { ImageProject } from '../shared/types';
import { useGeneration } from '../state/generation';
import { modelName, useEdit } from './parameterControls';

// ---------- 参考 ----------
/** 参考图的滑块：拖动跟手（显示本地的值），松手才保存；原图里没有记录（未知）时不显示圆点和填充 */
export function RefSlider({
  label,
  value,
  changed,
  off,
  tip,
  onCommit,
  min = 0,
  max = 1,
}: {
  label: string;
  value: number | null;
  changed?: boolean;
  off?: boolean;
  tip?: string;
  onCommit: (v: number) => void;
  min?: number;
  max?: number;
}) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <div className={`vsl ${off ? 'off' : ''}`} data-tip={off ? tip : undefined}>
      <span className="vsl-l">{label}</span>
      <Slider
        className={`pslider ${v == null ? 'unknown' : ''}`}
        label={label}
        value={v ?? 0}
        min={min}
        max={max}
        step={0.01}
        page={10}
        disabled={off}
        onChange={setV}
        onCommit={(n) => n !== value && onCommit(n)}
      />
      <span className={`mono vval ${changed ? 'mod' : ''}`}>
        {v == null ? '未知' : v.toFixed(2)}
      </span>
    </div>
  );
}

/** 界面上的四种；服装只有 V5 有（doc/design.md 2.26） */
export const TYPES: [PreciseKind, string][] = [
  ['character', '角色'],
  ['style', '风格'],
  ['character&style', '角色和风格'],
  ['costume', '服装'],
];

export function RefsPane({
  tab,
  base,
  before,
  highlight,
}: {
  tab: CommandTab;
  base: { project: ImageProject; name: string } | null;
  before?: () => Promise<void>;
  /** 从舞台上的 Vibe 小块点过来：高亮那一行 */
  highlight?: string;
}) {
  const { setParams, run, dialog } = useEdit(tab, before);
  const notify = useNotifications();
  const box = useRef<HTMLDivElement>(null);
  const addBtn = useRef<HTMLButtonElement>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [library, setLibrary] = useState<VibeLibraryItem[]>([]);
  // 中转站编不了 Vibe 的码，也不按 Anlas 计费（doc/design.md 2.33）
  const relay = useGeneration().settings.connection === 'relay';
  const model = tab.project?.params?.model;
  const caps = MODEL_CAPS[model as ModelId];
  const pcaps = caps?.precise || null;
  useEffect(() => {
    if (!highlight) return;
    box.current
      ?.querySelector(`[data-vrow="${CSS.escape(highlight)}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [highlight]);
  useEffect(() => {
    if (addOpen)
      void invokeUI('vibe.library', {})
        .then((r) => setLibrary(r.items))
        .catch(() => setLibrary([]));
  }, [addOpen]);
  // ---------- 底图（图生图，1.8，doc/design.md 2.34）----------
  const target = { tabId: tab.id };
  const baseImg = tab.project?.references?.base || null;
  const wasBase = base?.project.references?.base || null;
  const canBase = !!caps?.img2img;
  const tw = Number(tab.project?.metadata?.width) || 0,
    th = Number(tab.project?.metadata?.height) || 0;
  const stretched =
    !!baseImg &&
    tw > 0 &&
    th > 0 &&
    Math.abs(baseImg.width / baseImg.height - tw / th) / (tw / th) > 0.02;
  /** 面积不变、比例换成底图的，宽高贴 64 */
  const fitBase = () => {
    if (!baseImg) return;
    const area = tw * th,
      r = baseImg.width / baseImg.height;
    const snap = (n: number) => Math.max(64, Math.round(n / 64) * 64);
    void run(() =>
      invokeUI('prompt.set-size', {
        tabId: tab.id,
        width: snap(Math.sqrt(area * r)),
        height: snap(Math.sqrt(area / r)),
      }),
    );
  };
  const setBase = (input: { imageId?: string; strength?: number; noise?: number }) =>
    void run(() => invokeUI('reference.set-base', { ...target, ...input }));
  const baseBlock = (
    <>
      <div className="sec-h" data-feature="img2img">
        底图<span className="muted">图生图</span>
        <span className="acts" style={{ marginLeft: 'auto' }}>
          {baseImg ? (
            <button
              className="btn quiet sm icon"
              aria-label="移除底图"
              data-tip="移除底图，恢复为仅按提示词生成"
              onClick={() =>
                void run(() => invokeUI('reference.remove', { ...target, id: 'base' }))
              }
            >
              <Icon name="close-line" />
            </button>
          ) : (
            <>
              <button
                className={`btn quiet sm ${!canBase || !tab.versionImageId ? 'is-off' : ''}`}
                aria-disabled={!canBase || !tab.versionImageId || undefined}
                data-tip={
                  !canBase
                    ? `${modelName(model)} 不支持底图`
                    : !tab.versionImageId
                      ? '请先在舞台上选择图片'
                      : '使用舞台上当前显示的图片'
                }
                onClick={() =>
                  canBase && tab.versionImageId && setBase({ imageId: tab.versionImageId })
                }
              >
                使用当前图片
              </button>
              <button
                className={`btn quiet sm ${!canBase ? 'is-off' : ''}`}
                aria-disabled={!canBase || undefined}
                data-tip={!canBase ? `${modelName(model)} 不支持底图` : undefined}
                onClick={() => canBase && setBase({})}
              >
                <Icon name="add-line" />
                从文件选择…
              </button>
            </>
          )}
        </span>
      </div>
      {baseImg ? (
        <div className="vrow base-row" data-enter="fade">
          <span className="vthumb">
            {baseImg.thumbnail.startsWith('data:') ? (
              <img src={baseImg.thumbnail} alt="" draggable={false} />
            ) : (
              <BlurImg
                image={baseImg.projectId ? { id: baseImg.projectId } : null}
                path={baseImg.thumbnail}
                tab={tab.id}
                eye={false}
                alt=""
                draggable={false}
              />
            )}
          </span>
          <div className="vmain">
            <div className="vh">
              {/* 没起名的图名字是一长串 ID / 哈希，不显示（和图片库一样） */}
              <b>{/^[0-9a-f-]{16,}(\.\w+)?$/i.test(baseImg.name) ? '底图' : baseImg.name}</b>
              {!wasBase && <span className="src">新增</span>}
              <span className="mono muted vfile">
                {baseImg.width} × {baseImg.height}
              </span>
            </div>
            <RefSlider
              label="强度"
              value={baseImg.strength}
              min={0.01}
              max={0.99}
              changed={!!wasBase && wasBase.strength !== baseImg.strength}
              onCommit={(strength) => setBase({ strength })}
            />
            <RefSlider
              label="噪声"
              value={baseImg.noise}
              max={0.99}
              changed={!!wasBase && wasBase.noise !== baseImg.noise}
              onCommit={(noise) => setBase({ noise })}
            />
            {!canBase ? (
              <span className="help warn vnote" data-enter="fade">
                {modelName(model)} 不支持底图，请在生成前切换到 V5 或 V4.5，或移除底图
              </span>
            ) : stretched ? (
              <span className="help warn vnote base-fit" data-enter="fade">
                底图比例与生成尺寸 {tw} × {th} 不一致，将被拉伸
                <button className="btn quiet sm" onClick={fitBase}>
                  改为底图比例
                </button>
              </span>
            ) : null}
          </div>
        </div>
      ) : (
        <p className="help pnote">
          {canBase
            ? '设置底图后按底图生成：强度越大，与底图差异越大；噪声越大，细节越多。也可在图片库中右键图片设为底图'
            : `${modelName(model)} 不支持底图，V5 和 V4.5 支持`}
        </p>
      )}
    </>
  );
  if (!caps?.references && !pcaps)
    return (
      <div className="doc pdoc">
        {canBase && baseBlock}
        <div className="empty pane-empty">
          <span className="pe-ic">
            <Icon name="image-circle-line" />
          </span>
          <h3>{modelName(model)} 不支持 Vibe 和精确参考</h3>
          <p>
            V5 支持精确参考（角色、画风、服装），V4.5 支持 Vibe
            和精确参考。在「参数」中更换模型后，将生成新版本
          </p>
          <div className="acts">
            <button
              className="btn"
              onClick={() => void setParams({ model: 'nai-diffusion-5-full' })}
            >
              切换到 V5 Full
            </button>
            <button
              className="btn quiet"
              onClick={() => void setParams({ model: 'nai-diffusion-4-5-full' })}
            >
              切换到 V4.5 Full
            </button>
          </div>
        </div>
        {dialog}
      </div>
    );
  const refs = tab.project?.references || { vibes: [], precise: [] };
  const was = base?.project.references || { vibes: [], precise: [] };
  const set = (
    id: string,
    patch: {
      strength?: number;
      information?: number;
      type?: PreciseReferenceType;
      fidelity?: number;
    },
  ) => void run(() => invokeUI('reference.set', { ...target, id, ...patch }));
  const addPrecise = () =>
    void run(() => invokeUI('reference.add-precise', target)).then(
      (r) => r?.notes?.length && notify({ text: r.notes.join('；') }),
    );
  const remove = (id: string) => void run(() => invokeUI('reference.remove', { ...target, id }));
  const vibes = refs.vibes,
    precise = refs.precise;
  const used = new Set(vibes.map((v) => v.libraryId).filter(Boolean));
  const vrow = (v: VibeReference) => {
    const o = was.vibes.find((x) => x.id === v.id);
    return (
      <div
        key={v.id}
        className={`vrow ${highlight === v.id ? 'hi' : ''}`}
        data-vrow={v.id}
        data-enter="fade"
      >
        <span className="vthumb">
          {v.thumbnail ? (
            <BlurImg
              image={null}
              path={v.thumbnail}
              tab={tab.id}
              eye={false}
              alt=""
              draggable={false}
            />
          ) : (
            <span className="vph">
              <Icon name="image-line" />
            </span>
          )}
        </span>
        <div className="vmain">
          <div className="vh">
            <b>{v.name}</b>
            {!o && <span className="src">新增</span>}
            <span className="mono muted vfile">{v.file || '尚未编码'}</span>
            <span className="sp" />
            <button
              className="btn quiet sm icon"
              aria-label="移除"
              data-tip="移除此 Vibe"
              onClick={() => remove(v.id)}
            >
              <Icon name="close-line" />
            </button>
          </div>
          <RefSlider
            label="参考强度"
            value={v.strength}
            changed={!!o && o.strength !== v.strength}
            onCommit={(strength) => set(v.id, { strength })}
          />
          <RefSlider
            label="信息提取"
            value={v.information}
            changed={!!o && o.information !== v.information}
            off={!v.thumbnail}
            tip="原图中仅有编码，没有参考图，无法重新编码"
            onCommit={(information) => set(v.id, { information })}
          />
          {v.encode && (
            <span className="help warn vnote" data-enter="fade">
              {relay
                ? '中转站不支持编码 Vibe，生成将失败。请切换为官方连接，或选用 Vibe 库中已编码的 Vibe'
                : v.encode === 'changed'
                  ? `信息提取已修改，生成前将重新编码，消耗 ${VIBE_ENCODE_COST} Anlas`
                  : `首次编码消耗 ${VIBE_ENCODE_COST} Anlas。编码后保存到 Vibe 库，再次使用不收费`}
            </span>
          )}
        </div>
      </div>
    );
  };
  const prow = (r: PreciseReference, i: number) => {
    const o = was.precise.find((x) => x.id === r.id);
    const kind = preciseKind(r.type),
      outfit = !!pcaps?.outfit;
    // 不支持服装的模型上，已有的服装参考仍显示这一项（选中），别的行不显示
    const kinds = TYPES.filter(([k]) => k !== 'costume' || outfit || kind === 'costume');
    const skipped = kind === 'costume' && !outfit;
    const keep = keepsOutfit(r.type);
    return (
      <div key={r.id} className="vrow" data-prow={r.id} data-enter="fade">
        <span className={`vthumb ${skipped ? 'dim' : ''}`}>
          {r.thumbnail ? (
            <BlurImg
              image={null}
              path={r.thumbnail}
              tab={tab.id}
              eye={false}
              alt=""
              draggable={false}
            />
          ) : (
            <span className="vph" data-tip="NovelAI 图片中未保存参考图">
              <Icon name="image-line" />
            </span>
          )}
        </span>
        <div className="vmain">
          <div className="vh">
            {/* 没起名的图名字是一长串 ID / 哈希，按顺序叫“参考 1”（和底图一样不显示哈希） */}
            <b>{/^[0-9a-f-]{16,}(\.\w+)?$/i.test(r.name) ? `参考 ${i + 1}` : r.name}</b>
            {!o && <span className="src">新增</span>}
            {!r.thumbnail && <span className="mono muted vfile">无参考图</span>}
            <span className="sp" />
            <button
              className="btn quiet sm icon"
              aria-label="移除"
              data-tip="移除此参考"
              onClick={() => remove(r.id)}
            >
              <Icon name="close-line" />
            </button>
          </div>
          <div className="vsl">
            <span className="vsl-l">类型</span>
            <Seg
              label="类型"
              items={kinds.map(([k, name]) =>
                k === 'costume' && !outfit
                  ? ([k, name, `${modelName(model)} 不支持服装参考`] as const)
                  : ([k, name, ''] as const),
              )}
              value={kind}
              disabled={outfit ? [] : ['costume']}
              onChange={(k) => k !== kind && set(r.id, { type: preciseType(k, keep) })}
            />
          </div>
          {outfit && (kind === 'character' || kind === 'character&style') && (
            <div className="vsl" data-enter="fade">
              <span className="vsl-l">原服装</span>
              <span className="vsw">
                <Switch
                  label="保持参考图中的服装"
                  on={keep}
                  onChange={(on) => set(r.id, { type: preciseType(kind, on) })}
                />
                <span className={keep ? '' : 'muted'}>
                  {keep ? '保持参考图中的服装' : '不保持，可更换服装'}
                </span>
              </span>
            </div>
          )}
          <RefSlider
            label="强度"
            value={r.strength}
            max={pcaps?.strengthMax ?? 1}
            changed={!!o && o.strength !== r.strength}
            onCommit={(strength) => set(r.id, { strength })}
          />
          {pcaps?.fidelity && (
            <RefSlider
              label="保真度"
              value={r.fidelity}
              changed={!!o && o.fidelity !== r.fidelity}
              onCommit={(fidelity) => set(r.id, { fidelity })}
            />
          )}
          {!r.thumbnail ? (
            <span className="help warn vnote base-fit" data-enter="fade">
              NovelAI 图片仅记录了类型和强度，没有参考图；补充图片前，生成时不使用此参考
              <button
                className="btn quiet sm"
                onClick={() =>
                  void run(() => invokeUI('reference.set-image', { ...target, id: r.id }))
                }
              >
                补充图片…
              </button>
            </span>
          ) : skipped ? (
            <span className="help warn vnote" data-enter="fade">
              {modelName(model)} 不支持服装参考，生成时将跳过此参考
            </span>
          ) : null}
        </div>
      </div>
    );
  };
  const addItems: MenuEntry[] = [
    {
      label: '从图片添加…',
      icon: 'image-add-line',
      hint: relay ? '中转站不支持编码' : `首次编码 ${VIBE_ENCODE_COST} Anlas`,
      onSelect: () => void run(() => invokeUI('reference.add-vibe', target)),
    },
    'sep',
    { header: 'Vibe 库' },
    ...(library.length
      ? library.map((item) => ({
          label: item.name,
          checked: used.has(item.id),
          disabled: used.has(item.id) ? '已在使用' : undefined,
          hint: item.models.includes(model as ModelId)
            ? undefined
            : relay
              ? '中转站不支持编码'
              : `需编码，${VIBE_ENCODE_COST} Anlas`,
          onSelect: () =>
            void run(() => invokeUI('reference.add-vibe', { ...target, libraryId: item.id })),
        }))
      : [{ label: 'Vibe 库为空。生成时编码的 Vibe 将自动保存到此处', disabled: true }]),
  ];
  const extra = Math.max(0, vibes.length - VIBE_EXTRA_FREE);
  return (
    <div className="doc pdoc" ref={box}>
      {baseBlock}
      <p className="help pnote">
        {caps?.references
          ? '参考图可使生成结果接近另一张图片的氛围（Vibe），或指定角色、画风（精确参考）。两者不可同时使用'
          : `精确参考通过图片指定角色、画风或服装，多个参考可叠加使用。${modelName(model)} 不支持 Vibe，V4.5 支持`}
      </p>
      {caps?.references && (
        <>
          <div className="sec-h">
            Vibe
            <span className="muted">
              {vibes.length} / {MAX_VIBES}
            </span>
            <span className="acts" style={{ marginLeft: 'auto' }}>
              <button
                ref={addBtn}
                className={`btn quiet sm ${precise.length || vibes.length >= MAX_VIBES ? 'is-off' : ''} ${addOpen ? 'is-hover' : ''}`}
                aria-disabled={precise.length > 0 || vibes.length >= MAX_VIBES || undefined}
                data-tip={
                  precise.length
                    ? 'Vibe 不可与精确参考同时使用，请先移除精确参考'
                    : vibes.length >= MAX_VIBES
                      ? `最多 ${MAX_VIBES} 个`
                      : undefined
                }
                onClick={() => !precise.length && vibes.length < MAX_VIBES && setAddOpen(!addOpen)}
              >
                <Icon name="add-line" />
                添加 Vibe
                <Icon name="arrow-down-s-line" />
              </button>
            </span>
          </div>
          {vibes.length ? (
            vibes.map(vrow)
          ) : (
            <p className="help pnote">
              {relay
                ? '暂无 Vibe。可从 Vibe 库中选择已编码的 Vibe；中转站不支持编码新图片'
                : `暂无 Vibe。可从 Vibe 库中选择，或用图片新建（首次编码 ${VIBE_ENCODE_COST} Anlas）`}
            </p>
          )}
          {vibes.length > 0 && !relay && (
            <p className={`help pnote ${extra ? 'warn' : ''}`}>
              超过 {VIBE_EXTRA_FREE} 个后，每多 1 个，每张加收 {VIBE_EXTRA_COST} Anlas
              {extra ? `；当前多 ${extra} 个，每张加收 ${extra * VIBE_EXTRA_COST} Anlas` : ''}
            </p>
          )}
        </>
      )}
      <div className="sec-h">
        精确参考
        <span className="muted">
          {precise.length} / {MAX_PRECISE}
        </span>
        <span className="acts" style={{ marginLeft: 'auto' }}>
          <button
            className={`btn quiet sm ${vibes.length || precise.length >= MAX_PRECISE ? 'is-off' : ''}`}
            aria-disabled={vibes.length > 0 || precise.length >= MAX_PRECISE || undefined}
            data-tip={
              vibes.length
                ? '精确参考不可与 Vibe 同时使用，请先移除 Vibe'
                : precise.length >= MAX_PRECISE
                  ? `最多 ${MAX_PRECISE} 个`
                  : undefined
            }
            onClick={() => !vibes.length && precise.length < MAX_PRECISE && addPrecise()}
          >
            <Icon name="add-line" />
            添加精确参考
          </button>
        </span>
      </div>
      {precise.length ? (
        precise.map(prow)
      ) : (
        <p className="help pnote">
          {pcaps?.outfit
            ? '暂无精确参考。可通过图片指定角色、画风或服装；角色和服装可分别用两张图片指定'
            : '暂无精确参考。可通过图片指定角色或画风'}
        </p>
      )}
      {(!relay || !pcaps?.inpaint) && (
        <p className="help pnote">
          {[
            relay ? '' : `每个参考每张加收 ${PRECISE_COST} Anlas，符合 Opus 免费条件时仅收取参考费`,
            pcaps?.inpaint ? '' : '局部重绘时不使用精确参考',
          ]
            .filter(Boolean)
            .join('。')}
        </p>
      )}
      <MenuPop
        open={addOpen}
        onClose={() => setAddOpen(false)}
        anchor={addBtn}
        place="below-right"
        items={addItems}
        wide
      />
      {dialog}
    </div>
  );
}
