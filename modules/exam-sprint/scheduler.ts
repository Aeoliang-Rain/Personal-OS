import { shanghaiClock } from '../../shared/time/clock';

export type ReviewDifficulty = 'easy' | 'medium' | 'hard';

export const DIFFICULTY_INTERVALS: Readonly<Record<ReviewDifficulty, readonly number[]>> = {
  easy: [2, 6, 14],
  medium: [1, 3, 7, 14],
  hard: [1, 2, 4, 7, 12],
};

export const DIFFICULTY_WEIGHTS: Readonly<Record<ReviewDifficulty, number>> = {
  easy: 1,
  medium: 2,
  hard: 3,
};

export const DIFFICULTY_LABELS: Readonly<Record<ReviewDifficulty, string>> = {
  easy: '基础',
  medium: '中等',
  hard: '重点难点',
};

export interface ReviewHistoryEntry {
  readonly completedStage: number;
  readonly checkpointDate: string;
  readonly completedAt: string;
}

export interface ExamChapter {
  readonly id: string;
  readonly title: string;
  readonly difficulty: ReviewDifficulty;
  readonly startDate: string;
  readonly checkpoints: readonly string[];
  readonly completedStage: number;
  readonly history: readonly ReviewHistoryEntry[];
}

export interface ExamPlan {
  readonly id: string;
  readonly title: string;
  readonly subject: string;
  readonly examDate: string;
  readonly createdAt: string;
  readonly chapters: readonly ExamChapter[];
}

export interface ReviewQueueItem {
  readonly examId: string;
  readonly examTitle: string;
  readonly subject: string;
  readonly examDate: string;
  readonly chapterId: string;
  readonly chapterTitle: string;
  readonly difficulty: ReviewDifficulty;
  readonly checkpointDate: string;
  readonly stageIndex: number;
  readonly totalStages: number;
  readonly isNext: boolean;
  readonly daysUntilCheckpoint: number;
  readonly daysUntilExam: number;
}

export interface DailyReviewQueue {
  readonly todayIso: string;
  readonly overdue: readonly ReviewQueueItem[];
  readonly dueToday: readonly ReviewQueueItem[];
  readonly upcoming: readonly ReviewQueueItem[];
  readonly pastExams: readonly ExamPlan[];
}

export type DailyPaceStatus = 'completed' | 'on-track' | 'intense' | 'exam-day' | 'past';

export interface DailyPaceSuggestion {
  readonly remainingCheckpoints: number;
  readonly remainingDays: number;
  readonly checkpointsPerDay: number;
  readonly status: DailyPaceStatus;
  readonly label: string;
}

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

export function isReviewDifficulty(value: unknown): value is ReviewDifficulty {
  return value === 'easy' || value === 'medium' || value === 'hard';
}

export function getBeijingTodayIso(now?: Date): string {
  return shanghaiClock(now).date;
}

export function parseIsoDateToUtcMs(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = ISO_DATE_PATTERN.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const utcMs = Date.UTC(year, month - 1, day);
  const check = new Date(utcMs);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return utcMs;
}

export function isValidIsoDate(value: unknown): value is string {
  return parseIsoDateToUtcMs(value) !== null;
}

function formatUtcMsToIso(utcMs: number): string {
  const date = new Date(utcMs);
  const year = String(date.getUTCFullYear()).padStart(4, '0');
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function addDaysIso(iso: string, days: number): string | null {
  if (!Number.isInteger(days)) return null;
  const baseMs = parseIsoDateToUtcMs(iso);
  if (baseMs === null) return null;
  return formatUtcMsToIso(baseMs + days * MS_PER_DAY);
}

export function diffDaysIso(fromIso: string, toIso: string): number | null {
  const fromMs = parseIsoDateToUtcMs(fromIso);
  const toMs = parseIsoDateToUtcMs(toIso);
  if (fromMs === null || toMs === null) return null;
  return Math.round((toMs - fromMs) / MS_PER_DAY);
}

function clampCompletedStage(chapter: ExamChapter): number {
  const total = chapter.checkpoints.length;
  if (!Number.isFinite(chapter.completedStage) || total <= 0) return 0;
  return Math.max(0, Math.min(total, Math.trunc(chapter.completedStage)));
}

/**
 * Generates spaced review checkpoint dates strictly within [startDate, examDate - 1].
 * When remainingDays <= maxInterval, proportionally compresses offsets into [0, remainingDays - 1]
 * and deduplicates same-day collisions so no review ever lands on or after examDate.
 */
export function buildChapterCheckpoints(
  startDate: string,
  examDate: string,
  difficulty: ReviewDifficulty,
): string[] {
  if (!isReviewDifficulty(difficulty)) return [];
  const remainingDays = diffDaysIso(startDate, examDate);
  if (remainingDays === null || remainingDays <= 0) return [];

  const intervals = DIFFICULTY_INTERVALS[difficulty];
  const maxInterval = intervals[intervals.length - 1];
  const lastReviewOffset = remainingDays - 1;
  const needsCompression = maxInterval > lastReviewOffset;

  const uniqueOffsets = new Set<number>();
  for (const interval of intervals) {
    const scaled = needsCompression
      ? Math.round((interval / maxInterval) * lastReviewOffset)
      : interval;
    const bounded = Math.max(0, Math.min(lastReviewOffset, scaled));
    uniqueOffsets.add(bounded);
  }

  const dates: string[] = [];
  for (const offset of [...uniqueOffsets].sort((a, b) => a - b)) {
    const candidate = addDaysIso(startDate, offset);
    if (candidate !== null && candidate >= startDate && candidate < examDate) {
      dates.push(candidate);
    }
  }
  return dates;
}

function compareQueueItems(a: ReviewQueueItem, b: ReviewQueueItem): number {
  if (a.checkpointDate !== b.checkpointDate) {
    return a.checkpointDate.localeCompare(b.checkpointDate);
  }
  if (a.examDate !== b.examDate) {
    return a.examDate.localeCompare(b.examDate);
  }
  const weightDiff = DIFFICULTY_WEIGHTS[b.difficulty] - DIFFICULTY_WEIGHTS[a.difficulty];
  if (weightDiff !== 0) return weightDiff;
  if (a.stageIndex !== b.stageIndex) return a.stageIndex - b.stageIndex;
  return a.chapterTitle.localeCompare(b.chapterTitle);
}

export function dailyReviewQueue(
  exams: readonly ExamPlan[],
  todayIso: string = getBeijingTodayIso(),
): DailyReviewQueue {
  const resolvedToday = isValidIsoDate(todayIso) ? todayIso : getBeijingTodayIso();
  const overdue: ReviewQueueItem[] = [];
  const dueToday: ReviewQueueItem[] = [];
  const upcoming: ReviewQueueItem[] = [];
  const pastExams: ExamPlan[] = [];

  for (const exam of exams) {
    const daysUntilExam = diffDaysIso(resolvedToday, exam.examDate);
    if (daysUntilExam === null) continue;
    if (daysUntilExam < 0) {
      pastExams.push(exam);
      continue;
    }

    for (const chapter of exam.chapters) {
      const totalStages = chapter.checkpoints.length;
      const completedStage = clampCompletedStage(chapter);
      for (let stageIndex = completedStage; stageIndex < totalStages; stageIndex += 1) {
        const checkpointDate = chapter.checkpoints[stageIndex];
        const daysUntilCheckpoint = diffDaysIso(resolvedToday, checkpointDate);
        if (daysUntilCheckpoint === null) continue;
        const item: ReviewQueueItem = {
          examId: exam.id,
          examTitle: exam.title,
          subject: exam.subject,
          examDate: exam.examDate,
          chapterId: chapter.id,
          chapterTitle: chapter.title,
          difficulty: chapter.difficulty,
          checkpointDate,
          stageIndex,
          totalStages,
          isNext: stageIndex === completedStage,
          daysUntilCheckpoint,
          daysUntilExam,
        };
        if (daysUntilCheckpoint < 0) {
          overdue.push(item);
        } else if (daysUntilCheckpoint === 0) {
          dueToday.push(item);
        } else {
          upcoming.push(item);
        }
      }
    }
  }

  overdue.sort(compareQueueItems);
  dueToday.sort(compareQueueItems);
  upcoming.sort(compareQueueItems);
  pastExams.sort((a, b) => b.examDate.localeCompare(a.examDate));

  return {
    todayIso: resolvedToday,
    overdue,
    dueToday,
    upcoming,
    pastExams,
  };
}

/**
 * Computes difficulty-weighted readiness percentage in [0, 100].
 * Weights: easy = 1, medium = 2, hard = 3. Returns 0 when an exam has no chapters.
 */
export function examReadiness(exam: ExamPlan): number {
  if (!exam.chapters.length) return 0;

  let totalWeight = 0;
  let completedWeight = 0;
  for (const chapter of exam.chapters) {
    const weight = isReviewDifficulty(chapter.difficulty) ? DIFFICULTY_WEIGHTS[chapter.difficulty] : 1;
    totalWeight += weight;
    const totalStages = chapter.checkpoints.length;
    if (totalStages > 0) {
      const completedStage = clampCompletedStage(chapter);
      completedWeight += weight * (completedStage / totalStages);
    }
  }

  if (totalWeight <= 0) return 0;
  const pct = Math.round((completedWeight / totalWeight) * 100);
  return Math.max(0, Math.min(100, Number.isFinite(pct) ? pct : 0));
}

export function suggestDailyPace(
  exam: ExamPlan,
  todayIso: string = getBeijingTodayIso(),
): DailyPaceSuggestion {
  const resolvedToday = isValidIsoDate(todayIso) ? todayIso : getBeijingTodayIso();
  let remainingCheckpoints = 0;
  for (const chapter of exam.chapters) {
    const completed = clampCompletedStage(chapter);
    remainingCheckpoints += Math.max(0, chapter.checkpoints.length - completed);
  }

  const rawDiff = diffDaysIso(resolvedToday, exam.examDate);
  if (rawDiff === null || rawDiff < 0) {
    return {
      remainingCheckpoints,
      remainingDays: 0,
      checkpointsPerDay: 0,
      status: 'past',
      label: '考试已结束',
    };
  }

  if (remainingCheckpoints === 0) {
    return {
      remainingCheckpoints: 0,
      remainingDays: rawDiff,
      checkpointsPerDay: 0,
      status: 'completed',
      label: exam.chapters.length === 0 ? '尚未添加复习章节' : '全部复习轮次已完成',
    };
  }

  if (rawDiff === 0) {
    return {
      remainingCheckpoints,
      remainingDays: 0,
      checkpointsPerDay: remainingCheckpoints,
      status: 'exam-day',
      label: `今日开考，尚余 ${remainingCheckpoints} 轮待冲刺`,
    };
  }

  const rawRate = remainingCheckpoints / rawDiff;
  const checkpointsPerDay = Math.max(0.1, Math.round(rawRate * 10) / 10);
  const status: DailyPaceStatus = checkpointsPerDay >= 3 ? 'intense' : 'on-track';
  return {
    remainingCheckpoints,
    remainingDays: rawDiff,
    checkpointsPerDay,
    status,
    label: `建议日均 ${checkpointsPerDay} 轮（剩余 ${remainingCheckpoints} 轮 / ${rawDiff} 天）`,
  };
}

export function advanceChapterReview(
  chapter: ExamChapter,
  todayIso: string = getBeijingTodayIso(),
): ExamChapter {
  const safeStage = clampCompletedStage(chapter);
  if (safeStage >= chapter.checkpoints.length) {
    return chapter;
  }
  const resolvedToday = isValidIsoDate(todayIso) ? todayIso : getBeijingTodayIso();
  const entry: ReviewHistoryEntry = {
    completedStage: safeStage,
    checkpointDate: chapter.checkpoints[safeStage],
    completedAt: resolvedToday,
  };
  return {
    ...chapter,
    completedStage: safeStage + 1,
    history: [...chapter.history, entry],
  };
}

export function undoChapterReview(chapter: ExamChapter): ExamChapter {
  const safeStage = clampCompletedStage(chapter);
  if (safeStage <= 0 && chapter.history.length === 0) {
    return chapter;
  }
  if (chapter.history.length > 0) {
    const last = chapter.history[chapter.history.length - 1];
    const restoredStage = Math.max(0, Math.min(chapter.checkpoints.length, Math.trunc(last.completedStage)));
    return {
      ...chapter,
      completedStage: restoredStage,
      history: chapter.history.slice(0, -1),
    };
  }
  return {
    ...chapter,
    completedStage: Math.max(0, safeStage - 1),
    history: [],
  };
}

export function formatExamSprintSummary(
  exams: readonly ExamPlan[],
  todayIso: string = getBeijingTodayIso(),
): string {
  const resolvedToday = isValidIsoDate(todayIso) ? todayIso : getBeijingTodayIso();
  const queue = dailyReviewQueue(exams, resolvedToday);
  const activeExams = exams
    .filter(exam => isValidIsoDate(exam.examDate) && exam.examDate >= resolvedToday)
    .sort((a, b) => a.examDate.localeCompare(b.examDate));

  if (!activeExams.length) {
    if (queue.pastExams.length > 0) {
      return `【考前复习摘要 · ${resolvedToday}】当前没有进行中的考试计划（已有 ${queue.pastExams.length} 场已结束考试）。`;
    }
    return `【考前复习摘要 · ${resolvedToday}】当前尚未添加考试计划，可在「考前冲刺」页面添加考试与章节。`;
  }

  const lines: string[] = [`【考前复习摘要 · ${resolvedToday}】`];
  const maxItems = 8;

  if (queue.overdue.length > 0) {
    lines.push(`已逾期（${queue.overdue.length} 项）：`);
    for (const item of queue.overdue.slice(0, maxItems)) {
      lines.push(
        `- ${item.examTitle}｜${item.chapterTitle}（${DIFFICULTY_LABELS[item.difficulty]}，第 ${item.stageIndex + 1}/${item.totalStages} 轮，原定 ${item.checkpointDate}）`,
      );
    }
    if (queue.overdue.length > maxItems) {
      lines.push(`- 其余 ${queue.overdue.length - maxItems} 项逾期复习略`);
    }
  }

  if (queue.dueToday.length > 0) {
    lines.push(`今日待复习（${queue.dueToday.length} 项）：`);
    for (const item of queue.dueToday.slice(0, maxItems)) {
      const countdown = item.daysUntilExam === 0 ? '今日开考' : `距考 ${item.daysUntilExam} 天`;
      lines.push(
        `- ${item.examTitle}｜${item.chapterTitle}（${DIFFICULTY_LABELS[item.difficulty]}，第 ${item.stageIndex + 1}/${item.totalStages} 轮，${countdown}）`,
      );
    }
    if (queue.dueToday.length > maxItems) {
      lines.push(`- 其余 ${queue.dueToday.length - maxItems} 项今日复习略`);
    }
  }

  if (queue.overdue.length === 0 && queue.dueToday.length === 0) {
    const nextUpcoming = queue.upcoming[0];
    lines.push(
      nextUpcoming
        ? `今日暂无逾期或到期复习；最近一轮为 ${nextUpcoming.checkpointDate}「${nextUpcoming.examTitle} · ${nextUpcoming.chapterTitle}」。`
        : '今日暂无待复习章节。',
    );
  }

  const progressSummary = activeExams.slice(0, 5).map(exam => {
    const days = diffDaysIso(resolvedToday, exam.examDate) ?? 0;
    const daysText = days === 0 ? '今日开考' : `距考 ${days} 天`;
    return `${exam.title}（准备度 ${examReadiness(exam)}%，${daysText}）`;
  });
  lines.push(`活跃考试进度：${progressSummary.join('；')}`);

  if (queue.overdue.length > 0 || queue.dueToday.length > 0) {
    lines.push('请帮我把以上待复习章节优先安排到今天合适的空闲时段。');
  }

  return lines.join('\n');
}
