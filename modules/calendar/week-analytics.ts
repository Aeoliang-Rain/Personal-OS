import {
  courseOccurrences,
  dailySegments,
  dateForPosition,
  holidayForCourse,
  interval,
  overlap,
  shiftDate,
  validTime,
  type CourseInput,
  type EventInput,
} from './domain.mjs';

export const DEFAULT_DEEP_WORK_MINUTES = 90;
export const MIN_DEEP_WORK_MINUTES = 30;
export const MAX_DEEP_WORK_MINUTES = 480;
export const DEFAULT_DAY_START = '08:00';
export const DEFAULT_DAY_END = '22:00';
export const OVERLOAD_DAILY_MINUTES = 480;
export const OVERLOAD_CONTINUOUS_MINUTES = 240;
export const CONTINUOUS_BREAK_THRESHOLD_MINUTES = 15;

const SHANGHAI_OFFSET_MS = 8 * 3600000;
const MINUTE_MS = 60000;
const REST_TITLE_PATTERN = /^(休息|小憩|午休|放松)$/;

export type WeekWorkloadAnnotation = {
  id?: string;
  date: string;
  endDate: string;
  courseIds?: string[];
  status?: string;
  title?: string;
};

export type WeekWorkloadEvent = EventInput & {
  isRest?: boolean;
  displayDate?: string;
};

export type WeekWorkloadInput = {
  weekNumber: number;
  courses?: readonly CourseInput[];
  events?: readonly WeekWorkloadEvent[];
  annotations?: readonly WeekWorkloadAnnotation[];
};

export type WeekWorkloadOptions = {
  minDeepWorkMinutes?: number;
  dayStart?: string;
  dayEnd?: string;
  onlyRemaining?: boolean;
  now?: Date | number | string;
};

export type OverloadReason = 'daily_total' | 'continuous_stretch';

export type ContinuousStretch = {
  startTime: string;
  endTime: string;
  busyMinutes: number;
  spanMinutes: number;
};

export type WorkloadConflict = {
  date: string;
  day: number;
  leftId: string;
  rightId: string;
  leftKind: 'course' | 'event';
  rightKind: 'course' | 'event';
  leftTitle: string;
  rightTitle: string;
  startTime: string;
  endTime: string;
  overlapMinutes: number;
};

export type DeepWorkSlot = {
  date: string;
  endDate: string;
  day: number;
  startTime: string;
  endTime: string;
  startAt: string;
  endAt: string;
  durationMinutes: number;
};

export type DailyWorkloadSummary = {
  date: string;
  day: number;
  effectiveCourseMinutes: number;
  effectiveCourseCount: number;
  holidayExemptCourseCount: number;
  holidayExemptCourseMinutes: number;
  activeEventMinutes: number;
  restEventMinutes: number;
  completedEventMinutes: number;
  totalBusyMinutes: number;
  longestContinuousMinutes: number;
  longestContinuousStretch: ContinuousStretch | null;
  overloaded: boolean;
  overloadReasons: OverloadReason[];
  conflictCount: number;
  deepWorkSlots: DeepWorkSlot[];
};

export type WeekWorkloadReport = {
  weekNumber: number;
  startDate: string;
  endDate: string;
  options: {
    minDeepWorkMinutes: number;
    dayStart: string;
    dayEnd: string;
    onlyRemaining: boolean;
  };
  effectiveCourseMinutes: number;
  effectiveCourseCount: number;
  holidayExemptCourseCount: number;
  holidayExemptCourseMinutes: number;
  activeEventMinutes: number;
  restEventMinutes: number;
  completedEventMinutes: number;
  totalBusyMinutes: number;
  totalDeepWorkMinutes: number;
  days: DailyWorkloadSummary[];
  conflicts: WorkloadConflict[];
  deepWorkSlots: DeepWorkSlot[];
  overloadDays: DailyWorkloadSummary[];
};

type TimeRange = { start: number; end: number };

type WorkloadItem = {
  id: string;
  kind: 'course' | 'event';
  title: string;
  start: number;
  end: number;
  segment: { date: string; endDate: string; startTime: string; endTime: string };
};

type DayBucket = {
  date: string;
  day: number;
  effectiveCourseMinutes: number;
  effectiveCourseCount: number;
  holidayExemptCourseCount: number;
  holidayExemptCourseMinutes: number;
  activeEventMinutes: number;
  restEventMinutes: number;
  completedEventMinutes: number;
  workloadItems: WorkloadItem[];
  deepWorkBlockers: TimeRange[];
};

export function isRestCalendarEvent(event: { isRest?: boolean; title?: string }): boolean {
  if (typeof event.isRest === 'boolean') return event.isRest;
  return typeof event.title === 'string' && REST_TITLE_PATTERN.test(event.title.trim());
}

function formatShanghaiIso(ms: number): string {
  return new Date(ms + SHANGHAI_OFFSET_MS).toISOString();
}

function formatShanghaiTime(ms: number): string {
  return formatShanghaiIso(ms).slice(11, 16);
}

function parseNowMs(now: Date | number | string | undefined, requireDefault: boolean): number | null {
  if (now === undefined) return requireDefault ? Date.now() : null;
  if (now instanceof Date) {
    const ms = now.getTime();
    if (!Number.isFinite(ms)) throw new Error('当前时间参数无效');
    return ms;
  }
  if (typeof now === 'number') {
    if (!Number.isFinite(now)) throw new Error('当前时间参数无效');
    return now;
  }
  if (typeof now === 'string') {
    if (!now.trim()) throw new Error('当前时间参数无效');
    const ms = Date.parse(now);
    if (!Number.isFinite(ms)) throw new Error('当前时间参数无效');
    return ms;
  }
  throw new Error('当前时间参数无效');
}

function validateOptions(options: WeekWorkloadOptions | undefined) {
  if (options !== undefined && (options === null || typeof options !== 'object')) {
    throw new Error('周负荷分析选项必须是对象');
  }
  const minDeepWorkMinutes =
    options?.minDeepWorkMinutes === undefined ? DEFAULT_DEEP_WORK_MINUTES : options.minDeepWorkMinutes;
  if (
    typeof minDeepWorkMinutes !== 'number'
    || !Number.isInteger(minDeepWorkMinutes)
    || minDeepWorkMinutes < MIN_DEEP_WORK_MINUTES
    || minDeepWorkMinutes > MAX_DEEP_WORK_MINUTES
  ) {
    throw new Error(`深度工作最短时长必须是 ${MIN_DEEP_WORK_MINUTES}–${MAX_DEEP_WORK_MINUTES} 分钟的整数`);
  }
  const dayStart = options?.dayStart === undefined ? DEFAULT_DAY_START : options.dayStart;
  const dayEnd = options?.dayEnd === undefined ? DEFAULT_DAY_END : options.dayEnd;
  if (!validTime(dayStart) || !validTime(dayEnd) || (dayEnd !== '00:00' && dayEnd <= dayStart)) {
    throw new Error('每日窗口起止时间无效：需为 HH:mm 且结束时间晚于开始时间（支持 00:00 表示次日零点）');
  }
  const onlyRemaining = options?.onlyRemaining === undefined ? false : options.onlyRemaining;
  if (typeof onlyRemaining !== 'boolean') {
    throw new Error('onlyRemaining 必须是布尔值');
  }
  const nowMs = parseNowMs(options?.now, onlyRemaining);
  return { minDeepWorkMinutes, dayStart, dayEnd, onlyRemaining, nowMs };
}

function mergeRanges(ranges: readonly TimeRange[]): TimeRange[] {
  const merged: TimeRange[] = [];
  const sorted = [...ranges].sort((left, right) => left.start - right.start || left.end - right.end);
  for (const current of sorted) {
    const previous = merged.at(-1);
    if (previous && current.start <= previous.end) {
      previous.end = Math.max(previous.end, current.end);
    } else {
      merged.push({ start: current.start, end: current.end });
    }
  }
  return merged;
}

function findLongestContinuousStretch(merged: readonly TimeRange[]): ContinuousStretch | null {
  if (!merged.length) return null;
  const breakThresholdMs = CONTINUOUS_BREAK_THRESHOLD_MINUTES * MINUTE_MS;
  let longest: ContinuousStretch | null = null;
  let stretchStart = merged[0].start;
  let stretchEnd = merged[0].end;
  let stretchBusyMs = merged[0].end - merged[0].start;

  const commit = () => {
    const busyMinutes = Math.round(stretchBusyMs / MINUTE_MS);
    const spanMinutes = Math.round((stretchEnd - stretchStart) / MINUTE_MS);
    if (
      !longest
      || busyMinutes > longest.busyMinutes
      || (busyMinutes === longest.busyMinutes && spanMinutes > longest.spanMinutes)
    ) {
      longest = {
        startTime: formatShanghaiTime(stretchStart),
        endTime: formatShanghaiTime(stretchEnd),
        busyMinutes,
        spanMinutes,
      };
    }
  };

  for (let index = 1; index < merged.length; index++) {
    const current = merged[index];
    if (current.start - stretchEnd < breakThresholdMs) {
      stretchEnd = current.end;
      stretchBusyMs += current.end - current.start;
    } else {
      commit();
      stretchStart = current.start;
      stretchEnd = current.end;
      stretchBusyMs = current.end - current.start;
    }
  }
  commit();
  return longest;
}

function scanDayConflicts(date: string, day: number, items: readonly WorkloadItem[]): WorkloadConflict[] {
  const sorted = [...items].sort((left, right) =>
    left.start - right.start
    || left.end - right.end
    || (left.kind === right.kind ? 0 : left.kind === 'course' ? -1 : 1)
    || left.id.localeCompare(right.id));
  const conflicts: WorkloadConflict[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const left = sorted[i];
    for (let j = i + 1; j < sorted.length; j++) {
      const right = sorted[j];
      if (right.start >= left.end) break;
      if (!overlap(left.segment, right.segment)) continue;
      const startMs = Math.max(left.start, right.start);
      const endMs = Math.min(left.end, right.end);
      const overlapMinutes = Math.round((endMs - startMs) / MINUTE_MS);
      if (overlapMinutes <= 0) continue;
      conflicts.push({
        date,
        day,
        leftId: left.id,
        rightId: right.id,
        leftKind: left.kind,
        rightKind: right.kind,
        leftTitle: left.title,
        rightTitle: right.title,
        startTime: formatShanghaiTime(startMs),
        endTime: formatShanghaiTime(endMs),
        overlapMinutes,
      });
    }
  }
  return conflicts;
}

function discoverDayDeepWorkSlots(
  date: string,
  day: number,
  blockers: readonly TimeRange[],
  dayStart: string,
  dayEnd: string,
  minDeepWorkMinutes: number,
  earliestStartMs: number,
): DeepWorkSlot[] {
  const endDate = dayEnd === '00:00' ? shiftDate(date, 1) : date;
  const window = interval({ date, endDate, startTime: dayStart, endTime: dayEnd });
  let cursor = Math.max(window.start, earliestStartMs);
  if (cursor >= window.end) return [];

  const mergedBlockers = mergeRanges(blockers);
  const slots: DeepWorkSlot[] = [];

  const append = (slotStart: number, slotEnd: number) => {
    const durationMinutes = Math.round((slotEnd - slotStart) / MINUTE_MS);
    if (durationMinutes < minDeepWorkMinutes) return;
    const fromIso = formatShanghaiIso(slotStart);
    const toIso = formatShanghaiIso(slotEnd);
    slots.push({
      date: fromIso.slice(0, 10),
      endDate: toIso.slice(0, 10),
      day,
      startTime: fromIso.slice(11, 16),
      endTime: toIso.slice(11, 16),
      startAt: new Date(slotStart).toISOString(),
      endAt: new Date(slotEnd).toISOString(),
      durationMinutes,
    });
  };

  for (const busy of mergedBlockers) {
    if (busy.end <= cursor) continue;
    if (busy.start >= window.end) break;
    if (busy.start > cursor) append(cursor, Math.min(busy.start, window.end));
    cursor = Math.max(cursor, busy.end);
    if (cursor >= window.end) break;
  }
  if (cursor < window.end) append(cursor, window.end);
  return slots;
}

export function analyzeWeekWorkload(input: WeekWorkloadInput, options?: WeekWorkloadOptions): WeekWorkloadReport {
  if (!input || typeof input !== 'object') throw new Error('请提供有效的周负荷分析输入');
  if (typeof input.weekNumber !== 'number' || !Number.isInteger(input.weekNumber)) {
    throw new Error('周次必须是有效整数');
  }
  if (input.courses !== undefined && !Array.isArray(input.courses)) {
    throw new Error('课程列表必须是数组');
  }
  if (input.events !== undefined && !Array.isArray(input.events)) {
    throw new Error('日程列表必须是数组');
  }
  if (input.annotations !== undefined && !Array.isArray(input.annotations)) {
    throw new Error('假期标注列表必须是数组');
  }

  const parsed = validateOptions(options);
  const startDate = dateForPosition(input.weekNumber, 1);
  const endDate = dateForPosition(input.weekNumber, 7);
  const buckets: DayBucket[] = Array.from({ length: 7 }, (_, index) => ({
    date: dateForPosition(input.weekNumber, index + 1),
    day: index + 1,
    effectiveCourseMinutes: 0,
    effectiveCourseCount: 0,
    holidayExemptCourseCount: 0,
    holidayExemptCourseMinutes: 0,
    activeEventMinutes: 0,
    restEventMinutes: 0,
    completedEventMinutes: 0,
    workloadItems: [],
    deepWorkBlockers: [],
  }));
  const bucketByDate = new Map(buckets.map((bucket) => [bucket.date, bucket]));

  const annotations = [...(input.annotations ?? [])];
  const seenCourseOccurrences = new Set<string>();
  const occurrences = courseOccurrences([...(input.courses ?? [])]);
  for (const occurrence of occurrences) {
    if (occurrence.date < startDate || occurrence.date > endDate) continue;
    if (seenCourseOccurrences.has(occurrence.id)) continue;
    seenCourseOccurrences.add(occurrence.id);

    const bucket = bucketByDate.get(occurrence.date);
    if (!bucket) continue;
    const time = interval(occurrence);
    const durationMinutes = Math.round((time.end - time.start) / MINUTE_MS);

    if (holidayForCourse(annotations, occurrence.date, occurrence.courseId)) {
      bucket.holidayExemptCourseCount += 1;
      bucket.holidayExemptCourseMinutes += durationMinutes;
      continue;
    }

    bucket.effectiveCourseCount += 1;
    bucket.effectiveCourseMinutes += durationMinutes;
    bucket.workloadItems.push({
      id: occurrence.id,
      kind: 'course',
      title: occurrence.title || '课程',
      start: time.start,
      end: time.end,
      segment: {
        date: time.date,
        endDate: time.endDate,
        startTime: time.startTime,
        endTime: time.endTime,
      },
    });
    bucket.deepWorkBlockers.push({ start: time.start, end: time.end });
  }

  const segmentedEvents = dailySegments([...(input.events ?? [])], startDate, 7);
  const seenEventSegments = new Set<string>();
  for (const segment of segmentedEvents) {
    const bucket = bucketByDate.get(segment.date);
    if (!bucket) continue;
    const time = interval(segment);
    if (typeof segment.id === 'string' && segment.id.length > 0) {
      const dedupeKey = `${segment.id}\0${time.date}\0${time.endDate}\0${time.startTime}\0${time.endTime}`;
      if (seenEventSegments.has(dedupeKey)) continue;
      seenEventSegments.add(dedupeKey);
    }

    const durationMinutes = Math.round((time.end - time.start) / MINUTE_MS);
    const rest = isRestCalendarEvent(segment);
    const completed = Boolean(segment.completed);

    if (rest) {
      bucket.restEventMinutes += durationMinutes;
      if (!completed) {
        bucket.deepWorkBlockers.push({ start: time.start, end: time.end });
      }
      continue;
    }

    if (completed) {
      bucket.completedEventMinutes += durationMinutes;
      continue;
    }

    bucket.activeEventMinutes += durationMinutes;
    bucket.workloadItems.push({
      id: segment.id || `event:${time.date}:${time.startTime}`,
      kind: 'event',
      title: segment.title?.trim() || '未命名日程',
      start: time.start,
      end: time.end,
      segment: {
        date: time.date,
        endDate: time.endDate,
        startTime: time.startTime,
        endTime: time.endTime,
      },
    });
    bucket.deepWorkBlockers.push({ start: time.start, end: time.end });
  }

  const earliestStartMs = parsed.onlyRemaining && parsed.nowMs !== null
    ? Math.ceil(parsed.nowMs / MINUTE_MS) * MINUTE_MS
    : Number.NEGATIVE_INFINITY;

  const days: DailyWorkloadSummary[] = [];
  const conflicts: WorkloadConflict[] = [];
  const deepWorkSlots: DeepWorkSlot[] = [];

  let effectiveCourseMinutes = 0;
  let effectiveCourseCount = 0;
  let holidayExemptCourseCount = 0;
  let holidayExemptCourseMinutes = 0;
  let activeEventMinutes = 0;
  let restEventMinutes = 0;
  let completedEventMinutes = 0;
  let totalBusyMinutes = 0;
  let totalDeepWorkMinutes = 0;

  for (const bucket of buckets) {
    const dayConflicts = scanDayConflicts(bucket.date, bucket.day, bucket.workloadItems);
    conflicts.push(...dayConflicts);

    const mergedWorkload = mergeRanges(bucket.workloadItems.map((item) => ({ start: item.start, end: item.end })));
    const dayBusyMinutes = mergedWorkload.reduce((sum, range) => sum + Math.round((range.end - range.start) / MINUTE_MS), 0);
    const longestStretch = findLongestContinuousStretch(mergedWorkload);
    const longestContinuousMinutes = longestStretch?.busyMinutes ?? 0;

    const overloadReasons: OverloadReason[] = [];
    if (dayBusyMinutes >= OVERLOAD_DAILY_MINUTES) overloadReasons.push('daily_total');
    if (longestContinuousMinutes >= OVERLOAD_CONTINUOUS_MINUTES) overloadReasons.push('continuous_stretch');

    const daySlots = discoverDayDeepWorkSlots(
      bucket.date,
      bucket.day,
      bucket.deepWorkBlockers,
      parsed.dayStart,
      parsed.dayEnd,
      parsed.minDeepWorkMinutes,
      earliestStartMs,
    );
    deepWorkSlots.push(...daySlots);

    const summary: DailyWorkloadSummary = {
      date: bucket.date,
      day: bucket.day,
      effectiveCourseMinutes: bucket.effectiveCourseMinutes,
      effectiveCourseCount: bucket.effectiveCourseCount,
      holidayExemptCourseCount: bucket.holidayExemptCourseCount,
      holidayExemptCourseMinutes: bucket.holidayExemptCourseMinutes,
      activeEventMinutes: bucket.activeEventMinutes,
      restEventMinutes: bucket.restEventMinutes,
      completedEventMinutes: bucket.completedEventMinutes,
      totalBusyMinutes: dayBusyMinutes,
      longestContinuousMinutes,
      longestContinuousStretch: longestStretch,
      overloaded: overloadReasons.length > 0,
      overloadReasons,
      conflictCount: dayConflicts.length,
      deepWorkSlots: daySlots,
    };
    days.push(summary);

    effectiveCourseMinutes += bucket.effectiveCourseMinutes;
    effectiveCourseCount += bucket.effectiveCourseCount;
    holidayExemptCourseCount += bucket.holidayExemptCourseCount;
    holidayExemptCourseMinutes += bucket.holidayExemptCourseMinutes;
    activeEventMinutes += bucket.activeEventMinutes;
    restEventMinutes += bucket.restEventMinutes;
    completedEventMinutes += bucket.completedEventMinutes;
    totalBusyMinutes += dayBusyMinutes;
    totalDeepWorkMinutes += daySlots.reduce((sum, slot) => sum + slot.durationMinutes, 0);
  }

  return {
    weekNumber: input.weekNumber,
    startDate,
    endDate,
    options: {
      minDeepWorkMinutes: parsed.minDeepWorkMinutes,
      dayStart: parsed.dayStart,
      dayEnd: parsed.dayEnd,
      onlyRemaining: parsed.onlyRemaining,
    },
    effectiveCourseMinutes,
    effectiveCourseCount,
    holidayExemptCourseCount,
    holidayExemptCourseMinutes,
    activeEventMinutes,
    restEventMinutes,
    completedEventMinutes,
    totalBusyMinutes,
    totalDeepWorkMinutes,
    days,
    conflicts,
    deepWorkSlots,
    overloadDays: days.filter((day) => day.overloaded),
  };
}
