import { normalizeZonedTimestamp } from '../../shared/time/deadline';
import type { TaskFilter, TaskSnapshot } from './contracts';

function parseCutoff(value: string): number {
  try {
    return Date.parse(normalizeZonedTimestamp(value));
  } catch {
    throw new Error('截止时间无效');
  }
}

function parseDueAt(value: string | null | undefined): number | null {
  if (!value) return null;
  try {
    return Date.parse(normalizeZonedTimestamp(value));
  } catch {
    return null;
  }
}

export function listTasks(snapshot: TaskSnapshot, { id, status, dueBefore }: TaskFilter = {}) {
  const cutoff = dueBefore === undefined ? null : parseCutoff(dueBefore);
  return {
    revision: snapshot.revision,
    tasks: snapshot.tasks.filter(task => {
      if (id !== undefined && task.id !== id) return false;
      if (status !== undefined && task.status !== status) return false;
      if (cutoff === null) return true;
      const dueAt = parseDueAt(task.dueAt);
      return dueAt !== null && dueAt <= cutoff;
    }),
  };
}
