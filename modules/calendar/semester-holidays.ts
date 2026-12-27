import { holidayForDate, holidayPeriods } from './china-holidays';
import {
  SEMESTER_START,
  courseOccurrences,
  holidayForCourse,
  shiftDate,
  validDate,
  type CourseInput,
} from './domain.mjs';
import { dayNames } from './format';

export const DEFAULT_SEMESTER_WEEKS = 18;
export const MAX_SEMESTER_WEEKS = 520;
export const MAKEUP_WORKDAY_WINDOW_DAYS = 7;

const MS_PER_DAY = 86_400_000;

export type SemesterPhase = 'before' | 'active' | 'completed' | 'unconfigured';

export type SemesterProgressSummary = Readonly<{
  phase: SemesterPhase;
  todayDate: string;
  semesterStart: string;
  semesterEnd: string;
  totalWeeks: number;
  totalDays: number;
  currentWeek: number;
  dayOfWeek: number;
  elapsedDays: number;
  remainingDays: number;
  remainingWeeks: number;
  daysUntilStart: number;
  percent: number;
}>;

export type HolidayAnnotationInput = Readonly<{
  id?: string;
  date: string;
  endDate: string;
  courseIds?: readonly string[];
  status?: string;
}>;

export type HolidayAffectedCourse = Readonly<{
  title: string;
  date: string;
  startTime: string;
  endTime: string;
  annotated: boolean;
}>;

export type HolidayMakeupWorkday = Readonly<{
  date: string;
  weekdayLabel: string;
  label: string;
  relation: 'before' | 'after';
  offsetDays: number;
}>;

export type UpcomingHolidayImpact = Readonly<{
  name: string;
  start: string;
  end: string;
  status: 'active' | 'upcoming';
  countdownDays: number;
  durationDays: number;
  inSemester: boolean;
  affectedCourseCount: number;
  annotatedCourseCount: number;
  unannotatedCourseCount: number;
  affectedCourses: readonly HolidayAffectedCourse[];
  makeupWorkdays: readonly HolidayMakeupWorkday[];
}>;

function isValidTotalWeeks(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= MAX_SEMESTER_WEEKS
  );
}

function parseUtcDate(date: string): number {
  return Date.parse(`${date}T00:00:00Z`);
}

function diffDays(fromDate: string, toDate: string): number {
  return Math.round(
    (parseUtcDate(toDate) - parseUtcDate(fromDate)) / MS_PER_DAY,
  );
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, Math.round(value)));
}

function weekdayLabelForDate(date: string): string {
  const utcDay = new Date(`${date}T00:00:00Z`).getUTCDay();
  return dayNames[utcDay === 0 ? 6 : utcDay - 1] ?? '';
}

function sanitizeInlineText(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

export function inferSemesterStart(
  courses: readonly CourseInput[] = [],
  todayDate?: string,
  fallbackStart: string = SEMESTER_START,
): string {
  const safeFallback = validDate(fallbackStart)
    ? fallbackStart
    : SEMESTER_START;
  if (!Array.isArray(courses) || courses.length === 0) return safeFallback;

  const starts = new Map<string, number>();
  for (const course of courses) {
    if (!course || typeof course !== 'object') continue;
    const candidate = course.semesterStart ?? safeFallback;
    if (!validDate(candidate)) continue;
    let maxWeek = 0;
    if (Array.isArray(course.activeWeeks)) {
      for (const week of course.activeWeeks) {
        if (
          typeof week === 'number' &&
          Number.isInteger(week) &&
          week > maxWeek &&
          week <= MAX_SEMESTER_WEEKS
        ) {
          maxWeek = week;
        }
      }
    }
    const prev = starts.get(candidate) ?? 0;
    starts.set(candidate, Math.max(prev, maxWeek || DEFAULT_SEMESTER_WEEKS));
  }

  const ordered = [...starts.entries()].sort(([a], [b]) => a.localeCompare(b));
  if (ordered.length === 0) return safeFallback;

  if (todayDate && validDate(todayDate)) {
    const active = ordered.find(([start, weeks]) => {
      const end = shiftDate(start, weeks * 7 - 1);
      return start <= todayDate && todayDate <= end;
    });
    if (active) return active[0];
    const upcoming = ordered.find(([start]) => start > todayDate);
    if (upcoming) return upcoming[0];
  }

  return ordered[ordered.length - 1][0];
}

export function inferSemesterTotalWeeks(
  courses: readonly CourseInput[] = [],
  semesterStart: string = SEMESTER_START,
  fallbackWeeks: number = DEFAULT_SEMESTER_WEEKS,
): number {
  const safeFallback = isValidTotalWeeks(fallbackWeeks)
    ? fallbackWeeks
    : DEFAULT_SEMESTER_WEEKS;
  if (!Array.isArray(courses) || courses.length === 0) return safeFallback;
  const targetStart = validDate(semesterStart) ? semesterStart : SEMESTER_START;

  let maxWeek = 0;
  for (const course of courses) {
    if (
      !course ||
      typeof course !== 'object' ||
      !Array.isArray(course.activeWeeks)
    )
      continue;
    const courseStart = course.semesterStart ?? SEMESTER_START;
    if (courseStart !== targetStart) continue;
    for (const week of course.activeWeeks) {
      if (
        typeof week === 'number' &&
        Number.isInteger(week) &&
        week > maxWeek &&
        week <= MAX_SEMESTER_WEEKS
      ) {
        maxWeek = week;
      }
    }
  }
  return maxWeek > 0 ? maxWeek : safeFallback;
}

export function summarizeSemesterProgress(
  todayDate: string,
  totalWeeks: number,
  semesterStart: string = SEMESTER_START,
): SemesterProgressSummary {
  const hasValidToday = validDate(todayDate);
  const hasValidStart = validDate(semesterStart);
  const hasValidWeeks = isValidTotalWeeks(totalWeeks);

  if (!hasValidToday || !hasValidStart || !hasValidWeeks) {
    return {
      phase: 'unconfigured',
      todayDate: hasValidToday ? todayDate : '',
      semesterStart: hasValidStart ? semesterStart : '',
      semesterEnd: '',
      totalWeeks: 0,
      totalDays: 0,
      currentWeek: 0,
      dayOfWeek: 0,
      elapsedDays: 0,
      remainingDays: 0,
      remainingWeeks: 0,
      daysUntilStart: 0,
      percent: 0,
    };
  }

  const totalDays = totalWeeks * 7;
  const semesterEnd = shiftDate(semesterStart, totalDays - 1);
  const dayOffset = diffDays(semesterStart, todayDate);

  if (dayOffset < 0) {
    return {
      phase: 'before',
      todayDate,
      semesterStart,
      semesterEnd,
      totalWeeks,
      totalDays,
      currentWeek: 0,
      dayOfWeek: 0,
      elapsedDays: 0,
      remainingDays: totalDays,
      remainingWeeks: totalWeeks,
      daysUntilStart: -dayOffset,
      percent: 0,
    };
  }

  if (dayOffset >= totalDays) {
    return {
      phase: 'completed',
      todayDate,
      semesterStart,
      semesterEnd,
      totalWeeks,
      totalDays,
      currentWeek: totalWeeks,
      dayOfWeek: 0,
      elapsedDays: totalDays,
      remainingDays: 0,
      remainingWeeks: 0,
      daysUntilStart: 0,
      percent: 100,
    };
  }

  const currentWeek = Math.floor(dayOffset / 7) + 1;
  const dayOfWeek = (dayOffset % 7) + 1;
  const elapsedDays = dayOffset + 1;
  const remainingDays = totalDays - elapsedDays;
  const remainingWeeks = Math.max(0, totalWeeks - currentWeek);
  const percent = clampPercent((elapsedDays / totalDays) * 100);

  return {
    phase: 'active',
    todayDate,
    semesterStart,
    semesterEnd,
    totalWeeks,
    totalDays,
    currentWeek,
    dayOfWeek,
    elapsedDays,
    remainingDays,
    remainingWeeks,
    daysUntilStart: 0,
    percent,
  };
}

function collectAdjacentMakeupWorkdays(
  start: string,
  end: string,
): HolidayMakeupWorkday[] {
  const windowStart = shiftDate(start, -MAKEUP_WORKDAY_WINDOW_DAYS);
  const windowEnd = shiftDate(end, MAKEUP_WORKDAY_WINDOW_DAYS);
  const spanDays = diffDays(windowStart, windowEnd);
  const results: HolidayMakeupWorkday[] = [];

  for (let offset = 0; offset <= spanDays; offset += 1) {
    const date = shiftDate(windowStart, offset);
    const info = holidayForDate(date);
    if (!info || !info.work) continue;
    const relation: 'before' | 'after' = date < start ? 'before' : 'after';
    const offsetDays =
      date < start ? -diffDays(date, start) : diffDays(end, date);
    results.push({
      date,
      weekdayLabel: weekdayLabelForDate(date),
      label: info.name,
      relation,
      offsetDays,
    });
  }

  return results;
}

export function analyzeUpcomingHolidays(
  todayDate: string,
  courses: readonly CourseInput[] = [],
  annotations: readonly HolidayAnnotationInput[] = [],
  semesterStart: string = SEMESTER_START,
  totalWeeks?: number,
): UpcomingHolidayImpact[] {
  if (!validDate(todayDate)) return [];

  const hasValidSemesterStart = validDate(semesterStart);
  const defaultCourseStart = hasValidSemesterStart
    ? semesterStart
    : SEMESTER_START;
  const semesterEnd =
    hasValidSemesterStart && isValidTotalWeeks(totalWeeks)
      ? shiftDate(semesterStart, totalWeeks * 7 - 1)
      : '';

  const safeCourses: CourseInput[] = [];
  if (Array.isArray(courses)) {
    for (const course of courses) {
      if (
        !course ||
        typeof course.id !== 'string' ||
        course.id.length === 0 ||
        typeof course.day !== 'number' ||
        !Number.isInteger(course.day) ||
        course.day < 1 ||
        course.day > 7 ||
        !Array.isArray(course.activeWeeks)
      ) {
        continue;
      }
      const resolvedStart = course.semesterStart ?? defaultCourseStart;
      if (!validDate(resolvedStart)) continue;
      const activeWeeks = course.activeWeeks.filter(
        (week: unknown): week is number =>
          typeof week === 'number' &&
          Number.isInteger(week) &&
          week >= 1 &&
          week <= MAX_SEMESTER_WEEKS,
      );
      if (activeWeeks.length === 0) continue;
      safeCourses.push({
        ...course,
        semesterStart: resolvedStart,
        activeWeeks,
      });
    }
  }

  const safeAnnotations = Array.isArray(annotations)
    ? annotations
        .filter(
          (item): item is HolidayAnnotationInput =>
            Boolean(item) &&
            validDate(item.date) &&
            validDate(item.endDate) &&
            item.date <= item.endDate,
        )
        .map((item) => ({
          date: item.date,
          endDate: item.endDate,
          courseIds: Array.isArray(item.courseIds)
            ? item.courseIds.filter(
                (id): id is string => typeof id === 'string',
              )
            : undefined,
          status: item.status,
        }))
    : [];

  const allOccurrences = courseOccurrences(safeCourses);
  const orderedPeriods = [...holidayPeriods].sort((left, right) =>
    left.start.localeCompare(right.start),
  );
  const upcoming: UpcomingHolidayImpact[] = [];

  for (const period of orderedPeriods) {
    if (
      !validDate(period.start) ||
      !validDate(period.end) ||
      period.start > period.end
    )
      continue;
    if (period.end < todayDate) continue;

    const status: 'active' | 'upcoming' =
      period.start <= todayDate ? 'active' : 'upcoming';
    const countdownDays =
      status === 'active' ? 0 : diffDays(todayDate, period.start);
    const durationDays = diffDays(period.start, period.end) + 1;
    const inSemester = Boolean(
      semesterEnd && period.end >= semesterStart && period.start <= semesterEnd,
    );

    const periodOccurrences = allOccurrences
      .filter((occ) => occ.date >= period.start && occ.date <= period.end)
      .sort(
        (left, right) =>
          left.date.localeCompare(right.date) ||
          left.startTime.localeCompare(right.startTime) ||
          left.endTime.localeCompare(right.endTime) ||
          left.title.localeCompare(right.title),
      );

    const affectedCourses: HolidayAffectedCourse[] = periodOccurrences.map(
      (occ) => ({
        title: occ.title,
        date: occ.date,
        startTime: occ.startTime,
        endTime: occ.endTime,
        annotated: Boolean(
          holidayForCourse(safeAnnotations, occ.date, occ.courseId),
        ),
      }),
    );

    const affectedCourseCount = affectedCourses.length;
    const annotatedCourseCount = affectedCourses.filter(
      (item) => item.annotated,
    ).length;
    const unannotatedCourseCount = affectedCourseCount - annotatedCourseCount;
    const makeupWorkdays = collectAdjacentMakeupWorkdays(
      period.start,
      period.end,
    );

    upcoming.push({
      name: period.name,
      start: period.start,
      end: period.end,
      status,
      countdownDays,
      durationDays,
      inSemester,
      affectedCourseCount,
      annotatedCourseCount,
      unannotatedCourseCount,
      affectedCourses,
      makeupWorkdays,
    });
  }

  return upcoming;
}

export function formatSemesterHolidayMarkdown(
  progress: SemesterProgressSummary,
  holidays: readonly UpcomingHolidayImpact[],
): string {
  const lines: string[] = ['# 学期进度与法定假期影响总览', '', '## 学期进度'];

  if (progress.phase === 'unconfigured') {
    lines.push('- 状态：尚未配置有效的学期日期或总周数');
  } else {
    lines.push(`- 统计日期：${progress.todayDate}`);
    lines.push(
      `- 学期区间：${progress.semesterStart} 至 ${progress.semesterEnd}（共 ${progress.totalWeeks} 周）`,
    );
    if (progress.phase === 'before') {
      lines.push(
        `- 当前阶段：未开学（距离开学还有 ${progress.daysUntilStart} 天，进度 0%）`,
      );
    } else if (progress.phase === 'completed') {
      lines.push(
        `- 当前阶段：本学期已结束（已完成 ${progress.totalWeeks} 周，进度 100%）`,
      );
    } else {
      lines.push(
        `- 当前进度：第 ${progress.currentWeek} / ${progress.totalWeeks} 周（${progress.percent}%，已过 ${progress.elapsedDays} 天，剩余 ${progress.remainingWeeks} 周 / ${progress.remainingDays} 天）`,
      );
    }
  }

  lines.push('', '## 近期法定假期与调休影响');

  const holidayList: readonly UpcomingHolidayImpact[] = Array.isArray(holidays)
    ? holidays
    : [];
  if (holidayList.length === 0) {
    lines.push(
      '- 暂无已内置的后续法定假期安排（2027 年安排尚未内置，不推算调休）。',
    );
  } else {
    for (const holiday of holidayList) {
      const safeName = sanitizeInlineText(holiday.name);
      lines.push(
        '',
        `### ${safeName}（${holiday.start} 至 ${holiday.end}，共 ${holiday.durationDays} 天）`,
      );
      lines.push(
        `- 倒计时：${holiday.status === 'active' ? '假期进行中' : `还有 ${holiday.countdownDays} 天`}`,
      );
      if (holiday.affectedCourseCount > 0) {
        lines.push(
          `- 课表影响：涉及 ${holiday.affectedCourseCount} 节已排课程（已标注不出席 ${holiday.annotatedCourseCount} 节，待核对 ${holiday.unannotatedCourseCount} 节）`,
        );
        const courseList = holiday.affectedCourses
          .map(
            (course) =>
              `${course.date} ${course.startTime}–${course.endTime} ${sanitizeInlineText(course.title)}（${course.annotated ? '已标注' : '未标注'}）`,
          )
          .join('；');
        lines.push(`- 受影响课次：${courseList}`);
      } else {
        lines.push('- 课表影响：暂无已排课程冲突');
      }

      if (holiday.makeupWorkdays.length > 0) {
        const workList = holiday.makeupWorkdays
          .map(
            (workday) =>
              `${workday.date}（${workday.weekdayLabel}，${sanitizeInlineText(workday.label)}）`,
          )
          .join('、');
        lines.push(`- 邻近调休上班：${workList}`);
      } else {
        lines.push('- 邻近调休上班：无');
      }
    }
  }

  lines.push(
    '',
    '> 说明：本摘要仅作只读参考；学校调课以校方通知为准，原课程记录与个人假期标注不会被自动改动。',
  );

  return lines.join('\n');
}
