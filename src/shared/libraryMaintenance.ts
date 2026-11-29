export type LibraryCacheScope = 'cards' | 'thumbnails' | 'blurred';
export interface LibraryInspection {
  inspectionId: string;
  depth: 'quick' | 'full';
  projects: number;
  cards: number;
  thumbnails: number;
  missingThumbnails: number;
  orphanThumbnails: number;
  skippedThumbnails: number;
  skippedBlurred: number;
  blurred: number;
  freePageBytes: number;
  reclaimableBlurredBytes: number;
  integrity: 'ok' | 'damaged' | 'unchecked';
  invalid: Record<'cards' | 'structures' | 'usage' | 'snapshots', number | null>;
}
// TODO(design): Connect progress, partial results and backup identification in library settings.
export interface LibraryMaintenanceJob {
  jobId: string;
  inspectionId: string;
  backupId?: string;
  phase: 'queued' | 'backing-up' | 'rebuilding' | 'completed' | 'partial' | 'failed' | 'canceled';
  reason?: 'stale-inspection' | 'unsafe-directory' | 'backup-unavailable' | 'rebuild-failed';
  done: number;
  total: number;
  rebuilt: number;
  cleared: number;
  skipped: number;
  canCancel: boolean;
  cancelRequested: boolean;
}
