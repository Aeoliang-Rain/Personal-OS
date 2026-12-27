import { normalizeZonedTimestamp } from '../../shared/time/deadline';
import type { StudyTask } from './domain.mjs';
import type {
  HomeworkDeadlineGroup,
  HomeworkDeadlineItem,
  HomeworkDeadlineSummary,
} from './homework';

const BEIJING_OFFSET_MS = 8 * 3600000;

export const DEFAULT_BOTTLENECK_THRESHOLD = 2;

export type HomeworkPriority = 'high' | 'normal' | 'low';

export type HomeworkBottleneckOptions = Readonly<{
  scheduledTaskIds?: ReadonlySet<string>;
  bottleneckThreshold?: number;
}>;

export type HomeworkDayCluster = Readonly<{
  date: string;
  count: number;
  unscheduledCount: number;
  knownEstimatedMinutes: number;
  unscheduledKnownMinutes: number;
  missingEstimateCount: number;
  isToday: boolean;
  isBottleneck: boolean;
  items: readonly HomeworkDeadlineItem[];
}>;

export type HomeworkBucketLoad = Readonly<{
  totalCount: number;
  scheduledCount: number;
  unscheduledCount: number;
  unscheduledKnownMinutes: number;
  unscheduledWithEstimateCount: number;
  unscheduledWithoutEstimateCount: number;
}>;

export type HomeworkRiskCandidate = Readonly<{
  item: HomeworkDeadlineItem;
  task: StudyTask;
  group: HomeworkDeadlineGroup;
  beijingDate: string | null;
  estimatedMinutes: number | null;
  priority: HomeworkPriority;
  reasonLabel: string;
}>;

export type HomeworkBottleneckAnalysis = Readonly<{
  totalCount: number;
  scheduledCount: number;
  unscheduledCount: number;
  unscheduledKnownMinutes: number;
  unscheduledWithEstimateCount: number;
  unscheduledWithoutEstimateCount: number;
  buckets: Readonly<Record<HomeworkDeadlineGroup, HomeworkBucketLoad>>;
  upcomingDays: readonly HomeworkDayCluster[];
  bottleneckDays: readonly HomeworkDayCluster[];
  bottleneckThreshold: number;
  malformedDueAtCount: number;
  highestRiskUnscheduled: HomeworkRiskCandidate | null;
}>;

type TaskRuntimeExtras = StudyTask & {
  remainingMinutes?: unknown;
  calendarBlockIds?: unknown;
  legacyScheduledEventId?: unknown;
};

type AnalyzedEntry = Readonly<{
  item: HomeworkDeadlineItem;
  group: HomeworkDeadlineGroup;
  beijingDate: string | null;
  sortDeadlineMs: number;
  scheduled: boolean;
  estimatedMinutes: number | null;
  priority: HomeworkPriority;
}>;

const PRIORITY_RANK: Readonly<Record<HomeworkPriority, number>> = {
  high: 0,
  normal: 1,
  low: 2,
};

const GROUP_RANK: Readonly<Record<HomeworkDeadlineGroup, number>> = {
  overdue: 0,
  urgent: 1,
  recent: 2,
};

const PRIORITY_LABELS: Readonly<Record<HomeworkPriority, string>> = {
  high: '高优先级',
  normal: '普通优先级',
  low: '低优先级',
};

function parseBeijingDateAndMs(
  dueAt: unknown,
): { date: string; ms: number } | null {
  if (typeof dueAt !== 'string' || !dueAt) return null;
  try {
    const normalized = normalizeZonedTimestamp(dueAt);
    const ms = Date.parse(normalized);
    if (!Number.isFinite(ms)) return null;
    const date = new Date(ms + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    return { date, ms };
  } catch {
    return null;
  }
}

function validPositiveMinutes(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : null;
}

function readKnownMinutes(task: StudyTask | null | undefined): number | null {
  if (!task || typeof task !== 'object') return null;
  const extended = task as TaskRuntimeExtras;
  return (
    validPositiveMinutes(extended.remainingMinutes) ??
    validPositiveMinutes(extended.estimatedMinutes)
  );
}

function isHomeworkItemScheduled(
  item: HomeworkDeadlineItem,
  scheduledTaskIds?: ReadonlySet<string>,
): boolean {
  if (scheduledTaskIds?.has(item.id)) return true;
  const task = item.task as TaskRuntimeExtras | null | undefined;
  if (!task || typeof task !== 'object') return false;
  if (task.status === 'scheduled') return true;
  if (
    typeof task.scheduledEventId === 'string' &&
    task.scheduledEventId.trim().length > 0
  ) {
    return true;
  }
  if (
    typeof task.legacyScheduledEventId === 'string' &&
    task.legacyScheduledEventId.trim().length > 0
  ) {
    return true;
  }
  if (
    Array.isArray(task.calendarBlockIds) &&
    task.calendarBlockIds.some(
      (id) => typeof id === 'string' && id.trim().length > 0,
    )
  ) {
    return true;
  }
  return false;
}

function readPriority(task: StudyTask | null | undefined): HomeworkPriority {
  const value = task?.priority;
  if (value === 'high' || value === 'low' || value === 'normal') return value;
  return 'normal';
}

function compareEntriesByDeadline(a: AnalyzedEntry, b: AnalyzedEntry): number {
  if (a.sortDeadlineMs !== b.sortDeadlineMs) {
    return a.sortDeadlineMs - b.sortDeadlineMs;
  }
  const priorityDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
  if (priorityDiff !== 0) return priorityDiff;
  return a.item.id.localeCompare(b.item.id);
}

function compareRiskCandidates(a: AnalyzedEntry, b: AnalyzedEntry): number {
  const aOverdue = a.group === 'overdue' ? 0 : 1;
  const bOverdue = b.group === 'overdue' ? 0 : 1;
  if (aOverdue !== bOverdue) return aOverdue - bOverdue;
  if (a.sortDeadlineMs !== b.sortDeadlineMs) {
    return a.sortDeadlineMs - b.sortDeadlineMs;
  }
  const priorityDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
  if (priorityDiff !== 0) return priorityDiff;
  const groupDiff = GROUP_RANK[a.group] - GROUP_RANK[b.group];
  if (groupDiff !== 0) return groupDiff;
  return a.item.id.localeCompare(b.item.id);
}

function summarizeBucket(
  entries: readonly AnalyzedEntry[],
): HomeworkBucketLoad {
  let scheduledCount = 0;
  let unscheduledCount = 0;
  let unscheduledKnownMinutes = 0;
  let unscheduledWithEstimateCount = 0;
  let unscheduledWithoutEstimateCount = 0;
  for (const entry of entries) {
    if (entry.scheduled) {
      scheduledCount++;
    } else {
      unscheduledCount++;
      if (entry.estimatedMinutes !== null) {
        unscheduledKnownMinutes += entry.estimatedMinutes;
        unscheduledWithEstimateCount++;
      } else {
        unscheduledWithoutEstimateCount++;
      }
    }
  }
  return {
    totalCount: entries.length,
    scheduledCount,
    unscheduledCount,
    unscheduledKnownMinutes: Number.isFinite(unscheduledKnownMinutes)
      ? unscheduledKnownMinutes
      : 0,
    unscheduledWithEstimateCount,
    unscheduledWithoutEstimateCount,
  };
}

export function formatHomeworkMinutes(minutes: number): string {
  if (
    typeof minutes !== 'number' ||
    !Number.isFinite(minutes) ||
    minutes <= 0
  ) {
    return '0 分钟';
  }
  const rounded = Math.round(minutes);
  if (rounded < 60) return `${rounded} 分钟`;
  const hours = Math.floor(rounded / 60);
  const rest = rounded % 60;
  return rest > 0 ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`;
}

/** Pure read-only bottleneck & workload analysis over HomeworkDeadlineSummary. */
export function analyzeHomeworkBottlenecks(
  summary: HomeworkDeadlineSummary,
  options?: HomeworkBottleneckOptions,
): HomeworkBottleneckAnalysis {
  const scheduledTaskIds = options?.scheduledTaskIds;
  const threshold =
    typeof options?.bottleneckThreshold === 'number' &&
    Number.isInteger(options.bottleneckThreshold) &&
    options.bottleneckThreshold >= 2
      ? options.bottleneckThreshold
      : DEFAULT_BOTTLENECK_THRESHOLD;

  const seenIds = new Set<string>();
  const bucketEntries: Record<HomeworkDeadlineGroup, AnalyzedEntry[]> = {
    overdue: [],
    urgent: [],
    recent: [],
  };
  let malformedDueAtCount = 0;

  const groups: readonly HomeworkDeadlineGroup[] = [
    'overdue',
    'urgent',
    'recent',
  ];
  for (const group of groups) {
    const items = Array.isArray(summary?.[group]) ? summary[group] : [];
    for (const item of items) {
      if (!item || typeof item !== 'object' || typeof item.id !== 'string') {
        continue;
      }
      if (seenIds.has(item.id)) continue;
      seenIds.add(item.id);

      const parsed = parseBeijingDateAndMs(item.dueAt);
      if (!parsed) malformedDueAtCount++;
      const sortDeadlineMs = parsed
        ? parsed.ms
        : typeof item.deadlineMs === 'number' &&
            Number.isFinite(item.deadlineMs)
          ? item.deadlineMs
          : Number.POSITIVE_INFINITY;

      bucketEntries[group].push({
        item,
        group,
        beijingDate: parsed?.date ?? null,
        sortDeadlineMs,
        scheduled: isHomeworkItemScheduled(item, scheduledTaskIds),
        estimatedMinutes: readKnownMinutes(item.task),
        priority: readPriority(item.task),
      });
    }
  }

  const overdueBucket = summarizeBucket(bucketEntries.overdue);
  const urgentBucket = summarizeBucket(bucketEntries.urgent);
  const recentBucket = summarizeBucket(bucketEntries.recent);

  const byBeijingDate = new Map<string, AnalyzedEntry[]>();
  for (const entry of [...bucketEntries.urgent, ...bucketEntries.recent]) {
    if (!entry.beijingDate) continue;
    const list = byBeijingDate.get(entry.beijingDate);
    if (list) list.push(entry);
    else byBeijingDate.set(entry.beijingDate, [entry]);
  }

  const upcomingDays: HomeworkDayCluster[] = [...byBeijingDate.entries()]
    .sort(([leftDate], [rightDate]) => leftDate.localeCompare(rightDate))
    .map(([date, entries]) => {
      const sorted = [...entries].sort(compareEntriesByDeadline);
      let unscheduledCount = 0;
      let knownEstimatedMinutes = 0;
      let unscheduledKnownMinutes = 0;
      let missingEstimateCount = 0;
      let isToday = false;
      for (const entry of sorted) {
        if (entry.item.isToday) isToday = true;
        if (entry.estimatedMinutes !== null) {
          knownEstimatedMinutes += entry.estimatedMinutes;
        } else {
          missingEstimateCount++;
        }
        if (!entry.scheduled) {
          unscheduledCount++;
          if (entry.estimatedMinutes !== null) {
            unscheduledKnownMinutes += entry.estimatedMinutes;
          }
        }
      }
      return {
        date,
        count: sorted.length,
        unscheduledCount,
        knownEstimatedMinutes: Number.isFinite(knownEstimatedMinutes)
          ? knownEstimatedMinutes
          : 0,
        unscheduledKnownMinutes: Number.isFinite(unscheduledKnownMinutes)
          ? unscheduledKnownMinutes
          : 0,
        missingEstimateCount,
        isToday,
        isBottleneck: sorted.length >= threshold,
        items: sorted.map((entry) => entry.item),
      };
    });

  const bottleneckDays = upcomingDays.filter((day) => day.isBottleneck);
  const bottleneckDates = new Set(bottleneckDays.map((day) => day.date));

  const unscheduledEntries = [
    ...bucketEntries.overdue,
    ...bucketEntries.urgent,
    ...bucketEntries.recent,
  ]
    .filter((entry) => !entry.scheduled)
    .sort(compareRiskCandidates);

  const topEntry = unscheduledEntries[0] ?? null;
  const highestRiskUnscheduled: HomeworkRiskCandidate | null = topEntry
    ? {
        item: topEntry.item,
        task: topEntry.item.task,
        group: topEntry.group,
        beijingDate: topEntry.beijingDate,
        estimatedMinutes: topEntry.estimatedMinutes,
        priority: topEntry.priority,
        reasonLabel:
          topEntry.group === 'overdue'
            ? '已逾期 · 未排期'
            : topEntry.beijingDate && bottleneckDates.has(topEntry.beijingDate)
              ? '拥堵日 · 未排期'
              : topEntry.group === 'urgent'
                ? '72小时内 · 未排期'
                : '7日内 · 未排期',
      }
    : null;

  const totalCount =
    overdueBucket.totalCount +
    urgentBucket.totalCount +
    recentBucket.totalCount;
  const scheduledCount =
    overdueBucket.scheduledCount +
    urgentBucket.scheduledCount +
    recentBucket.scheduledCount;
  const unscheduledCount =
    overdueBucket.unscheduledCount +
    urgentBucket.unscheduledCount +
    recentBucket.unscheduledCount;
  const unscheduledKnownMinutes =
    overdueBucket.unscheduledKnownMinutes +
    urgentBucket.unscheduledKnownMinutes +
    recentBucket.unscheduledKnownMinutes;
  const unscheduledWithEstimateCount =
    overdueBucket.unscheduledWithEstimateCount +
    urgentBucket.unscheduledWithEstimateCount +
    recentBucket.unscheduledWithEstimateCount;
  const unscheduledWithoutEstimateCount =
    overdueBucket.unscheduledWithoutEstimateCount +
    urgentBucket.unscheduledWithoutEstimateCount +
    recentBucket.unscheduledWithoutEstimateCount;

  return {
    totalCount,
    scheduledCount,
    unscheduledCount,
    unscheduledKnownMinutes: Number.isFinite(unscheduledKnownMinutes)
      ? unscheduledKnownMinutes
      : 0,
    unscheduledWithEstimateCount,
    unscheduledWithoutEstimateCount,
    buckets: {
      overdue: overdueBucket,
      urgent: urgentBucket,
      recent: recentBucket,
    },
    upcomingDays,
    bottleneckDays,
    bottleneckThreshold: threshold,
    malformedDueAtCount,
    highestRiskUnscheduled,
  };
}

function cleanInlineText(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const cleaned = Array.from(value, (char) => {
    const code = char.charCodeAt(0);
    return code < 32 || code === 127 ? ' ' : char;
  })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || fallback;
}

function formatBucketLoadSummary(bucket: HomeworkBucketLoad): string {
  if (bucket.unscheduledCount === 0) return '0 项未排期';
  if (bucket.unscheduledWithEstimateCount === 0) {
    return `${bucket.unscheduledCount} 项未排期（未填写估时）`;
  }
  const missingNote =
    bucket.unscheduledWithoutEstimateCount > 0
      ? `，另有 ${bucket.unscheduledWithoutEstimateCount} 项未估时`
      : '';
  return `${bucket.unscheduledCount} 项未排期（已知估时 ${formatHomeworkMinutes(bucket.unscheduledKnownMinutes)}${missingNote}）`;
}

/** Clean, ID-free, path-free Markdown summary of the 7-day homework bottleneck radar. */
export function formatHomeworkRadarMarkdown(
  radar: HomeworkBottleneckAnalysis,
): string {
  const lines: string[] = ['## 7日作业负荷雷达', ''];
  if (!radar || radar.totalCount === 0) {
    lines.push('- 当前暂无逾期或未来 7 天内到期的作业。');
    return lines.join('\n');
  }

  lines.push(
    `- 作业总览：共 ${radar.totalCount} 项（已排期 ${radar.scheduledCount} 项，未排期 ${radar.unscheduledCount} 项）`,
  );

  if (radar.unscheduledCount === 0) {
    lines.push('- 未排期负荷：当前 7 日内作业均已关联排期。');
  } else {
    const knownPart =
      radar.unscheduledWithEstimateCount > 0
        ? `已知估时 ${formatHomeworkMinutes(radar.unscheduledKnownMinutes)}${radar.unscheduledWithoutEstimateCount > 0 ? `（另有 ${radar.unscheduledWithoutEstimateCount} 项未估时）` : ''}`
        : '均未填写估时';
    lines.push(`- 未排期负荷：${knownPart}`);
    lines.push(`  - 已逾期：${formatBucketLoadSummary(radar.buckets.overdue)}`);
    lines.push(
      `  - 未来 72 小时：${formatBucketLoadSummary(radar.buckets.urgent)}`,
    );
    lines.push(
      `  - 3–7 天内：${formatBucketLoadSummary(radar.buckets.recent)}`,
    );
  }

  lines.push('', '### 拥堵日预警');
  if (radar.bottleneckDays.length === 0) {
    lines.push('- 未来 7 天暂无同日多份作业扎堆的拥堵日。');
  } else {
    for (const day of radar.bottleneckDays) {
      const todayTag = day.isToday ? '（今天）' : '';
      const minutesPart =
        day.knownEstimatedMinutes > 0
          ? `，已知估时 ${formatHomeworkMinutes(day.knownEstimatedMinutes)}`
          : '';
      const titles = day.items
        .map((item) => {
          const title = cleanInlineText(item.title, '未命名作业');
          const course = cleanInlineText(item.course, '未关联课程');
          return `${title}（${course}）`;
        })
        .join('、');
      lines.push(
        `- **${day.date}${todayTag}**（共 ${day.count} 项，未排期 ${day.unscheduledCount} 项${minutesPart}）：${titles}`,
      );
    }
  }

  lines.push('', '### 优先建议安排');
  if (!radar.highestRiskUnscheduled) {
    lines.push('- 暂无待排期作业。');
  } else {
    const top = radar.highestRiskUnscheduled;
    const title = cleanInlineText(top.item.title, '未命名作业');
    const course = cleanInlineText(top.item.course, '未关联课程');
    const deadline = cleanInlineText(top.item.deadlineLabel, '截止时间待确认');
    const priority = PRIORITY_LABELS[top.priority];
    const estPart =
      top.estimatedMinutes !== null
        ? ` · 约 ${formatHomeworkMinutes(top.estimatedMinutes)}`
        : '';
    lines.push(
      `- **${title}**（${course} · ${deadline} · ${priority}${estPart}）— ${top.reasonLabel}`,
    );
  }

  return lines.join('\n');
}
