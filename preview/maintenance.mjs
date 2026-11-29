// 预览用的「检查图片库」异常场景（doc/design.md 2.51，#23）。默认 real 走真实命令（electron/libraryMaintenance.js，
// 用演示数据）；选了别的场景时由这里按同样的接口形状（src/shared/libraryMaintenance.ts）模拟，方便看各种结果。
// 场景：problems 列表和缩略图有异常、全面检查另有读不出来的提示词；partial 重新整理时跳过一部分；
// fail 无法创建备份；corrupt 全面检查发现数据库损坏；stale 检查后图片库有改动。
import { randomUUID } from 'node:crypto';

export const maintenanceScenario = { value: 'real' };

const conflict = (message) => Object.assign(Error(message), { code: 'conflict' });

export function createMaintenanceCommands({ database, emit }) {
  let seq = 0;
  let job = null;
  let timer = null;
  let inspection = null;
  const send = () =>
    emit({ type: 'progress', topic: 'library.maintenance-progress', data: structuredClone(job) });
  const stop = () => {
    clearInterval(timer);
    timer = null;
  };
  const count = async () => {
    try {
      return Math.max((await database.loadLibraryCards('all')).length, 12);
    } catch {
      return 18;
    }
  };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const busy = () => job && !['completed', 'partial', 'failed', 'canceled'].includes(job.phase);
  const finish = (fields) => {
    stop();
    Object.assign(job, fields, { canCancel: false });
    send();
  };
  return {
    'library.health.inspect': async ({ depth = 'quick' } = {}) => {
      if (busy()) throw Object.assign(Error('图库正在使用'), { code: 'app_busy' });
      const s = maintenanceScenario.value;
      const projects = await count();
      await wait(depth === 'full' ? 3200 : 1100);
      const bad = s !== 'corrupt';
      inspection = {
        inspectionId: `ins-${++seq}`,
        depth,
        projects,
        cards: bad ? projects - 3 : projects,
        thumbnails: projects,
        missingThumbnails: bad ? 2 : 0,
        orphanThumbnails: s === 'partial' ? 1 : 0,
        skippedThumbnails: s === 'partial' ? 3 : 0,
        skippedBlurred: 0,
        blurred: Math.max(1, Math.round(projects * 0.4)),
        freePageBytes: 2_400_000,
        reclaimableBlurredBytes: 12_900_000,
        integrity: depth === 'full' ? (s === 'corrupt' ? 'damaged' : 'ok') : 'unchecked',
        invalid:
          depth === 'full'
            ? { cards: bad ? 1 : 0, structures: bad ? 1 : 0, usage: 0, snapshots: 0 }
            : { cards: null, structures: null, usage: null, snapshots: null },
      };
      return structuredClone(inspection);
    },
    'library.cache.rebuild': ({ inspectionId, scopes = [] } = {}) => {
      if (busy()) throw Object.assign(Error('已有操作正在进行'), { code: 'app_busy' });
      const s = maintenanceScenario.value;
      if (
        !inspection ||
        inspection.inspectionId !== inspectionId ||
        inspection.integrity === 'damaged' ||
        s === 'stale'
      )
        throw conflict('检查已失效，请重新检查');
      const plan = inspection;
      inspection = null;
      stop();
      job = {
        jobId: randomUUID(),
        inspectionId,
        phase: 'queued',
        done: 0,
        total: 0,
        rebuilt: 0,
        cleared: 0,
        skipped: scopes.includes('thumbnails') ? plan.skippedThumbnails + plan.orphanThumbnails : 0,
        canCancel: true,
        cancelRequested: false,
      };
      const total =
        (scopes.includes('cards') ? plan.projects : 0) +
        (scopes.includes('thumbnails') ? plan.thumbnails - plan.skippedThumbnails : 0) +
        (scopes.includes('blurred') ? plan.blurred : 0);
      const blurStart = total - (scopes.includes('blurred') ? plan.blurred : 0);
      let started = 0;
      setTimeout(() => {
        if (job.cancelRequested) return finish({ phase: 'canceled' });
        job.phase = 'backing-up';
        send();
        started = Date.now();
        timer = setInterval(() => {
          if (job.cancelRequested) return finish({ phase: 'canceled' });
          const t = Date.now() - started;
          if (job.phase === 'backing-up') {
            if (t < 900) return;
            if (s === 'fail') return finish({ phase: 'failed', reason: 'backup-unavailable' });
            Object.assign(job, { phase: 'rebuilding', backupId: job.jobId, total });
            started = Date.now();
            return send();
          }
          job.done = Math.min(total, Math.round((total * (Date.now() - started)) / 2600));
          job.cleared = Math.max(0, job.done - blurStart);
          job.rebuilt = job.done - job.cleared;
          if (job.done < total) return send();
          finish({ phase: job.skipped ? 'partial' : 'completed' });
        }, 120);
      }, 50);
      return { jobId: job.jobId };
    },
    'library.maintenance.status': ({ jobId } = {}) => {
      if (!job || job.jobId !== jobId)
        throw Object.assign(Error('维护任务不存在'), { code: 'not_found' });
      return structuredClone(job);
    },
    'library.maintenance.cancel': ({ jobId } = {}) => {
      if (!job || job.jobId !== jobId)
        throw Object.assign(Error('维护任务不存在'), { code: 'not_found' });
      if (job.canCancel) Object.assign(job, { cancelRequested: true, canCancel: false });
      send();
      return structuredClone(job);
    },
    'library.maintenance.reveal-backup': ({ backupId }) => {
      if (!job?.backupId || job.backupId !== backupId)
        throw Object.assign(Error('备份目录不存在'), { code: 'not_found' });
      return { ok: true };
    },
  };
}
