import { shanghaiClock } from '../../shared/time/clock';

export const READING_LOG_SCHEMA_VERSION = 1 as const;
export const READING_LOG_EXPORT_FORMAT = 'qishi-reading-log' as const;

export const MAX_READING_ITEMS = 100;
export const MAX_LOGS_PER_ITEM = 500;
export const MAX_TITLE_LENGTH = 120;
export const MAX_TAG_LENGTH = 80;
export const MAX_NOTE_LENGTH = 200;
export const MAX_UNITS = 100_000;

export const READING_ITEM_TYPES = ['book', 'paper', 'textbook', 'notes'] as const;
export const READING_UNITS = ['页', '章', '节'] as const;
export const READING_URGENCIES = ['overdue', 'tight', 'on_track', 'completed', 'no_deadline'] as const;

export type ReadingItemType = (typeof READING_ITEM_TYPES)[number];
export type ReadingUnit = (typeof READING_UNITS)[number];
export type ReadingUrgency = (typeof READING_URGENCIES)[number];

export const READING_TYPE_LABELS: Readonly<Record<ReadingItemType, string>> = {
  book: '书籍',
  paper: '论文',
  textbook: '教材',
  notes: '讲义笔记',
};

export const READING_URGENCY_LABELS: Readonly<Record<ReadingUrgency, string>> = {
  overdue: '已逾期',
  tight: '进度偏紧',
  on_track: '正常推进',
  completed: '已完成',
  no_deadline: '无截止日',
};

const URGENCY_ORDER: Readonly<Record<ReadingUrgency, number>> = {
  overdue: 0,
  tight: 1,
  on_track: 2,
  no_deadline: 3,
  completed: 4,
};

export type ReadingSessionLog = Readonly<{
  id: string;
  date: string;
  deltaUnits: number;
  note: string;
}>;

export type ReadingItem = Readonly<{
  id: string;
  type: ReadingItemType;
  title: string;
  tag: string;
  unit: ReadingUnit;
  totalUnits: number;
  completedUnits: number;
  targetDate: string;
  logs: readonly ReadingSessionLog[];
  createdAt: string;
  updatedAt: string;
}>;

export type ReadingLogSnapshot = Readonly<{
  version: typeof READING_LOG_SCHEMA_VERSION;
  updatedAt: string;
  items: readonly ReadingItem[];
}>;

export type ReadingItemInput = Readonly<{
  type: ReadingItemType;
  title: string;
  tag?: string;
  unit: ReadingUnit;
  totalUnits: number;
  completedUnits?: number;
  targetDate?: string;
}>;

export type NormalizedReadingItemInput = Readonly<{
  type: ReadingItemType;
  title: string;
  tag: string;
  unit: ReadingUnit;
  totalUnits: number;
  completedUnits: number;
  targetDate: string;
}>;

export type ReadingSessionInput = Readonly<{
  date: string;
  deltaUnits: number;
  note?: string;
}>;

export type NormalizedReadingSessionInput = Readonly<{
  date: string;
  deltaUnits: number;
  note: string;
}>;

export type ReadingItemMetrics = Readonly<{
  progressPercent: number;
  remainingUnits: number;
  daysLeft: number | null;
  dailyRequiredPace: number | null;
  recent7dUnits: number;
  recent7dVelocity: number;
  recent7dSessions: number;
  urgency: ReadingUrgency;
}>;

export type ReadingItemAnalytics = Readonly<{
  item: ReadingItem;
  metrics: ReadingItemMetrics;
}>;

export type ReadingLogSummary = Readonly<{
  today: string;
  totalItems: number;
  activeCount: number;
  completedCount: number;
  overdueCount: number;
  tightCount: number;
  onTrackCount: number;
  noDeadlineCount: number;
  averageProgressPercent: number;
  recent7dSessions: number;
  recent7dTotalUnits: number;
  recent7dVelocity: number;
  recent7dByUnit: Readonly<Record<ReadingUnit, number>>;
  recent7dVelocityByUnit: Readonly<Record<ReadingUnit, number>>;
  tightestItem: ReadingItemAnalytics | null;
  items: readonly ReadingItemAnalytics[];
}>;

export type ValidationResult<T> =
  | Readonly<{ ok: true; value: T }>
  | Readonly<{ ok: false; error: string }>;

export type ReadingLogImportPreview = Readonly<{
  itemCount: number;
  activeCount: number;
  completedCount: number;
  logCount: number;
  byType: Readonly<Record<ReadingItemType, number>>;
}>;

export type ParseReadingLogImportResult =
  | Readonly<{ ok: true; snapshot: ReadingLogSnapshot; preview: ReadingLogImportPreview }>
  | Readonly<{ ok: false; error: string }>;

const MS_PER_DAY = 86_400_000;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_IMPORT_JSON_CHARS = 2_000_000;
const MAX_ID_LENGTH = 80;

let fallbackIdCounter = 0;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isReadingItemType(value: unknown): value is ReadingItemType {
  return typeof value === 'string' && (READING_ITEM_TYPES as readonly string[]).includes(value);
}

function isReadingUnit(value: unknown): value is ReadingUnit {
  return typeof value === 'string' && (READING_UNITS as readonly string[]).includes(value);
}

function roundOneDecimal(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10) / 10;
}

export function getBeijingToday(now: Date = new Date()): string {
  return shanghaiClock(now).date;
}

export function parseIsoDateToUtcDay(value: string): number | null {
  if (typeof value !== 'string') return null;
  const match = ISO_DATE_PATTERN.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const ms = Date.UTC(year, month - 1, day);
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return Math.floor(ms / MS_PER_DAY);
}

export function isValidIsoDate(value: string): boolean {
  return parseIsoDateToUtcDay(value) !== null;
}

export function diffIsoDays(fromIso: string, toIso: string): number | null {
  const fromDay = parseIsoDateToUtcDay(fromIso);
  const toDay = parseIsoDateToUtcDay(toIso);
  if (fromDay === null || toDay === null) return null;
  return toDay - fromDay;
}

export function shiftIsoDate(iso: string, deltaDays: number): string | null {
  const baseDay = parseIsoDateToUtcDay(iso);
  if (baseDay === null || !Number.isInteger(deltaDays)) return null;
  const shifted = new Date((baseDay + deltaDays) * MS_PER_DAY);
  const result = shifted.toISOString().slice(0, 10);
  return isValidIsoDate(result) ? result : null;
}

function generateId(prefix: string, existingIds: ReadonlySet<string>): string {
  const maybeCrypto = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    let candidate: string;
    if (maybeCrypto && typeof maybeCrypto.randomUUID === 'function') {
      candidate = `${prefix}-${maybeCrypto.randomUUID()}`;
    } else {
      fallbackIdCounter += 1;
      candidate = `${prefix}-${Date.now().toString(36)}-${fallbackIdCounter.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    }
    if (!existingIds.has(candidate)) return candidate;
  }
  fallbackIdCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${fallbackIdCounter.toString(36)}`;
}

export function createEmptySnapshot(todayIso: string = getBeijingToday()): ReadingLogSnapshot {
  const safeToday = isValidIsoDate(todayIso) ? todayIso : getBeijingToday();
  return {
    version: READING_LOG_SCHEMA_VERSION,
    updatedAt: safeToday,
    items: [],
  };
}

export function validateReadingItemInput(input: unknown): ValidationResult<NormalizedReadingItemInput> {
  if (!isPlainRecord(input)) {
    return { ok: false, error: '阅读条目输入格式无效' };
  }

  if (!isReadingItemType(input.type)) {
    return { ok: false, error: '文献类型无效，请选择书籍、论文、教材或讲义笔记' };
  }

  if (typeof input.title !== 'string') {
    return { ok: false, error: '请填写有效的标题' };
  }
  const title = input.title.trim();
  if (!title) {
    return { ok: false, error: '标题不能为空' };
  }
  if (title.length > MAX_TITLE_LENGTH) {
    return { ok: false, error: `标题不能超过 ${MAX_TITLE_LENGTH} 个字符` };
  }

  const rawTag = input.tag === undefined ? '' : input.tag;
  if (typeof rawTag !== 'string') {
    return { ok: false, error: '作者或课程标签必须为文本' };
  }
  const tag = rawTag.trim();
  if (tag.length > MAX_TAG_LENGTH) {
    return { ok: false, error: `作者或课程标签不能超过 ${MAX_TAG_LENGTH} 个字符` };
  }

  if (!isReadingUnit(input.unit)) {
    return { ok: false, error: '计量单位无效，仅支持页、章或节' };
  }

  const totalUnits = input.totalUnits;
  if (
    typeof totalUnits !== 'number' ||
    !Number.isFinite(totalUnits) ||
    !Number.isInteger(totalUnits) ||
    totalUnits < 1 ||
    totalUnits > MAX_UNITS
  ) {
    return { ok: false, error: `总量必须为 1 至 ${MAX_UNITS} 之间的整数` };
  }

  const completedUnits = input.completedUnits === undefined ? 0 : input.completedUnits;
  if (
    typeof completedUnits !== 'number' ||
    !Number.isFinite(completedUnits) ||
    !Number.isInteger(completedUnits) ||
    completedUnits < 0 ||
    completedUnits > totalUnits
  ) {
    return { ok: false, error: `已完成量必须为 0 至 ${totalUnits} 之间的整数` };
  }

  const rawTargetDate = input.targetDate === undefined ? '' : input.targetDate;
  if (typeof rawTargetDate !== 'string') {
    return { ok: false, error: '目标完成日期格式无效' };
  }
  const targetDate = rawTargetDate.trim();
  if (targetDate !== '' && !isValidIsoDate(targetDate)) {
    return { ok: false, error: '目标完成日期不是有效的公历日期（YYYY-MM-DD）' };
  }

  return {
    ok: true,
    value: {
      type: input.type,
      title,
      tag,
      unit: input.unit,
      totalUnits,
      completedUnits,
      targetDate,
    },
  };
}

export function validateReadingSessionInput(
  input: unknown,
  item: ReadingItem,
): ValidationResult<NormalizedReadingSessionInput> {
  if (!isPlainRecord(input)) {
    return { ok: false, error: '阅读记录输入格式无效' };
  }

  const remaining = Math.max(0, item.totalUnits - item.completedUnits);
  if (remaining === 0) {
    return { ok: false, error: '该项目已读完，如需继续记录请先调高总量' };
  }

  if (typeof input.date !== 'string' || !isValidIsoDate(input.date.trim())) {
    return { ok: false, error: '阅读日期不是有效的公历日期（YYYY-MM-DD）' };
  }
  const date = input.date.trim();

  const deltaUnits = input.deltaUnits;
  if (
    typeof deltaUnits !== 'number' ||
    !Number.isFinite(deltaUnits) ||
    !Number.isInteger(deltaUnits) ||
    deltaUnits < 1 ||
    deltaUnits > MAX_UNITS
  ) {
    return { ok: false, error: '本次推进量必须为正整数' };
  }
  if (deltaUnits > remaining) {
    return { ok: false, error: `本次推进量不能超过剩余量（${remaining} ${item.unit}）` };
  }

  const rawNote = input.note === undefined ? '' : input.note;
  if (typeof rawNote !== 'string') {
    return { ok: false, error: '阅读备注必须为文本' };
  }
  const note = rawNote.trim();
  if (note.length > MAX_NOTE_LENGTH) {
    return { ok: false, error: `阅读备注不能超过 ${MAX_NOTE_LENGTH} 个字符` };
  }

  return {
    ok: true,
    value: { date, deltaUnits, note },
  };
}

export function addReadingItem(
  snapshot: ReadingLogSnapshot,
  input: ReadingItemInput,
  todayIso: string = getBeijingToday(),
): ValidationResult<ReadingLogSnapshot> {
  if (snapshot.items.length >= MAX_READING_ITEMS) {
    return { ok: false, error: `阅读条目已达上限（${MAX_READING_ITEMS} 条），请先清理旧条目` };
  }
  const validated = validateReadingItemInput(input);
  if (!validated.ok) return validated;

  const safeToday = isValidIsoDate(todayIso) ? todayIso : getBeijingToday();
  const existingIds = new Set(snapshot.items.map((item) => item.id));
  const item: ReadingItem = {
    id: generateId('rl', existingIds),
    type: validated.value.type,
    title: validated.value.title,
    tag: validated.value.tag,
    unit: validated.value.unit,
    totalUnits: validated.value.totalUnits,
    completedUnits: validated.value.completedUnits,
    targetDate: validated.value.targetDate,
    logs: [],
    createdAt: safeToday,
    updatedAt: safeToday,
  };

  return {
    ok: true,
    value: {
      version: READING_LOG_SCHEMA_VERSION,
      updatedAt: safeToday,
      items: [...snapshot.items, item],
    },
  };
}

export function updateReadingItem(
  snapshot: ReadingLogSnapshot,
  itemId: string,
  input: ReadingItemInput,
  todayIso: string = getBeijingToday(),
): ValidationResult<ReadingLogSnapshot> {
  const index = snapshot.items.findIndex((entry) => entry.id === itemId);
  if (index === -1) {
    return { ok: false, error: '未找到指定阅读条目' };
  }
  const validated = validateReadingItemInput(input);
  if (!validated.ok) return validated;

  const safeToday = isValidIsoDate(todayIso) ? todayIso : getBeijingToday();
  const existing = snapshot.items[index];
  const updated: ReadingItem = {
    ...existing,
    type: validated.value.type,
    title: validated.value.title,
    tag: validated.value.tag,
    unit: validated.value.unit,
    totalUnits: validated.value.totalUnits,
    completedUnits: validated.value.completedUnits,
    targetDate: validated.value.targetDate,
    updatedAt: safeToday,
  };

  const nextItems = snapshot.items.slice();
  nextItems[index] = updated;
  return {
    ok: true,
    value: {
      version: READING_LOG_SCHEMA_VERSION,
      updatedAt: safeToday,
      items: nextItems,
    },
  };
}

export function logReadingSession(
  snapshot: ReadingLogSnapshot,
  itemId: string,
  input: ReadingSessionInput,
  todayIso: string = getBeijingToday(),
): ValidationResult<ReadingLogSnapshot> {
  const index = snapshot.items.findIndex((entry) => entry.id === itemId);
  if (index === -1) {
    return { ok: false, error: '未找到指定阅读条目' };
  }
  const existing = snapshot.items[index];
  if (existing.logs.length >= MAX_LOGS_PER_ITEM) {
    return { ok: false, error: `该条目阅读记录已达上限（${MAX_LOGS_PER_ITEM} 条）` };
  }

  const validated = validateReadingSessionInput(input, existing);
  if (!validated.ok) return validated;

  const safeToday = isValidIsoDate(todayIso) ? todayIso : getBeijingToday();
  const existingLogIds = new Set(existing.logs.map((entry) => entry.id));
  const session: ReadingSessionLog = {
    id: generateId('rlog', existingLogIds),
    date: validated.value.date,
    deltaUnits: validated.value.deltaUnits,
    note: validated.value.note,
  };

  const updated: ReadingItem = {
    ...existing,
    completedUnits: Math.min(existing.totalUnits, existing.completedUnits + session.deltaUnits),
    logs: [session, ...existing.logs],
    updatedAt: safeToday,
  };

  const nextItems = snapshot.items.slice();
  nextItems[index] = updated;
  return {
    ok: true,
    value: {
      version: READING_LOG_SCHEMA_VERSION,
      updatedAt: safeToday,
      items: nextItems,
    },
  };
}

export function deleteReadingItem(
  snapshot: ReadingLogSnapshot,
  itemId: string,
  todayIso: string = getBeijingToday(),
): ValidationResult<ReadingLogSnapshot> {
  const exists = snapshot.items.some((entry) => entry.id === itemId);
  if (!exists) {
    return { ok: false, error: '未找到指定阅读条目' };
  }
  const safeToday = isValidIsoDate(todayIso) ? todayIso : getBeijingToday();
  return {
    ok: true,
    value: {
      version: READING_LOG_SCHEMA_VERSION,
      updatedAt: safeToday,
      items: snapshot.items.filter((entry) => entry.id !== itemId),
    },
  };
}

export function analyzeReadingItem(
  item: ReadingItem,
  todayIso: string = getBeijingToday(),
): ReadingItemMetrics {
  const safeToday = isValidIsoDate(todayIso) ? todayIso : getBeijingToday();
  const safeTotal = Number.isFinite(item.totalUnits) && item.totalUnits > 0 ? item.totalUnits : 0;
  const safeCompleted = Number.isFinite(item.completedUnits)
    ? Math.min(safeTotal, Math.max(0, item.completedUnits))
    : 0;
  const remainingUnits = Math.max(0, safeTotal - safeCompleted);
  const progressPercent = safeTotal > 0
    ? Math.min(100, Math.max(0, roundOneDecimal((safeCompleted / safeTotal) * 100)))
    : 0;

  const daysLeft = item.targetDate ? diffIsoDays(safeToday, item.targetDate) : null;

  let dailyRequiredPace: number | null;
  if (remainingUnits === 0) {
    dailyRequiredPace = 0;
  } else if (daysLeft === null || daysLeft < 0) {
    dailyRequiredPace = null;
  } else if (daysLeft === 0) {
    dailyRequiredPace = remainingUnits;
  } else {
    dailyRequiredPace = Math.ceil(remainingUnits / daysLeft);
  }

  let recent7dUnits = 0;
  let recent7dSessions = 0;
  for (const log of item.logs) {
    const age = diffIsoDays(log.date, safeToday);
    if (age !== null && age >= 0 && age <= 6 && Number.isFinite(log.deltaUnits) && log.deltaUnits > 0) {
      recent7dUnits += log.deltaUnits;
      recent7dSessions += 1;
    }
  }
  const recent7dVelocity = roundOneDecimal(recent7dUnits / 7);

  let urgency: ReadingUrgency;
  if (remainingUnits === 0) {
    urgency = 'completed';
  } else if (daysLeft === null) {
    urgency = 'no_deadline';
  } else if (daysLeft < 0) {
    urgency = 'overdue';
  } else if (
    daysLeft === 0 ||
    (daysLeft <= 3 && progressPercent < 80) ||
    (recent7dVelocity > 0 && dailyRequiredPace !== null && dailyRequiredPace > recent7dVelocity * 1.25) ||
    (recent7dVelocity === 0 && daysLeft <= 7)
  ) {
    urgency = 'tight';
  } else {
    urgency = 'on_track';
  }

  return {
    progressPercent,
    remainingUnits,
    daysLeft,
    dailyRequiredPace,
    recent7dUnits,
    recent7dVelocity,
    recent7dSessions,
    urgency,
  };
}

export function compareReadingAnalytics(left: ReadingItemAnalytics, right: ReadingItemAnalytics): number {
  const urgencyDiff = URGENCY_ORDER[left.metrics.urgency] - URGENCY_ORDER[right.metrics.urgency];
  if (urgencyDiff !== 0) return urgencyDiff;

  const leftDays = left.metrics.daysLeft;
  const rightDays = right.metrics.daysLeft;
  if (leftDays !== null && rightDays !== null && leftDays !== rightDays) {
    return leftDays - rightDays;
  }
  if (leftDays !== null && rightDays === null) return -1;
  if (leftDays === null && rightDays !== null) return 1;

  const leftPace = left.metrics.dailyRequiredPace ?? left.metrics.remainingUnits;
  const rightPace = right.metrics.dailyRequiredPace ?? right.metrics.remainingUnits;
  if (leftPace !== rightPace) return rightPace - leftPace;

  return left.item.title.localeCompare(right.item.title, 'zh-CN');
}

export function summarizeReadingLog(
  snapshot: ReadingLogSnapshot,
  todayIso: string = getBeijingToday(),
): ReadingLogSummary {
  const safeToday = isValidIsoDate(todayIso) ? todayIso : getBeijingToday();
  const items: ReadingItemAnalytics[] = snapshot.items.map((item) => ({
    item,
    metrics: analyzeReadingItem(item, safeToday),
  }));

  let activeCount = 0;
  let completedCount = 0;
  let overdueCount = 0;
  let tightCount = 0;
  let onTrackCount = 0;
  let noDeadlineCount = 0;
  let progressTotal = 0;
  let recent7dSessions = 0;
  let recent7dTotalUnits = 0;
  const recent7dByUnit: Record<ReadingUnit, number> = { 页: 0, 章: 0, 节: 0 };

  let tightestItem: ReadingItemAnalytics | null = null;

  for (const entry of items) {
    const { item, metrics } = entry;
    progressTotal += metrics.progressPercent;
    recent7dSessions += metrics.recent7dSessions;
    recent7dTotalUnits += metrics.recent7dUnits;
    recent7dByUnit[item.unit] += metrics.recent7dUnits;

    if (metrics.urgency === 'completed') {
      completedCount += 1;
    } else {
      activeCount += 1;
      if (metrics.urgency === 'overdue') overdueCount += 1;
      else if (metrics.urgency === 'tight') tightCount += 1;
      else if (metrics.urgency === 'on_track') onTrackCount += 1;
      else noDeadlineCount += 1;

      if (metrics.daysLeft !== null) {
        if (!tightestItem || compareTightestDeadline(entry, tightestItem) < 0) {
          tightestItem = entry;
        }
      }
    }
  }

  const totalItems = items.length;
  const averageProgressPercent = totalItems > 0 ? roundOneDecimal(progressTotal / totalItems) : 0;
  const recent7dVelocity = roundOneDecimal(recent7dTotalUnits / 7);
  const recent7dVelocityByUnit: Record<ReadingUnit, number> = {
    页: roundOneDecimal(recent7dByUnit['页'] / 7),
    章: roundOneDecimal(recent7dByUnit['章'] / 7),
    节: roundOneDecimal(recent7dByUnit['节'] / 7),
  };

  return {
    today: safeToday,
    totalItems,
    activeCount,
    completedCount,
    overdueCount,
    tightCount,
    onTrackCount,
    noDeadlineCount,
    averageProgressPercent,
    recent7dSessions,
    recent7dTotalUnits,
    recent7dVelocity,
    recent7dByUnit,
    recent7dVelocityByUnit,
    tightestItem,
    items,
  };
}

function compareTightestDeadline(left: ReadingItemAnalytics, right: ReadingItemAnalytics): number {
  const leftDays = left.metrics.daysLeft ?? Number.POSITIVE_INFINITY;
  const rightDays = right.metrics.daysLeft ?? Number.POSITIVE_INFINITY;
  if (leftDays !== rightDays) return leftDays - rightDays;

  const leftLoad = left.metrics.dailyRequiredPace ?? left.metrics.remainingUnits;
  const rightLoad = right.metrics.dailyRequiredPace ?? right.metrics.remainingUnits;
  if (leftLoad !== rightLoad) return rightLoad - leftLoad;

  if (left.metrics.remainingUnits !== right.metrics.remainingUnits) {
    return right.metrics.remainingUnits - left.metrics.remainingUnits;
  }
  return left.item.title.localeCompare(right.item.title, 'zh-CN');
}

export function validateReadingLogSnapshot(value: unknown): ValidationResult<ReadingLogSnapshot> {
  if (!isPlainRecord(value)) {
    return { ok: false, error: '快照格式无效，应为 JSON 对象' };
  }
  if (value.version !== READING_LOG_SCHEMA_VERSION) {
    return { ok: false, error: `不支持的快照版本（仅支持 v${READING_LOG_SCHEMA_VERSION}）` };
  }
  if (typeof value.updatedAt !== 'string' || !isValidIsoDate(value.updatedAt)) {
    return { ok: false, error: '快照更新时间无效' };
  }
  if (!Array.isArray(value.items)) {
    return { ok: false, error: '快照缺少有效的 items 数组' };
  }
  if (value.items.length > MAX_READING_ITEMS) {
    return { ok: false, error: `条目数量超过上限（最多 ${MAX_READING_ITEMS} 条）` };
  }

  const seenItemIds = new Set<string>();
  const normalizedItems: ReadingItem[] = [];

  for (let i = 0; i < value.items.length; i += 1) {
    const rawItem = value.items[i];
    if (!isPlainRecord(rawItem)) {
      return { ok: false, error: `第 ${i + 1} 条记录格式无效` };
    }
    if (typeof rawItem.id !== 'string' || !rawItem.id.trim() || rawItem.id.trim().length > MAX_ID_LENGTH) {
      return { ok: false, error: `第 ${i + 1} 条记录缺少有效标识` };
    }
    const id = rawItem.id.trim();
    if (seenItemIds.has(id)) {
      return { ok: false, error: '快照中存在重复的条目标识' };
    }
    seenItemIds.add(id);

    const baseCheck = validateReadingItemInput({
      type: rawItem.type,
      title: rawItem.title,
      tag: rawItem.tag ?? '',
      unit: rawItem.unit,
      totalUnits: rawItem.totalUnits,
      completedUnits: rawItem.completedUnits,
      targetDate: rawItem.targetDate ?? '',
    });
    if (!baseCheck.ok) {
      return { ok: false, error: `第 ${i + 1} 条记录无效：${baseCheck.error}` };
    }

    if (typeof rawItem.createdAt !== 'string' || !isValidIsoDate(rawItem.createdAt)) {
      return { ok: false, error: `第 ${i + 1} 条记录的创建日期无效` };
    }
    if (typeof rawItem.updatedAt !== 'string' || !isValidIsoDate(rawItem.updatedAt)) {
      return { ok: false, error: `第 ${i + 1} 条记录的更新日期无效` };
    }
    if (!Array.isArray(rawItem.logs)) {
      return { ok: false, error: `第 ${i + 1} 条记录缺少有效的阅读日志列表` };
    }
    if (rawItem.logs.length > MAX_LOGS_PER_ITEM) {
      return { ok: false, error: `第 ${i + 1} 条记录的阅读日志超过上限（${MAX_LOGS_PER_ITEM} 条）` };
    }

    const seenLogIds = new Set<string>();
    const normalizedLogs: ReadingSessionLog[] = [];
    for (let j = 0; j < rawItem.logs.length; j += 1) {
      const rawLog = rawItem.logs[j];
      if (!isPlainRecord(rawLog)) {
        return { ok: false, error: `第 ${i + 1} 条记录的第 ${j + 1} 条日志无效` };
      }
      if (typeof rawLog.id !== 'string' || !rawLog.id.trim() || rawLog.id.trim().length > MAX_ID_LENGTH) {
        return { ok: false, error: `第 ${i + 1} 条记录的第 ${j + 1} 条日志缺少有效标识` };
      }
      const logId = rawLog.id.trim();
      if (seenLogIds.has(logId)) {
        return { ok: false, error: `第 ${i + 1} 条记录存在重复的日志标识` };
      }
      seenLogIds.add(logId);

      if (typeof rawLog.date !== 'string' || !isValidIsoDate(rawLog.date)) {
        return { ok: false, error: `第 ${i + 1} 条记录的第 ${j + 1} 条日志日期无效` };
      }
      if (
        typeof rawLog.deltaUnits !== 'number' ||
        !Number.isFinite(rawLog.deltaUnits) ||
        !Number.isInteger(rawLog.deltaUnits) ||
        rawLog.deltaUnits < 1 ||
        rawLog.deltaUnits > MAX_UNITS
      ) {
        return { ok: false, error: `第 ${i + 1} 条记录的第 ${j + 1} 条日志增量无效` };
      }
      const rawNote = rawLog.note === undefined ? '' : rawLog.note;
      if (typeof rawNote !== 'string' || rawNote.trim().length > MAX_NOTE_LENGTH) {
        return { ok: false, error: `第 ${i + 1} 条记录的第 ${j + 1} 条日志备注无效` };
      }
      normalizedLogs.push({
        id: logId,
        date: rawLog.date,
        deltaUnits: rawLog.deltaUnits,
        note: rawNote.trim(),
      });
    }

    normalizedItems.push({
      id,
      type: baseCheck.value.type,
      title: baseCheck.value.title,
      tag: baseCheck.value.tag,
      unit: baseCheck.value.unit,
      totalUnits: baseCheck.value.totalUnits,
      completedUnits: baseCheck.value.completedUnits,
      targetDate: baseCheck.value.targetDate,
      logs: normalizedLogs,
      createdAt: rawItem.createdAt,
      updatedAt: rawItem.updatedAt,
    });
  }

  return {
    ok: true,
    value: {
      version: READING_LOG_SCHEMA_VERSION,
      updatedAt: value.updatedAt,
      items: normalizedItems,
    },
  };
}

export function serializeReadingLogExport(snapshot: ReadingLogSnapshot): string {
  return JSON.stringify(
    {
      format: READING_LOG_EXPORT_FORMAT,
      version: snapshot.version,
      updatedAt: snapshot.updatedAt,
      items: snapshot.items,
    },
    null,
    2,
  );
}

export function parseReadingLogImport(rawJson: string): ParseReadingLogImportResult {
  if (typeof rawJson !== 'string' || !rawJson.trim()) {
    return { ok: false, error: '导入内容不能为空' };
  }
  if (rawJson.length > MAX_IMPORT_JSON_CHARS) {
    return { ok: false, error: '导入内容体积超出允许范围' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: 'JSON 解析失败，请检查语法是否完整' };
  }

  if (!isPlainRecord(parsed)) {
    return { ok: false, error: '备份内容必须为 JSON 对象' };
  }
  if ('format' in parsed && parsed.format !== READING_LOG_EXPORT_FORMAT) {
    return { ok: false, error: '备份文件来源不匹配，仅支持阅读进度追踪器导出文件' };
  }

  const validated = validateReadingLogSnapshot(parsed);
  if (!validated.ok) return validated;

  const byType: Record<ReadingItemType, number> = {
    book: 0,
    paper: 0,
    textbook: 0,
    notes: 0,
  };
  let activeCount = 0;
  let completedCount = 0;
  let logCount = 0;

  for (const item of validated.value.items) {
    byType[item.type] += 1;
    logCount += item.logs.length;
    if (item.completedUnits >= item.totalUnits) {
      completedCount += 1;
    } else {
      activeCount += 1;
    }
  }

  return {
    ok: true,
    snapshot: validated.value,
    preview: {
      itemCount: validated.value.items.length,
      activeCount,
      completedCount,
      logCount,
      byType,
    },
  };
}

function sanitizeExportText(value: string): string {
  return value
    .replace(/\r?\n|\t/g, ' ')
    .replace(/\bfile:\/\/[^\s|<>"]+/gi, '[已省略路径]')
    .replace(/[A-Za-z]:\\[^\s|<>"]+/g, '[已省略路径]')
    .replace(/(?:\/Users\/|\/home\/)[^\s|<>"]+/g, '[已省略路径]')
    .replace(/\|/g, '／')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatUnitTotals(totals: Readonly<Record<ReadingUnit, number>>): string {
  const parts: string[] = [];
  for (const unit of READING_UNITS) {
    if (totals[unit] > 0) {
      parts.push(`${totals[unit]} ${unit}`);
    }
  }
  return parts.length > 0 ? parts.join('、') : '0 页';
}

export function formatDeadlineLabel(metrics: ReadingItemMetrics, targetDate: string): string {
  if (metrics.urgency === 'completed') {
    return targetDate ? `已完成（目标 ${targetDate}）` : '已完成';
  }
  if (!targetDate || metrics.daysLeft === null) {
    return '未设截止日';
  }
  if (metrics.daysLeft < 0) {
    return `${targetDate}（已逾期 ${Math.abs(metrics.daysLeft)} 天）`;
  }
  if (metrics.daysLeft === 0) {
    return `${targetDate}（今日截止）`;
  }
  return `${targetDate}（剩 ${metrics.daysLeft} 天）`;
}

export function formatPaceLabel(metrics: ReadingItemMetrics, unit: ReadingUnit): string {
  if (metrics.urgency === 'completed') return '已完成';
  if (metrics.daysLeft === null) return '自由节奏';
  if (metrics.daysLeft < 0) return `已逾期，剩余 ${metrics.remainingUnits} ${unit}`;
  if (metrics.daysLeft === 0) return `今日需完成 ${metrics.dailyRequiredPace ?? metrics.remainingUnits} ${unit}`;
  return `日均需 ${metrics.dailyRequiredPace ?? 0} ${unit}/天`;
}

export function formatReadingLogMarkdown(
  snapshot: ReadingLogSnapshot,
  todayIso: string = getBeijingToday(),
): string {
  const summary = summarizeReadingLog(snapshot, todayIso);
  const lines: string[] = [
    `# 学术文献与阅读进度报告（${summary.today}）`,
    '',
    '## 概览',
    `- 条目总数：${summary.totalItems} 项（在读 ${summary.activeCount} 项，已完成 ${summary.completedCount} 项）`,
    `- 状态分布：已逾期 ${summary.overdueCount} · 进度偏紧 ${summary.tightCount} · 正常推进 ${summary.onTrackCount} · 无截止日 ${summary.noDeadlineCount}`,
    `- 平均完成度：${summary.averageProgressPercent}%`,
    `- 近 7 日推进：${summary.recent7dSessions} 次记录，累计 ${formatUnitTotals(summary.recent7dByUnit)}（日均 ${summary.recent7dVelocity} 单位/天）`,
  ];

  if (summary.tightestItem) {
    const { item, metrics } = summary.tightestItem;
    const title = sanitizeExportText(item.title);
    lines.push(
      `- 最紧迫目标：《${title}》（${READING_URGENCY_LABELS[metrics.urgency]}，剩余 ${metrics.remainingUnits} ${item.unit}，${formatPaceLabel(metrics, item.unit)}）`,
    );
  }

  lines.push('', '## 阅读清单');
  if (summary.items.length === 0) {
    lines.push('- 当前暂无阅读追踪条目。');
    return lines.join('\n');
  }

  lines.push(
    '| 标题 | 类型 | 标签 | 进度 | 截止与余量 | 每日所需节奏 | 近7日速率 | 状态 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
  );

  const sorted = summary.items.slice().sort(compareReadingAnalytics);
  for (const { item, metrics } of sorted) {
    const title = sanitizeExportText(item.title);
    const tag = item.tag ? sanitizeExportText(item.tag) : '—';
    const progress = `${item.completedUnits}/${item.totalUnits} ${item.unit} (${metrics.progressPercent}%)`;
    const deadline = formatDeadlineLabel(metrics, item.targetDate);
    const pace = formatPaceLabel(metrics, item.unit);
    const velocity = `${metrics.recent7dVelocity} ${item.unit}/天`;
    lines.push(
      `| ${title} | ${READING_TYPE_LABELS[item.type]} | ${tag} | ${progress} | ${deadline} | ${pace} | ${velocity} | ${READING_URGENCY_LABELS[metrics.urgency]} |`,
    );
  }

  return lines.join('\n');
}

export function formatReadingLogAiSummary(
  snapshot: ReadingLogSnapshot,
  todayIso: string = getBeijingToday(),
): string {
  const summary = summarizeReadingLog(snapshot, todayIso);
  if (summary.totalItems === 0) {
    return `【阅读进度摘要（${summary.today}）】当前暂无阅读追踪条目，可在「阅读」页添加教材、论文或书籍。`;
  }

  const lines: string[] = [
    `【阅读进度摘要（${summary.today}）】共 ${summary.totalItems} 项（在读 ${summary.activeCount}，已完成 ${summary.completedCount}，已逾期 ${summary.overdueCount}，进度偏紧 ${summary.tightCount}），平均完成度 ${summary.averageProgressPercent}%。`,
    `近 7 日推进：${summary.recent7dSessions} 次记录，累计 ${formatUnitTotals(summary.recent7dByUnit)}（日均 ${summary.recent7dVelocity} 单位/天）。`,
  ];

  const active = summary.items
    .filter((entry) => entry.metrics.urgency !== 'completed')
    .sort(compareReadingAnalytics);

  if (active.length === 0) {
    lines.push('全部条目均已完成。');
    return lines.join('\n');
  }

  const previewLimit = 5;
  for (const { item, metrics } of active.slice(0, previewLimit)) {
    const title = sanitizeExportText(item.title);
    const tag = item.tag ? sanitizeExportText(item.tag) : '';
    const tagSuffix = tag ? `（${tag}）` : '';
    lines.push(
      `- [${READING_TYPE_LABELS[item.type]}] ${title}${tagSuffix}：${item.completedUnits}/${item.totalUnits} ${item.unit}（${metrics.progressPercent}%），${formatDeadlineLabel(metrics, item.targetDate)}，${formatPaceLabel(metrics, item.unit)}，状态：${READING_URGENCY_LABELS[metrics.urgency]}`,
    );
  }
  if (active.length > previewLimit) {
    lines.push(`- 其余 ${active.length - previewLimit} 项在读条目未展开。`);
  }

  return lines.join('\n');
}
