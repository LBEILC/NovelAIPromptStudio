import { startTransition, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { detachedGalleryGroups, galleryViewGroups, sortGalleryGroups } from '../lib/gallery.js';
import { galleryCollectionScope } from '../lib/galleryCollections.js';
import { scheduleGalleryComputation } from '../lib/galleryTransition.js';
import type { Collection, DetachedRecord, GalleryFilters, LibraryCard } from '../shared/types';
import type { Grouping, LibraryGroup } from '../library/types';
interface Options {
  galleryView: string;
  galleryCollections: Collection[];
  activeCollectionId: string;
  galleryFilters: GalleryFilters;
  galleryGrouping: Grouping;
  projects: LibraryCard[];
  sort: string;
  reduceMotion: boolean;
  projectsByView: Record<string, LibraryCard[]>;
  editingSmartCollectionId: string;
  showToast: (message: string, tone: string) => void;
  libraryLoading: boolean;
  previewGroupId: string;
  previewProjectId: string;
  /** 回收站里"只从某个作品去掉"的记录 */
  detached?: DetachedRecord[];
}
export function useLibraryComputation({
  galleryView,
  galleryCollections,
  activeCollectionId,
  galleryFilters,
  galleryGrouping,
  projects,
  sort,
  reduceMotion,
  projectsByView,
  editingSmartCollectionId,
  showToast,
  libraryLoading,
  previewGroupId,
  previewProjectId,
  detached = [],
}: Options) {
  const groupingWorkerRef = useRef<Worker | null>(null);
  const groupingRequestRef = useRef(0);
  const generatedCollection = useMemo(
    () => ({
      id: '__generated__',
      name: '生成记录',
      kind: 'manual' as const,
      member_ids: projects.filter((p) => p.generated_work_id).map((p) => p.id),
      filters: galleryFilters,
      created_at: '',
      updated_at: '',
    }),
    [projects, galleryFilters],
  );
  const activeCollection =
    galleryView === 'all'
      ? activeCollectionId === '__generated__'
        ? generatedCollection
        : galleryCollections.find((collection) => collection.id === activeCollectionId) || null
      : null;
  const galleryComputation = useMemo(
    () => ({
      activeCollection: editingSmartCollectionId ? null : activeCollection,
      filters: galleryFilters,
      grouping:
        activeCollection?.id === '__generated__'
          ? { ...galleryGrouping, promptScope: 'separate', history: true }
          : galleryGrouping,
      projects,
      sort,
      view: galleryView,
    }),
    [
      activeCollection,
      editingSmartCollectionId,
      galleryFilters,
      galleryGrouping,
      galleryView,
      projects,
      sort,
    ],
  );
  const [gatedGalleryComputation, setGatedGalleryComputation] = useState(galleryComputation);
  useEffect(() => {
    if (gatedGalleryComputation === galleryComputation) return undefined;
    return scheduleGalleryComputation(() => {
      startTransition(() => setGatedGalleryComputation(galleryComputation));
    }, reduceMotion);
  }, [galleryComputation, gatedGalleryComputation, reduceMotion]);
  const deferredGalleryComputation = useDeferredValue(gatedGalleryComputation);
  const collectionScopedProjects = useMemo(
    () =>
      galleryCollectionScope(
        deferredGalleryComputation.projects,
        deferredGalleryComputation.activeCollection,
      ),
    [deferredGalleryComputation.activeCollection, deferredGalleryComputation.projects],
  );
  const galleryCollectionsWithCounts = useMemo(
    () =>
      galleryCollections.map((collection) => ({
        ...collection,
        image_count:
          collection.kind === 'manual'
            ? Number(collection.active_member_count ?? collection.member_ids?.length ?? 0)
            : galleryCollectionScope(projectsByView.all, collection).length,
      })),
    [projectsByView.all, galleryCollections],
  );
  const editingSmartCollection =
    galleryCollectionsWithCounts.find(
      (collection) => collection.id === editingSmartCollectionId && collection.kind === 'smart',
    ) || null;
  const exactVisibleGroups = useMemo(
    () =>
      deferredGalleryComputation.grouping.promptScope === 'similar'
        ? null
        : galleryViewGroups(
            collectionScopedProjects,
            deferredGalleryComputation.filters,
            deferredGalleryComputation.grouping,
            deferredGalleryComputation.sort,
          ),
    [
      collectionScopedProjects,
      deferredGalleryComputation.filters,
      deferredGalleryComputation.grouping,
      deferredGalleryComputation.sort,
    ],
  );
  const [similarGroupingState, setSimilarGroupingState] = useState<{
    groups: LibraryGroup[];
    loading: boolean;
    requestId: number;
  }>({
    groups: [],
    loading: false,
    requestId: 0,
  });

  useEffect(() => {
    if (deferredGalleryComputation.grouping.promptScope !== 'similar') {
      groupingWorkerRef.current?.terminate();
      groupingWorkerRef.current = null;
      setSimilarGroupingState((current) =>
        current.loading ? { ...current, loading: false } : current,
      );
      return undefined;
    }

    const requestId = groupingRequestRef.current + 1;
    groupingRequestRef.current = requestId;
    groupingWorkerRef.current?.terminate();
    setSimilarGroupingState((current) => ({ ...current, loading: true }));

    const acceptGroups = (groups: LibraryGroup[]) => {
      if (groupingRequestRef.current !== requestId) return;
      setSimilarGroupingState({ groups, loading: false, requestId });
    };
    const handleError = (error: unknown) => {
      if (groupingRequestRef.current !== requestId) return;
      setSimilarGroupingState({ groups: [], loading: false, requestId });
      showToast(
        `合并相似提示词的图片失败：${error instanceof Error ? error.message : String(error)}`,
        'error',
      );
    };
    const payload = {
      filters: deferredGalleryComputation.filters,
      grouping: deferredGalleryComputation.grouping,
      id: requestId,
      projects: collectionScopedProjects,
      sort: deferredGalleryComputation.sort,
    };

    if (typeof Worker === 'undefined') {
      const timer = window.setTimeout(() => {
        try {
          acceptGroups(
            galleryViewGroups(payload.projects, payload.filters, payload.grouping, payload.sort),
          );
        } catch (error) {
          handleError(error);
        }
      }, 0);
      return () => window.clearTimeout(timer);
    }

    const worker = new Worker(new URL('../workers/galleryGrouping.worker.js', import.meta.url), {
      type: 'module',
    });
    groupingWorkerRef.current = worker;
    worker.onmessage = ({ data }) => {
      if (data?.id !== requestId) return;
      if (data.error) handleError(new Error(data.error));
      else acceptGroups(data.groups || []);
    };
    worker.onerror = (event) =>
      handleError(new Error(event.message || '图片库计算失败，请稍后重试'));
    worker.postMessage(payload);
    return () => {
      worker.terminate();
      if (groupingWorkerRef.current === worker) groupingWorkerRef.current = null;
    };
  }, [
    collectionScopedProjects,
    deferredGalleryComputation.filters,
    deferredGalleryComputation.grouping,
    deferredGalleryComputation.sort,
    showToast,
  ]);

  const baseGroups: LibraryGroup[] =
    deferredGalleryComputation.grouping.promptScope === 'similar'
      ? similarGroupingState.groups
      : exactVisibleGroups || [];
  // 回收站里两种东西排在一起：移入回收站的图，和只从某个作品去掉的图（1.6.0）
  const trashView = deferredGalleryComputation.view === 'trash';
  const visibleGroups: LibraryGroup[] = useMemo(
    () =>
      trashView && detached.length
        ? sortGalleryGroups(
            [
              ...baseGroups,
              ...detachedGalleryGroups(
                detached,
                deferredGalleryComputation.filters,
                deferredGalleryComputation.grouping,
              ),
            ],
            deferredGalleryComputation.sort,
          )
        : baseGroups,
    [
      baseGroups,
      detached,
      trashView,
      deferredGalleryComputation.filters,
      deferredGalleryComputation.grouping,
      deferredGalleryComputation.sort,
    ],
  );
  const galleryUpdating =
    libraryLoading ||
    deferredGalleryComputation !== galleryComputation ||
    (deferredGalleryComputation.grouping.promptScope === 'similar' && similarGroupingState.loading);
  const resultKey = `${deferredGalleryComputation.view}:${deferredGalleryComputation.activeCollection?.id || 'all'}:${deferredGalleryComputation.grouping.promptScope}:${deferredGalleryComputation.grouping.mergeVibes ? 1 : 0}:${deferredGalleryComputation.grouping.similarityThreshold}:${deferredGalleryComputation.sort}:${JSON.stringify(deferredGalleryComputation.filters)}`;
  // Publish the swap identity with completed results. Imports/deletes retain it,
  // so neither the whole grid nor its scroll position restarts for a few rows.
  const [galleryContentKey, setContentKey] = useState(resultKey);
  if (!galleryUpdating && galleryContentKey !== resultKey) setContentKey(resultKey);
  const previewGroup =
    visibleGroups.find((group) => group.id === previewGroupId) ||
    visibleGroups.find((group) =>
      group.members.some((project) => project.id === previewProjectId),
    ) ||
    null;
  const preview =
    previewGroup?.members.find((project) => project.id === previewProjectId) ||
    previewGroup?.cover ||
    null;

  return {
    activeCollection,
    deferredGalleryComputation,
    collectionScopedProjects,
    galleryCollectionsWithCounts,
    editingSmartCollection,
    similarGroupingState,
    setSimilarGroupingState,
    visibleGroups,
    galleryUpdating,
    galleryContentKey,
    previewGroup,
    preview,
  };
}
