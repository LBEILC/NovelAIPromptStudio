import { ClipboardPaste, Copy, Redo2, Scissors, Undo2 } from 'lucide-react';
import { useEffect } from 'react';
import { workbenchErrorMessage } from '../lib/workbenchConnection';
import { invokeResult, invokeUI, onProgress } from '../lib/commands';
import { isTextEditingTarget } from '../lib/contextMenu.js';
import { isImportActive } from '../lib/importProgress.js';
import { reportLibraryHealth } from '../lib/libraryHealth';
import {
  createWorkbenchTab,
  LEGACY_WORKBENCH_SESSION_KEY,
  WORKBENCH_SESSION_KEY,
} from '../lib/workbenchSession.js';
import { POOLS_CHANGED } from '../workbench/RandomBlock';
import type { useLibraryLoading } from './library';
import {
  captureTextSelection,
  Editable,
  runTextEditAction,
  studio,
  TextAction,
  type LegacyMenuItem,
} from './shared';
import type { useAppState } from './state';
export function useSessionEffects({
  workbenchConnection,
  libraryChanged,
  notificationTarget,
  showToast,
  hydrateProject,
  setWorkbenchSession,
  setWorkbenchSessionReady,
  setWorkbenchLoading,
  setWorkbenchError,
  workbenchSessionReady,
  workbenchSession,
  setImportProgress,
  setArchiveImport,
  archiveImport,
  openContextMenu,
}: Pick<
  ReturnType<typeof useAppState> & ReturnType<typeof useLibraryLoading>,
  | 'workbenchConnection'
  | 'libraryChanged'
  | 'notificationTarget'
  | 'showToast'
  | 'hydrateProject'
  | 'setWorkbenchSession'
  | 'setWorkbenchSessionReady'
  | 'setWorkbenchLoading'
  | 'setWorkbenchError'
  | 'workbenchSessionReady'
  | 'workbenchSession'
  | 'setImportProgress'
  | 'setArchiveImport'
  | 'archiveImport'
  | 'openContextMenu'
>) {
  useEffect(() => {
    if (!workbenchConnection) return;
    workbenchConnection.notify = (text) =>
      notificationTarget.current.notify({ text, tone: 'info' });
    const prepare = studio.onCommandPrepare(() => workbenchConnection.prepare());
    const events = studio.onCommandEvent((event) => {
      if (event.type !== 'workbench') return;
      const wasCurrent = event.tabId === workbenchConnection.current.activeTabId;
      workbenchConnection.receive(event);
      if (event.poolsChanged) window.dispatchEvent(new Event(POOLS_CHANGED));
      if (event.libraryChanged) {
        libraryChanged();
      }
      if (event.source === 'agent' && event.undoId && wasCurrent) {
        notificationTarget.current.notify({
          text: 'Agent 修改了提示词',
          tone: 'info',
          action: {
            label: '撤销',
            onClick: () => {
              void workbenchConnection
                .flush()
                .then(async () => {
                  const result = await studio.invoke('workbench.undo', { undoId: event.undoId! });
                  if (!result.ok)
                    showToast(
                      result.error.code === 'conflict' || result.error.code === 'not_found'
                        ? '提示词已再次修改，无法撤销 Agent 的此次修改'
                        : workbenchErrorMessage(result.error.message),
                      'error',
                    );
                })
                .catch((error) => showToast(error.message, 'error'));
            },
          },
        });
      }
    });
    return () => {
      workbenchConnection.notify = () => {};
      prepare();
      events();
    };
  }, [workbenchConnection, libraryChanged, showToast]);

  useEffect(() => {
    let active = true;
    const restore = async () => {
      if (window.studioScreenshot) {
        const tabs = await Promise.all(
          (window.studioScreenshot.workbenchPaths || []).map(async (filePath) => {
            const result = await invokeResult('image.read', { path: filePath });
            if (!result.ok) throw new Error(result.error);
            return createWorkbenchTab(hydrateProject(result.project), {
              source: { type: 'file', path: filePath },
            });
          }),
        );
        if (!active) return;
        if (workbenchConnection) {
          const initial = await studio.invoke('workbench.session', {});
          if (!initial.ok) throw new Error(initial.error.message);
          workbenchConnection.hydrate(initial.data);
        }
        setWorkbenchSession({ version: 2, tabs, activeTabId: tabs[0]?.id || '' });
        await workbenchConnection?.flush();
        setWorkbenchSessionReady(true);
        return;
      }
      if (!workbenchConnection) {
        setWorkbenchSessionReady(true);
        return;
      }
      const result = await studio.invoke('workbench.session', {
        legacyV2: window.localStorage.getItem(WORKBENCH_SESSION_KEY) || '',
        legacyV1: window.localStorage.getItem(LEGACY_WORKBENCH_SESSION_KEY) || '',
      });
      if (!result.ok) throw new Error(result.error.message);
      if (!active) return;
      workbenchConnection.hydrate(result.data);
      // 工作台有作品读不出来时只读，避免覆盖原记录（#23）：通知一次
      if (result.data.recovery)
        reportLibraryHealth({ readOnlyTabs: result.data.recovery.invalidTabs });
      setWorkbenchLoading(false);
      setWorkbenchSessionReady(true);
    };
    restore().catch((error) => {
      if (active) {
        setWorkbenchError(error instanceof Error ? error.message : String(error));
        setWorkbenchLoading(false);
        setWorkbenchSessionReady(true);
      }
    });
    return () => {
      active = false;
    };
  }, [hydrateProject]);

  const clipboardPaths = JSON.stringify(
    workbenchSession.tabs
      .filter((tab) => tab.source?.type === 'clipboard' && tab.source.path)
      .map((tab) => tab.source.path!),
  );
  useEffect(() => {
    if (workbenchSessionReady)
      void invokeUI('workbench.temp-sync', { paths: JSON.parse(clipboardPaths) });
  }, [clipboardPaths, workbenchSessionReady]);

  useEffect(() => {
    const unsubscribe = onProgress('library:import-progress', (progress) =>
      setImportProgress(isImportActive(progress) ? progress : null),
    );
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    const unsubscribe = onProgress('library:import-preview', (update) => {
      setArchiveImport((current) => {
        if (!current || current.sessionId !== update?.sessionId) return current;
        if (update.phase === 'preview') {
          return {
            ...current,
            previewCompleted: update.completed || 0,
            entries: current.entries.map((entry) =>
              entry.id === update.entryId
                ? {
                    ...entry,
                    previewHeight: update.previewHeight || 0,
                    previewPath: update.previewPath || '',
                    previewWidth: update.previewWidth || 0,
                    previewError: update.error || '',
                    duplicate: Boolean(update.duplicate),
                  }
                : entry,
            ),
          };
        }
        if (update.phase === 'complete') {
          return {
            ...current,
            previewComplete: true,
            previewCompleted: update.completed || 0,
            previewError: update.error || '',
          };
        }
        return current;
      });
    });
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    if (!archiveImport?.sessionId) return;
    invokeUI('import.previews', { sessionId: archiveImport.sessionId })
      .then((result) => {
        if (result?.ok) return;
        setArchiveImport((current) =>
          current?.sessionId === archiveImport.sessionId
            ? {
                ...current,
                previewComplete: true,
                previewError: result?.error || '打开压缩包预览失败',
              }
            : current,
        );
      })
      .catch((error) => {
        setArchiveImport((current) =>
          current?.sessionId === archiveImport.sessionId
            ? {
                ...current,
                previewComplete: true,
                previewError: error instanceof Error ? error.message : String(error),
              }
            : current,
        );
      });
  }, [archiveImport?.sessionId]);

  useEffect(() => {
    const timer = window.setTimeout(async () => {
      const settings = await invokeUI('settings.productivity.get', {}).catch(() => null);
      if (!settings?.autoCheckUpdates) return;
      const result = await invokeUI('updates.check', {}).catch(() => null);
      if (result?.ok && result.hasUpdate)
        notificationTarget.current.notify({
          text: `发现新版本 v${result.latestVersion}，可在「关于与更新」中查看`,
          source: 'background',
        });
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [showToast]);

  useEffect(() => {
    const handler = (event: MouseEvent) => {
      if (event.defaultPrevented || !isTextEditingTarget(event.target)) return;
      const editable = (event.target as Element).closest<Editable>(
        'textarea, input, [contenteditable="true"]',
      )!;
      const selection = captureTextSelection(editable);
      const invoke = (action: TextAction) =>
        runTextEditAction(selection, action).catch(() => showToast('文本操作失败', 'error'));
      // 输入框自己可以往菜单里加几项：文本方式的"插入常用块…"放在后面，"修改随机块…"放在最上面
      const extra: LegacyMenuItem[] = [],
        top: LegacyMenuItem[] = [];
      editable.dispatchEvent(
        new CustomEvent('nps:text-menu', {
          detail: {
            add: (item: LegacyMenuItem, first?: boolean) => (first ? top : extra).push(item),
            point: [event.clientX, event.clientY],
          },
        }),
      );
      openContextMenu(event, [
        ...(top.length ? [...top, { key: 'top-divider', type: 'divider' as const }] : []),
        { key: 'undo', label: '撤销', icon: Undo2, onClick: () => invoke('undo') },
        { key: 'redo', label: '重做', icon: Redo2, onClick: () => invoke('redo') },
        { key: 'edit-divider', type: 'divider' },
        {
          key: 'cut',
          label: '剪切',
          icon: Scissors,
          disabled: !selection.hasSelection,
          onClick: () => invoke('cut'),
        },
        {
          key: 'copy',
          label: '复制',
          icon: Copy,
          disabled: !selection.hasSelection,
          onClick: () => invoke('copy'),
        },
        { key: 'paste', label: '粘贴', icon: ClipboardPaste, onClick: () => invoke('paste') },
        { key: 'selection-divider', type: 'divider' },
        { key: 'select-all', label: '全选', onClick: () => invoke('select-all') },
        ...(extra.length ? [{ key: 'extra-divider', type: 'divider' as const }, ...extra] : []),
      ]);
    };
    document.addEventListener('contextmenu', handler);
    return () => document.removeEventListener('contextmenu', handler);
  }, [showToast]);
  return {};
}
