import type {
  DocumentCategory,
  ProfileOverrideChange,
} from '../contracts/analysis/analysis-types';
import type { ExplorerFile } from '../contracts/explorer/explorer-types';

export interface BatchReviewPreviewRow {
  entry: ExplorerFile;
  change: ProfileOverrideChange | null;
}

export interface BatchReviewTarget {
  targetCategory: string;
  targetCourse: string;
  targetUnlinked: boolean;
}

export function buildBatchReviewPreview(
  selectedFiles: readonly ExplorerFile[],
  { targetCategory, targetCourse, targetUnlinked }: BatchReviewTarget,
): BatchReviewPreviewRow[] {
  const trimmedCategory = targetCategory.trim();
  const trimmedCourse = targetCourse.trim();
  return selectedFiles.map((entry) => {
    const category =
      trimmedCategory ||
      (entry.categorySource === 'user' ||
      !['other', 'unknown'].includes(entry.category)
        ? entry.category
        : null);
    const courseName = targetUnlinked
      ? ''
      : trimmedCourse ||
        entry.course.courseName?.trim() ||
        (entry.course.source === 'user' ? '' : null);
    return {
      entry,
      change:
        entry.hash && (category || courseName !== null)
          ? {
              fileHash: entry.hash,
              value: {
                category: category as DocumentCategory | null,
                courseName,
              },
            }
          : null,
    };
  });
}

export function reconcileEditingEntry(
  editing: ExplorerFile | null,
  entries: readonly ExplorerFile[] | null | undefined,
): ExplorerFile | null {
  if (!editing?.hash || !entries?.length) return null;
  return entries.find((entry) => entry.hash === editing.hash) ?? null;
}
