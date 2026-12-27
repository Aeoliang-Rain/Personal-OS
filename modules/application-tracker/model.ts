import { shanghaiClock } from '../../shared/time/clock';

export const APPLICATION_TRACKER_SCHEMA_VERSION = 1 as const;
export const MAX_APPLICATIONS = 200;
export const MAX_CHECKLIST_ITEMS = 15;
export const MAX_ORGANIZATION_LENGTH = 120;
export const MAX_ROLE_LENGTH = 120;
export const MAX_NOTE_LENGTH = 600;
export const MAX_CHECKLIST_LABEL_LENGTH = 60;
export const MAX_ID_LENGTH = 80;
export const MAX_IMPORT_CHARS = 1_000_000;

export const APPLICATION_CATEGORIES = ['实习', '科研进组', '奖学金', '竞赛', '深造'] as const;
export type ApplicationCategory = (typeof APPLICATION_CATEGORIES)[number];

export const APPLICATION_STAGES = [
  '准备材料',
  '已投递',
  '笔试测评',
  '面试中',
  '已录用',
  '已归档',
] as const;
export type ApplicationStage = (typeof APPLICATION_STAGES)[number];

export const DEFAULT_CHECKLIST_PRESETS = ['简历', '成绩单', '推荐信', '作品集'] as const;

export type ChecklistItem = Readonly<{
  id: string;
  label: string;
  done: boolean;
}>;

export type ChecklistItemDraft = Readonly<{
  id?: string;
  label: string;
  done?: boolean;
}>;

export type ApplicationRecord = Readonly<{
  id: string;
  category: ApplicationCategory;
  organization: string;
  role: string;
  stage: ApplicationStage;
  deadlineDate: string | null;
  interviewDate: string | null;
  checklist: readonly ChecklistItem[];
  note: string;
  updatedAt: string;
}>;

export type ApplicationDraft = Readonly<{
  category: ApplicationCategory;
  organization: string;
  role: string;
  stage: ApplicationStage;
  deadlineDate?: string | null;
  interviewDate?: string | null;
  checklist?: readonly ChecklistItemDraft[];
  note?: string;
}>;

export type ApplicationTrackerSnapshot = Readonly<{
  schemaVersion: typeof APPLICATION_TRACKER_SCHEMA_VERSION;
  items: readonly ApplicationRecord[];
}>;

export type ChecklistProgress = Readonly<{
  completed: number;
  total: number;
  percent: number;
}>;

export type UpcomingScheduleEvent = Readonly<{
  kind: 'deadline' | 'interview';
  recordId: string;
  organization: string;
  role: string;
  category: ApplicationCategory;
  stage: ApplicationStage;
  date: string;
  daysRemaining: number;
  overdue: boolean;
}>;

export type ApplicationFunnel = Readonly<{
  submittedCount: number;
  assessmentCount: number;
  interviewCount: number;
  offerCount: number;
  submittedToInterviewRate: number;
  interviewToOfferRate: number;
  submittedToOfferRate: number;
}>;

export type ApplicationTrackerSummary = Readonly<{
  todayDate: string;
  totalCount: number;
  activeCount: number;
  inProgressCount: number;
  archivedCount: number;
  stageCounts: Readonly<Record<ApplicationStage, number>>;
  categoryCounts: Readonly<Record<ApplicationCategory, number>>;
  checklistCompleted: number;
  checklistTotal: number;
  checklistPercent: number;
  funnel: ApplicationFunnel;
  overdueDeadlines: readonly UpcomingScheduleEvent[];
  upcomingDeadlines: readonly UpcomingScheduleEvent[];
  upcomingInterviews: readonly UpcomingScheduleEvent[];
  upcomingEvents: readonly UpcomingScheduleEvent[];
}>;

export type ValidationResult<T> =
  | Readonly<{ ok: true; value: T }>
  | Readonly<{ ok: false; error: string }>;

export type ApplicationFilters = Readonly<{
  category?: ApplicationCategory | '全部';
  stage?: ApplicationStage | '全部';
  query?: string;
}>;

const CALENDAR_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const SAFE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
function hasDisallowedControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if ((code >= 0 && code <= 8) || code === 11 || code === 12 || (code >= 14 && code <= 31) || code === 127) {
      return true;
    }
  }
  return false;
}
const LINE_BREAK_PATTERN = /[\r\n]/;
const LOCAL_DISK_PATH_PATTERNS: readonly RegExp[] = [
  /file:\/\//i,
  /(?:^|[\s"'`([<])([A-Za-z]:[\\/][^\s"'`)\]>]+)/,
  /(?:^|[\s"'`([<])(\\\\[^\s\\"'`)\]>]+\\[^\s"'`)\]>]+)/,
  /(?:^|[\s"'`([<])(~\/[^\s"'`)\]>]+)/,
  /(?:^|[\s"'`([<])(\/(?:Users|home|root|etc|var|tmp|opt|mnt|Volumes|Library|Applications)\/[^\s"'`)\]>]*)/i,
];

const SNAPSHOT_KEYS = new Set(['schemaVersion', 'items']);
const RECORD_KEYS = new Set([
  'id',
  'category',
  'organization',
  'role',
  'stage',
  'deadlineDate',
  'interviewDate',
  'checklist',
  'note',
  'updatedAt',
]);
const CHECKLIST_ITEM_KEYS = new Set(['id', 'label', 'done']);
const DRAFT_KEYS = new Set([
  'category',
  'organization',
  'role',
  'stage',
  'deadlineDate',
  'interviewDate',
  'checklist',
  'note',
]);

const SUBMITTED_STAGES = new Set<ApplicationStage>(['已投递', '笔试测评', '面试中', '已录用']);
const ASSESSMENT_STAGES = new Set<ApplicationStage>(['笔试测评', '面试中', '已录用']);
const INTERVIEW_STAGES = new Set<ApplicationStage>(['面试中', '已录用']);
const IN_PROGRESS_STAGES = new Set<ApplicationStage>(['准备材料', '已投递', '笔试测评', '面试中']);

const NEXT_STAGE_MAP: Readonly<Record<ApplicationStage, ApplicationStage | null>> = {
  准备材料: '已投递',
  已投递: '笔试测评',
  笔试测评: '面试中',
  面试中: '已录用',
  已录用: null,
  已归档: null,
};

let idCounter = 0;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasOnlyAllowedKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) return false;
  }
  return true;
}

export function isApplicationCategory(value: unknown): value is ApplicationCategory {
  return typeof value === 'string' && (APPLICATION_CATEGORIES as readonly string[]).includes(value);
}

export function isApplicationStage(value: unknown): value is ApplicationStage {
  return typeof value === 'string' && (APPLICATION_STAGES as readonly string[]).includes(value);
}

export function getNextApplicationStage(stage: ApplicationStage): ApplicationStage | null {
  return NEXT_STAGE_MAP[stage];
}

export function containsLocalDiskPath(text: string): boolean {
  for (const pattern of LOCAL_DISK_PATH_PATTERNS) {
    if (pattern.test(text)) return true;
  }
  return false;
}

function sanitizeOutputText(text: string): string {
  let cleaned = text.replace(/\r\n?/g, '\n');
  cleaned = cleaned.replace(/file:\/\/[^\s"'`)\]>]+/gi, '[已省略路径]');
  cleaned = cleaned.replace(/(^|[\s"'`([<])([A-Za-z]:[\\/][^\s"'`)\]>]+)/g, '$1[已省略路径]');
  cleaned = cleaned.replace(/(^|[\s"'`([<])(\\\\[^\s\\"'`)\]>]+\\[^\s"'`)\]>]+)/g, '$1[已省略路径]');
  cleaned = cleaned.replace(/(^|[\s"'`([<])(~\/[^\s"'`)\]>]+)/g, '$1[已省略路径]');
  cleaned = cleaned.replace(
    /(^|[\s"'`([<])(\/(?:Users|home|root|etc|var|tmp|opt|mnt|Volumes|Library|Applications)\/[^\s"'`)\]>]*)/gi,
    '$1[已省略路径]',
  );
  return cleaned.trim();
}

export function getBeijingToday(now: Date = new Date()): string {
  return shanghaiClock(now).date;
}

export function isValidCalendarDate(value: string): boolean {
  if (typeof value !== 'string') return false;
  const match = CALENDAR_DATE_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const utc = new Date(Date.UTC(year, month - 1, day));
  return (
    utc.getUTCFullYear() === year &&
    utc.getUTCMonth() === month - 1 &&
    utc.getUTCDate() === day
  );
}

export function dateToUtcDayNumber(dateStr: string): number {
  if (!isValidCalendarDate(dateStr)) {
    throw new Error(`无效的日历日期：${dateStr}`);
  }
  const year = Number(dateStr.slice(0, 4));
  const month = Number(dateStr.slice(5, 7));
  const day = Number(dateStr.slice(8, 10));
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

export function diffCalendarDays(fromDate: string, toDate: string): number {
  return dateToUtcDayNumber(toDate) - dateToUtcDayNumber(fromDate);
}

export function formatCountdownLabel(daysRemaining: number): string {
  if (!Number.isFinite(daysRemaining)) return '日期未知';
  const days = Math.trunc(daysRemaining);
  if (days < 0) return `已逾期 ${Math.abs(days)} 天`;
  if (days === 0) return '今天';
  return `剩余 ${days} 天`;
}

export function generateTrackerId(prefix: 'app' | 'chk' = 'app'): string {
  idCounter += 1;
  const stamp = Date.now().toString(36);
  const rand = Math.floor(Math.random() * 1_679_616)
    .toString(36)
    .padStart(4, '0');
  return `${prefix}-${stamp}-${idCounter.toString(36)}-${rand}`;
}

function validateSafeId(raw: unknown, fieldName: string): ValidationResult<string> {
  if (typeof raw !== 'string') {
    return { ok: false, error: `${fieldName}必须为字符串` };
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_ID_LENGTH || !SAFE_ID_PATTERN.test(trimmed)) {
    return { ok: false, error: `${fieldName}格式无效` };
  }
  return { ok: true, value: trimmed };
}

function validateSingleLineText(
  raw: unknown,
  fieldName: string,
  maxLength: number,
): ValidationResult<string> {
  if (typeof raw !== 'string') {
    return { ok: false, error: `${fieldName}必须为文本` };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: `请填写${fieldName}` };
  }
  if (LINE_BREAK_PATTERN.test(trimmed) || hasDisallowedControlChar(trimmed)) {
    return { ok: false, error: `${fieldName}不能包含换行或控制字符` };
  }
  if (trimmed.length > maxLength) {
    return { ok: false, error: `${fieldName}不能超过 ${maxLength} 个字符` };
  }
  if (containsLocalDiskPath(trimmed)) {
    return { ok: false, error: `${fieldName}仅保存纯文本名称，请勿填写本地文件路径` };
  }
  return { ok: true, value: trimmed };
}

function validateNoteText(raw: unknown): ValidationResult<string> {
  if (raw === undefined || raw === null) {
    return { ok: true, value: '' };
  }
  if (typeof raw !== 'string') {
    return { ok: false, error: '备注必须为纯文本' };
  }
  const normalized = raw.replace(/\r\n?/g, '\n').trim();
  if (hasDisallowedControlChar(normalized)) {
    return { ok: false, error: '备注包含无效控制字符' };
  }
  if (normalized.length > MAX_NOTE_LENGTH) {
    return { ok: false, error: `备注不能超过 ${MAX_NOTE_LENGTH} 个字符` };
  }
  if (containsLocalDiskPath(normalized)) {
    return { ok: false, error: '备注仅保存纯文本，请勿填写本地文件路径' };
  }
  return { ok: true, value: normalized };
}

function validateOptionalDate(raw: unknown, fieldName: string): ValidationResult<string | null> {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: null };
  }
  if (typeof raw !== 'string') {
    return { ok: false, error: `${fieldName}格式应为 YYYY-MM-DD` };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, value: null };
  }
  if (!isValidCalendarDate(trimmed)) {
    return { ok: false, error: `${fieldName}不是有效的公历日期（YYYY-MM-DD）` };
  }
  return { ok: true, value: trimmed };
}

function validateChecklistArray(
  raw: unknown,
  requireExplicitId: boolean,
): ValidationResult<readonly ChecklistItem[]> {
  if (raw === undefined) {
    if (requireExplicitId) {
      return { ok: false, error: '材料清单字段缺失' };
    }
    return { ok: true, value: [] };
  }
  if (!Array.isArray(raw)) {
    return { ok: false, error: '材料清单必须为数组' };
  }
  if (raw.length > MAX_CHECKLIST_ITEMS) {
    return { ok: false, error: `单条申请的材料清单最多 ${MAX_CHECKLIST_ITEMS} 项` };
  }

  const seenIds = new Set<string>();
  const seenLabels = new Set<string>();
  const items: ChecklistItem[] = [];

  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i];
    if (!isPlainObject(entry)) {
      return { ok: false, error: `材料清单第 ${i + 1} 项格式无效` };
    }
    if (!hasOnlyAllowedKeys(entry, CHECKLIST_ITEM_KEYS)) {
      return { ok: false, error: `材料清单第 ${i + 1} 项包含未允许的字段` };
    }

    const labelResult = validateSingleLineText(
      entry.label,
      `材料清单第 ${i + 1} 项`,
      MAX_CHECKLIST_LABEL_LENGTH,
    );
    if (!labelResult.ok) return labelResult;

    const normalizedLabelKey = labelResult.value.toLocaleLowerCase();
    if (seenLabels.has(normalizedLabelKey)) {
      return { ok: false, error: `材料清单中存在重复项：${labelResult.value}` };
    }
    seenLabels.add(normalizedLabelKey);

    let done = false;
    if (entry.done === undefined) {
      if (requireExplicitId) {
        return { ok: false, error: `材料清单第 ${i + 1} 项缺少完成状态` };
      }
    } else if (typeof entry.done !== 'boolean') {
      return { ok: false, error: `材料清单第 ${i + 1} 项完成状态必须为布尔值` };
    } else {
      done = entry.done;
    }

    let id: string;
    if (entry.id !== undefined) {
      const idResult = validateSafeId(entry.id, `材料清单第 ${i + 1} 项编号`);
      if (!idResult.ok) return idResult;
      id = idResult.value;
    } else if (requireExplicitId) {
      return { ok: false, error: `材料清单第 ${i + 1} 项缺少编号` };
    } else {
      id = generateTrackerId('chk');
      while (seenIds.has(id)) {
        id = generateTrackerId('chk');
      }
    }

    if (seenIds.has(id)) {
      return { ok: false, error: `材料清单编号重复：${id}` };
    }
    seenIds.add(id);

    items.push({ id, label: labelResult.value, done });
  }

  return { ok: true, value: items };
}

export type NormalizedApplicationDraft = Readonly<{
  category: ApplicationCategory;
  organization: string;
  role: string;
  stage: ApplicationStage;
  deadlineDate: string | null;
  interviewDate: string | null;
  checklist: readonly ChecklistItem[];
  note: string;
}>;

export function validateApplicationDraft(
  input: unknown,
): ValidationResult<NormalizedApplicationDraft> {
  if (!isPlainObject(input)) {
    return { ok: false, error: '申请信息格式无效' };
  }
  if (!hasOnlyAllowedKeys(input, DRAFT_KEYS)) {
    return { ok: false, error: '申请信息包含未允许的字段' };
  }
  if (!isApplicationCategory(input.category)) {
    return { ok: false, error: '请选择有效的申请分类' };
  }
  if (!isApplicationStage(input.stage)) {
    return { ok: false, error: '请选择有效的申请阶段' };
  }

  const orgResult = validateSingleLineText(input.organization, '机构或项目名称', MAX_ORGANIZATION_LENGTH);
  if (!orgResult.ok) return orgResult;

  const roleResult = validateSingleLineText(input.role, '岗位或赛道方向', MAX_ROLE_LENGTH);
  if (!roleResult.ok) return roleResult;

  const deadlineResult = validateOptionalDate(input.deadlineDate, '截止日期');
  if (!deadlineResult.ok) return deadlineResult;

  const interviewResult = validateOptionalDate(input.interviewDate, '面试日期');
  if (!interviewResult.ok) return interviewResult;

  const checklistResult = validateChecklistArray(input.checklist, false);
  if (!checklistResult.ok) return checklistResult;

  const noteResult = validateNoteText(input.note);
  if (!noteResult.ok) return noteResult;

  return {
    ok: true,
    value: {
      category: input.category,
      organization: orgResult.value,
      role: roleResult.value,
      stage: input.stage,
      deadlineDate: deadlineResult.value,
      interviewDate: interviewResult.value,
      checklist: checklistResult.value,
      note: noteResult.value,
    },
  };
}

export function validateApplicationRecord(input: unknown): ValidationResult<ApplicationRecord> {
  if (!isPlainObject(input)) {
    return { ok: false, error: '申请记录格式无效' };
  }
  if (!hasOnlyAllowedKeys(input, RECORD_KEYS)) {
    return { ok: false, error: '申请记录包含未允许的字段' };
  }

  const idResult = validateSafeId(input.id, '记录编号');
  if (!idResult.ok) return idResult;

  if (!isApplicationCategory(input.category)) {
    return { ok: false, error: '申请分类无效' };
  }
  if (!isApplicationStage(input.stage)) {
    return { ok: false, error: '申请阶段无效' };
  }

  const orgResult = validateSingleLineText(input.organization, '机构或项目名称', MAX_ORGANIZATION_LENGTH);
  if (!orgResult.ok) return orgResult;

  const roleResult = validateSingleLineText(input.role, '岗位或赛道方向', MAX_ROLE_LENGTH);
  if (!roleResult.ok) return roleResult;

  const deadlineResult = validateOptionalDate(input.deadlineDate, '截止日期');
  if (!deadlineResult.ok) return deadlineResult;

  const interviewResult = validateOptionalDate(input.interviewDate, '面试日期');
  if (!interviewResult.ok) return interviewResult;

  const checklistResult = validateChecklistArray(input.checklist, true);
  if (!checklistResult.ok) return checklistResult;

  const noteResult = validateNoteText(input.note);
  if (!noteResult.ok) return noteResult;

  if (typeof input.updatedAt !== 'string' || !isValidCalendarDate(input.updatedAt.trim())) {
    return { ok: false, error: '更新日期无效' };
  }

  return {
    ok: true,
    value: {
      id: idResult.value,
      category: input.category,
      organization: orgResult.value,
      role: roleResult.value,
      stage: input.stage,
      deadlineDate: deadlineResult.value,
      interviewDate: interviewResult.value,
      checklist: checklistResult.value,
      note: noteResult.value,
      updatedAt: input.updatedAt.trim(),
    },
  };
}

export function createApplicationRecord(
  draft: ApplicationDraft,
  options: Readonly<{ id?: string; todayDate?: string; existingCount?: number }> = {},
): ValidationResult<ApplicationRecord> {
  if (typeof options.existingCount === 'number' && options.existingCount >= MAX_APPLICATIONS) {
    return { ok: false, error: `最多保存 ${MAX_APPLICATIONS} 条申请记录` };
  }
  const validated = validateApplicationDraft(draft);
  if (!validated.ok) return validated;

  let id: string;
  if (options.id !== undefined) {
    const idResult = validateSafeId(options.id, '记录编号');
    if (!idResult.ok) return idResult;
    id = idResult.value;
  } else {
    id = generateTrackerId('app');
  }

  const today = options.todayDate ?? getBeijingToday();
  if (!isValidCalendarDate(today)) {
    return { ok: false, error: '当前日期无效' };
  }

  return {
    ok: true,
    value: {
      id,
      ...validated.value,
      updatedAt: today,
    },
  };
}

export function updateApplicationRecord(
  existing: ApplicationRecord,
  draft: ApplicationDraft,
  todayDate: string = getBeijingToday(),
): ValidationResult<ApplicationRecord> {
  if (!isValidCalendarDate(todayDate)) {
    return { ok: false, error: '当前日期无效' };
  }
  const validated = validateApplicationDraft(draft);
  if (!validated.ok) return validated;
  return {
    ok: true,
    value: {
      id: existing.id,
      ...validated.value,
      updatedAt: todayDate,
    },
  };
}

export function advanceApplicationStage(
  record: ApplicationRecord,
  todayDate: string = getBeijingToday(),
): ApplicationRecord {
  const next = getNextApplicationStage(record.stage);
  if (!next) return record;
  return {
    ...record,
    stage: next,
    updatedAt: isValidCalendarDate(todayDate) ? todayDate : record.updatedAt,
  };
}

export function setApplicationStage(
  record: ApplicationRecord,
  stage: ApplicationStage,
  todayDate: string = getBeijingToday(),
): ApplicationRecord {
  if (record.stage === stage) return record;
  return {
    ...record,
    stage,
    updatedAt: isValidCalendarDate(todayDate) ? todayDate : record.updatedAt,
  };
}

export function toggleChecklistItem(
  record: ApplicationRecord,
  checklistItemId: string,
  todayDate: string = getBeijingToday(),
): ApplicationRecord {
  let changed = false;
  const nextChecklist = record.checklist.map(item => {
    if (item.id !== checklistItemId) return item;
    changed = true;
    return { ...item, done: !item.done };
  });
  if (!changed) return record;
  return {
    ...record,
    checklist: nextChecklist,
    updatedAt: isValidCalendarDate(todayDate) ? todayDate : record.updatedAt,
  };
}

export function computeChecklistProgress(checklist: readonly ChecklistItem[]): ChecklistProgress {
  const total = checklist.length;
  if (total === 0) {
    return { completed: 0, total: 0, percent: 0 };
  }
  let completed = 0;
  for (const item of checklist) {
    if (item.done) completed += 1;
  }
  return {
    completed,
    total,
    percent: Math.round((completed / total) * 100),
  };
}

export function filterApplications(
  items: readonly ApplicationRecord[],
  filters: ApplicationFilters,
): readonly ApplicationRecord[] {
  const query = (filters.query ?? '').trim().toLocaleLowerCase();
  return items.filter(item => {
    if (filters.category && filters.category !== '全部' && item.category !== filters.category) {
      return false;
    }
    if (filters.stage && filters.stage !== '全部' && item.stage !== filters.stage) {
      return false;
    }
    if (query) {
      const haystack = `${item.organization} ${item.role} ${item.note} ${item.checklist.map(c => c.label).join(' ')}`.toLocaleLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
}

function safeRatePercent(numerator: number, denominator: number): number {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) {
    return 0;
  }
  const value = Math.round((numerator / denominator) * 1000) / 10;
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.min(100, value);
}

function compareScheduleEvents(a: UpcomingScheduleEvent, b: UpcomingScheduleEvent): number {
  if (a.daysRemaining !== b.daysRemaining) return a.daysRemaining - b.daysRemaining;
  if (a.kind !== b.kind) return a.kind === 'interview' ? -1 : 1;
  const orgCmp = a.organization.localeCompare(b.organization, 'zh-Hans-CN');
  if (orgCmp !== 0) return orgCmp;
  const roleCmp = a.role.localeCompare(b.role, 'zh-Hans-CN');
  if (roleCmp !== 0) return roleCmp;
  return a.recordId.localeCompare(b.recordId);
}

export function summarizeApplications(
  items: readonly ApplicationRecord[],
  todayDate: string = getBeijingToday(),
): ApplicationTrackerSummary {
  if (!isValidCalendarDate(todayDate)) {
    throw new Error(`无效的基准日期：${todayDate}`);
  }

  const stageCounts: Record<ApplicationStage, number> = {
    准备材料: 0,
    已投递: 0,
    笔试测评: 0,
    面试中: 0,
    已录用: 0,
    已归档: 0,
  };
  const categoryCounts: Record<ApplicationCategory, number> = {
    实习: 0,
    科研进组: 0,
    奖学金: 0,
    竞赛: 0,
    深造: 0,
  };

  let activeCount = 0;
  let inProgressCount = 0;
  let archivedCount = 0;
  let checklistCompleted = 0;
  let checklistTotal = 0;
  let submittedCount = 0;
  let assessmentCount = 0;
  let interviewCount = 0;
  let offerCount = 0;

  const overdueDeadlines: UpcomingScheduleEvent[] = [];
  const upcomingDeadlines: UpcomingScheduleEvent[] = [];
  const upcomingInterviews: UpcomingScheduleEvent[] = [];

  for (const item of items) {
    stageCounts[item.stage] += 1;
    categoryCounts[item.category] += 1;

    if (item.stage === '已归档') {
      archivedCount += 1;
    } else {
      activeCount += 1;
    }
    if (IN_PROGRESS_STAGES.has(item.stage)) {
      inProgressCount += 1;
    }
    if (SUBMITTED_STAGES.has(item.stage)) {
      submittedCount += 1;
    }
    if (ASSESSMENT_STAGES.has(item.stage)) {
      assessmentCount += 1;
    }
    if (INTERVIEW_STAGES.has(item.stage)) {
      interviewCount += 1;
    }
    if (item.stage === '已录用') {
      offerCount += 1;
    }

    for (const check of item.checklist) {
      checklistTotal += 1;
      if (check.done) checklistCompleted += 1;
    }

    if (item.stage !== '已归档') {
      if (item.deadlineDate && isValidCalendarDate(item.deadlineDate)) {
        const daysRemaining = diffCalendarDays(todayDate, item.deadlineDate);
        const event: UpcomingScheduleEvent = {
          kind: 'deadline',
          recordId: item.id,
          organization: item.organization,
          role: item.role,
          category: item.category,
          stage: item.stage,
          date: item.deadlineDate,
          daysRemaining,
          overdue: daysRemaining < 0,
        };
        if (daysRemaining < 0) {
          overdueDeadlines.push(event);
        } else {
          upcomingDeadlines.push(event);
        }
      }

      if (item.interviewDate && isValidCalendarDate(item.interviewDate)) {
        const daysRemaining = diffCalendarDays(todayDate, item.interviewDate);
        if (daysRemaining >= 0) {
          upcomingInterviews.push({
            kind: 'interview',
            recordId: item.id,
            organization: item.organization,
            role: item.role,
            category: item.category,
            stage: item.stage,
            date: item.interviewDate,
            daysRemaining,
            overdue: false,
          });
        }
      }
    }
  }

  overdueDeadlines.sort(compareScheduleEvents);
  upcomingDeadlines.sort(compareScheduleEvents);
  upcomingInterviews.sort(compareScheduleEvents);
  const upcomingEvents = [...upcomingDeadlines, ...upcomingInterviews].sort(compareScheduleEvents);

  const checklistPercent =
    checklistTotal === 0 ? 0 : Math.round((checklistCompleted / checklistTotal) * 100);

  return {
    todayDate,
    totalCount: items.length,
    activeCount,
    inProgressCount,
    archivedCount,
    stageCounts,
    categoryCounts,
    checklistCompleted,
    checklistTotal,
    checklistPercent,
    funnel: {
      submittedCount,
      assessmentCount,
      interviewCount,
      offerCount,
      submittedToInterviewRate: safeRatePercent(interviewCount, submittedCount),
      interviewToOfferRate: safeRatePercent(offerCount, interviewCount),
      submittedToOfferRate: safeRatePercent(offerCount, submittedCount),
    },
    overdueDeadlines,
    upcomingDeadlines,
    upcomingInterviews,
    upcomingEvents,
  };
}

export function exportApplicationTrackerJson(items: readonly ApplicationRecord[]): string {
  const snapshot: ApplicationTrackerSnapshot = {
    schemaVersion: APPLICATION_TRACKER_SCHEMA_VERSION,
    items,
  };
  return JSON.stringify(snapshot, null, 2);
}

export function parseApplicationTrackerImport(
  raw: string,
): ValidationResult<ApplicationTrackerSnapshot> {
  if (typeof raw !== 'string') {
    return { ok: false, error: '导入内容必须为 JSON 字符串' };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: '导入内容不能为空' };
  }
  if (trimmed.length > MAX_IMPORT_CHARS) {
    return { ok: false, error: '导入数据体积超出上限' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: 'JSON 格式解析失败，请检查语法' };
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, error: '导入数据根结构必须为 JSON 对象' };
  }
  if (!hasOnlyAllowedKeys(parsed, SNAPSHOT_KEYS)) {
    return { ok: false, error: '导入数据包含未识别的顶层字段' };
  }
  if (parsed.schemaVersion !== APPLICATION_TRACKER_SCHEMA_VERSION) {
    return {
      ok: false,
      error: `不支持的数据版本（仅支持 schemaVersion: ${APPLICATION_TRACKER_SCHEMA_VERSION}）`,
    };
  }
  if (!Array.isArray(parsed.items)) {
    return { ok: false, error: 'items 字段必须为数组' };
  }
  if (parsed.items.length > MAX_APPLICATIONS) {
    return { ok: false, error: `导入记录数超过上限（最多 ${MAX_APPLICATIONS} 条）` };
  }

  const seenIds = new Set<string>();
  const normalizedItems: ApplicationRecord[] = [];

  for (let i = 0; i < parsed.items.length; i += 1) {
    const result = validateApplicationRecord(parsed.items[i]);
    if (!result.ok) {
      return { ok: false, error: `第 ${i + 1} 条记录无效：${result.error}` };
    }
    if (seenIds.has(result.value.id)) {
      return { ok: false, error: `导入数据包含重复的记录编号（第 ${i + 1} 条）` };
    }
    seenIds.add(result.value.id);
    normalizedItems.push(result.value);
  }

  return {
    ok: true,
    value: {
      schemaVersion: APPLICATION_TRACKER_SCHEMA_VERSION,
      items: normalizedItems,
    },
  };
}

export function formatApplicationTrackerMarkdown(
  items: readonly ApplicationRecord[],
  todayDate: string = getBeijingToday(),
): string {
  const summary = summarizeApplications(items, todayDate);
  const lines: string[] = [
    `# 申请投递追踪报告（${summary.todayDate}）`,
    '',
  ];

  if (summary.totalCount === 0) {
    lines.push('当前暂无申请投递记录。');
    return lines.join('\n');
  }

  lines.push('## 总览与转化漏斗');
  lines.push(
    `- 总记录：${summary.totalCount} 条（活跃 ${summary.activeCount} 条，进行中 ${summary.inProgressCount} 条，已归档 ${summary.archivedCount} 条）`,
  );
  lines.push(
    `- 材料清单完成度：${summary.checklistCompleted}/${summary.checklistTotal}（${summary.checklistPercent}%）`,
  );
  lines.push(
    `- 转化漏斗：已投递及以上 ${summary.funnel.submittedCount} → 面试及以上 ${summary.funnel.interviewCount}（${summary.funnel.submittedToInterviewRate}%）→ 已录用 ${summary.funnel.offerCount}（面试转录用 ${summary.funnel.interviewToOfferRate}%，总录用率 ${summary.funnel.submittedToOfferRate}%）`,
  );

  const stageSummaryParts = APPLICATION_STAGES.map(
    stage => `${stage} ${summary.stageCounts[stage]}`,
  );
  lines.push(`- 阶段分布：${stageSummaryParts.join(' · ')}`);

  if (summary.overdueDeadlines.length > 0) {
    lines.push('');
    lines.push('## 已逾期截止');
    for (const event of summary.overdueDeadlines) {
      lines.push(
        `- [${event.category}] ${sanitizeOutputText(event.organization)} · ${sanitizeOutputText(event.role)}（${event.stage}）：截止 ${event.date}（${formatCountdownLabel(event.daysRemaining)}）`,
      );
    }
  }

  if (summary.upcomingEvents.length > 0) {
    lines.push('');
    lines.push('## 近期截止与面试倒计时');
    for (const event of summary.upcomingEvents) {
      const label = event.kind === 'interview' ? '面试' : '截止';
      lines.push(
        `- ${label} ${event.date}（${formatCountdownLabel(event.daysRemaining)}）｜[${event.category}] ${sanitizeOutputText(event.organization)} · ${sanitizeOutputText(event.role)}（${event.stage}）`,
      );
    }
  }

  lines.push('');
  lines.push('## 投递明细');
  for (const item of items) {
    const progress = computeChecklistProgress(item.checklist);
    const meta: string[] = [`阶段：${item.stage}`];
    if (item.deadlineDate) {
      const days = diffCalendarDays(summary.todayDate, item.deadlineDate);
      meta.push(`截止：${item.deadlineDate}（${formatCountdownLabel(days)}）`);
    }
    if (item.interviewDate) {
      const days = diffCalendarDays(summary.todayDate, item.interviewDate);
      meta.push(`面试：${item.interviewDate}（${formatCountdownLabel(days)}）`);
    }
    if (progress.total > 0) {
      meta.push(`材料：${progress.completed}/${progress.total}（${progress.percent}%）`);
    }
    lines.push(
      `- **[${item.category}] ${sanitizeOutputText(item.organization)} · ${sanitizeOutputText(item.role)}**｜${meta.join('｜')}`,
    );
    if (item.checklist.length > 0) {
      const checklistText = item.checklist
        .map(entry => `${entry.done ? '[x]' : '[ ]'} ${sanitizeOutputText(entry.label)}`)
        .join('；');
      lines.push(`  - 材料清单：${checklistText}`);
    }
    if (item.note) {
      lines.push(`  - 备注：${sanitizeOutputText(item.note).replace(/\n+/g, ' / ')}`);
    }
  }

  return lines.join('\n');
}

export function formatApplicationTrackerAiSummary(
  items: readonly ApplicationRecord[],
  todayDate: string = getBeijingToday(),
): string {
  const summary = summarizeApplications(items, todayDate);
  if (summary.totalCount === 0) {
    return `申请投递追踪（截至 ${summary.todayDate}）：当前暂无申请记录。`;
  }

  const parts: string[] = [
    `申请投递追踪（截至 ${summary.todayDate}）：共 ${summary.totalCount} 条（活跃 ${summary.activeCount} 条，已归档 ${summary.archivedCount} 条），材料清单完成度 ${summary.checklistCompleted}/${summary.checklistTotal}（${summary.checklistPercent}%）。`,
    `转化漏斗：已投递及以上 ${summary.funnel.submittedCount} 条，进入面试 ${summary.funnel.interviewCount} 条（${summary.funnel.submittedToInterviewRate}%），已录用 ${summary.funnel.offerCount} 条（面试转录用 ${summary.funnel.interviewToOfferRate}%，总录用率 ${summary.funnel.submittedToOfferRate}%）。`,
  ];

  if (summary.overdueDeadlines.length > 0) {
    const overduePreview = summary.overdueDeadlines
      .slice(0, 2)
      .map(
        event =>
          `${sanitizeOutputText(event.organization)}·${sanitizeOutputText(event.role)}（${event.date}，${formatCountdownLabel(event.daysRemaining)}）`,
      )
      .join('；');
    parts.push(`已逾期截止 ${summary.overdueDeadlines.length} 条：${overduePreview}。`);
  }

  if (summary.upcomingEvents.length > 0) {
    const upcomingPreview = summary.upcomingEvents
      .slice(0, 3)
      .map(event => {
        const label = event.kind === 'interview' ? '面试' : '截止';
        return `${sanitizeOutputText(event.organization)}·${sanitizeOutputText(event.role)}（${label} ${event.date}，${formatCountdownLabel(event.daysRemaining)}）`;
      })
      .join('；');
    parts.push(`近期日程：${upcomingPreview}。`);
  }

  return parts.join('\n');
}
