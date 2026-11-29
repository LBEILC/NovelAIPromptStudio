// 启动和读取图片库时发现的数据异常（doc/design.md 2.51，#23）：在这里汇总成一个界面事件，app/state.tsx 统一发通知。
// 来源：library.cards.sync 的 health.skippedCards（读不出来、暂时跳过的图片），workbench.session 的 recovery（工作台只读）。
export interface LibraryHealth {
  /** 读不出来、暂时跳过的图片数 */
  skippedRecords?: number;
  /** 工作台有作品读不出来，暂停保存；值是读不出来的作品数（索引坏时可能是 0） */
  readOnlyTabs?: number;
  /** 今日用量无法确认（主进程以后发 library-health 命令事件时用） */
  usageUnknown?: boolean;
}
export const LIBRARY_HEALTH = 'nps.library-health';
// 同一次运行里同一种情况只说一次；跳过的图片变多了再说
let skipped = 0,
  readOnly = false;
export function reportLibraryHealth(health: LibraryHealth) {
  const next: LibraryHealth = {};
  if (health.skippedRecords && health.skippedRecords > skipped) {
    skipped = health.skippedRecords;
    next.skippedRecords = health.skippedRecords;
  }
  if (health.readOnlyTabs !== undefined && !readOnly) {
    readOnly = true;
    next.readOnlyTabs = health.readOnlyTabs;
  }
  if (health.usageUnknown) next.usageUnknown = true;
  if (Object.keys(next).length) dispatchEvent(new CustomEvent(LIBRARY_HEALTH, { detail: next }));
}
