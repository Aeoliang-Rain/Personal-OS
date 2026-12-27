import { shanghaiClock } from '../../shared/time/clock';

export const STUDY_BUDGET_SCHEMA_VERSION = 1 as const;

export const BUDGET_CATEGORIES = [
  '餐饮',
  '教材与学习',
  '考试与报名',
  '交通出行',
  '日用生活',
  '其他',
] as const;

export type BudgetCategory = (typeof BUDGET_CATEGORIES)[number];

export type CategoryBudgets = Readonly<Record<BudgetCategory, number>>;

export type BudgetStatus = 'safe' | 'watch' | 'over' | 'unbudgeted';

export type MonthPhase = 'past' | 'current' | 'future';

export const MAX_EXPENSES = 1000;
export const MAX_TEMPLATES = 50;
export const MAX_MONTHLY_PLANS = 120;
export const MAX_AMOUNT_CENTS = 100_000_000; // ¥1,000,000.00
export const MAX_TITLE_LENGTH = 60;
export const MAX_NOTE_LENGTH = 200;
export const MAX_ID_LENGTH = 80;
export const WATCH_THRESHOLD_PERCENT = 80;

export type MonthlyBudgetPlan = Readonly<{
  month: string;
  totalBudgetCents: number;
  categoryBudgets: CategoryBudgets;
}>;

export type ExpenseEntry = Readonly<{
  id: string;
  date: string;
  category: BudgetCategory;
  amountCents: number;
  title: string;
  note: string;
  templateId?: string;
}>;

export type ExpenseInput = Readonly<{
  date: string;
  category: BudgetCategory;
  amountCents: number;
  title: string;
  note?: string;
  templateId?: string;
}>;

export type RecurringTemplate = Readonly<{
  id: string;
  title: string;
  category: BudgetCategory;
  amountCents: number;
  dayOfMonth: number;
  note: string;
}>;

export type RecurringTemplateInput = Readonly<{
  title: string;
  category: BudgetCategory;
  amountCents: number;
  dayOfMonth: number;
  note?: string;
}>;

export type StudyBudgetSnapshot = Readonly<{
  version: typeof STUDY_BUDGET_SCHEMA_VERSION;
  monthlyPlans: Readonly<Record<string, MonthlyBudgetPlan>>;
  expenses: readonly ExpenseEntry[];
  templates: readonly RecurringTemplate[];
}>;

export type ParseAmountOptions = Readonly<{
  allowZero?: boolean;
  maxCents?: number;
}>;

export type ParseAmountResult =
  | Readonly<{ ok: true; cents: number }>
  | Readonly<{ ok: false; error: string }>;

export type CategoryBudgetSummary = Readonly<{
  category: BudgetCategory;
  budgetCents: number;
  spentCents: number;
  remainingCents: number;
  overspentCents: number;
  expenseCount: number;
  utilizationPercent: number;
  progressPercent: number;
  status: BudgetStatus;
}>;

export type MonthlyBudgetSummary = Readonly<{
  month: string;
  todayIso: string;
  monthPhase: MonthPhase;
  daysInMonth: number;
  elapsedDays: number;
  remainingDays: number;
  hasConfiguredPlan: boolean;
  totalBudgetCents: number;
  allocatedCategoryBudgetCents: number;
  unallocatedBudgetCents: number;
  totalSpentCents: number;
  remainingBudgetCents: number;
  overspentCents: number;
  utilizationPercent: number;
  progressPercent: number;
  overallStatus: BudgetStatus;
  dailySafeSpendCents: number;
  dailyAverageSpentCents: number;
  projectedMonthEndCents: number;
  projectedDeltaCents: number;
  expenseCount: number;
  categories: readonly CategoryBudgetSummary[];
  overBudgetCategories: readonly CategoryBudgetSummary[];
  watchCategories: readonly CategoryBudgetSummary[];
  hasOverspendAlert: boolean;
}>;

export type StudyBudgetImportPreview = Readonly<{
  monthCount: number;
  expenseCount: number;
  templateCount: number;
  months: readonly string[];
  totalExpenseCents: number;
}>;

export type SnapshotValidationResult =
  | Readonly<{ ok: true; snapshot: StudyBudgetSnapshot }>
  | Readonly<{ ok: false; error: string }>;

export type ImportParseResult =
  | Readonly<{
      ok: true;
      snapshot: StudyBudgetSnapshot;
      preview: StudyBudgetImportPreview;
    }>
  | Readonly<{ ok: false; error: string }>;

export type BudgetMutationResult<Extra = Record<never, never>> =
  | (Readonly<{ ok: true; snapshot: StudyBudgetSnapshot }> & Readonly<Extra>)
  | Readonly<{ ok: false; error: string }>;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

const MONTH_KEY_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/;
const DATE_ISO_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const CATEGORY_SET = new Set<string>(BUDGET_CATEGORIES);

const DAYS_PER_MONTH = [
  31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31,
] as const;

let generatedIdCounter = 0;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function createEntityId(prefix: string): string {
  generatedIdCounter += 1;
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}-${generatedIdCounter.toString(36)}-${randomPart}`;
}

export function isBudgetCategory(value: unknown): value is BudgetCategory {
  return typeof value === 'string' && CATEGORY_SET.has(value);
}

export function getBeijingToday(now?: Date): string {
  return shanghaiClock(now).date;
}

export function getBeijingCurrentMonth(now?: Date): string {
  return shanghaiClock(now).date.slice(0, 7);
}

export function isLeapYear(year: number): boolean {
  if (!Number.isInteger(year)) return false;
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function isValidMonthKey(month: string): boolean {
  if (typeof month !== 'string') return false;
  const match = MONTH_KEY_PATTERN.exec(month);
  if (!match) return false;
  const year = Number(match[1]);
  return year >= 1970 && year <= 2100;
}

export function getDaysInMonth(month: string): number {
  if (!isValidMonthKey(month)) return 0;
  const year = Number(month.slice(0, 4));
  const monthIndex = Number(month.slice(5, 7)) - 1;
  if (monthIndex === 1 && isLeapYear(year)) return 29;
  return DAYS_PER_MONTH[monthIndex] ?? 0;
}

export function isValidDateIso(dateIso: string): boolean {
  if (typeof dateIso !== 'string') return false;
  const match = DATE_ISO_PATTERN.exec(dateIso);
  if (!match) return false;
  const monthKey = `${match[1]}-${match[2]}`;
  if (!isValidMonthKey(monthKey)) return false;
  const day = Number(match[3]);
  const maxDay = getDaysInMonth(monthKey);
  return day >= 1 && day <= maxDay;
}

export function shiftMonth(month: string, deltaMonths: number): string {
  const base = isValidMonthKey(month) ? month : getBeijingCurrentMonth();
  const safeDelta = Number.isInteger(deltaMonths) ? deltaMonths : 0;
  const year = Number(base.slice(0, 4));
  const monthIndex = Number(base.slice(5, 7)) - 1;
  const totalMonths = year * 12 + monthIndex + safeDelta;
  const minMonths = 1970 * 12;
  const maxMonths = 2100 * 12 + 11;
  const clamped = Math.min(maxMonths, Math.max(minMonths, totalMonths));
  const nextYear = Math.floor(clamped / 12);
  const nextMonth = (clamped % 12) + 1;
  return `${String(nextYear).padStart(4, '0')}-${String(nextMonth).padStart(2, '0')}`;
}

export function clampDayForMonth(month: string, dayOfMonth: number): string {
  const safeMonth = isValidMonthKey(month) ? month : getBeijingCurrentMonth();
  const maxDay = getDaysInMonth(safeMonth);
  const safeDay = Number.isInteger(dayOfMonth)
    ? Math.min(maxDay, Math.max(1, dayOfMonth))
    : 1;
  return `${safeMonth}-${String(safeDay).padStart(2, '0')}`;
}

export function getDefaultDateForMonth(
  month: string,
  todayIso?: string,
): string {
  const safeMonth = isValidMonthKey(month) ? month : getBeijingCurrentMonth();
  const safeToday =
    todayIso && isValidDateIso(todayIso) ? todayIso : getBeijingToday();
  if (safeToday.startsWith(`${safeMonth}-`)) return safeToday;
  return `${safeMonth}-01`;
}

export function formatMonthLabel(month: string): string {
  if (!isValidMonthKey(month)) return month;
  return `${month.slice(0, 4)}年${month.slice(5, 7)}月`;
}

export function parseAmountToCents(
  input: string | number,
  options?: ParseAmountOptions,
): ParseAmountResult {
  const allowZero = options?.allowZero ?? false;
  const maxCents = options?.maxCents ?? MAX_AMOUNT_CENTS;

  let raw: string;
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) {
      return { ok: false, error: '金额必须是有效数字' };
    }
    if (input < 0) {
      return { ok: false, error: '金额不能为负数' };
    }
    raw = String(input);
    if (/[eE]/.test(raw)) {
      return { ok: false, error: '不支持科学计数法，请输入常规金额数字' };
    }
  } else if (typeof input === 'string') {
    raw = input;
  } else {
    return { ok: false, error: '金额格式无效' };
  }

  const trimmed = raw.trim().replace(/^[¥￥]\s*/, '');
  if (trimmed === '') {
    return { ok: false, error: '请输入金额' };
  }
  if (trimmed.startsWith('-')) {
    return { ok: false, error: '金额不能为负数' };
  }
  if (/[eE]/.test(trimmed)) {
    return { ok: false, error: '不支持科学计数法，请输入常规金额数字' };
  }
  if (/^\d+\.\d{3,}$/.test(trimmed)) {
    return { ok: false, error: '金额最多保留两位小数（精确到分）' };
  }

  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(trimmed);
  if (!match) {
    return { ok: false, error: '金额格式无效，请输入如 12.50 的正数' };
  }

  const yuanPart = Number(match[1]);
  const fenPart = match[2] ? Number(match[2].padEnd(2, '0')) : 0;

  if (
    !Number.isSafeInteger(yuanPart) ||
    yuanPart > Math.floor(maxCents / 100)
  ) {
    return {
      ok: false,
      error: `金额超出允许上限（最高 ${formatCents(maxCents)}）`,
    };
  }

  const cents = yuanPart * 100 + fenPart;
  if (!Number.isSafeInteger(cents) || cents > maxCents) {
    return {
      ok: false,
      error: `金额超出允许上限（最高 ${formatCents(maxCents)}）`,
    };
  }
  if (!allowZero && cents <= 0) {
    return { ok: false, error: '金额必须大于 ¥0.00' };
  }

  return { ok: true, cents };
}

export function formatCents(
  cents: number,
  options?: Readonly<{ prefix?: string; signed?: boolean }>,
): string {
  const prefix = options?.prefix ?? '¥';
  const signed = options?.signed ?? false;
  const safe = Number.isFinite(cents) ? Math.trunc(cents) : 0;
  const sign = safe < 0 ? '-' : signed && safe > 0 ? '+' : '';
  const abs = Math.abs(safe);
  const yuan = Math.floor(abs / 100);
  const fen = abs % 100;
  return `${sign}${prefix}${yuan}.${String(fen).padStart(2, '0')}`;
}

export function getBudgetStatusLabel(status: BudgetStatus): string {
  switch (status) {
    case 'safe':
      return '正常';
    case 'watch':
      return '接近上限';
    case 'over':
      return '已超支';
    case 'unbudgeted':
      return '未设预算';
  }
}

export function createEmptyCategoryBudgets(): CategoryBudgets {
  return {
    餐饮: 0,
    教材与学习: 0,
    考试与报名: 0,
    交通出行: 0,
    日用生活: 0,
    其他: 0,
  };
}

export function createEmptyMonthlyPlan(month: string): MonthlyBudgetPlan {
  return {
    month,
    totalBudgetCents: 0,
    categoryBudgets: createEmptyCategoryBudgets(),
  };
}

export function createEmptySnapshot(): StudyBudgetSnapshot {
  return {
    version: STUDY_BUDGET_SCHEMA_VERSION,
    monthlyPlans: {},
    expenses: [],
    templates: [],
  };
}

export function createSampleSnapshot(todayIso?: string): StudyBudgetSnapshot {
  const safeToday =
    todayIso && isValidDateIso(todayIso) ? todayIso : getBeijingToday();
  const month = safeToday.slice(0, 7);
  const d1 = clampDayForMonth(month, 1);
  const d2 = clampDayForMonth(month, 3);
  const d3 = clampDayForMonth(month, 6);
  const d4 = clampDayForMonth(month, 9);
  const d5 = clampDayForMonth(month, 12);

  const templates: RecurringTemplate[] = [
    {
      id: 'sample-tpl-mobile',
      title: '校园网与流量月卡',
      category: '日用生活',
      amountCents: 3900,
      dayOfMonth: 1,
      note: '月初点击记入本月，不自动扣账',
    },
    {
      id: 'sample-tpl-cloud',
      title: '学习资料云盘会员',
      category: '教材与学习',
      amountCents: 1800,
      dayOfMonth: 5,
      note: '同步课件与复习资料',
    },
    {
      id: 'sample-tpl-print',
      title: '复习讲义与真题打印',
      category: '教材与学习',
      amountCents: 2450,
      dayOfMonth: 15,
      note: '按需打印前手动记一笔',
    },
  ];

  const monthlyPlans: Record<string, MonthlyBudgetPlan> = {
    [month]: {
      month,
      totalBudgetCents: 180000,
      categoryBudgets: {
        餐饮: 85000,
        教材与学习: 30000,
        考试与报名: 20000,
        交通出行: 15000,
        日用生活: 20000,
        其他: 10000,
      },
    },
  };

  const expenses: ExpenseEntry[] = [
    {
      id: 'sample-exp-1',
      date: d1,
      category: '日用生活',
      amountCents: 3900,
      title: '校园网与流量月卡',
      note: '本月网络套餐',
      templateId: 'sample-tpl-mobile',
    },
    {
      id: 'sample-exp-2',
      date: d2,
      category: '教材与学习',
      amountCents: 6850,
      title: '数据结构与算法参考书',
      note: '二手正版教材',
    },
    {
      id: 'sample-exp-3',
      date: d3,
      category: '餐饮',
      amountCents: 24800,
      title: '前半月食堂餐卡充值',
      note: '工作日三餐',
    },
    {
      id: 'sample-exp-4',
      date: d4,
      category: '考试与报名',
      amountCents: 3000,
      title: '英语等级考试报名费',
      note: '教务系统已缴费',
    },
    {
      id: 'sample-exp-5',
      date: d5,
      category: '交通出行',
      amountCents: 5000,
      title: '地铁与公交月度充值',
      note: '往返实习与图书馆',
    },
  ];

  return {
    version: STUDY_BUDGET_SCHEMA_VERSION,
    monthlyPlans,
    expenses,
    templates,
  };
}

function validateNonNegativeCents(
  value: unknown,
  label: string,
): { ok: true; value: number } | { ok: false; error: string } {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > MAX_AMOUNT_CENTS
  ) {
    return {
      ok: false,
      error: `${label}必须为 0 至 ${formatCents(MAX_AMOUNT_CENTS)} 的整数分`,
    };
  }
  return { ok: true, value };
}

function validatePositiveCents(
  value: unknown,
  label: string,
): { ok: true; value: number } | { ok: false; error: string } {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value <= 0 ||
    value > MAX_AMOUNT_CENTS
  ) {
    return {
      ok: false,
      error: `${label}必须为大于 0 且不超过 ${formatCents(MAX_AMOUNT_CENTS)} 的整数分`,
    };
  }
  return { ok: true, value };
}

function validateTitle(
  value: unknown,
  label: string,
): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof value !== 'string') {
    return { ok: false, error: `${label}必须是文本` };
  }
  if (hasControlChar(value)) {
    return { ok: false, error: `${label}不能包含控制字符或换行` };
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: `${label}不能为空` };
  }
  if (trimmed.length > MAX_TITLE_LENGTH) {
    return {
      ok: false,
      error: `${label}长度不能超过 ${MAX_TITLE_LENGTH} 个字符`,
    };
  }
  return { ok: true, value: trimmed };
}

function validateNote(
  value: unknown,
): { ok: true; value: string } | { ok: false; error: string } {
  if (value === undefined || value === null || value === '') {
    return { ok: true, value: '' };
  }
  if (typeof value !== 'string') {
    return { ok: false, error: '备注必须是文本' };
  }
  if (hasControlChar(value)) {
    return { ok: false, error: '备注不能包含控制字符或换行' };
  }
  const trimmed = value.trim();
  if (trimmed.length > MAX_NOTE_LENGTH) {
    return { ok: false, error: `备注长度不能超过 ${MAX_NOTE_LENGTH} 个字符` };
  }
  return { ok: true, value: trimmed };
}

function validateId(
  value: unknown,
  label: string,
): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof value !== 'string') {
    return { ok: false, error: `${label}缺少有效标识` };
  }
  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_ID_LENGTH ||
    hasControlChar(trimmed)
  ) {
    return { ok: false, error: `${label}标识格式无效` };
  }
  return { ok: true, value: trimmed };
}

function validateCategoryBudgetsInput(
  input: unknown,
): { ok: true; value: CategoryBudgets } | { ok: false; error: string } {
  if (!isPlainRecord(input)) {
    return { ok: false, error: '分类预算配置格式无效' };
  }
  for (const key of Object.keys(input)) {
    if (!isBudgetCategory(key)) {
      return { ok: false, error: `包含未知预算分类：${key}` };
    }
  }
  const normalized: Record<BudgetCategory, number> = {
    餐饮: 0,
    教材与学习: 0,
    考试与报名: 0,
    交通出行: 0,
    日用生活: 0,
    其他: 0,
  };
  for (const category of BUDGET_CATEGORIES) {
    const checked = validateNonNegativeCents(
      input[category],
      `「${category}」预算`,
    );
    if (!checked.ok) return checked;
    normalized[category] = checked.value;
  }
  return { ok: true, value: normalized };
}

export function setMonthlyBudgetPlan(
  snapshot: StudyBudgetSnapshot,
  month: string,
  totalBudgetCents: number,
  categoryBudgets: CategoryBudgets,
): BudgetMutationResult<{ plan: MonthlyBudgetPlan }> {
  if (!isValidMonthKey(month)) {
    return { ok: false, error: '月份格式无效，应为 YYYY-MM' };
  }
  const isNewMonth = !Object.hasOwn(snapshot.monthlyPlans, month);
  if (
    isNewMonth &&
    Object.keys(snapshot.monthlyPlans).length >= MAX_MONTHLY_PLANS
  ) {
    return { ok: false, error: `最多保存 ${MAX_MONTHLY_PLANS} 个月的预算计划` };
  }
  const totalCheck = validateNonNegativeCents(totalBudgetCents, '本月总预算');
  if (!totalCheck.ok) return totalCheck;
  const catCheck = validateCategoryBudgetsInput(categoryBudgets);
  if (!catCheck.ok) return catCheck;

  const plan: MonthlyBudgetPlan = {
    month,
    totalBudgetCents: totalCheck.value,
    categoryBudgets: catCheck.value,
  };
  return {
    ok: true,
    plan,
    snapshot: {
      ...snapshot,
      monthlyPlans: {
        ...snapshot.monthlyPlans,
        [month]: plan,
      },
    },
  };
}

export function copyMonthlyBudgetPlan(
  snapshot: StudyBudgetSnapshot,
  fromMonth: string,
  toMonth: string,
): BudgetMutationResult<{ plan: MonthlyBudgetPlan }> {
  if (!isValidMonthKey(fromMonth) || !isValidMonthKey(toMonth)) {
    return { ok: false, error: '月份格式无效，应为 YYYY-MM' };
  }
  if (!Object.hasOwn(snapshot.monthlyPlans, fromMonth)) {
    return {
      ok: false,
      error: `${formatMonthLabel(fromMonth)}尚未设置预算，无法复制`,
    };
  }
  const source = snapshot.monthlyPlans[fromMonth];
  return setMonthlyBudgetPlan(snapshot, toMonth, source.totalBudgetCents, {
    ...source.categoryBudgets,
  });
}

export function addExpense(
  snapshot: StudyBudgetSnapshot,
  input: ExpenseInput,
): BudgetMutationResult<{ expense: ExpenseEntry }> {
  if (snapshot.expenses.length >= MAX_EXPENSES) {
    return {
      ok: false,
      error: `支出记录已达上限（最多 ${MAX_EXPENSES} 条），请先导出备份或清理旧记录`,
    };
  }
  if (!isValidDateIso(input.date)) {
    return { ok: false, error: '支出日期无效，请检查年份与当月天数' };
  }
  if (!isBudgetCategory(input.category)) {
    return { ok: false, error: '支出分类无效' };
  }
  const amountCheck = validatePositiveCents(input.amountCents, '支出金额');
  if (!amountCheck.ok) return amountCheck;
  const titleCheck = validateTitle(input.title, '支出项目');
  if (!titleCheck.ok) return titleCheck;
  const noteCheck = validateNote(input.note);
  if (!noteCheck.ok) return noteCheck;

  let templateId: string | undefined;
  if (input.templateId !== undefined) {
    const tplIdCheck = validateId(input.templateId, '固定模板');
    if (!tplIdCheck.ok) return tplIdCheck;
    templateId = tplIdCheck.value;
  }

  const existingIds = new Set(snapshot.expenses.map((item) => item.id));
  let id = createEntityId('exp');
  while (existingIds.has(id)) {
    id = createEntityId('exp');
  }

  const expense: ExpenseEntry = templateId
    ? {
        id,
        date: input.date,
        category: input.category,
        amountCents: amountCheck.value,
        title: titleCheck.value,
        note: noteCheck.value,
        templateId,
      }
    : {
        id,
        date: input.date,
        category: input.category,
        amountCents: amountCheck.value,
        title: titleCheck.value,
        note: noteCheck.value,
      };

  return {
    ok: true,
    expense,
    snapshot: {
      ...snapshot,
      expenses: [expense, ...snapshot.expenses],
    },
  };
}

export function updateExpense(
  snapshot: StudyBudgetSnapshot,
  expenseId: string,
  input: ExpenseInput,
): BudgetMutationResult<{ expense: ExpenseEntry }> {
  const index = snapshot.expenses.findIndex((item) => item.id === expenseId);
  if (index === -1) {
    return { ok: false, error: '未找到要编辑的支出记录' };
  }
  if (!isValidDateIso(input.date)) {
    return { ok: false, error: '支出日期无效，请检查年份与当月天数' };
  }
  if (!isBudgetCategory(input.category)) {
    return { ok: false, error: '支出分类无效' };
  }
  const amountCheck = validatePositiveCents(input.amountCents, '支出金额');
  if (!amountCheck.ok) return amountCheck;
  const titleCheck = validateTitle(input.title, '支出项目');
  if (!titleCheck.ok) return titleCheck;
  const noteCheck = validateNote(input.note);
  if (!noteCheck.ok) return noteCheck;

  const existing = snapshot.expenses[index];
  const updated: ExpenseEntry = existing.templateId
    ? {
        id: existing.id,
        date: input.date,
        category: input.category,
        amountCents: amountCheck.value,
        title: titleCheck.value,
        note: noteCheck.value,
        templateId: existing.templateId,
      }
    : {
        id: existing.id,
        date: input.date,
        category: input.category,
        amountCents: amountCheck.value,
        title: titleCheck.value,
        note: noteCheck.value,
      };

  const nextExpenses = snapshot.expenses.slice();
  nextExpenses[index] = updated;
  return {
    ok: true,
    expense: updated,
    snapshot: {
      ...snapshot,
      expenses: nextExpenses,
    },
  };
}

export function deleteExpense(
  snapshot: StudyBudgetSnapshot,
  expenseId: string,
): BudgetMutationResult {
  const exists = snapshot.expenses.some((item) => item.id === expenseId);
  if (!exists) {
    return { ok: false, error: '未找到要删除的支出记录' };
  }
  return {
    ok: true,
    snapshot: {
      ...snapshot,
      expenses: snapshot.expenses.filter((item) => item.id !== expenseId),
    },
  };
}

export function addRecurringTemplate(
  snapshot: StudyBudgetSnapshot,
  input: RecurringTemplateInput,
): BudgetMutationResult<{ template: RecurringTemplate }> {
  if (snapshot.templates.length >= MAX_TEMPLATES) {
    return { ok: false, error: `固定支出模板最多保存 ${MAX_TEMPLATES} 个` };
  }
  const titleCheck = validateTitle(input.title, '模板名称');
  if (!titleCheck.ok) return titleCheck;
  if (!isBudgetCategory(input.category)) {
    return { ok: false, error: '模板分类无效' };
  }
  const amountCheck = validatePositiveCents(input.amountCents, '模板金额');
  if (!amountCheck.ok) return amountCheck;
  if (
    !Number.isInteger(input.dayOfMonth) ||
    input.dayOfMonth < 1 ||
    input.dayOfMonth > 31
  ) {
    return { ok: false, error: '默认扣账日必须为 1 至 31 的整数' };
  }
  const noteCheck = validateNote(input.note);
  if (!noteCheck.ok) return noteCheck;

  const existingIds = new Set(snapshot.templates.map((item) => item.id));
  let id = createEntityId('tpl');
  while (existingIds.has(id)) {
    id = createEntityId('tpl');
  }

  const template: RecurringTemplate = {
    id,
    title: titleCheck.value,
    category: input.category,
    amountCents: amountCheck.value,
    dayOfMonth: input.dayOfMonth,
    note: noteCheck.value,
  };

  return {
    ok: true,
    template,
    snapshot: {
      ...snapshot,
      templates: [...snapshot.templates, template],
    },
  };
}

export function updateRecurringTemplate(
  snapshot: StudyBudgetSnapshot,
  templateId: string,
  input: RecurringTemplateInput,
): BudgetMutationResult<{ template: RecurringTemplate }> {
  const index = snapshot.templates.findIndex((item) => item.id === templateId);
  if (index === -1) {
    return { ok: false, error: '未找到要编辑的固定支出模板' };
  }
  const titleCheck = validateTitle(input.title, '模板名称');
  if (!titleCheck.ok) return titleCheck;
  if (!isBudgetCategory(input.category)) {
    return { ok: false, error: '模板分类无效' };
  }
  const amountCheck = validatePositiveCents(input.amountCents, '模板金额');
  if (!amountCheck.ok) return amountCheck;
  if (
    !Number.isInteger(input.dayOfMonth) ||
    input.dayOfMonth < 1 ||
    input.dayOfMonth > 31
  ) {
    return { ok: false, error: '默认扣账日必须为 1 至 31 的整数' };
  }
  const noteCheck = validateNote(input.note);
  if (!noteCheck.ok) return noteCheck;

  const updated: RecurringTemplate = {
    id: snapshot.templates[index].id,
    title: titleCheck.value,
    category: input.category,
    amountCents: amountCheck.value,
    dayOfMonth: input.dayOfMonth,
    note: noteCheck.value,
  };
  const nextTemplates = snapshot.templates.slice();
  nextTemplates[index] = updated;
  return {
    ok: true,
    template: updated,
    snapshot: {
      ...snapshot,
      templates: nextTemplates,
    },
  };
}

export function deleteRecurringTemplate(
  snapshot: StudyBudgetSnapshot,
  templateId: string,
): BudgetMutationResult {
  const exists = snapshot.templates.some((item) => item.id === templateId);
  if (!exists) {
    return { ok: false, error: '未找到要删除的固定支出模板' };
  }
  return {
    ok: true,
    snapshot: {
      ...snapshot,
      templates: snapshot.templates.filter((item) => item.id !== templateId),
    },
  };
}

/**
 * Explicit-click recurring template application.
 * Never invoked automatically by store hydration, month switching, or summaries.
 */
export function applyRecurringTemplate(
  snapshot: StudyBudgetSnapshot,
  templateId: string,
  month: string,
  overrideDateIso?: string,
): BudgetMutationResult<{ expense: ExpenseEntry }> {
  if (!isValidMonthKey(month)) {
    return { ok: false, error: '目标月份无效，应为 YYYY-MM' };
  }
  const template = snapshot.templates.find((item) => item.id === templateId);
  if (!template) {
    return { ok: false, error: '未找到对应的固定支出模板' };
  }
  const date = overrideDateIso ?? clampDayForMonth(month, template.dayOfMonth);
  if (!isValidDateIso(date) || !date.startsWith(`${month}-`)) {
    return { ok: false, error: `入账日期必须属于 ${month}` };
  }
  return addExpense(snapshot, {
    date,
    category: template.category,
    amountCents: template.amountCents,
    title: template.title,
    note: template.note,
    templateId: template.id,
  });
}

export function listMonthExpenses(
  snapshot: StudyBudgetSnapshot,
  month: string,
  categoryFilter?: BudgetCategory | 'all',
): readonly ExpenseEntry[] {
  if (!isValidMonthKey(month)) return [];
  const prefix = `${month}-`;
  return snapshot.expenses
    .filter((entry) => {
      if (!entry.date.startsWith(prefix)) return false;
      if (
        categoryFilter &&
        categoryFilter !== 'all' &&
        entry.category !== categoryFilter
      ) {
        return false;
      }
      return true;
    })
    .slice()
    .sort((left, right) => {
      const dateCmp = right.date.localeCompare(left.date);
      if (dateCmp !== 0) return dateCmp;
      const titleCmp = left.title.localeCompare(right.title, 'zh-CN');
      if (titleCmp !== 0) return titleCmp;
      return left.id.localeCompare(right.id);
    });
}

export function countTemplateApplicationsInMonth(
  snapshot: StudyBudgetSnapshot,
  templateId: string,
  month: string,
): number {
  if (!isValidMonthKey(month)) return 0;
  const prefix = `${month}-`;
  let count = 0;
  for (const entry of snapshot.expenses) {
    if (entry.templateId === templateId && entry.date.startsWith(prefix)) {
      count += 1;
    }
  }
  return count;
}

function classifyBudgetStatus(
  spentCents: number,
  budgetCents: number,
): BudgetStatus {
  if (budgetCents <= 0) return 'unbudgeted';
  if (spentCents > budgetCents) return 'over';
  if (spentCents * 100 >= budgetCents * WATCH_THRESHOLD_PERCENT) return 'watch';
  return 'safe';
}

export function getMonthlyBudgetPlan(
  snapshot: StudyBudgetSnapshot,
  month: string,
): MonthlyBudgetPlan {
  if (isValidMonthKey(month) && Object.hasOwn(snapshot.monthlyPlans, month)) {
    return snapshot.monthlyPlans[month];
  }
  return createEmptyMonthlyPlan(
    isValidMonthKey(month) ? month : getBeijingCurrentMonth(),
  );
}

export function summarizeMonthlyBudget(
  snapshot: StudyBudgetSnapshot,
  month: string,
  todayIso?: string,
): MonthlyBudgetSummary {
  const safeToday =
    todayIso && isValidDateIso(todayIso) ? todayIso : getBeijingToday();
  const safeMonth = isValidMonthKey(month) ? month : safeToday.slice(0, 7);
  const daysInMonth = getDaysInMonth(safeMonth);
  const todayMonth = safeToday.slice(0, 7);

  let monthPhase: MonthPhase;
  let elapsedDays: number;
  let remainingDays: number;

  if (safeMonth < todayMonth) {
    monthPhase = 'past';
    elapsedDays = daysInMonth;
    remainingDays = 0;
  } else if (safeMonth > todayMonth) {
    monthPhase = 'future';
    elapsedDays = 0;
    remainingDays = daysInMonth;
  } else {
    monthPhase = 'current';
    const dayOfToday = Math.min(
      daysInMonth,
      Math.max(1, Number(safeToday.slice(8, 10))),
    );
    elapsedDays = dayOfToday;
    remainingDays = Math.max(1, daysInMonth - dayOfToday + 1);
  }

  const hasConfiguredPlan = Object.hasOwn(snapshot.monthlyPlans, safeMonth);
  const plan = hasConfiguredPlan
    ? snapshot.monthlyPlans[safeMonth]
    : createEmptyMonthlyPlan(safeMonth);
  const monthExpenses = listMonthExpenses(snapshot, safeMonth);

  const spentByCategory: Record<BudgetCategory, number> = {
    餐饮: 0,
    教材与学习: 0,
    考试与报名: 0,
    交通出行: 0,
    日用生活: 0,
    其他: 0,
  };
  const countByCategory: Record<BudgetCategory, number> = {
    餐饮: 0,
    教材与学习: 0,
    考试与报名: 0,
    交通出行: 0,
    日用生活: 0,
    其他: 0,
  };

  let totalSpentCents = 0;
  for (const entry of monthExpenses) {
    totalSpentCents += entry.amountCents;
    spentByCategory[entry.category] += entry.amountCents;
    countByCategory[entry.category] += 1;
  }

  let allocatedCategoryBudgetCents = 0;
  const categories: CategoryBudgetSummary[] = BUDGET_CATEGORIES.map(
    (category) => {
      const budgetCents = plan.categoryBudgets[category];
      allocatedCategoryBudgetCents += budgetCents;
      const spentCents = spentByCategory[category];
      const status = classifyBudgetStatus(spentCents, budgetCents);
      const utilizationPercent =
        budgetCents > 0 ? Math.round((spentCents * 100) / budgetCents) : 0;
      const progressPercent =
        budgetCents > 0 ? Math.min(100, utilizationPercent) : 0;
      const remainingCents = budgetCents > 0 ? budgetCents - spentCents : 0;
      const overspentCents =
        budgetCents > 0 ? Math.max(0, spentCents - budgetCents) : 0;
      return {
        category,
        budgetCents,
        spentCents,
        remainingCents,
        overspentCents,
        expenseCount: countByCategory[category],
        utilizationPercent,
        progressPercent,
        status,
      };
    },
  );

  const totalBudgetCents = plan.totalBudgetCents;
  const unallocatedBudgetCents =
    totalBudgetCents - allocatedCategoryBudgetCents;
  const overallStatus = classifyBudgetStatus(totalSpentCents, totalBudgetCents);
  const utilizationPercent =
    totalBudgetCents > 0
      ? Math.round((totalSpentCents * 100) / totalBudgetCents)
      : 0;
  const progressPercent =
    totalBudgetCents > 0 ? Math.min(100, utilizationPercent) : 0;
  const remainingBudgetCents =
    totalBudgetCents > 0 ? totalBudgetCents - totalSpentCents : 0;
  const overspentCents =
    totalBudgetCents > 0 ? Math.max(0, totalSpentCents - totalBudgetCents) : 0;

  const dailySafeSpendCents =
    remainingDays > 0 && totalBudgetCents > 0 && remainingBudgetCents > 0
      ? Math.floor(remainingBudgetCents / remainingDays)
      : 0;

  const dailyAverageSpentCents =
    elapsedDays > 0 ? Math.round(totalSpentCents / elapsedDays) : 0;

  const projectedMonthEndCents =
    monthPhase === 'current' && elapsedDays > 0
      ? Math.round((totalSpentCents * daysInMonth) / elapsedDays)
      : totalSpentCents;

  const projectedDeltaCents =
    totalBudgetCents > 0 ? totalBudgetCents - projectedMonthEndCents : 0;

  const overBudgetCategories = categories.filter(
    (item) => item.status === 'over',
  );
  const watchCategories = categories.filter((item) => item.status === 'watch');
  const hasOverspendAlert =
    overallStatus === 'over' || overBudgetCategories.length > 0;

  return {
    month: safeMonth,
    todayIso: safeToday,
    monthPhase,
    daysInMonth,
    elapsedDays,
    remainingDays,
    hasConfiguredPlan,
    totalBudgetCents,
    allocatedCategoryBudgetCents,
    unallocatedBudgetCents,
    totalSpentCents,
    remainingBudgetCents,
    overspentCents,
    utilizationPercent,
    progressPercent,
    overallStatus,
    dailySafeSpendCents,
    dailyAverageSpentCents,
    projectedMonthEndCents,
    projectedDeltaCents,
    expenseCount: monthExpenses.length,
    categories,
    overBudgetCategories,
    watchCategories,
    hasOverspendAlert,
  };
}

export function validateStudyBudgetSnapshot(
  input: unknown,
): SnapshotValidationResult {
  if (!isPlainRecord(input)) {
    return { ok: false, error: '预算快照根节点必须是 JSON 对象' };
  }
  if (input.version !== STUDY_BUDGET_SCHEMA_VERSION) {
    return {
      ok: false,
      error: `不支持的快照版本（期望 version = ${STUDY_BUDGET_SCHEMA_VERSION}）`,
    };
  }
  if (!isPlainRecord(input.monthlyPlans)) {
    return { ok: false, error: 'monthlyPlans 必须是按月份索引的对象' };
  }
  if (!Array.isArray(input.expenses)) {
    return { ok: false, error: 'expenses 必须是数组' };
  }
  if (!Array.isArray(input.templates)) {
    return { ok: false, error: 'templates 必须是数组' };
  }

  const planKeys = Object.keys(input.monthlyPlans);
  if (planKeys.length > MAX_MONTHLY_PLANS) {
    return {
      ok: false,
      error: `月度预算计划数量超过上限（最多 ${MAX_MONTHLY_PLANS} 个月）`,
    };
  }

  const normalizedPlans: Record<string, MonthlyBudgetPlan> = {};
  for (const key of planKeys) {
    if (!isValidMonthKey(key)) {
      return { ok: false, error: `月度预算键名无效：${key}` };
    }
    const rawPlan = input.monthlyPlans[key];
    if (!isPlainRecord(rawPlan)) {
      return { ok: false, error: `月份 ${key} 的预算计划格式无效` };
    }
    if (rawPlan.month !== key) {
      return { ok: false, error: `月份 ${key} 的预算计划 month 字段不一致` };
    }
    const totalCheck = validateNonNegativeCents(
      rawPlan.totalBudgetCents,
      `${key} 总预算`,
    );
    if (!totalCheck.ok) return totalCheck;
    const catCheck = validateCategoryBudgetsInput(rawPlan.categoryBudgets);
    if (!catCheck.ok) return { ok: false, error: `${key} ${catCheck.error}` };
    normalizedPlans[key] = {
      month: key,
      totalBudgetCents: totalCheck.value,
      categoryBudgets: catCheck.value,
    };
  }

  if (input.expenses.length > MAX_EXPENSES) {
    return { ok: false, error: `支出记录超过上限（最多 ${MAX_EXPENSES} 条）` };
  }
  const seenExpenseIds = new Set<string>();
  const normalizedExpenses: ExpenseEntry[] = [];
  for (let i = 0; i < input.expenses.length; i += 1) {
    const rawEntry = input.expenses[i];
    if (!isPlainRecord(rawEntry)) {
      return { ok: false, error: `第 ${i + 1} 条支出记录不是对象` };
    }
    const idCheck = validateId(rawEntry.id, `第 ${i + 1} 条支出`);
    if (!idCheck.ok) return idCheck;
    if (seenExpenseIds.has(idCheck.value)) {
      return { ok: false, error: `支出记录存在重复标识：第 ${i + 1} 条` };
    }
    seenExpenseIds.add(idCheck.value);

    if (typeof rawEntry.date !== 'string' || !isValidDateIso(rawEntry.date)) {
      return { ok: false, error: `第 ${i + 1} 条支出日期无效` };
    }
    if (!isBudgetCategory(rawEntry.category)) {
      return { ok: false, error: `第 ${i + 1} 条支出分类无效` };
    }
    const amountCheck = validatePositiveCents(
      rawEntry.amountCents,
      `第 ${i + 1} 条支出金额`,
    );
    if (!amountCheck.ok) return amountCheck;
    const titleCheck = validateTitle(rawEntry.title, `第 ${i + 1} 条支出项目`);
    if (!titleCheck.ok) return titleCheck;
    const noteCheck = validateNote(rawEntry.note);
    if (!noteCheck.ok)
      return { ok: false, error: `第 ${i + 1} 条支出${noteCheck.error}` };

    let templateId: string | undefined;
    if (rawEntry.templateId !== undefined) {
      const tplIdCheck = validateId(
        rawEntry.templateId,
        `第 ${i + 1} 条支出关联模板`,
      );
      if (!tplIdCheck.ok) return tplIdCheck;
      templateId = tplIdCheck.value;
    }

    normalizedExpenses.push(
      templateId
        ? {
            id: idCheck.value,
            date: rawEntry.date,
            category: rawEntry.category,
            amountCents: amountCheck.value,
            title: titleCheck.value,
            note: noteCheck.value,
            templateId,
          }
        : {
            id: idCheck.value,
            date: rawEntry.date,
            category: rawEntry.category,
            amountCents: amountCheck.value,
            title: titleCheck.value,
            note: noteCheck.value,
          },
    );
  }

  if (input.templates.length > MAX_TEMPLATES) {
    return {
      ok: false,
      error: `固定支出模板超过上限（最多 ${MAX_TEMPLATES} 个）`,
    };
  }
  const seenTemplateIds = new Set<string>();
  const normalizedTemplates: RecurringTemplate[] = [];
  for (let i = 0; i < input.templates.length; i += 1) {
    const rawTpl = input.templates[i];
    if (!isPlainRecord(rawTpl)) {
      return { ok: false, error: `第 ${i + 1} 个固定模板不是对象` };
    }
    const idCheck = validateId(rawTpl.id, `第 ${i + 1} 个固定模板`);
    if (!idCheck.ok) return idCheck;
    if (seenTemplateIds.has(idCheck.value)) {
      return { ok: false, error: `固定支出模板存在重复标识：第 ${i + 1} 个` };
    }
    seenTemplateIds.add(idCheck.value);

    const titleCheck = validateTitle(
      rawTpl.title,
      `第 ${i + 1} 个固定模板名称`,
    );
    if (!titleCheck.ok) return titleCheck;
    if (!isBudgetCategory(rawTpl.category)) {
      return { ok: false, error: `第 ${i + 1} 个固定模板分类无效` };
    }
    const amountCheck = validatePositiveCents(
      rawTpl.amountCents,
      `第 ${i + 1} 个固定模板金额`,
    );
    if (!amountCheck.ok) return amountCheck;
    if (
      typeof rawTpl.dayOfMonth !== 'number' ||
      !Number.isInteger(rawTpl.dayOfMonth) ||
      rawTpl.dayOfMonth < 1 ||
      rawTpl.dayOfMonth > 31
    ) {
      return {
        ok: false,
        error: `第 ${i + 1} 个固定模板默认扣账日必须是 1 至 31 的整数`,
      };
    }
    const noteCheck = validateNote(rawTpl.note);
    if (!noteCheck.ok)
      return { ok: false, error: `第 ${i + 1} 个固定模板${noteCheck.error}` };

    normalizedTemplates.push({
      id: idCheck.value,
      title: titleCheck.value,
      category: rawTpl.category,
      amountCents: amountCheck.value,
      dayOfMonth: rawTpl.dayOfMonth,
      note: noteCheck.value,
    });
  }

  return {
    ok: true,
    snapshot: {
      version: STUDY_BUDGET_SCHEMA_VERSION,
      monthlyPlans: normalizedPlans,
      expenses: normalizedExpenses,
      templates: normalizedTemplates,
    },
  };
}

export function serializeStudyBudgetSnapshot(
  snapshot: StudyBudgetSnapshot,
): string {
  return JSON.stringify(snapshot, null, 2);
}

export function parseStudyBudgetImportJson(rawJson: string): ImportParseResult {
  if (typeof rawJson !== 'string' || rawJson.trim() === '') {
    return { ok: false, error: '请先粘贴或选择 JSON 备份内容' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: 'JSON 格式无法解析，请确认备份内容完整' };
  }
  const validated = validateStudyBudgetSnapshot(parsed);
  if (!validated.ok) return validated;

  const { snapshot } = validated;
  const monthSet = new Set<string>(Object.keys(snapshot.monthlyPlans));
  let totalExpenseCents = 0;
  for (const entry of snapshot.expenses) {
    monthSet.add(entry.date.slice(0, 7));
    totalExpenseCents += entry.amountCents;
  }
  const months = Array.from(monthSet).sort();

  return {
    ok: true,
    snapshot,
    preview: {
      monthCount: Object.keys(snapshot.monthlyPlans).length,
      expenseCount: snapshot.expenses.length,
      templateCount: snapshot.templates.length,
      months,
      totalExpenseCents,
    },
  };
}

function escapeMarkdownCell(text: string): string {
  return text
    .replaceAll('\\', '\\\\')
    .replaceAll('|', '\\|')
    .replaceAll('\r', ' ')
    .replaceAll('\n', ' ');
}

export function formatStudyBudgetMarkdown(
  snapshot: StudyBudgetSnapshot,
  month: string,
  todayIso?: string,
): string {
  const summary = summarizeMonthlyBudget(snapshot, month, todayIso);
  const expenses = listMonthExpenses(snapshot, summary.month);

  const lines: string[] = [
    `# 学习与生活费月度预算报告（${summary.month}）`,
    '',
    `- 统计基准日：${summary.todayIso}（当月共 ${summary.daysInMonth} 天）`,
    `- 月度总预算：${summary.totalBudgetCents > 0 ? formatCents(summary.totalBudgetCents) : '未设置'}`,
    `- 本月已支出：${formatCents(summary.totalSpentCents)}（共 ${summary.expenseCount} 笔）`,
  ];

  if (summary.totalBudgetCents > 0) {
    if (summary.overspentCents > 0) {
      lines.push(
        `- 预算状态：${getBudgetStatusLabel(summary.overallStatus)}（已超支 ${formatCents(summary.overspentCents)}，使用率 ${summary.utilizationPercent}%）`,
      );
    } else {
      lines.push(
        `- 剩余预算：${formatCents(summary.remainingBudgetCents)}（使用率 ${summary.utilizationPercent}%，状态：${getBudgetStatusLabel(summary.overallStatus)}）`,
      );
    }
  } else {
    lines.push(`- 预算状态：${getBudgetStatusLabel(summary.overallStatus)}`);
  }

  if (summary.monthPhase === 'current') {
    lines.push(
      `- 日均支出：${formatCents(summary.dailyAverageSpentCents)}/天（已过 ${summary.elapsedDays} 天）；剩余 ${summary.remainingDays} 天日均安全可用：${formatCents(summary.dailySafeSpendCents)}/天`,
    );
    lines.push(
      `- 预计月末总支出：${formatCents(summary.projectedMonthEndCents)}`,
    );
  } else if (summary.monthPhase === 'future') {
    lines.push(
      `- 未来月份尚未开始，全月 ${summary.daysInMonth} 天日均预算额度：${formatCents(summary.dailySafeSpendCents)}/天`,
    );
  } else {
    lines.push(
      `- 历史月份日均支出：${formatCents(summary.dailyAverageSpentCents)}/天`,
    );
  }

  lines.push(
    '',
    '## 分类预算执行',
    '',
    '| 分类 | 预算 | 已支出 | 剩余/超支 | 使用率 | 状态 |',
    '| --- | ---: | ---: | ---: | ---: | --- |',
  );

  for (const cat of summary.categories) {
    const budgetText =
      cat.budgetCents > 0 ? formatCents(cat.budgetCents) : '未设';
    const balanceText =
      cat.budgetCents <= 0
        ? '-'
        : cat.overspentCents > 0
          ? `超支 ${formatCents(cat.overspentCents)}`
          : formatCents(cat.remainingCents);
    const rateText = cat.budgetCents > 0 ? `${cat.utilizationPercent}%` : '-';
    lines.push(
      `| ${escapeMarkdownCell(cat.category)} | ${budgetText} | ${formatCents(cat.spentCents)} | ${balanceText} | ${rateText} | ${getBudgetStatusLabel(cat.status)} |`,
    );
  }

  lines.push('', '## 本月支出明细', '');
  if (expenses.length === 0) {
    lines.push('本月暂无支出记录。');
  } else {
    lines.push(
      '| 日期 | 分类 | 项目 | 金额 | 备注 |',
      '| --- | --- | --- | ---: | --- |',
    );
    for (const entry of expenses) {
      lines.push(
        `| ${entry.date} | ${escapeMarkdownCell(entry.category)} | ${escapeMarkdownCell(entry.title)} | ${formatCents(entry.amountCents)} | ${entry.note ? escapeMarkdownCell(entry.note) : '-'} |`,
      );
    }
  }

  return lines.join('\n');
}

export function formatStudyBudgetAiSummary(
  snapshot: StudyBudgetSnapshot,
  month?: string,
  todayIso?: string,
): string {
  const safeToday =
    todayIso && isValidDateIso(todayIso) ? todayIso : getBeijingToday();
  const targetMonth =
    month && isValidMonthKey(month) ? month : safeToday.slice(0, 7);
  const summary = summarizeMonthlyBudget(snapshot, targetMonth, safeToday);

  if (summary.totalBudgetCents === 0 && summary.expenseCount === 0) {
    return `【学习预算摘要 · ${summary.month}】本月尚未设置预算且暂无支出记录。`;
  }

  const parts: string[] = [`【学习预算摘要 · ${summary.month}】`];
  if (summary.totalBudgetCents > 0) {
    const balancePart =
      summary.overspentCents > 0
        ? `已超支 ${formatCents(summary.overspentCents)}`
        : `剩余 ${formatCents(summary.remainingBudgetCents)}`;
    parts.push(
      `月预算 ${formatCents(summary.totalBudgetCents)}，已支出 ${formatCents(summary.totalSpentCents)}（${summary.utilizationPercent}%，${balancePart}）。`,
    );
  } else {
    parts.push(
      `本月未设总预算，已记录支出 ${formatCents(summary.totalSpentCents)}（共 ${summary.expenseCount} 笔）。`,
    );
  }

  if (summary.monthPhase === 'current') {
    parts.push(
      `剩余 ${summary.remainingDays} 天日均安全可用 ${formatCents(summary.dailySafeSpendCents)}，按当前日均 ${formatCents(summary.dailyAverageSpentCents)} 预计月末支出 ${formatCents(summary.projectedMonthEndCents)}。`,
    );
  }

  if (summary.overBudgetCategories.length > 0) {
    const overList = summary.overBudgetCategories
      .map((cat) => `${cat.category}超支 ${formatCents(cat.overspentCents)}`)
      .join('、');
    parts.push(`超支分类：${overList}。`);
  } else if (summary.watchCategories.length > 0) {
    const watchList = summary.watchCategories
      .map((cat) => `${cat.category}已用 ${cat.utilizationPercent}%`)
      .join('、');
    parts.push(`接近上限分类：${watchList}。`);
  }

  const topCategories = summary.categories
    .filter((cat) => cat.spentCents > 0)
    .slice()
    .sort((left, right) => right.spentCents - left.spentCents)
    .slice(0, 3);
  if (topCategories.length > 0) {
    parts.push(
      `主要支出：${topCategories.map((cat) => `${cat.category} ${formatCents(cat.spentCents)}`).join('，')}。`,
    );
  }

  return parts.join('');
}
