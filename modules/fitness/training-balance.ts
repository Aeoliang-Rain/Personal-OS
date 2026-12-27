import { shanghaiClock } from '../../shared/time/clock';
import {
  shiftDate,
  validDate,
  type HealthData,
  type RecoveryLog,
  type WorkoutSession,
} from './health';
import { isActualWorkout } from './workout-records';

const DAY_MS = 86_400_000;
const UNCLASSIFIED_WORKOUT_TYPE = '未分类';

export type LoadTrend =
  | 'no_data'
  | 'baseline_missing'
  | 'paused'
  | 'lighter'
  | 'steady'
  | 'elevated';

export type FrequencyPacingStatus = 'unset' | 'met' | 'on_track' | 'behind';

export type TrainingWindowStats = {
  startDate: string;
  endDate: string;
  sessionCount: number;
  totalMinutes: number;
  activeDays: number;
};

export type IntensityDistribution = {
  low: number;
  moderate: number;
  high: number;
};

export type WorkoutTypeBreakdown = {
  type: string;
  sessionCount: number;
  totalMinutes: number;
  sharePercent: number;
};

export type ConsecutiveSameTypeAlert = {
  workoutType: string;
  count: number;
  dates: string[];
  hasAdjacentDays: boolean;
  message: string;
};

export type RecoveryMetricAverage = {
  average: number | null;
  recordedDays: number;
};

export type RecoveryWindowSummary = {
  windowDays: 7;
  recordedDays: number;
  missingDays: number;
  hasRecords: boolean;
  sleep: RecoveryMetricAverage;
  fatigue: RecoveryMetricAverage;
  soreness: RecoveryMetricAverage;
  note: string;
};

export type IsoWeekFrequencySummary = {
  weekStart: string;
  weekEnd: string;
  dayOfWeek: number;
  sessionCount: number;
  targetFrequency: number | null;
  remainingSessions: number | null;
  completionPercent: number | null;
  cappedPercent: number;
  status: FrequencyPacingStatus;
  label: string;
};

export type TrainingWeekSummary = {
  todayDate: string;
  current7d: TrainingWindowStats;
  prior7d: TrainingWindowStats;
  load: {
    minutesDelta: number;
    sessionCountDelta: number;
    ratio: number | null;
    trend: LoadTrend;
    summaryText: string;
  };
  intensity: IntensityDistribution;
  workoutTypes: WorkoutTypeBreakdown[];
  consecutiveSameType: ConsecutiveSameTypeAlert[];
  hasConsecutiveSameType: boolean;
  recovery: RecoveryWindowSummary;
  isoWeek: IsoWeekFrequencySummary;
};

function round1(value: number): number {
  const rounded = Math.round(value * 10) / 10;
  return rounded === 0 ? 0 : rounded;
}

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

function daysBetween(earlierDate: string, laterDate: string): number {
  return Math.round(
    (Date.parse(`${laterDate}T00:00:00Z`) - Date.parse(`${earlierDate}T00:00:00Z`)) / DAY_MS,
  );
}

function isoWeekBounds(date: string): { weekStart: string; weekEnd: string; dayOfWeek: number } {
  const dayOfWeek = new Date(`${date}T00:00:00Z`).getUTCDay() || 7;
  const weekStart = shiftDate(date, 1 - dayOfWeek);
  const weekEnd = shiftDate(weekStart, 6);
  return { weekStart, weekEnd, dayOfWeek };
}

function normalizeWorkoutType(value: string | undefined): string {
  const trimmed = typeof value === 'string' ? value.replace(/[\r\n\t]+/g, ' ').trim() : '';
  return trimmed || UNCLASSIFIED_WORKOUT_TYPE;
}

function actualSessionMinutes(item: WorkoutSession): number {
  const candidate =
    typeof item.actualDuration === 'number' && Number.isFinite(item.actualDuration)
      ? item.actualDuration
      : typeof item.duration === 'number' && Number.isFinite(item.duration)
        ? item.duration
        : 0;
  return candidate > 0 ? round1(candidate) : 0;
}

function deduplicateActualWorkouts(workouts: readonly WorkoutSession[]): WorkoutSession[] {
  const unique = new Map<string, WorkoutSession>();
  workouts.forEach((item, index) => {
    if (!item || !isActualWorkout(item) || typeof item.date !== 'string' || !validDate(item.date)) {
      return;
    }
    const key = typeof item.id === 'string' && item.id.trim() ? `id:${item.id}` : `idx:${index}`;
    unique.set(key, item);
  });
  return Array.from(unique.values());
}

function summarizeWindow(
  records: readonly WorkoutSession[],
  startDate: string,
  endDate: string,
): TrainingWindowStats {
  const activeDates = new Set<string>();
  let totalMinutes = 0;
  for (const item of records) {
    activeDates.add(item.date);
    totalMinutes += actualSessionMinutes(item);
  }
  return {
    startDate,
    endDate,
    sessionCount: records.length,
    totalMinutes: round1(totalMinutes),
    activeDays: activeDates.size,
  };
}

function compareChronological(a: WorkoutSession, b: WorkoutSession): number {
  return (
    a.date.localeCompare(b.date) ||
    (a.startTime || '').localeCompare(b.startTime || '') ||
    (a.createdAt || '').localeCompare(b.createdAt || '') ||
    (a.id || '').localeCompare(b.id || '')
  );
}

function detectConsecutiveSameType(
  chronological: readonly WorkoutSession[],
): ConsecutiveSameTypeAlert[] {
  const alerts: ConsecutiveSameTypeAlert[] = [];
  let runType = '';
  let runDates: string[] = [];

  const flush = () => {
    if (runDates.length < 2 || !runType || runType === UNCLASSIFIED_WORKOUT_TYPE) return;
    let hasAdjacentDays = false;
    for (let i = 1; i < runDates.length; i += 1) {
      if (daysBetween(runDates[i - 1], runDates[i]) <= 1) {
        hasAdjacentDays = true;
        break;
      }
    }
    alerts.push({
      workoutType: runType,
      count: runDates.length,
      dates: [...runDates],
      hasAdjacentDays,
      message: hasAdjacentDays
        ? `连续 ${runDates.length} 次实际训练均为「${runType}」（含相邻日期），可适当穿插其他类型以兼顾恢复均衡。`
        : `连续 ${runDates.length} 次实际训练均为「${runType}」，可按需搭配其他动作类型保持训练多样。`,
    });
  };

  for (const item of chronological) {
    const type = normalizeWorkoutType(item.workoutType);
    if (type === runType && type !== UNCLASSIFIED_WORKOUT_TYPE) {
      runDates.push(item.date);
    } else {
      flush();
      runType = type;
      runDates = [item.date];
    }
  }
  flush();
  return alerts;
}

function averageMetric(values: readonly number[]): RecoveryMetricAverage {
  if (!values.length) {
    return { average: null, recordedDays: 0 };
  }
  const sum = values.reduce((total, current) => total + current, 0);
  const mean = sum / values.length;
  return {
    average: Number.isFinite(mean) ? round1(mean) : null,
    recordedDays: values.length,
  };
}

function summarizeRecoveryWindow(
  logs: readonly RecoveryLog[],
  startDate: string,
  endDate: string,
): RecoveryWindowSummary {
  const byDate = new Map<string, { sleep?: number; fatigue?: number; soreness?: number }>();
  for (const entry of logs) {
    if (!entry || typeof entry.date !== 'string' || !validDate(entry.date)) continue;
    if (entry.date < startDate || entry.date > endDate) continue;
    const sleep =
      typeof entry.sleep === 'number' &&
      Number.isFinite(entry.sleep) &&
      entry.sleep >= 0 &&
      entry.sleep <= 24
        ? entry.sleep
        : undefined;
    const fatigue =
      typeof entry.fatigue === 'number' &&
      Number.isFinite(entry.fatigue) &&
      entry.fatigue >= 1 &&
      entry.fatigue <= 5
        ? entry.fatigue
        : undefined;
    const soreness =
      typeof entry.soreness === 'number' &&
      Number.isFinite(entry.soreness) &&
      entry.soreness >= 1 &&
      entry.soreness <= 5
        ? entry.soreness
        : undefined;
    if (sleep === undefined && fatigue === undefined && soreness === undefined) continue;
    byDate.set(entry.date, { sleep, fatigue, soreness });
  }

  const sleepValues: number[] = [];
  const fatigueValues: number[] = [];
  const sorenessValues: number[] = [];
  for (const entry of byDate.values()) {
    if (entry.sleep !== undefined) sleepValues.push(entry.sleep);
    if (entry.fatigue !== undefined) fatigueValues.push(entry.fatigue);
    if (entry.soreness !== undefined) sorenessValues.push(entry.soreness);
  }

  const recordedDays = byDate.size;
  const missingDays = Math.max(0, 7 - recordedDays);
  const hasRecords = recordedDays > 0;
  const note = !hasRecords
    ? '暂无近期恢复记录；未记录日期不作好坏推断，仅供日常训练节奏参考，不构成医疗建议。'
    : recordedDays < 7
      ? `仅统计近 7 天中已记录的 ${recordedDays} 天主观自评（其余 ${missingDays} 天无记录，不参与平均也不作好坏推断）；仅供日常训练节奏参考，不构成医疗建议。`
      : '已统计近 7 天全部主观自评均值；仅供日常训练节奏参考，不构成医疗建议。';

  return {
    windowDays: 7,
    recordedDays,
    missingDays,
    hasRecords,
    sleep: averageMetric(sleepValues),
    fatigue: averageMetric(fatigueValues),
    soreness: averageMetric(sorenessValues),
    note,
  };
}

export function summarizeTrainingWeek(
  workouts: readonly WorkoutSession[],
  health: Pick<HealthData, 'preferences' | 'recovery'> | null | undefined,
  todayDate?: string,
): TrainingWeekSummary {
  const today =
    typeof todayDate === 'string' && validDate(todayDate) ? todayDate : shanghaiClock().date;
  const currentStart = shiftDate(today, -6);
  const priorStart = shiftDate(today, -13);
  const priorEnd = shiftDate(today, -7);

  const actualRecords = deduplicateActualWorkouts(Array.isArray(workouts) ? workouts : []);
  const currentRecords = actualRecords
    .filter((item) => item.date >= currentStart && item.date <= today)
    .sort(compareChronological);
  const priorRecords = actualRecords.filter(
    (item) => item.date >= priorStart && item.date <= priorEnd,
  );

  const current7d = summarizeWindow(currentRecords, currentStart, today);
  const prior7d = summarizeWindow(priorRecords, priorStart, priorEnd);

  const minutesDelta = round1(current7d.totalMinutes - prior7d.totalMinutes);
  const sessionCountDelta = current7d.sessionCount - prior7d.sessionCount;
  let ratio: number | null = null;
  if (prior7d.totalMinutes > 0) {
    const rawRatio = current7d.totalMinutes / prior7d.totalMinutes;
    ratio = Number.isFinite(rawRatio) ? round2(rawRatio) : null;
  }

  let trend: LoadTrend;
  let summaryText: string;
  if (current7d.totalMinutes === 0 && prior7d.totalMinutes === 0) {
    trend = 'no_data';
    summaryText = '近 14 天暂无实际训练时长记录';
  } else if (prior7d.totalMinutes === 0 && current7d.totalMinutes > 0) {
    trend = 'baseline_missing';
    summaryText = '前 7 天无实际记录，当前 7 天作为参考基线';
  } else if (current7d.totalMinutes === 0 && prior7d.totalMinutes > 0) {
    trend = 'paused';
    summaryText = '近 7 天暂无实际训练时长记录，较前 7 天暂停训练';
  } else if (ratio !== null && ratio > 1.3) {
    trend = 'elevated';
    summaryText = '近 7 天训练时长较前 7 天明显上升，可留意循序渐进与休息间隔';
  } else if (ratio !== null && ratio < 0.7) {
    trend = 'lighter';
    summaryText = '近 7 天训练时长较前 7 天有所回落';
  } else {
    trend = 'steady';
    summaryText = '近 7 天训练时长较前 7 天基本平稳';
  }

  const intensity: IntensityDistribution = { low: 0, moderate: 0, high: 0 };
  const typeMap = new Map<string, { sessionCount: number; totalMinutes: number }>();

  for (const item of currentRecords) {
    if (item.intensity === 'low') intensity.low += 1;
    else if (item.intensity === 'high') intensity.high += 1;
    else intensity.moderate += 1;

    const type = normalizeWorkoutType(item.workoutType);
    const existing = typeMap.get(type) ?? { sessionCount: 0, totalMinutes: 0 };
    existing.sessionCount += 1;
    existing.totalMinutes = round1(existing.totalMinutes + actualSessionMinutes(item));
    typeMap.set(type, existing);
  }

  const workoutTypes: WorkoutTypeBreakdown[] = Array.from(typeMap.entries())
    .map(([type, stats]) => ({
      type,
      sessionCount: stats.sessionCount,
      totalMinutes: stats.totalMinutes,
      sharePercent:
        currentRecords.length > 0 ? Math.round((stats.sessionCount / currentRecords.length) * 100) : 0,
    }))
    .sort(
      (a, b) =>
        b.sessionCount - a.sessionCount ||
        b.totalMinutes - a.totalMinutes ||
        a.type.localeCompare(b.type, 'zh-Hans-CN'),
    );

  const consecutiveSameType = detectConsecutiveSameType(currentRecords);
  const recoveryLogs = Array.isArray(health?.recovery) ? health.recovery : [];
  const recovery = summarizeRecoveryWindow(recoveryLogs, currentStart, today);

  const { weekStart, weekEnd, dayOfWeek } = isoWeekBounds(today);
  const weekSessionCount = actualRecords.filter(
    (item) => item.date >= weekStart && item.date <= today,
  ).length;
  const rawTarget = health?.preferences?.weeklyFrequency;
  const targetFrequency =
    typeof rawTarget === 'number' && Number.isFinite(rawTarget) && rawTarget > 0
      ? Math.round(rawTarget)
      : null;

  let isoWeek: IsoWeekFrequencySummary;
  if (targetFrequency === null) {
    isoWeek = {
      weekStart,
      weekEnd,
      dayOfWeek,
      sessionCount: weekSessionCount,
      targetFrequency: null,
      remainingSessions: null,
      completionPercent: null,
      cappedPercent: 0,
      status: 'unset',
      label: '未设置有效的每周频次目标',
    };
  } else {
    const remainingSessions = Math.max(0, targetFrequency - weekSessionCount);
    const completionPercent = Math.round((weekSessionCount / targetFrequency) * 100);
    const cappedPercent = Math.min(100, completionPercent);
    const expectedByNow = Math.floor((targetFrequency * dayOfWeek) / 7);
    const status: FrequencyPacingStatus =
      weekSessionCount >= targetFrequency
        ? 'met'
        : weekSessionCount >= expectedByNow
          ? 'on_track'
          : 'behind';
    const label =
      status === 'met'
        ? '已达本周频次目标'
        : status === 'on_track'
          ? `进度正常，距目标还差 ${remainingSessions} 次`
          : `本周进度偏慢，距目标还差 ${remainingSessions} 次`;
    isoWeek = {
      weekStart,
      weekEnd,
      dayOfWeek,
      sessionCount: weekSessionCount,
      targetFrequency,
      remainingSessions,
      completionPercent,
      cappedPercent,
      status,
      label,
    };
  }

  return {
    todayDate: today,
    current7d,
    prior7d,
    load: {
      minutesDelta,
      sessionCountDelta,
      ratio,
      trend,
      summaryText,
    },
    intensity,
    workoutTypes,
    consecutiveSameType,
    hasConsecutiveSameType: consecutiveSameType.length > 0,
    recovery,
    isoWeek,
  };
}

function formatSignedDelta(value: number): string {
  return value > 0 ? `+${value}` : `${value}`;
}

export function formatTrainingWeekMarkdown(summary: TrainingWeekSummary): string {
  const ratioText = summary.load.ratio !== null ? `${summary.load.ratio.toFixed(2)}×` : '无前 7 天基线';
  const frequencyLine =
    summary.isoWeek.targetFrequency !== null && summary.isoWeek.completionPercent !== null
      ? `- 本周已完成：${summary.isoWeek.sessionCount} / ${summary.isoWeek.targetFrequency} 次（${summary.isoWeek.completionPercent}%，${summary.isoWeek.label}）`
      : `- 本周已完成：${summary.isoWeek.sessionCount} 次（${summary.isoWeek.label}）`;

  const typeLine = summary.workoutTypes.length
    ? `- 类型分布：${summary.workoutTypes
        .map((item) => `${item.type} ${item.sessionCount} 次（${item.totalMinutes} 分钟，${item.sharePercent}%）`)
        .join('；')}`
    : '- 类型分布：近 7 天暂无实际训练记录';

  const consecutiveLines = summary.consecutiveSameType.length
    ? summary.consecutiveSameType.map((alert) => `- 连续同类型提示：${alert.message}`)
    : ['- 连续同类型提示：无（近 7 天未出现连续同类型训练）'];

  const recoveryLines = summary.recovery.hasRecords
    ? [
        `- 已记录天数：${summary.recovery.recordedDays} / ${summary.recovery.windowDays} 天`,
        `- 睡眠均值：${summary.recovery.sleep.average !== null ? `${summary.recovery.sleep.average.toFixed(1)} 小时（${summary.recovery.sleep.recordedDays} 天）` : '暂无记录'}`,
        `- 主观疲劳均值：${summary.recovery.fatigue.average !== null ? `${summary.recovery.fatigue.average.toFixed(1)} / 5（${summary.recovery.fatigue.recordedDays} 天）` : '暂无记录'}`,
        `- 主观酸痛均值：${summary.recovery.soreness.average !== null ? `${summary.recovery.soreness.average.toFixed(1)} / 5（${summary.recovery.soreness.recordedDays} 天）` : '暂无记录'}`,
        `- 说明：${summary.recovery.note}`,
      ]
    : [`- ${summary.recovery.note}`];

  return [
    `# 周度训练均衡与恢复概览（${summary.current7d.startDate} 至 ${summary.current7d.endDate}）`,
    '',
    '## 1. 训练负荷对比（近 7 天 vs 前 7 天）',
    `- 近 7 天（${summary.current7d.startDate} 至 ${summary.current7d.endDate}）：${summary.current7d.sessionCount} 次实际训练，共 ${summary.current7d.totalMinutes} 分钟（活跃 ${summary.current7d.activeDays} 天）`,
    `- 前 7 天（${summary.prior7d.startDate} 至 ${summary.prior7d.endDate}）：${summary.prior7d.sessionCount} 次实际训练，共 ${summary.prior7d.totalMinutes} 分钟（活跃 ${summary.prior7d.activeDays} 天）`,
    `- 时长变化：${formatSignedDelta(summary.load.minutesDelta)} 分钟（负荷比：${ratioText}，${summary.load.summaryText}）`,
    '',
    `## 2. 本周频次进度（ISO 周 ${summary.isoWeek.weekStart} 至 ${summary.isoWeek.weekEnd}）`,
    frequencyLine,
    '',
    '## 3. 强度分布与动作类型覆盖（近 7 天）',
    `- 强度分布：低 ${summary.intensity.low} 次 · 中 ${summary.intensity.moderate} 次 · 高 ${summary.intensity.high} 次`,
    typeLine,
    ...consecutiveLines,
    '',
    '## 4. 恢复自评均值（近 7 天，仅统计已记录日期）',
    ...recoveryLines,
    '',
    '> 提示：仅基于已记录的实际训练与恢复自评生成，供日常训练节奏参考，不构成医疗建议。',
  ].join('\n');
}
