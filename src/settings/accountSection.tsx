import { useEffect, useRef, useState } from 'react';
import { Icon, Seg, Switch } from '../kit/controls';
import { useAsk } from '../kit/dialog';
import { useNotifications } from '../kit/toast';
import { invokeUI } from '../lib/commands';
import { MODEL_CAPS, MODEL_ORDER, type ModelId } from '../shared/params';
import { resolveRelayEndpoints } from '../shared/relay';
import { RELAY_PRESETS, quotaText, relayPresetFor } from '../shared/relayPresets';
import { useGeneration } from '../state/generation';
import { Col, Dropdown, Expand, Row, SetPage, Swap, errorText } from './parts';
import { Fail, KeychainBanner, ReplaceButton } from './sectionShared';
import { copySecret } from './copySecret';
import { Usage } from './usageSection';

// ---------- NovelAI 账号 ----------
export const TIERS = ['未订阅', 'Tablet', 'Scroll', 'Opus'];

export function Account({ onSaved }: { onSaved?: () => void }) {
  const g = useGeneration();
  const notify = useNotifications();
  const [editing, setEditing] = useState(false);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const has = g.settings.hasToken;
  const store = g.settings.secretStore;
  // 保存了但读不出来（1.9.5）：钥匙串被拒绝时这次也存不进新的，更换要等重新打开软件
  const tokenBad = has && g.settings.officialTokenReadable === false;
  const edit = editing || !has;
  const save = async () => {
    if (!token.trim() || busy) return;
    const first = !has;
    setBusy(true);
    setError('');
    try {
      await invokeUI('account.save', { token: token.trim() });
      setToken('');
      setEditing(false);
      notify({ text: '已保存持久令牌', tone: 'success' });
      if (first) onSaved?.();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const refresh = () => {
    setRefreshing(true);
    void invokeUI('account.refresh', {})
      .catch((e) => setError(errorText(e)))
      .finally(() => setRefreshing(false));
  };
  const sub = g.subscription;
  const relay = g.settings.connection === 'relay';
  const [mode, setMode] = useState<'official' | 'relay'>(relay ? 'relay' : 'official');
  useEffect(() => setMode(relay ? 'relay' : 'official'), [relay]);
  const pick = (v: 'official' | 'relay') => {
    if (v === mode) return;
    setMode(v);
    setError('');
    void invokeUI('account.connection.save', { connection: v }).catch((e) => {
      setMode(relay ? 'relay' : 'official');
      setError(errorText(e));
    });
  };
  const official = (
    <>
      <Col
        feature="token"
        title="持久令牌"
        help="在 NovelAI 网站的账号设置中创建持久令牌（Persistent API Token）。加密保存在本机，本软件不保存明文"
      >
        <Swap k={`tok-${edit}`}>
          <div className="row">
            {edit ? (
              <>
                <label className="field sm mono set-key">
                  <input
                    ref={input}
                    autoFocus={editing}
                    type="password"
                    aria-label="持久令牌"
                    placeholder="粘贴新的持久令牌"
                    autoComplete="off"
                    spellCheck={false}
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return;
                      if (e.key === 'Enter') void save();
                      if (e.key === 'Escape' && has) {
                        e.stopPropagation();
                        setEditing(false);
                        setToken('');
                      }
                    }}
                  />
                </label>
                <button
                  className={`btn ink sm ${busy ? 'loading' : ''}`}
                  disabled={busy || !token.trim()}
                  data-tip={!token.trim() ? '请先粘贴持久令牌' : undefined}
                  onClick={() => void save()}
                >
                  {busy && <Icon name="loader-4-line" />}
                  保存
                </button>
                {has && (
                  <button
                    className="btn quiet sm"
                    onClick={() => {
                      setEditing(false);
                      setToken('');
                    }}
                  >
                    取消
                  </button>
                )}
              </>
            ) : (
              <>
                {tokenBad ? (
                  <span className="field sm mono set-key-bad">无法读取</span>
                ) : (
                  <>
                    <span className="field sm mono">已保存 ••••••••</span>
                    <button
                      className="btn sm"
                      onClick={() => void copySecret('novelai-token', notify)}
                    >
                      复制
                    </button>
                  </>
                )}
                <ReplaceButton store={store} onClick={() => setEditing(true)} />
              </>
            )}
          </div>
        </Swap>
      </Col>
      <Fail>
        {error ||
          (tokenBad && store === 'unreadable'
            ? '无法读取已保存的持久令牌，请点击「更换」重新填写'
            : // 钥匙串被拒绝时查余额必然失败，原因已经在页面顶上说了
              store === 'denied'
              ? ''
              : g.accountError)}
      </Fail>
      {has && (
        <Row
          title="余额"
          help={
            sub?.active
              ? `${TIERS[sub.tier] || '已订阅'} · 每次生成前显示本次消耗`
              : '未订阅 · 每次生成均消耗 Anlas'
          }
        >
          <span className="row">
            <span className="mono">{g.balance.toLocaleString('en-US')} Anlas</span>
            <button
              className={`btn quiet sm ${refreshing ? 'loading' : ''}`}
              disabled={refreshing}
              onClick={refresh}
            >
              {refreshing && <Icon name="loader-4-line" />}
              {refreshing ? '刷新中' : '刷新'}
            </button>
          </span>
        </Row>
      )}
      {has && !!sub?.active && (
        <Col
          title="V5 免费用量"
          help={`已用 ${sub.usage?.percent || 0}%，约每 20 分钟恢复 1%。用完后 V5 生成将消耗 Anlas；V4.5 及更早的模型不受此限制`}
        >
          <div
            className="progress ink"
            role="progressbar"
            aria-label="V5 免费用量"
            aria-valuenow={sub.usage?.percent || 0}
          >
            <i style={{ width: `${sub.usage?.percent || 0}%` }} />
          </div>
        </Col>
      )}
    </>
  );
  return (
    <SetPage
      title="NovelAI 账号"
      desc="使用你自己的 NovelAI 账号或通过中转站生成图片。本软件为非官方工具，与 NovelAI 无隶属关系；此用法是否符合 NovelAI 服务条款，由你自行判断并承担责任"
    >
      <KeychainBanner store={g.settings.secretStore} />
      <Row
        feature="relay"
        title="连接方式"
        help={
          mode === 'relay'
            ? '中转站为第三方服务，可以看到你的提示词和生成的图片，按其自身价格计费'
            : '直接连接 NovelAI，使用你账号的 Anlas 和订阅'
        }
      >
        <Seg
          label="连接方式"
          items={[
            ['official', 'NovelAI 官方'],
            ['relay', '中转站'],
          ]}
          value={mode}
          onChange={pick}
        />
      </Row>
      <Swap k={mode}>{mode === 'relay' ? <Relay onSaved={onSaved} /> : official}</Swap>
      {has && mode === (relay ? 'relay' : 'official') && (
        <>
          <GenerationPreferences />
          <Usage />
        </>
      )}
    </SetPage>
  );
}

// 中转站列出的模型里也有局部重绘用的 -inpainting，不在 MODEL_CAPS 里的照原名写
const modelNames = (ids: readonly string[]) =>
  ids.map((id) => MODEL_CAPS[id as ModelId]?.name || id).join('、') || '没有本软件支持的模型';

/** 自定义中转站没改过名时用地址的域名当名字（2.33，#21） */
const hostOf = (url: string) => {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
};

/**
 * 中转站：地址和 Key，"测试连接"读它挂了哪些模型（doc/design.md 2.33）。
 * 每个预设和每个自定义中转站各存一个 Key（1.9.12；自定义可以存多个，2.0.9）：选一个存过 Key 的直接切过去，
 * 没存过的填 Key 再保存。下拉最后一项"添加自定义中转站…"是 sel === 'new'，保存后才有自己的 id。
 */
function Relay({ onSaved }: { onSaved?: () => void }) {
  const g = useGeneration();
  const notify = useNotifications();
  const [dialog, ask] = useAsk();
  const saved = g.settings.relay;
  const slots = saved?.slots ?? [];
  const slotOf = (id: string) => slots.find((s) => s.id === id);
  const customs = slots.filter((s) => s.custom);
  const activeSlot =
    saved?.slot ?? relayPresetFor(saved?.baseUrl || '')?.id ?? customs[0]?.id ?? 'new';
  // 当前槽位不在列表里（例如自定义还没存过）当作"添加"
  const known = (id: string) =>
    id === 'new' || RELAY_PRESETS.some((p) => p.id === id) || !!slotOf(id);
  const [sel, setSel] = useState(known(activeSlot) ? activeSlot : 'new');
  useEffect(() => setSel(known(activeSlot) ? activeSlot : 'new'), [activeSlot]);
  const customSaved = sel === 'new' ? '' : (slotOf(sel)?.baseUrl ?? '');
  const [customUrl, setCustomUrl] = useState(customSaved);
  useEffect(() => setCustomUrl(customSaved), [customSaved, sel]);
  const preset = RELAY_PRESETS.find((p) => p.id === sel) ?? null;
  const customName = (id: string) => {
    const s = slotOf(id);
    return s?.name || hostOf(s?.baseUrl || '') || '自定义中转站';
  };
  const [name, setName] = useState('');
  useEffect(() => setName(slotOf(sel)?.custom ? slotOf(sel)?.name || '' : ''), [sel, slots]);
  const url = preset ? preset.address : customUrl;
  const selSlot = slotOf(sel);
  const [key, setKey] = useState('');
  const [editingKey, setEditingKey] = useState(false);
  const [busy, setBusy] = useState<'' | 'save' | 'test' | 'switch'>('');
  const [error, setError] = useState('');
  // models 为 null：中转站没有模型列表接口或读不懂（issue 10），和"列表里没有支持的模型"分开写
  const [tested, setTested] = useState<{ models: string[] | null; other: string[] } | null>(null);
  const store = g.settings.secretStore;
  const hasKey = !!selSlot?.hasKey;
  const active = sel === activeSlot && !!saved?.hasKey;
  const keyBad = hasKey && selSlot?.readable === false;
  const keyEdit = editingKey || !hasKey;
  // 地址栏下面写清生成请求最终发到哪里，和主进程用同一个解析（issue 9 之后，1.9.7）
  let target: ReturnType<typeof resolveRelayEndpoints> | null = null;
  try {
    target = url.trim() ? resolveRelayEndpoints(url) : null;
  } catch {
    target = null;
  }
  // 和已保存的地址比规范化以后的值：填 https://x.com/v1 保存后存的是 https://x.com，不算改动
  const dirty =
    !active || (target?.address ?? url.trim()) !== (saved?.baseUrl || '') || !!key.trim();
  const ready = !!url.trim() && (hasKey || !!key.trim());
  const input = () => ({
    baseUrl: url.trim(),
    ...(key.trim() ? { key: key.trim() } : {}),
  });
  const nameOf = (id: string) =>
    RELAY_PRESETS.find((p) => p.id === id)?.name ??
    (id === 'new' ? '自定义中转站' : customName(id));
  const rename = async () => {
    const s = slotOf(sel);
    if (!s?.custom || name.trim() === s.name) return;
    try {
      await invokeUI('account.relay.rename', { slot: sel, name: name.trim() });
    } catch (e) {
      setName(s.name);
      notify({ text: errorText(e), tone: 'error' });
    }
  };
  // 删的是正在用的：先切到另一个存过 Key 的；只有它存过 Key 时不能删（选中就会切过去，所以不能简单地"正在用的不能删"）
  const fallback =
    sel === activeSlot ? slots.find((s) => s.id !== sel && s.hasKey && known(s.id)) : undefined;
  const removeBlocked =
    sel === activeSlot && !fallback ? '这是唯一保存了 Key 的中转站，无法删除' : '';
  const remove = async () => {
    const s = slotOf(sel);
    if (!s?.custom || removeBlocked || busy) return;
    const label = customName(sel);
    if (
      !(await ask({
        title: `删除「${label}」？`,
        body: `其地址和 Key 将从本机删除，再次使用时须重新填写。${fallback ? `删除后改用「${nameOf(fallback.id)}」` : ''}`,
        ok: '删除',
        danger: true,
      }))
    )
      return;
    try {
      if (fallback) await invokeUI('account.relay.switch', { slot: fallback.id });
      await invokeUI('account.relay.remove', { slot: s.id });
      setSel(fallback?.id ?? activeSlot);
      reset();
      notify({
        text: fallback
          ? `已删除「${label}」，改用「${nameOf(fallback.id)}」`
          : `已删除「${label}」`,
        tone: 'success',
      });
    } catch (e) {
      setError(errorText(e));
    }
  };
  const reset = () => {
    setKey('');
    setEditingKey(false);
    setTested(null);
    setError('');
  };
  // 存过 Key 的直接切过去；没存过的只在界面上选中，等填了 Key 再保存
  const pick = async (id: string) => {
    if (busy || id === sel) return;
    setSel(id);
    reset();
    if (!slotOf(id)?.hasKey || id === activeSlot) return;
    setBusy('switch');
    try {
      await invokeUI('account.relay.switch', { slot: id });
      notify({ text: `已切换到${nameOf(id)}`, tone: 'success' });
    } catch (e) {
      setSel(activeSlot);
      setError(errorText(e));
    } finally {
      setBusy('');
    }
  };
  const openSite = (id: string) =>
    void invokeUI('account.relay.open-site', { id }).then(
      () => notify({ text: '已在浏览器中打开', tone: 'success' }),
      (e) => notify({ text: errorText(e), tone: 'error' }),
    );
  const test = async () => {
    if (busy || !ready) return;
    setBusy('test');
    setError('');
    setTested(null);
    try {
      const r = await invokeUI('account.relay.test', input());
      if (!r.ok) throw new Error(r.error);
      setTested({ models: r.models, other: r.other });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy('');
    }
  };
  const save = async () => {
    if (busy || !ready || !dirty) return;
    const first = !g.settings.hasToken;
    setBusy('save');
    setError('');
    try {
      // 预设由主进程按地址认出来；自定义的带上是哪一个，"添加"的传 new
      await invokeUI('account.relay.save', { ...input(), ...(preset ? {} : { slot: sel }) });
      reset();
      notify({ text: '已保存中转站', tone: 'success' });
      if (first) onSaved?.();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy('');
    }
  };
  // 这个 Key 已用多少额度（New API 系的中转站能查；查不到就不写数字）
  const [usage, setUsage] = useState<{ used: number | null; available: number | null } | null>(
    null,
  );
  const usageTick = `${active}:${saved?.baseUrl}:${saved?.lastQuota ?? ''}`;
  useEffect(() => {
    let live = true;
    setUsage(null);
    if (active)
      void invokeUI('account.relay.usage', {})
        .then((r) => {
          if (live && r.ok) setUsage({ used: r.used, available: r.available });
        })
        .catch(() => {});
    return () => {
      live = false;
    };
  }, [usageTick]);
  const models = saved?.models ?? null;
  const result = tested
    ? tested.models
      ? `连接成功 · 可用模型：${modelNames(tested.models)}`
      : '无法获取该中转站的模型列表，已列出全部模型；不支持的模型将在生成时报错'
    : active && !dirty
      ? models
        ? `可用模型：${modelNames(models)}`
        : '无法获取该中转站的模型列表，已列出全部模型；不支持的模型将在生成时报错'
      : '';
  const tip = !url.trim() ? '请先填写地址' : !ready ? '请先填写 Key' : undefined;
  const savedHint = (id: string) => (slotOf(id)?.hasKey ? '已保存 Key' : undefined);
  return (
    <>
      <Col
        title="中转站"
        help={
          preset
            ? preset.note
            : '选择已实测的中转站时地址自动填写，仅需填写 Key；也可添加自定义中转站并填写地址。各中转站的地址和 Key 分别保存，切换时无须重新填写'
        }
      >
        <div className="row">
          <Dropdown
            label="中转站"
            className="set-dd"
            disabled={busy === 'switch'}
            value={preset ? preset.name : sel === 'new' ? '添加自定义中转站' : customName(sel)}
            items={[
              ...RELAY_PRESETS.map((p) => ({
                label: p.name,
                hint: savedHint(p.id),
                checked: sel === p.id,
                onSelect: () => void pick(p.id),
              })),
              'sep' as const,
              ...customs.map((s) => ({
                label: customName(s.id),
                hint: savedHint(s.id),
                checked: sel === s.id,
                onSelect: () => void pick(s.id),
              })),
              {
                label: '添加自定义中转站…',
                checked: sel === 'new',
                onSelect: () => void pick('new'),
              },
            ]}
          />
          {preset && (
            <button className="btn sm" onClick={() => openSite(preset.id)}>
              <Icon name="external-link-line" />
              打开网站
            </button>
          )}
        </div>
        {preset && target && (
          <small className="relay-endpoint">
            生成请求将发送到 <span className="mono">{target.generate}</span>
          </small>
        )}
      </Col>
      {!preset && slotOf(sel)?.custom && (
        <Col title="名称" help="显示在下拉列表中的名称，留空时使用地址的域名">
          <div className="row">
            <label className="field sm set-key">
              <input
                aria-label="中转站名称"
                placeholder={hostOf(slotOf(sel)?.baseUrl || '')}
                autoComplete="off"
                spellCheck={false}
                value={name}
                onChange={(e) => setName(e.target.value)}
                onBlur={() => void rename()}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                }}
              />
            </label>
            <button
              className={`btn sm ${removeBlocked ? 'is-off' : ''}`}
              aria-disabled={!!removeBlocked || undefined}
              data-tip={removeBlocked || undefined}
              onClick={() => void remove()}
            >
              删除
            </button>
          </div>
        </Col>
      )}
      {!preset && (
        <Col
          title="地址"
          help="中转站提供的地址，如 https://api.example.com；若提供的是以 /ai/generate-image 结尾的完整地址，直接粘贴即可"
        >
          <label className="field sm mono set-key">
            <input
              aria-label="中转站地址"
              placeholder="https://"
              autoComplete="off"
              spellCheck={false}
              value={customUrl}
              onChange={(e) => {
                setCustomUrl(e.target.value);
                setTested(null);
              }}
              onKeyDown={(e) => !e.nativeEvent.isComposing && e.key === 'Enter' && void save()}
            />
          </label>
          {url.trim() && (
            <small className="relay-endpoint">
              {target ? (
                <>
                  生成请求将发送到 <span className="mono">{target.generate}</span>
                  {!target.stream && '，生成时无进度预览'}
                </>
              ) : (
                '地址无效：须以 https:// 开头，且不可包含 ? 或 #'
              )}
            </small>
          )}
        </Col>
      )}
      <Col title="Key" help="中转站提供的 Key。各中转站分别保存，加密保存在本机，本软件不保存明文">
        <Swap k={`key-${sel}-${keyEdit}`}>
          <div className="row">
            {keyEdit ? (
              <>
                <label className="field sm mono set-key">
                  <input
                    autoFocus={editingKey}
                    type="password"
                    aria-label="中转站 Key"
                    placeholder="粘贴 Key"
                    autoComplete="off"
                    spellCheck={false}
                    value={key}
                    onChange={(e) => {
                      setKey(e.target.value);
                      setTested(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return;
                      if (e.key === 'Enter') void save();
                      if (e.key === 'Escape' && hasKey) {
                        e.stopPropagation();
                        setEditingKey(false);
                        setKey('');
                      }
                    }}
                  />
                </label>
                {hasKey && (
                  <button
                    className="btn quiet sm"
                    onClick={() => {
                      setEditingKey(false);
                      setKey('');
                    }}
                  >
                    取消
                  </button>
                )}
              </>
            ) : (
              <>
                {keyBad ? (
                  <span className="field sm mono set-key-bad">无法读取</span>
                ) : (
                  <>
                    <span className="field sm mono">已保存 ••••••••</span>
                    <button className="btn sm" onClick={() => void copySecret('relay-key', notify)}>
                      复制
                    </button>
                  </>
                )}
                <ReplaceButton store={store} onClick={() => setEditingKey(true)} />
              </>
            )}
          </div>
        </Swap>
      </Col>
      <Col
        title="连接"
        after={
          <div className="row">
            <button
              className={`btn sm ${busy === 'test' ? 'loading' : ''}`}
              disabled={!!busy || !ready}
              data-tip={tip}
              onClick={() => void test()}
            >
              {busy === 'test' && <Icon name="loader-4-line" />}
              测试连接
            </button>
            <button
              className={`btn ink sm ${busy === 'save' ? 'loading' : ''}`}
              disabled={!!busy || !ready || !dirty}
              data-tip={tip || (!dirty ? '没有修改' : undefined)}
              onClick={() => void save()}
            >
              {busy === 'save' && <Icon name="loader-4-line" />}
              保存
            </button>
          </div>
        }
      >
        <Swap k={error ? '' : result}>
          <small className="relay-result">{error ? '' : result || '尚未连接'}</small>
        </Swap>
      </Col>
      <Fail>
        {error ||
          (keyBad && store === 'unreadable'
            ? '无法读取已保存的中转站 Key，请点击「更换」重新填写'
            : store === 'denied'
              ? ''
              : g.accountError)}
      </Fail>
      {active && (
        <Row
          title="用量"
          help={
            usage?.used != null
              ? '额度数值与中转站网站上的显示一致；余额请在中转站网站上查看'
              : '中转站按其自身价格计费，余额请在中转站网站上查看。生成前不显示消耗'
          }
        >
          {usage?.used != null && (
            <span className="mono relay-used">
              此 Key 已用 {quotaText(usage.used)} 额度
              {usage.available != null && ` · 还剩 ${quotaText(usage.available)} 额度`}
            </span>
          )}
        </Row>
      )}
      {dialog}
    </>
  );
}

/** 连续生成（账号页）和 Agent 生成（Agent 页）：开启前都要再确认一次 */
export function GenerationPreferences({ agent = false }: { agent?: boolean }) {
  const s = useGeneration().settings;
  const notify = useNotifications();
  const [dialog, ask] = useAsk();
  // 中转站按张计费，上限按张数（doc/design.md 2.33）
  const relay = s.connection === 'relay';
  const cap = relay ? s.dailyImageLimit : s.dailyLimit;
  const [limit, setLimit] = useState(String(cap));
  useEffect(() => setLimit(String(cap)), [cap]);
  const offered = relay ? s.relay?.models : null;
  const save = (input: Parameters<typeof invokeUI<'settings.generation.save'>>[1]) =>
    void invokeUI('settings.generation.save', input).catch((e) =>
      notify({ text: errorText(e), tone: 'error' }),
    );
  const quote = '“All generation requests must be initiated by a human action.”';
  if (!agent)
    return (
      <>
        <h2>新建空白作品</h2>
        <Row
          title="模型"
          help="选择「跟随上次生成」时使用最近一次生成的参数和尺寸；选择模型时使用该模型的默认参数"
        >
          <Dropdown
            label="新建空白作品的模型"
            className="set-dd"
            value={
              !s.blankModel || s.blankModel === 'last'
                ? '跟随上次生成'
                : MODEL_CAPS[s.blankModel].name
            }
            items={[
              {
                label: '跟随上次生成',
                checked: !s.blankModel || s.blankModel === 'last',
                onSelect: () => save({ blankModel: 'last' }),
              },
              'sep',
              ...MODEL_ORDER.map((id) => ({
                label: MODEL_CAPS[id].name,
                checked: s.blankModel === id,
                disabled: offered && !offered.includes(id) ? '中转站不支持此模型' : false,
                onSelect: () => save({ blankModel: id }),
              })),
            ]}
          />
        </Row>
        <h2>连续生成</h2>
        <Row
          title="无人值守连续生成"
          help={[
            '开启后张数可选择「持续生成」，直到手动停止。请求仍逐张发送',
            'NovelAI 的接口说明规定「所有生成请求必须由人的操作发起」。开启前将再次提醒，风险自负',
          ]}
        >
          <Switch
            label="无人值守连续生成"
            on={s.continuous}
            onChange={async (v) => {
              if (!v) return save({ continuous: false });
              if (
                await ask({
                  title: '开启无人值守连续生成？',
                  body: 'NovelAI 的接口说明规定：',
                  quote: `${quote}（所有生成请求必须由人的操作发起）`,
                  tail: '连续生成可能不符合 NovelAI 的服务条款，对账号造成的影响由你自行承担。请求仍逐张发送',
                  ok: '仍然开启',
                })
              )
                save({ continuous: true });
            }}
          />
        </Row>
        {dialog}
      </>
    );
  const commitLimit = () => {
    const n = Number(limit);
    if (Number.isSafeInteger(n) && n >= 0) save(relay ? { dailyImageLimit: n } : { dailyLimit: n });
    else setLimit(String(cap));
  };
  return (
    <>
      <h2>Agent 生成</h2>
      <Row title="生成方式" help="默认由 Agent 加入队列，在标题栏确认后逐张发送">
        <Seg
          label="生成方式"
          items={[
            ['confirm', '加入队列，待我确认'],
            ['direct', '直接生成'],
          ]}
          value={s.agentMode}
          onChange={async (v) => {
            if (v === s.agentMode) return;
            if (v === 'confirm') return save({ agentMode: 'confirm' });
            if (
              await ask({
                title: '允许 Agent 直接生成？',
                body: `开启后，Agent 发起的生成无须确认，将直接发送并${relay ? '按张计费' : '消耗 Anlas'}。NovelAI 的接口说明规定：`,
                quote,
                tail: '建议同时开启下方的「花费上限」',
                ok: '直接生成',
              })
            )
              save({ agentMode: 'direct' });
          }}
        />
      </Row>
      <Row
        title="花费上限"
        help={
          relay
            ? '默认关闭。开启后可设置每日最多生成的张数，达到上限时暂停 Agent 的生成'
            : '默认关闭。开启后可设置每日 Anlas 上限，达到上限时暂停 Agent 的生成'
        }
        style={{ borderBottom: 0 }}
      >
        <Switch label="花费上限" on={s.limitEnabled} onChange={(v) => save({ limitEnabled: v })} />
      </Row>
      <div className="set-limit">
        <Expand open={s.limitEnabled}>
          <div className="row set-limit-row">
            <span className="label">每日上限</span>
            <label className="field sm mono set-limit-in">
              <input
                aria-label="每日上限"
                inputMode="numeric"
                value={limit}
                tabIndex={s.limitEnabled ? 0 : -1}
                onChange={(e) => setLimit(e.target.value.replace(/[^\d]/g, ''))}
                onBlur={commitLimit}
                onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
              />
            </label>
            <span className="label">
              {relay
                ? `张 · 今日已生成 ${s.spentImagesToday || 0} 张`
                : `Anlas · 今日已用 ${s.spentToday || 0}`}
            </span>
          </div>
        </Expand>
      </div>
      <h2>生成队列</h2>
      <Row
        title="允许 Agent 管理队列"
        help={[
          '默认关闭。开启后 Agent 可以暂停和继续生成队列，取消或停止其中的任何任务，包括你添加的任务',
          'Agent 仍无法确认待确认的生成、调整顺序或修改设置，花费上限照常生效',
        ]}
      >
        <Switch
          label="允许 Agent 管理队列"
          on={!!s.agentQueueControl}
          onChange={async (v) => {
            if (!v) return save({ agentQueueControl: false });
            if (
              await ask({
                title: '允许 Agent 管理生成队列？',
                body: `开启后，Agent 可以暂停和继续生成队列，取消或停止其中的任何任务，包括你添加的任务。Agent 继续队列时，排队中的任务将依次发送并${relay ? '按张计费' : '消耗 Anlas'}，你手动暂停的队列和重启后暂停的队列也会继续。`,
                tail: 'Agent 仍无法确认待确认的生成、调整顺序或修改设置，每日花费上限照常生效。',
                ok: '允许',
              })
            )
              save({ agentQueueControl: true });
          }}
        />
      </Row>
      {dialog}
    </>
  );
}
