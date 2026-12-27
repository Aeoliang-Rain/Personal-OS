import type { StudyTask } from '../domain.mjs';

const UTC_PLUS_8_MS = 8 * 3600000;

function parseBoundedDueAt(
  dueAt: string | null | undefined,
): { ms: number; shifted: Date } | null {
  if (typeof dueAt !== 'string' || !dueAt) return null;
  const isoDate = /^(\d{4}-\d{2}-\d{2})(?:[T\s]|$)/.exec(dueAt)?.[1];
  if (isoDate) {
    const check = Date.parse(`${isoDate}T00:00:00Z`);
    if (
      !Number.isFinite(check) ||
      new Date(check).toISOString().slice(0, 10) !== isoDate
    ) {
      return null;
    }
  }
  const ms = Date.parse(dueAt);
  if (!Number.isFinite(ms)) return null;
  const shifted = new Date(ms + UTC_PLUS_8_MS);
  if (!Number.isFinite(shifted.getTime())) return null;
  const year = shifted.getUTCFullYear();
  if (!Number.isInteger(year) || year < 1 || year > 9999) return null;
  return { ms, shifted };
}

export function formatDueDateInput(dueAt: string | null | undefined): string {
  const parsed = parseBoundedDueAt(dueAt);
  return parsed ? parsed.shifted.toISOString().slice(0, 10) : '';
}

export function formatDueDateDisplay(dueAt: string | null | undefined): string {
  if (!dueAt) return '未设置';
  const parsed = parseBoundedDueAt(dueAt);
  if (!parsed) return '截止时间无效';
  return new Date(parsed.ms).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
  });
}

export function resolveSubmittedDueAt(
  due: string,
  existingDueAt?: string | null,
): string | null {
  if (!due) return null;
  const existingInput = formatDueDateInput(existingDueAt);
  if (
    existingDueAt &&
    existingInput &&
    existingInput === due &&
    /^\d{4}-\d{2}-\d{2}/.test(existingDueAt) &&
    /(Z|[+-]\d{2}:\d{2})$/.test(existingDueAt)
  ) {
    return existingDueAt;
  }
  return `${due}T23:59:59+08:00`;
}

export type TaskFormPlacement = {
  location: 'none' | 'top' | 'inline';
  hiddenEditing: boolean;
  deletedEditing: boolean;
};

export function resolveTaskFormPlacement(
  formOpen: boolean,
  editing: Pick<StudyTask, 'id'> | null,
  visible: readonly Pick<StudyTask, 'id'>[],
  allTasks: readonly Pick<StudyTask, 'id'>[],
): TaskFormPlacement {
  if (!formOpen) {
    return { location: 'none', hiddenEditing: false, deletedEditing: false };
  }
  if (!editing) {
    return { location: 'top', hiddenEditing: false, deletedEditing: false };
  }
  if (visible.some((task) => task.id === editing.id)) {
    return { location: 'inline', hiddenEditing: false, deletedEditing: false };
  }
  return {
    location: 'top',
    hiddenEditing: true,
    deletedEditing: !allTasks.some((task) => task.id === editing.id),
  };
}
