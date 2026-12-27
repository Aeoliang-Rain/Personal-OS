import { normalizeZonedTimestamp } from '../../shared/time/deadline';
import type { StudyTask } from './contracts';

const HOUR_MS = 3600000;
const BEIJING_OFFSET_MS = 8 * HOUR_MS;
const URGENT_WINDOW_MS = 72 * HOUR_MS;
const WEEK_WINDOW_MS = 7 * 24 * HOUR_MS;

const TERMINAL_STATUSES = new Set<string>(['done', 'completed', 'cancelled']);
const COMPLETED_STATUSES = new Set<string>(['done', 'completed']);

export const UNASSIGNED_COURSE_LABEL = '未关联课程';

export type TaskBoardSort =
  | 'default'
  | 'due_asc'
  | 'priority_desc'
  | 'unscheduled_first';

export type TaskBoardGroupBy = 'none' | 'course' | 'urgency';

export type TaskUrgencyBucket =
  | 'overdue'
  | 'within_72h'
  | 'within_7d'
  | 'later'
  | 'no_due'
  | 'completed';

export const TASK_BOARD_SORTS = [
  ['default', '默认'],
  ['due_asc', '按截止'],
  ['priority_desc', '按优先级'],
  ['unscheduled_first', '未排期优先'],
] as const;

export const TASK_BOARD_GROUPS = [
  ['none', '不分组'],
  ['course', '按课程'],
  ['urgency', '按紧迫度'],
] as const;

export type TaskBoardCourse = Readonly<{
  key: string;
  name: string;
}>;

export type TaskBoardEvent = Readonly<{
  id: string;
  taskId?: string | null;
}>;

export type TaskBoardTask = Readonly<{
  id: string;
  title: string;
  status: string;
  dueAt?: string | null;
  priority?: 'low' | 'normal' | 'high';
  courseKey?: string;
  source?: string;
  project?: string;
  note?: string;
  estimatedMinutes?: number | null;
  scheduledEventId?: string;
  knowledgeSource?: Readonly<{
    courseName?: string | null;
  }>;
}>;

export type TaskBoardGroup<T extends TaskBoardTask = StudyTask> = {
  key: string;
  label: string;
  tasks: T[];
};

export type TaskBoardSummary = {
  total: number;
  overdue: number;
  dueWithin72h: number;
  unscheduled: number;
  highPriority: number;
  estimatedMinutesTotal: number;
  estimatedTaskCount: number;
};

const URGENCY_BUCKETS: readonly { key: TaskUrgencyBucket; label: string }[] = [
  { key: 'overdue', label: '已逾期' },
  { key: 'within_72h', label: '72小时内' },
  { key: 'within_7d', label: '7天内' },
  { key: 'later', label: '更晚' },
  { key: 'no_due', label: '未设截止' },
  { key: 'completed', label: '已完结' },
];

const STATUS_LABELS: Record<string, string> = {
  in_progress: '进行中',
  blocked: '受阻',
  cancelled: '已取消',
};

function isTerminalStatus(status: string): boolean {
  return TERMINAL_STATUSES.has(status);
}

function priorityRank(priority?: string): number {
  if (priority === 'high') return 0;
  if (priority === 'low') return 2;
  return 1;
}

function parseValidDueMs(value: unknown): number | null {
  if (typeof value !== 'string' || !value) return null;
  try {
    const normalized = normalizeZonedTimestamp(value);
    const ms = Date.parse(normalized);
    return Number.isFinite(ms) ? ms : null;
  } catch {
    return null;
  }
}

function resolveClockMs(now: Date | string = new Date()): number | null {
  if (now instanceof Date) {
    if (!Number.isFinite(now.getTime())) return null;
    return parseValidDueMs(now.toISOString());
  }
  return parseValidDueMs(now);
}

function compareNullableMs(left: number | null, right: number | null): number {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return left - right;
}

function buildScheduledIndex(events: readonly TaskBoardEvent[]) {
  const byTaskId = new Set<string>();
  const legacyEventIds = new Set<string>();
  for (const event of events) {
    if (event.taskId) {
      byTaskId.add(event.taskId);
    } else if (event.id) {
      legacyEventIds.add(event.id);
    }
  }
  return {
    isScheduled(task: Pick<TaskBoardTask, 'id' | 'scheduledEventId'>): boolean {
      if (byTaskId.has(task.id)) return true;
      return Boolean(
        task.scheduledEventId && legacyEventIds.has(task.scheduledEventId),
      );
    },
  };
}

function buildCourseMap(courses: readonly TaskBoardCourse[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const course of courses) {
    const key = course.key?.trim();
    const name = course.name?.trim();
    if (key && name) map.set(key, name);
  }
  return map;
}

function resolveCourseName(
  task: Pick<TaskBoardTask, 'courseKey' | 'knowledgeSource'>,
  courseMap: Map<string, string>,
): { label: string; isUnassigned: boolean } {
  const byKey = task.courseKey ? courseMap.get(task.courseKey.trim()) : undefined;
  if (byKey) return { label: byKey, isUnassigned: false };
  const fromKnowledge = task.knowledgeSource?.courseName?.trim();
  if (fromKnowledge) return { label: fromKnowledge, isUnassigned: false };
  return { label: UNASSIGNED_COURSE_LABEL, isUnassigned: true };
}

function classifyUrgency(
  task: Pick<TaskBoardTask, 'status' | 'dueAt'>,
  clockMs: number | null,
): TaskUrgencyBucket {
  if (isTerminalStatus(task.status)) return 'completed';
  const dueMs = parseValidDueMs(task.dueAt);
  if (dueMs === null) return 'no_due';
  if (clockMs === null) return 'later';
  const remaining = dueMs - clockMs;
  if (remaining < 0) return 'overdue';
  if (remaining <= URGENT_WINDOW_MS) return 'within_72h';
  if (remaining <= WEEK_WINDOW_MS) return 'within_7d';
  return 'later';
}

function formatBeijingDeadline(dueMs: number): string {
  const local = new Date(dueMs + BEIJING_OFFSET_MS).toISOString();
  return `${local.slice(0, 10)} ${local.slice(11, 16)}`;
}

function escapeMarkdownInline(value: string): string {
  return value
    .replaceAll('\0', '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/([\\[\]])/g, '\\$1');
}

function validEstimatedMinutes(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : null;
}

/** Pure, non-mutating task ordering for the TaskBoard view. */
export function sortTasks<T extends TaskBoardTask>(
  tasks: readonly T[],
  sort: TaskBoardSort = 'default',
  events: readonly TaskBoardEvent[] = [],
  _now: Date | string = new Date(),
): T[] {
  void _now;
  if (sort === 'default') return [...tasks];
  const scheduledIndex =
    sort === 'unscheduled_first' ? buildScheduledIndex(events) : null;
  const decorated = tasks.map((task) => ({
    task,
    dueMs: parseValidDueMs(task.dueAt),
    priority: priorityRank(task.priority),
    scheduled: scheduledIndex ? scheduledIndex.isScheduled(task) : false,
  }));
  const compareDueAsc = (
    left: (typeof decorated)[number],
    right: (typeof decorated)[number],
  ) =>
    compareNullableMs(left.dueMs, right.dueMs) ||
    left.priority - right.priority ||
    left.task.id.localeCompare(right.task.id);

  if (sort === 'due_asc') {
    decorated.sort(compareDueAsc);
  } else if (sort === 'priority_desc') {
    decorated.sort(
      (left, right) =>
        left.priority - right.priority ||
        compareNullableMs(left.dueMs, right.dueMs) ||
        left.task.id.localeCompare(right.task.id),
    );
  } else if (sort === 'unscheduled_first') {
    decorated.sort(
      (left, right) =>
        (left.scheduled ? 1 : 0) - (right.scheduled ? 1 : 0) ||
        compareDueAsc(left, right),
    );
  }
  return decorated.map((entry) => entry.task);
}

/** Pure, non-mutating grouping preserving each task's relative order within its group. */
export function groupTasks<T extends TaskBoardTask>(
  tasks: readonly T[],
  groupBy: TaskBoardGroupBy = 'none',
  courses: readonly TaskBoardCourse[] = [],
  now: Date | string = new Date(),
): TaskBoardGroup<T>[] {
  if (groupBy === 'none') {
    return [{ key: 'all', label: '全部任务', tasks: [...tasks] }];
  }

  if (groupBy === 'course') {
    const courseMap = buildCourseMap(courses);
    const buckets = new Map<
      string,
      { key: string; label: string; isUnassigned: boolean; tasks: T[] }
    >();
    for (const task of tasks) {
      const resolved = resolveCourseName(task, courseMap);
      const bucketKey = resolved.isUnassigned
        ? 'course:__unassigned__'
        : `course:${resolved.label}`;
      let bucket = buckets.get(bucketKey);
      if (!bucket) {
        bucket = {
          key: bucketKey,
          label: resolved.label,
          isUnassigned: resolved.isUnassigned,
          tasks: [],
        };
        buckets.set(bucketKey, bucket);
      }
      bucket.tasks.push(task);
    }
    return [...buckets.values()]
      .sort((left, right) => {
        if (left.isUnassigned !== right.isUnassigned) {
          return left.isUnassigned ? 1 : -1;
        }
        return left.label.localeCompare(right.label, 'zh-CN');
      })
      .map(({ key, label, tasks: grouped }) => ({ key, label, tasks: grouped }));
  }

  if (groupBy === 'urgency') {
    const clockMs = resolveClockMs(now);
    const byBucket = new Map<TaskUrgencyBucket, T[]>();
    for (const task of tasks) {
      const bucket = classifyUrgency(task, clockMs);
      let list = byBucket.get(bucket);
      if (!list) {
        list = [];
        byBucket.set(bucket, list);
      }
      list.push(task);
    }
    const result: TaskBoardGroup<T>[] = [];
    for (const { key, label } of URGENCY_BUCKETS) {
      const grouped = byBucket.get(key);
      if (grouped?.length) {
        result.push({ key, label, tasks: grouped });
      }
    }
    return result;
  }

  return [{ key: 'all', label: '全部任务', tasks: [...tasks] }];
}

/** Pure workload summary for the currently visible task list. */
export function summarizeTaskBoard(
  tasks: readonly TaskBoardTask[],
  events: readonly TaskBoardEvent[] = [],
  now: Date | string = new Date(),
): TaskBoardSummary {
  const clockMs = resolveClockMs(now);
  const scheduledIndex = buildScheduledIndex(events);
  let overdue = 0;
  let dueWithin72h = 0;
  let unscheduled = 0;
  let highPriority = 0;
  let estimatedMinutesTotal = 0;
  let estimatedTaskCount = 0;

  for (const task of tasks) {
    if (isTerminalStatus(task.status)) continue;

    if (!scheduledIndex.isScheduled(task)) unscheduled += 1;
    if (task.priority === 'high') highPriority += 1;

    const estimated = validEstimatedMinutes(task.estimatedMinutes);
    if (estimated !== null) {
      estimatedMinutesTotal += estimated;
      estimatedTaskCount += 1;
    }

    if (clockMs !== null) {
      const dueMs = parseValidDueMs(task.dueAt);
      if (dueMs !== null) {
        const remaining = dueMs - clockMs;
        if (remaining < 0) overdue += 1;
        else if (remaining <= URGENT_WINDOW_MS) dueWithin72h += 1;
      }
    }
  }

  return {
    total: tasks.length,
    overdue,
    dueWithin72h,
    unscheduled,
    highPriority,
    estimatedMinutesTotal,
    estimatedTaskCount,
  };
}

/** Pure Markdown checklist formatter with strict inline escaping and Beijing deadlines. */
export function formatTasksMarkdown(
  tasks: readonly TaskBoardTask[],
  courses: readonly TaskBoardCourse[] = [],
): string {
  if (!tasks.length) {
    return '# 任务清单\n\n暂无任务';
  }
  const courseMap = buildCourseMap(courses);
  const lines: string[] = ['# 任务清单', ''];

  for (const task of tasks) {
    const checkbox = COMPLETED_STATUSES.has(task.status) ? '[x]' : '[ ]';
    const title = escapeMarkdownInline(task.title) || '未命名任务';
    const meta: string[] = [];

    const resolvedCourse = resolveCourseName(task, courseMap);
    if (!resolvedCourse.isUnassigned) {
      const courseLabel = escapeMarkdownInline(resolvedCourse.label);
      if (courseLabel) meta.push(courseLabel);
    } else if (task.project) {
      const projectLabel = escapeMarkdownInline(task.project);
      if (projectLabel) meta.push(`项目：${projectLabel}`);
    }

    const statusLabel = STATUS_LABELS[task.status];
    if (statusLabel) meta.push(statusLabel);

    if (task.priority === 'high') meta.push('高优先级');
    else if (task.priority === 'low') meta.push('低优先级');

    const dueMs = parseValidDueMs(task.dueAt);
    if (dueMs !== null) {
      meta.push(`截止 ${formatBeijingDeadline(dueMs)}`);
    }

    const estimated = validEstimatedMinutes(task.estimatedMinutes);
    if (estimated !== null) {
      meta.push(`预计 ${estimated} 分钟`);
    }

    lines.push(
      meta.length
        ? `- ${checkbox} ${title} — ${meta.join(' · ')}`
        : `- ${checkbox} ${title}`,
    );
  }

  return lines.join('\n');
}
