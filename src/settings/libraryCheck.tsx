// 检查图片库（doc/design.md 2.51，2.0.11，#23）：先只读检查，再按勾选重新整理图片库列表、缩略图和模糊预览。
// 不删原图和任何提示词、作品、收藏集；开始前自动备份。进度和结果在这一块里就地显示，离开设置页时照常在后台进行。
// 命令见 src/shared/commands.ts（electron/libraryMaintenance.js）；预览的异常场景替身在 preview/maintenance.mjs。
import { useEffect, useRef, useState } from 'react';
import { CheckRow, Icon } from '../kit/controls';
import { errorCode, invokeUI, onProgress } from '../lib/commands';
import type {
  LibraryCacheScope,
  LibraryInspection,
  LibraryMaintenanceJob,
} from '../shared/libraryMaintenance';
import { Expand, Row, Swap, bytes, errorText } from './parts';
import { LIBRARY_CHECK_REQUEST, takeLibraryCheckRequest } from './libraryCheckRequest';
import { Fail } from './sectionShared';

type Job = LibraryMaintenanceJob;
const END: Job['phase'][] = ['completed', 'partial', 'failed', 'canceled'];
const n = (v: number) => v.toLocaleString('en-US');

const SCOPES: [LibraryCacheScope, string, string][] = [
  ['cards', '图片库列表', '排序、搜索和分组所用的信息'],
  ['thumbnails', '缩略图', '图片库中显示的预览图'],
  ['blurred', '模糊预览', 'NSFW 图片模糊显示时所用的图片，清除后需要时重新生成'],
];

/** 每一类的异常数：列表按图片数和列表条数之差（全面检查再加上读不出来的），缩略图按缺失的，模糊预览查不出异常 */
function problems(ins: LibraryInspection, scope: LibraryCacheScope) {
  if (scope === 'cards') return Math.max(0, ins.projects - ins.cards) + (ins.invalid.cards || 0);
  if (scope === 'thumbnails') return ins.missingThumbnails;
  return 0;
}

// 离开设置页再回来时接上：主进程不给"最近一次"，界面自己记住这一次的检查和任务（重新载入窗口后从头开始）
const memo: { ins?: LibraryInspection; job?: Job; scopes?: LibraryCacheScope[] } = {};

export function LibraryCheck({ onRestore }: { onRestore: () => void }) {
  const [ins, setIns] = useState<LibraryInspection | null>(memo.ins || null);
  const [job, setJob] = useState<Job | null>(memo.job || null);
  const [inspecting, setInspecting] = useState<'quick' | 'full' | null>(null);
  const [stale, setStale] = useState(false);
  const [picked, setPicked] = useState<LibraryCacheScope[]>(memo.scopes || []);
  const [error, setError] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const jobId = useRef(memo.job?.jobId || '');
  const rebuilding = !!job && !END.includes(job.phase);
  const busy = !!inspecting || rebuilding;
  const update = (next: Job) => {
    if (next.jobId !== jobId.current) return;
    memo.job = next;
    setJob(next);
  };
  const inspect = async (depth: 'quick' | 'full') => {
    if (busy) return;
    setError('');
    setStale(false);
    setInspecting(depth);
    try {
      const r = await invokeUI('library.health.inspect', { depth });
      jobId.current = '';
      // 检查完：有异常的默认勾上，正常的不勾
      const auto = SCOPES.map(([s]) => s).filter((s) => problems(r, s) > 0);
      Object.assign(memo, { ins: r, job: undefined, scopes: auto });
      setIns(r);
      setJob(null);
      setPicked(auto);
    } catch (e) {
      setError(`检查失败：${errorText(e)}`);
    } finally {
      setInspecting(null);
    }
  };
  const rebuild = async () => {
    if (busy || !ins || !picked.length) return;
    setError('');
    try {
      const r = await invokeUI('library.cache.rebuild', {
        inspectionId: ins.inspectionId,
        scopes: picked,
      });
      jobId.current = r.jobId;
      memo.scopes = picked;
      update(await invokeUI('library.maintenance.status', { jobId: r.jobId }));
    } catch (e) {
      if (errorCode(e) === 'conflict') setStale(true);
      else setError(`重新整理失败：${errorText(e)}`);
    }
  };
  const cancel = () =>
    job &&
    void invokeUI('library.maintenance.cancel', { jobId: job.jobId })
      .then(update)
      .catch((e) => setError(`取消失败：${errorText(e)}`));
  useEffect(() => {
    const off = onProgress('library.maintenance-progress', update);
    // 回到这一页时补上离开期间的进度
    if (jobId.current)
      void invokeUI('library.maintenance.status', { jobId: jobId.current })
        .then(update)
        .catch(() => {});
    const go = () => {
      if (!takeLibraryCheckRequest()) return;
      box.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      void inspect('quick');
    };
    go();
    addEventListener(LIBRARY_CHECK_REQUEST, go);
    return () => {
      off();
      removeEventListener(LIBRARY_CHECK_REQUEST, go);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const view = inspecting
    ? `inspect-${inspecting}`
    : rebuilding
      ? 'rebuild'
      : stale
        ? 'stale'
        : job
          ? `done-${job.jobId}-${job.phase}`
          : ins
            ? `ins-${ins.inspectionId}`
            : '';
  return (
    <div className="lck" ref={box} data-feature="library-check">
      <Row
        title="检查图片库"
        help={[
          '图片显示不全、缩略图损坏、图片库打开缓慢或报错时，可先进行检查',
          '不会删除或修改原图、提示词、作品和收藏集',
        ]}
      >
        <button
          className={`btn sm ${inspecting ? 'loading' : ''}`}
          disabled={busy}
          data-tip={busy ? (inspecting ? '正在检查' : '正在重新整理') : undefined}
          data-library-check="inspect"
          onClick={() => void inspect('quick')}
        >
          {inspecting && <Icon name="loader-4-line" />}
          检查
        </button>
      </Row>
      <Expand open={!!view}>
        <Swap k={view}>
          {inspecting ? (
            <Checking depth={inspecting} />
          ) : rebuilding && job ? (
            <Progress job={job} onCancel={cancel} />
          ) : stale ? (
            <Stale onInspect={() => void inspect('quick')} />
          ) : job ? (
            <Result
              job={job}
              ins={ins}
              scopes={memo.scopes || []}
              onInspect={() => void inspect('quick')}
            />
          ) : ins ? (
            <Inspected
              ins={ins}
              picked={picked}
              setPicked={(v) => {
                memo.scopes = v;
                setPicked(v);
              }}
              onRebuild={() => void rebuild()}
              onFull={() => void inspect('full')}
              onRestore={onRestore}
            />
          ) : null}
        </Swap>
      </Expand>
      <Fail>{error}</Fail>
    </div>
  );
}

function Checking({ depth }: { depth: 'quick' | 'full' }) {
  return (
    <div className="setcol lck-card" data-library-check-phase="inspecting">
      <div className="row">
        <div>{depth === 'full' ? '正在全面检查' : '正在检查'}</div>
      </div>
      <div className="progress ink indet">
        <i />
      </div>
      <small>
        {depth === 'full' ? '正在逐条核对图片库数据，图片较多时需要几分钟' : '只读取，不做任何改动'}
      </small>
    </div>
  );
}

function Progress({ job, onCancel }: { job: Job; onCancel: () => void }) {
  const p = job.phase;
  const counted = p === 'rebuilding' && job.total > 0;
  const canceling = job.cancelRequested;
  return (
    <div className="setcol lck-card" data-library-check-phase={p}>
      <div className="row">
        <div>{canceling ? '正在取消' : p === 'rebuilding' ? '正在重新整理' : '正在备份'}</div>
        <span className="sp" />
        <button
          className={`btn quiet sm ${job.canCancel ? '' : 'is-off'}`}
          aria-disabled={!job.canCancel}
          data-tip={job.canCancel ? undefined : canceling ? '正在取消' : '正在写入，请稍候'}
          onClick={() => job.canCancel && onCancel()}
        >
          取消
        </button>
      </div>
      <div className={`progress ink ${counted ? '' : 'indet'}`}>
        <i style={counted ? { width: `${(job.done / job.total) * 100}%` } : undefined} />
      </div>
      <small>
        {canceling
          ? '正在完成当前一项，已整理的内容保留'
          : counted
            ? `已整理 ${n(job.done)} / ${n(job.total)} 项`
            : '正在备份图片库数据，原图不会复制'}
        {' · 可离开此页，完成前请勿关闭软件'}
      </small>
    </div>
  );
}

function Inspected({
  ins,
  picked,
  setPicked,
  onRebuild,
  onFull,
  onRestore,
}: {
  ins: LibraryInspection;
  picked: LibraryCacheScope[];
  setPicked: (v: LibraryCacheScope[]) => void;
  onRebuild: () => void;
  onFull: () => void;
  onRestore: () => void;
}) {
  if (ins.integrity === 'damaged')
    return (
      <div className="setcol" data-library-check-result="damaged">
        <div className="banner danger">
          <Icon name="error-warning-line" />
          <span>数据库文件已损坏，无法在此修复，请使用备份恢复</span>
          <span className="sp" />
          <button className="btn sm" onClick={onRestore}>
            前往恢复
          </button>
        </div>
      </div>
    );
  const full = ins.depth === 'full';
  const total = SCOPES.reduce((s, [scope]) => s + problems(ins, scope), 0);
  const { structures, usage, snapshots } = ins.invalid;
  // 这里修不了、也不会动的（原记录保留），只说明
  const notes = [
    structures ? `${n(structures)} 张图片的提示词无法读取，已保留原始记录` : '',
    snapshots ? `${n(snapshots)} 个历史版本无法读取，已保留原始记录` : '',
    usage ? `${n(usage)} 条用量记录无法读取，用量统计中已跳过` : '',
  ].filter(Boolean);
  const warn = total > 0 || notes.length > 0;
  return (
    <div className="setcol lck-card" data-library-check-result={warn ? 'problems' : 'ok'}>
      <div className={`lck-sum ${warn ? 'warn' : 'ok'}`}>
        <Icon name={warn ? 'error-warning-line' : 'check-line'} />
        {warn ? '发现异常' : '未发现问题'}
        <span className="help">
          {full ? '全面检查' : '快速检查'} · {n(ins.projects)} 张图片
        </span>
      </div>
      <div className="lck-list">
        {SCOPES.map(([scope, title, desc]) => {
          const bad = problems(ins, scope);
          const on = picked.includes(scope);
          return (
            <div key={scope} className="lck-item">
              <CheckRow
                on={on}
                onChange={(v) =>
                  setPicked(v ? [...picked, scope] : picked.filter((x) => x !== scope))
                }
              >
                {title}
                <small>{desc}</small>
              </CheckRow>
              <span className={`lck-state ${bad ? 'warn' : ''}`}>
                {bad ? `${n(bad)} 张异常` : '正常'}
              </span>
            </div>
          );
        })}
      </div>
      {notes.length > 0 && (
        <ul className="lck-note">
          {notes.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      )}
      <div className="row">
        <button
          className="btn ink sm"
          disabled={!picked.length}
          data-tip={picked.length ? undefined : '请选择要重新整理的内容'}
          data-library-check="rebuild"
          onClick={onRebuild}
        >
          重新整理所选
        </button>
        {!full && (
          <button className="btn quiet sm" data-tip="逐条核对数据，耗时较长" onClick={onFull}>
            全面检查
          </button>
        )}
      </div>
      <small>开始前会自动备份。整理完成后首次打开图片库可能较慢</small>
    </div>
  );
}

function Stale({ onInspect }: { onInspect: () => void }) {
  return (
    <div className="setcol" data-library-check-done="blocked">
      <div className="banner warn">
        <Icon name="error-warning-line" />
        <span>检查后图片库已有改动，请重新检查</span>
        <span className="sp" />
        <button className="btn sm" onClick={onInspect}>
          重新检查
        </button>
      </div>
    </div>
  );
}

const REASON: Record<NonNullable<Job['reason']>, string> = {
  'stale-inspection': '检查后图片库已有改动',
  'unsafe-directory': '图片库文件夹异常',
  'backup-unavailable': '无法创建备份',
  'rebuild-failed': '整理时出错',
};

function Result({
  job,
  ins,
  scopes,
  onInspect,
}: {
  job: Job;
  ins: LibraryInspection | null;
  scopes: LibraryCacheScope[];
  onInspect: () => void;
}) {
  const backupId = job.backupId;
  const reveal = backupId ? (
    <button
      className="btn sm"
      onClick={() =>
        void invokeUI('library.maintenance.reveal-backup', { backupId }).catch(() => {})
      }
    >
      打开备份位置
    </button>
  ) : null;
  const again = (
    <button className="btn sm" onClick={onInspect}>
      重新检查
    </button>
  );
  const done = job.rebuilt + job.cleared;
  const freed =
    job.phase === 'completed' && job.cleared && ins?.reclaimableBlurredBytes
      ? `，释放 ${bytes(ins.reclaimableBlurredBytes)}`
      : '';
  const slow = scopes.includes('cards') ? (
    <small>首次打开图片库时将重新生成列表，可能需要稍候</small>
  ) : null;
  if (job.phase === 'completed')
    return (
      <div className="setcol" data-library-check-done="completed">
        <div className="banner ok">
          <Icon name="check-line" />
          <span>
            已重新整理 {n(done)} 项{freed}
          </span>
          <span className="sp" />
          {reveal}
        </div>
        {slow}
      </div>
    );
  if (job.phase === 'canceled')
    return (
      <div className="setcol" data-library-check-done="canceled">
        <div className="banner info">
          <Icon name="information-line" />
          <span>已取消，已整理的内容保留，其余未改动</span>
          <span className="sp" />
          {reveal}
        </div>
      </div>
    );
  if (job.phase === 'partial')
    return (
      <div className="setcol" data-library-check-done="partial">
        <div className="banner warn">
          <Icon name="error-warning-line" />
          <span className="selectable">
            {job.reason
              ? `已重新整理 ${n(done)} 项后中断：${REASON[job.reason]}，已整理的内容保留`
              : `已重新整理 ${n(done)} 项，跳过 ${n(job.skipped)} 项：无法读取或无法确认来源的内容已原样保留`}
          </span>
          <span className="sp" />
          {job.reason ? again : reveal}
        </div>
        {slow}
      </div>
    );
  if (job.reason === 'stale-inspection') return <Stale onInspect={onInspect} />;
  return (
    <div className="setcol" data-library-check-done="failed">
      <div className="banner danger">
        <Icon name="error-warning-line" />
        <span className="selectable">
          重新整理失败{job.reason ? `：${REASON[job.reason]}` : ''}，图片库未改动
        </span>
        <span className="sp" />
        {again}
      </div>
    </div>
  );
}
