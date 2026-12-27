import { shanghaiClock } from '../../shared/time/clock';

export const MAX_HABITS = 30;
export const MAX_HABIT_NAME_LENGTH = 40;
export const MAX_CHECKINS_PER_HABIT = 2000;
export const HABIT_CATEGORIES = ['学习', '健康', '作息', '生活'] as const;

export type HabitCategory = (typeof HABIT_CATEGORIES)[number];

export type HabitRecord = Readonly<{
  id: string;
  name: string;
  category: HabitCategory;
  weeklyTarget: number;
  archived: boolean;
  createdDate: string;
  checkins: readonly string[];
}>;

export type HabitInput = Readonly<{
  name: string;
  category: HabitCategory;
  weeklyTarget: number;
}>;

export type HabitSnapshot = Readonly<{
  version: 1;
  habits: readonly HabitRecord[];
}>;

export type HeatmapCell = Readonly<{
  date: string;
  weekday: number;
  checked: boolean;
  isToday: boolean;
}>;

export type HabitStats = Readonly<{
  checkedToday: boolean;
  checkedYesterday: boolean;
  currentStreak: number;
  longestStreak: number;
  last7Count: number;
  last7Rate: number;
  last28Count: number;
  last28Rate: number;
  thisWeekCount: number;
  weeklyTarget: number;
  weeklyTargetMet: boolean;
  heatmap28: readonly HeatmapCell[];
}>;

export type HabitOverview = Readonly<{
  todayIso: string;
  activeCount: number;
  archivedCount: number;
  checkedTodayCount: number;
  todayCompletionRate: number;
  weeklyMetCount: number;
  topActiveStreak: Readonly<{
    habitId: string;
    name: string;
    currentStreak: number;
  }> | null;
  longestOverallStreak: number;
}>;

export type ValidationResult<T> =
  | Readonly<{ ok: true; value: T }>
  | Readonly<{ ok: false; error: string }>;

export type ToggleCheckinResult =
  | Readonly<{ ok: true; habit: HabitRecord; checked: boolean }>
  | Readonly<{ ok: false; error: string }>;

export type SnapshotMutationResult =
  | Readonly<{ ok: true; snapshot: HabitSnapshot; habit?: HabitRecord; checked?: boolean }>
  | Readonly<{ ok: false; error: string }>;

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const HABIT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const MS_PER_DAY = 86_400_000;

function hasControlChar(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function getBeijingToday(now: Date = new Date()): string {
  return shanghaiClock(now).date;
}

export function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = ISO_DATE_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() + 1 === month &&
    check.getUTCDate() === day
  );
}

export function isoDateToEpochDays(dateIso: string): number {
  if (!isValidIsoDate(dateIso)) {
    throw new Error('无效的日期格式，请使用 YYYY-MM-DD');
  }
  const year = Number(dateIso.slice(0, 4));
  const month = Number(dateIso.slice(5, 7));
  const day = Number(dateIso.slice(8, 10));
  return Math.floor(Date.UTC(year, month - 1, day) / MS_PER_DAY);
}

export function epochDaysToIsoDate(epochDays: number): string {
  if (!Number.isInteger(epochDays)) {
    throw new Error('日期偏移计算需要整数天数');
  }
  return new Date(epochDays * MS_PER_DAY).toISOString().slice(0, 10);
}

export function addDaysIso(dateIso: string, deltaDays: number): string {
  if (!Number.isInteger(deltaDays)) {
    throw new Error('日期偏移天数必须为整数');
  }
  return epochDaysToIsoDate(isoDateToEpochDays(dateIso) + deltaDays);
}

export function diffDaysIso(laterIso: string, earlierIso: string): number {
  return isoDateToEpochDays(laterIso) - isoDateToEpochDays(earlierIso);
}

export function getIsoWeekday(dateIso: string): number {
  const utcDay = new Date(isoDateToEpochDays(dateIso) * MS_PER_DAY).getUTCDay();
  return utcDay === 0 ? 7 : utcDay;
}

export function getIsoWeekBounds(dateIso: string): Readonly<{
  monday: string;
  sunday: string;
  weekday: number;
}> {
  const weekday = getIsoWeekday(dateIso);
  const monday = addDaysIso(dateIso, -(weekday - 1));
  const sunday = addDaysIso(monday, 6);
  return { monday, sunday, weekday };
}

export function isHabitCategory(value: unknown): value is HabitCategory {
  return typeof value === 'string' && (HABIT_CATEGORIES as readonly string[]).includes(value);
}

export function normalizeCheckins(dates: readonly string[]): string[] {
  const unique = new Set<string>();
  for (const date of dates) {
    if (isValidIsoDate(date)) unique.add(date);
  }
  return [...unique].sort((left, right) => left.localeCompare(right));
}

export function validateHabitInput(input: unknown): ValidationResult<HabitInput> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: '习惯配置格式无效' };
  }
  const record = input as Record<string, unknown>;
  if (typeof record.name !== 'string') {
    return { ok: false, error: '请输入习惯名称' };
  }
  if (hasControlChar(record.name)) {
    return { ok: false, error: '习惯名称不能包含控制字符' };
  }
  const name = record.name.trim();
  if (!name) {
    return { ok: false, error: '习惯名称不能为空' };
  }
  if (name.length > MAX_HABIT_NAME_LENGTH) {
    return { ok: false, error: `习惯名称不能超过 ${MAX_HABIT_NAME_LENGTH} 个字符` };
  }
  if (!isHabitCategory(record.category)) {
    return { ok: false, error: `分类必须为：${HABIT_CATEGORIES.join(' / ')}` };
  }
  if (
    typeof record.weeklyTarget !== 'number' ||
    !Number.isInteger(record.weeklyTarget) ||
    record.weeklyTarget < 1 ||
    record.weeklyTarget > 7
  ) {
    return { ok: false, error: '每周目标天数必须为 1 到 7 之间的整数' };
  }
  return {
    ok: true,
    value: {
      name,
      category: record.category,
      weeklyTarget: record.weeklyTarget,
    },
  };
}

export function validateHabitSnapshot(input: unknown): ValidationResult<HabitSnapshot> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: '习惯快照必须为 JSON 对象' };
  }
  const record = input as Record<string, unknown>;
  if (record.version !== 1) {
    return { ok: false, error: '仅支持 version 为 1 的习惯快照' };
  }
  if (!Array.isArray(record.habits)) {
    return { ok: false, error: '快照中的 habits 字段必须为数组' };
  }
  if (record.habits.length > MAX_HABITS) {
    return { ok: false, error: `最多支持导入 ${MAX_HABITS} 个习惯` };
  }

  const seenIds = new Set<string>();
  const habits: HabitRecord[] = [];
  for (let index = 0; index < record.habits.length; index += 1) {
    const rawHabit = record.habits[index];
    if (!rawHabit || typeof rawHabit !== 'object' || Array.isArray(rawHabit)) {
      return { ok: false, error: `第 ${index + 1} 项习惯数据格式无效` };
    }
    const item = rawHabit as Record<string, unknown>;
    if (typeof item.id !== 'string' || !HABIT_ID_PATTERN.test(item.id)) {
      return { ok: false, error: `第 ${index + 1} 项习惯 ID 无效` };
    }
    if (seenIds.has(item.id)) {
      return { ok: false, error: `存在重复的习惯 ID：${item.id}` };
    }
    seenIds.add(item.id);

    const validatedInput = validateHabitInput(item);
    if (!validatedInput.ok) {
      return { ok: false, error: `第 ${index + 1} 项习惯无效：${validatedInput.error}` };
    }
    if (typeof item.archived !== 'boolean') {
      return { ok: false, error: `第 ${index + 1} 项习惯的 archived 字段必须为布尔值` };
    }
    if (!isValidIsoDate(item.createdDate)) {
      return { ok: false, error: `第 ${index + 1} 项习惯的创建日期无效` };
    }
    if (!Array.isArray(item.checkins)) {
      return { ok: false, error: `第 ${index + 1} 项习惯的 checkins 必须为日期数组` };
    }
    if (item.checkins.length > MAX_CHECKINS_PER_HABIT) {
      return {
        ok: false,
        error: `第 ${index + 1} 项习惯的打卡记录超过上限（${MAX_CHECKINS_PER_HABIT} 条）`,
      };
    }

    const deduped = new Set<string>();
    for (const dateValue of item.checkins) {
      if (!isValidIsoDate(dateValue)) {
        return { ok: false, error: `第 ${index + 1} 项习惯包含无效打卡日期` };
      }
      deduped.add(dateValue);
    }

    habits.push({
      id: item.id,
      name: validatedInput.value.name,
      category: validatedInput.value.category,
      weeklyTarget: validatedInput.value.weeklyTarget,
      archived: item.archived,
      createdDate: item.createdDate,
      checkins: [...deduped].sort((left, right) => left.localeCompare(right)),
    });
  }

  return { ok: true, value: { version: 1, habits } };
}

export function createEmptySnapshot(): HabitSnapshot {
  return { version: 1, habits: [] };
}

export function createSampleSnapshot(todayIso: string = getBeijingToday()): HabitSnapshot {
  const safeToday = isValidIsoDate(todayIso) ? todayIso : getBeijingToday();
  return {
    version: 1,
    habits: [
      {
        id: 'sample-reading',
        name: '晨间专业阅读 25 分钟',
        category: '学习',
        weeklyTarget: 5,
        archived: false,
        createdDate: addDaysIso(safeToday, -14),
        checkins: [
          addDaysIso(safeToday, -5),
          addDaysIso(safeToday, -4),
          addDaysIso(safeToday, -3),
          addDaysIso(safeToday, -2),
          addDaysIso(safeToday, -1),
        ],
      },
      {
        id: 'sample-stretch',
        name: '晚间拉伸与核心放松',
        category: '健康',
        weeklyTarget: 4,
        archived: false,
        createdDate: addDaysIso(safeToday, -10),
        checkins: [
          addDaysIso(safeToday, -6),
          addDaysIso(safeToday, -3),
          addDaysIso(safeToday, -1),
          safeToday,
        ],
      },
      {
        id: 'sample-sleep',
        name: '23:30 前放下手机入睡',
        category: '作息',
        weeklyTarget: 6,
        archived: false,
        createdDate: addDaysIso(safeToday, -7),
        checkins: [addDaysIso(safeToday, -2), addDaysIso(safeToday, -1)],
      },
    ],
  };
}

export function createHabitId(existingIds: ReadonlySet<string>): string {
  const cryptoApi = globalThis.crypto;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const suffix =
      typeof cryptoApi?.randomUUID === 'function'
        ? cryptoApi.randomUUID().replaceAll('-', '').slice(0, 12)
        : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const candidate = `habit-${suffix}`;
    if (!existingIds.has(candidate)) return candidate;
  }
  let counter = existingIds.size + 1;
  while (existingIds.has(`habit-${counter}`)) counter += 1;
  return `habit-${counter}`;
}

export function toggleHabitCheckin(
  habit: HabitRecord,
  dateIso: string,
  todayIso: string = getBeijingToday(),
): ToggleCheckinResult {
  if (!isValidIsoDate(todayIso)) {
    return { ok: false, error: '当前基准日期无效' };
  }
  if (!isValidIsoDate(dateIso)) {
    return { ok: false, error: '打卡日期格式无效，请使用 YYYY-MM-DD' };
  }
  if (habit.archived) {
    return { ok: false, error: '已归档的习惯不能直接打卡，请先恢复' };
  }
  const delta = diffDaysIso(dateIso, todayIso);
  if (delta > 0) {
    return { ok: false, error: '不能对未来日期打卡' };
  }
  if (delta < -1) {
    return { ok: false, error: '仅支持对今日打卡或昨日补卡' };
  }

  const normalized = normalizeCheckins(habit.checkins);
  const exists = normalized.includes(dateIso);
  const nextCheckins = exists
    ? normalized.filter((item) => item !== dateIso)
    : [...normalized, dateIso].sort((left, right) => left.localeCompare(right));

  if (nextCheckins.length > MAX_CHECKINS_PER_HABIT) {
    return { ok: false, error: `单条习惯最多保留 ${MAX_CHECKINS_PER_HABIT} 条打卡记录` };
  }

  return {
    ok: true,
    checked: !exists,
    habit: {
      ...habit,
      checkins: nextCheckins,
    },
  };
}

export function addHabit(
  snapshot: HabitSnapshot,
  input: HabitInput,
  options?: Readonly<{ id?: string; todayIso?: string }>,
): SnapshotMutationResult {
  if (snapshot.habits.length >= MAX_HABITS) {
    return { ok: false, error: `最多支持 ${MAX_HABITS} 个习惯，请先清理不需要的项目` };
  }
  const validated = validateHabitInput(input);
  if (!validated.ok) {
    return { ok: false, error: validated.error };
  }
  const todayIso = options?.todayIso ?? getBeijingToday();
  if (!isValidIsoDate(todayIso)) {
    return { ok: false, error: '创建日期无效' };
  }
  const existingIds = new Set(snapshot.habits.map((item) => item.id));
  const id = options?.id ?? createHabitId(existingIds);
  if (!HABIT_ID_PATTERN.test(id)) {
    return { ok: false, error: '习惯 ID 格式无效' };
  }
  if (existingIds.has(id)) {
    return { ok: false, error: `习惯 ID 已存在：${id}` };
  }

  const created: HabitRecord = {
    id,
    name: validated.value.name,
    category: validated.value.category,
    weeklyTarget: validated.value.weeklyTarget,
    archived: false,
    createdDate: todayIso,
    checkins: [],
  };

  return {
    ok: true,
    habit: created,
    snapshot: {
      version: 1,
      habits: [created, ...snapshot.habits],
    },
  };
}

export function updateHabit(
  snapshot: HabitSnapshot,
  habitId: string,
  input: HabitInput,
): SnapshotMutationResult {
  const index = snapshot.habits.findIndex((item) => item.id === habitId);
  if (index < 0) {
    return { ok: false, error: '未找到要编辑的习惯' };
  }
  const validated = validateHabitInput(input);
  if (!validated.ok) {
    return { ok: false, error: validated.error };
  }
  const updated: HabitRecord = {
    ...snapshot.habits[index],
    name: validated.value.name,
    category: validated.value.category,
    weeklyTarget: validated.value.weeklyTarget,
  };
  const nextHabits = snapshot.habits.map((item, idx) => (idx === index ? updated : item));
  return {
    ok: true,
    habit: updated,
    snapshot: { version: 1, habits: nextHabits },
  };
}

export function setHabitArchived(
  snapshot: HabitSnapshot,
  habitId: string,
  archived: boolean,
): SnapshotMutationResult {
  const index = snapshot.habits.findIndex((item) => item.id === habitId);
  if (index < 0) {
    return { ok: false, error: '未找到指定习惯' };
  }
  const updated: HabitRecord = { ...snapshot.habits[index], archived };
  const nextHabits = snapshot.habits.map((item, idx) => (idx === index ? updated : item));
  return {
    ok: true,
    habit: updated,
    snapshot: { version: 1, habits: nextHabits },
  };
}

export function deleteHabit(snapshot: HabitSnapshot, habitId: string): SnapshotMutationResult {
  if (!snapshot.habits.some((item) => item.id === habitId)) {
    return { ok: false, error: '未找到要删除的习惯' };
  }
  return {
    ok: true,
    snapshot: {
      version: 1,
      habits: snapshot.habits.filter((item) => item.id !== habitId),
    },
  };
}

export function toggleSnapshotHabitCheckin(
  snapshot: HabitSnapshot,
  habitId: string,
  dateIso: string,
  todayIso: string = getBeijingToday(),
): SnapshotMutationResult {
  const index = snapshot.habits.findIndex((item) => item.id === habitId);
  if (index < 0) {
    return { ok: false, error: '未找到指定习惯' };
  }
  const toggled = toggleHabitCheckin(snapshot.habits[index], dateIso, todayIso);
  if (!toggled.ok) {
    return { ok: false, error: toggled.error };
  }
  const nextHabits = snapshot.habits.map((item, idx) => (idx === index ? toggled.habit : item));
  return {
    ok: true,
    habit: toggled.habit,
    checked: toggled.checked,
    snapshot: { version: 1, habits: nextHabits },
  };
}

function safeRatePercent(count: number, total: number): number {
  if (!Number.isFinite(count) || !Number.isFinite(total) || total <= 0) return 0;
  const clamped = Math.max(0, Math.min(count, total));
  return Math.round((clamped / total) * 100);
}

export function computeHabitStats(
  habit: HabitRecord,
  todayIso: string = getBeijingToday(),
): HabitStats {
  if (!isValidIsoDate(todayIso)) {
    throw new Error('统计基准日期无效，请使用 YYYY-MM-DD');
  }
  const todayEpoch = isoDateToEpochDays(todayIso);
  const yesterdayIso = epochDaysToIsoDate(todayEpoch - 1);

  const uniqueEpochs: number[] = [];
  const dateSet = new Set<string>();
  for (const date of normalizeCheckins(habit.checkins)) {
    const epoch = isoDateToEpochDays(date);
    if (epoch > todayEpoch) continue;
    dateSet.add(date);
    uniqueEpochs.push(epoch);
  }

  const checkedToday = dateSet.has(todayIso);
  const checkedYesterday = dateSet.has(yesterdayIso);

  let currentStreak = 0;
  let cursor = checkedToday ? todayEpoch : checkedYesterday ? todayEpoch - 1 : null;
  if (cursor !== null) {
    while (dateSet.has(epochDaysToIsoDate(cursor))) {
      currentStreak += 1;
      cursor -= 1;
    }
  }

  let longestStreak = 0;
  let run = 0;
  for (let index = 0; index < uniqueEpochs.length; index += 1) {
    if (index === 0 || uniqueEpochs[index] !== uniqueEpochs[index - 1] + 1) {
      run = 1;
    } else {
      run += 1;
    }
    if (run > longestStreak) longestStreak = run;
  }

  const heatmap28: HeatmapCell[] = [];
  let last28Count = 0;
  let last7Count = 0;
  for (let offset = -27; offset <= 0; offset += 1) {
    const date = epochDaysToIsoDate(todayEpoch + offset);
    const checked = dateSet.has(date);
    if (checked) {
      last28Count += 1;
      if (offset >= -6) last7Count += 1;
    }
    heatmap28.push({
      date,
      weekday: getIsoWeekday(date),
      checked,
      isToday: offset === 0,
    });
  }

  const { monday } = getIsoWeekBounds(todayIso);
  let thisWeekCount = 0;
  for (const date of dateSet) {
    if (date >= monday && date <= todayIso) {
      thisWeekCount += 1;
    }
  }

  const weeklyTarget =
    Number.isInteger(habit.weeklyTarget) && habit.weeklyTarget >= 1 && habit.weeklyTarget <= 7
      ? habit.weeklyTarget
      : 1;

  return {
    checkedToday,
    checkedYesterday,
    currentStreak,
    longestStreak,
    last7Count,
    last7Rate: safeRatePercent(last7Count, 7),
    last28Count,
    last28Rate: safeRatePercent(last28Count, 28),
    thisWeekCount,
    weeklyTarget,
    weeklyTargetMet: thisWeekCount >= weeklyTarget,
    heatmap28,
  };
}

export function computeHabitOverview(
  habits: readonly HabitRecord[],
  todayIso: string = getBeijingToday(),
): HabitOverview {
  if (!isValidIsoDate(todayIso)) {
    throw new Error('总览基准日期无效，请使用 YYYY-MM-DD');
  }
  let activeCount = 0;
  let archivedCount = 0;
  let checkedTodayCount = 0;
  let weeklyMetCount = 0;
  let longestOverallStreak = 0;
  let topActiveStreak: HabitOverview['topActiveStreak'] = null;

  for (const habit of habits) {
    const stats = computeHabitStats(habit, todayIso);
    if (stats.longestStreak > longestOverallStreak) {
      longestOverallStreak = stats.longestStreak;
    }
    if (habit.archived) {
      archivedCount += 1;
      continue;
    }
    activeCount += 1;
    if (stats.checkedToday) checkedTodayCount += 1;
    if (stats.weeklyTargetMet) weeklyMetCount += 1;
    if (
      stats.currentStreak > 0 &&
      (!topActiveStreak || stats.currentStreak > topActiveStreak.currentStreak)
    ) {
      topActiveStreak = {
        habitId: habit.id,
        name: habit.name,
        currentStreak: stats.currentStreak,
      };
    }
  }

  return {
    todayIso,
    activeCount,
    archivedCount,
    checkedTodayCount,
    todayCompletionRate: safeRatePercent(checkedTodayCount, activeCount),
    weeklyMetCount,
    topActiveStreak,
    longestOverallStreak,
  };
}

function escapeMarkdownCell(text: string): string {
  return text.replaceAll('|', '\\|').replaceAll('\n', ' ').trim();
}

export function formatHabitsMarkdown(
  habits: readonly HabitRecord[],
  todayIso: string = getBeijingToday(),
): string {
  const overview = computeHabitOverview(habits, todayIso);
  const active = habits.filter((item) => !item.archived);
  const archived = habits.filter((item) => item.archived);

  const lines: string[] = [
    `# 每日习惯打卡报告（${overview.todayIso}）`,
    '',
    `- 今日完成：${overview.checkedTodayCount} / ${overview.activeCount} 项（${overview.todayCompletionRate}%）`,
    `- 本周达标：${overview.weeklyMetCount} / ${overview.activeCount} 项`,
    overview.topActiveStreak
      ? `- 当前最长连续：${overview.topActiveStreak.name}（${overview.topActiveStreak.currentStreak} 天）`
      : '- 当前最长连续：暂无进行中的连续记录',
    `- 历史最佳连续：${overview.longestOverallStreak} 天`,
  ];

  if (active.length === 0) {
    lines.push('', '暂无进行中的习惯。');
  } else {
    lines.push(
      '',
      '| 习惯 | 分类 | 今日 | 当前连续 | 最长连续 | 本周进度 | 近7日 | 近28日 |',
      '| --- | --- | --- | --- | --- | --- | --- | --- |',
    );
    for (const habit of active) {
      const stats = computeHabitStats(habit, overview.todayIso);
      const weekStatus = stats.weeklyTargetMet ? '达标' : '进行中';
      lines.push(
        `| ${escapeMarkdownCell(habit.name)} | ${habit.category} | ${stats.checkedToday ? '已打卡' : '未打卡'} | ${stats.currentStreak} 天 | ${stats.longestStreak} 天 | ${stats.thisWeekCount}/${stats.weeklyTarget} 天（${weekStatus}） | ${stats.last7Count}/7（${stats.last7Rate}%） | ${stats.last28Count}/28（${stats.last28Rate}%） |`,
      );
    }
  }

  if (archived.length > 0) {
    lines.push('', `## 已归档习惯（${archived.length} 项）`, '');
    for (const habit of archived) {
      const stats = computeHabitStats(habit, overview.todayIso);
      lines.push(
        `- ${habit.name}（${habit.category}）：最长连续 ${stats.longestStreak} 天，累计打卡 ${habit.checkins.length} 次`,
      );
    }
  }

  return lines.join('\n');
}

export function formatHabitAiSummary(
  habits: readonly HabitRecord[],
  todayIso: string = getBeijingToday(),
): string {
  const overview = computeHabitOverview(habits, todayIso);
  const active = habits.filter((item) => !item.archived);

  if (active.length === 0) {
    const archivedNote =
      overview.archivedCount > 0 ? `（另有 ${overview.archivedCount} 项已归档）` : '';
    return `【习惯打卡摘要 · ${overview.todayIso}】当前暂无进行中的习惯记录${archivedNote}。`;
  }

  const topStreakText = overview.topActiveStreak
    ? `${overview.topActiveStreak.name}（${overview.topActiveStreak.currentStreak}天）`
    : '暂无';

  const lines: string[] = [
    `【习惯打卡摘要 · ${overview.todayIso}】`,
    `今日完成：${overview.checkedTodayCount}/${overview.activeCount} 项（${overview.todayCompletionRate}%）｜本周达标：${overview.weeklyMetCount}/${overview.activeCount} 项｜当前最长连续：${topStreakText}`,
  ];

  for (const habit of active) {
    const stats = computeHabitStats(habit, overview.todayIso);
    const todayMark = stats.checkedToday ? '已打卡' : '未打卡';
    const weekMark = stats.weeklyTargetMet ? '已达标' : '待完成';
    lines.push(
      `- [${todayMark}] ${habit.name}（${habit.category}）：连续 ${stats.currentStreak} 天（最长 ${stats.longestStreak} 天），本周 ${stats.thisWeekCount}/${stats.weeklyTarget} 天（${weekMark}），近7日 ${stats.last7Rate}%，近28日 ${stats.last28Rate}%`,
    );
  }

  if (overview.archivedCount > 0) {
    lines.push(`（另有 ${overview.archivedCount} 项已归档习惯未计入今日统计）`);
  }

  return lines.join('\n');
}
