export const MAX_COURSES = 50;
export const MAX_RUBRIC_ITEMS = 20;
export const MAX_COURSE_NAME_LENGTH = 80;
export const MAX_ITEM_LABEL_LENGTH = 40;
export const MAX_SEMESTER_LENGTH = 40;
export const MAX_NOTE_LENGTH = 500;
export const MAX_ID_LENGTH = 64;
export const MAX_ITEM_SCORE = 1000;
export const WEIGHT_SUM_TOLERANCE = 1e-6;
export const DEFAULT_TARGET_SCORES = [60, 75, 80, 85, 90] as const;

const SCORE_EPSILON = 1e-9;

export type RubricTemplateId = '30-70' | '20-30-50' | '10-30-60' | '40-60';

export type RubricItem = Readonly<{
  id: string;
  label: string;
  weightPct: number;
  maxScore: number;
  score: number | null;
  isFinal?: boolean;
}>;

export type CourseGradeRecord = Readonly<{
  id: string;
  name: string;
  semester?: string;
  targetScore?: number;
  note?: string;
  rubric: readonly RubricItem[];
}>;

export type RubricTemplateItem = Readonly<{
  label: string;
  weightPct: number;
  maxScore: number;
  isFinal?: boolean;
}>;

export type RubricTemplate = Readonly<{
  id: RubricTemplateId;
  name: string;
  shortLabel: string;
  description: string;
  items: readonly RubricTemplateItem[];
}>;

export type TargetLadderStatus = 'achieved' | 'reachable' | 'impossible' | 'invalid_weights';
export type CourseEvaluationStatus = 'invalid_weights' | 'not_started' | 'in_progress' | 'completed';

export type RemainingItemTarget = Readonly<{
  itemId: string;
  label: string;
  weightPct: number;
  maxScore: number;
  requiredScore: number;
}>;

export type TargetLadderEntry = Readonly<{
  targetScore: number;
  label: string;
  status: TargetLadderStatus;
  requiredPctOnRemaining: number | null;
  requiredRawScore: number | null;
  requiredRawMaxScore: number | null;
  requiredRawByItem: readonly RemainingItemTarget[];
  shortfall: number;
}>;

export type CourseRubricEvaluation = Readonly<{
  courseId: string;
  courseName: string;
  status: CourseEvaluationStatus;
  validationError: string | null;
  totalWeightPct: number;
  earnedWeightedScore: number;
  gradedWeightPct: number;
  remainingWeightPct: number;
  guaranteedFloor: number;
  maxCeiling: number;
  finalScore: number | null;
  gradedItemCount: number;
  remainingItemCount: number;
  remainingItems: readonly RubricItem[];
  targetLadder: readonly TargetLadderEntry[];
  personalTarget: TargetLadderEntry | null;
}>;

export type ValidationResult<T> =
  | Readonly<{ ok: true; value: T }>
  | Readonly<{ ok: false; error: string }>;

export type CourseGradesExportEnvelope = Readonly<{
  version: 1;
  kind: 'qishi-course-grades';
  courses: readonly CourseGradeRecord[];
}>;

export type CourseGradesImportPreview = Readonly<{
  courses: readonly CourseGradeRecord[];
  total: number;
  validWeights: number;
  invalidWeights: number;
}>;

export type DashboardCourseHighlight = Readonly<{
  course: CourseGradeRecord;
  evaluation: CourseRubricEvaluation;
  passEntry: TargetLadderEntry;
  focusEntry: TargetLadderEntry;
  urgencyRank: number;
}>;

export type DashboardCourseGradesSummary = Readonly<{
  totalCourses: number;
  inProgressCount: number;
  completedCount: number;
  invalidWeightCount: number;
  guaranteedPassCount: number;
  passAtRiskCount: number;
  highlights: readonly DashboardCourseHighlight[];
}>;

export const RUBRIC_TEMPLATES: readonly RubricTemplate[] = [
  {
    id: '30-70',
    name: '30/70 经典型',
    shortLabel: '平时 30% + 期末 70%',
    description: '常见通识课与基础必修课构成',
    items: [
      { label: '平时成绩', weightPct: 30, maxScore: 100 },
      { label: '期末考试', weightPct: 70, maxScore: 100, isFinal: true },
    ],
  },
  {
    id: '20-30-50',
    name: '20/30/50 期中型',
    shortLabel: '平时 20% + 期中 30% + 期末 50%',
    description: '包含期中考试的专业核心课',
    items: [
      { label: '平时作业', weightPct: 20, maxScore: 100 },
      { label: '期中考试', weightPct: 30, maxScore: 100 },
      { label: '期末考试', weightPct: 50, maxScore: 100, isFinal: true },
    ],
  },
  {
    id: '10-30-60',
    name: '10/30/60 实验型',
    shortLabel: '考勤 10% + 实验 30% + 期末 60%',
    description: '理工科含实验报告与上机考核课程',
    items: [
      { label: '考勤与课堂', weightPct: 10, maxScore: 100 },
      { label: '实验报告', weightPct: 30, maxScore: 100 },
      { label: '期末考试', weightPct: 60, maxScore: 100, isFinal: true },
    ],
  },
  {
    id: '40-60',
    name: '40/60 过程型',
    shortLabel: '平时 40% + 期末 60%',
    description: '平时作业与大作业权重较高的课程',
    items: [
      { label: '平时成绩', weightPct: 40, maxScore: 100 },
      { label: '期末考试', weightPct: 60, maxScore: 100, isFinal: true },
    ],
  },
];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cleanZero(value: number): number {
  return Object.is(value, -0) || Math.abs(value) < 1e-12 ? 0 : value;
}

export function roundScore(value: number, digits = 2): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  return cleanZero(Math.round((value + Number.EPSILON) * factor) / factor);
}

export function formatNumber(value: number, maxDecimals = 1): string {
  if (!Number.isFinite(value)) return '0';
  const rounded = roundScore(value, maxDecimals);
  if (Number.isInteger(rounded)) return String(rounded);
  return rounded.toFixed(maxDecimals).replace(/\.?0+$/, '');
}

export function targetScoreLabel(targetScore: number): string {
  if (targetScore === 60) return '及格';
  if (targetScore === 75) return '良';
  if (targetScore === 80) return '80分档';
  if (targetScore === 85) return '85分档';
  if (targetScore === 90) return '优';
  return '自定义目标';
}

export function getRubricTemplate(templateId: RubricTemplateId): RubricTemplate {
  const found = RUBRIC_TEMPLATES.find((template) => template.id === templateId);
  if (!found) {
    throw new Error(`未知的考核模板：${String(templateId)}`);
  }
  return found;
}

export function createRubricFromTemplate(
  templateId: RubricTemplateId,
  idPrefix = 'item',
): RubricItem[] {
  const template = getRubricTemplate(templateId);
  return template.items.map((item, index) => ({
    id: `${idPrefix}-${index + 1}`,
    label: item.label,
    weightPct: item.weightPct,
    maxScore: item.maxScore,
    score: null,
    ...(item.isFinal ? { isFinal: true } : {}),
  }));
}

export function createCourseFromTemplate(
  templateId: RubricTemplateId,
  name: string,
  options?: Readonly<{
    id?: string;
    semester?: string;
    targetScore?: number;
    note?: string;
  }>,
): CourseGradeRecord {
  const trimmedName = name.trim();
  const id = (options?.id ?? `course-${Date.now().toString(36)}`).trim();
  const semester = options?.semester?.trim();
  const note = options?.note?.trim();
  return {
    id,
    name: trimmedName,
    ...(semester ? { semester } : {}),
    ...(options?.targetScore !== undefined ? { targetScore: options.targetScore } : {}),
    ...(note ? { note } : {}),
    rubric: createRubricFromTemplate(templateId, `${id}-item`),
  };
}

export function validateRubricItem(input: unknown, index = 0): ValidationResult<RubricItem> {
  const prefix = `第 ${index + 1} 项考核`;
  if (!isPlainObject(input)) {
    return { ok: false, error: `${prefix}格式无效，须为对象` };
  }
  if (typeof input.id !== 'string') {
    return { ok: false, error: `${prefix}缺少有效的编号` };
  }
  const id = input.id.trim();
  if (!id || id.length > MAX_ID_LENGTH) {
    return { ok: false, error: `${prefix}编号须为 1–${MAX_ID_LENGTH} 个字符` };
  }
  if (typeof input.label !== 'string') {
    return { ok: false, error: `${prefix}名称须为文本` };
  }
  const label = input.label.trim();
  if (!label || label.length > MAX_ITEM_LABEL_LENGTH) {
    return { ok: false, error: `${prefix}名称须为 1–${MAX_ITEM_LABEL_LENGTH} 个字符` };
  }
  if (
    typeof input.weightPct !== 'number' ||
    !Number.isFinite(input.weightPct) ||
    input.weightPct <= 0 ||
    input.weightPct > 100
  ) {
    return { ok: false, error: `${prefix}「${label}」权重须在 (0, 100] 范围内` };
  }
  if (
    typeof input.maxScore !== 'number' ||
    !Number.isFinite(input.maxScore) ||
    input.maxScore <= 0 ||
    input.maxScore > MAX_ITEM_SCORE
  ) {
    return { ok: false, error: `${prefix}「${label}」满分须在 (0, ${MAX_ITEM_SCORE}] 范围内` };
  }
  if (input.score !== null) {
    if (
      typeof input.score !== 'number' ||
      !Number.isFinite(input.score) ||
      input.score < 0 ||
      input.score > input.maxScore
    ) {
      return {
        ok: false,
        error: `${prefix}「${label}」实得分数须为 null 或在 [0, ${input.maxScore}] 范围内`,
      };
    }
  }
  if (input.isFinal !== undefined && typeof input.isFinal !== 'boolean') {
    return { ok: false, error: `${prefix}「${label}」期末标记须为布尔值` };
  }

  return {
    ok: true,
    value: {
      id,
      label,
      weightPct: input.weightPct,
      maxScore: input.maxScore,
      score: input.score,
      ...(input.isFinal ? { isFinal: true } : {}),
    },
  };
}

export function validateCourseRecord(input: unknown, index = 0): ValidationResult<CourseGradeRecord> {
  const prefix = `第 ${index + 1} 门课程`;
  if (!isPlainObject(input)) {
    return { ok: false, error: `${prefix}格式无效，须为对象` };
  }
  if (typeof input.id !== 'string') {
    return { ok: false, error: `${prefix}缺少有效的编号` };
  }
  const id = input.id.trim();
  if (!id || id.length > MAX_ID_LENGTH) {
    return { ok: false, error: `${prefix}编号须为 1–${MAX_ID_LENGTH} 个字符` };
  }
  if (typeof input.name !== 'string') {
    return { ok: false, error: `${prefix}名称须为文本` };
  }
  const name = input.name.trim();
  if (!name || name.length > MAX_COURSE_NAME_LENGTH) {
    return { ok: false, error: `${prefix}名称须为 1–${MAX_COURSE_NAME_LENGTH} 个字符` };
  }

  let semester: string | undefined;
  if (input.semester !== undefined) {
    if (typeof input.semester !== 'string') {
      return { ok: false, error: `课程「${name}」学期须为文本` };
    }
    const trimmed = input.semester.trim();
    if (trimmed.length > MAX_SEMESTER_LENGTH) {
      return { ok: false, error: `课程「${name}」学期最多 ${MAX_SEMESTER_LENGTH} 个字符` };
    }
    if (trimmed) semester = trimmed;
  }

  let targetScore: number | undefined;
  if (input.targetScore !== undefined) {
    if (
      typeof input.targetScore !== 'number' ||
      !Number.isFinite(input.targetScore) ||
      input.targetScore <= 0 ||
      input.targetScore > 100
    ) {
      return { ok: false, error: `课程「${name}」目标分须在 (0, 100] 范围内` };
    }
    targetScore = input.targetScore;
  }

  let note: string | undefined;
  if (input.note !== undefined) {
    if (typeof input.note !== 'string') {
      return { ok: false, error: `课程「${name}」备注须为文本` };
    }
    const trimmed = input.note.trim();
    if (trimmed.length > MAX_NOTE_LENGTH) {
      return { ok: false, error: `课程「${name}」备注最多 ${MAX_NOTE_LENGTH} 个字符` };
    }
    if (trimmed) note = trimmed;
  }

  if (!Array.isArray(input.rubric)) {
    return { ok: false, error: `课程「${name}」缺少考核项数组` };
  }
  if (input.rubric.length === 0) {
    return { ok: false, error: `课程「${name}」至少需要 1 项考核构成` };
  }
  if (input.rubric.length > MAX_RUBRIC_ITEMS) {
    return { ok: false, error: `课程「${name}」考核项不能超过 ${MAX_RUBRIC_ITEMS} 项` };
  }

  const seenItemIds = new Set<string>();
  const rubric: RubricItem[] = [];
  for (let i = 0; i < input.rubric.length; i++) {
    const validated = validateRubricItem(input.rubric[i], i);
    if (!validated.ok) {
      return { ok: false, error: `课程「${name}」${validated.error}` };
    }
    if (seenItemIds.has(validated.value.id)) {
      return { ok: false, error: `课程「${name}」存在重复的考核项编号：${validated.value.id}` };
    }
    seenItemIds.add(validated.value.id);
    rubric.push(validated.value);
  }

  return {
    ok: true,
    value: {
      id,
      name,
      ...(semester !== undefined ? { semester } : {}),
      ...(targetScore !== undefined ? { targetScore } : {}),
      ...(note !== undefined ? { note } : {}),
      rubric,
    },
  };
}

export function validateCoursesList(input: unknown): ValidationResult<CourseGradeRecord[]> {
  if (!Array.isArray(input)) {
    return { ok: false, error: '课程列表须为数组' };
  }
  if (input.length > MAX_COURSES) {
    return { ok: false, error: `最多支持保存 ${MAX_COURSES} 门课程` };
  }
  const seenIds = new Set<string>();
  const courses: CourseGradeRecord[] = [];
  for (let i = 0; i < input.length; i++) {
    const validated = validateCourseRecord(input[i], i);
    if (!validated.ok) return validated;
    if (seenIds.has(validated.value.id)) {
      return { ok: false, error: `存在重复的课程编号：${validated.value.id}` };
    }
    seenIds.add(validated.value.id);
    courses.push(validated.value);
  }
  return { ok: true, value: courses };
}

function normalizeTargets(customTargets?: readonly number[]): number[] {
  const source = customTargets ?? DEFAULT_TARGET_SCORES;
  const unique = new Set<number>();
  for (const target of source) {
    if (typeof target === 'number' && Number.isFinite(target) && target > 0 && target <= 100) {
      unique.add(cleanZero(target));
    }
  }
  return [...unique].sort((left, right) => left - right);
}

function buildInvalidTargetEntry(targetScore: number): TargetLadderEntry {
  return {
    targetScore,
    label: targetScoreLabel(targetScore),
    status: 'invalid_weights',
    requiredPctOnRemaining: null,
    requiredRawScore: null,
    requiredRawMaxScore: null,
    requiredRawByItem: [],
    shortfall: 0,
  };
}

function evaluateSingleTarget(
  targetScore: number,
  earnedWeightedScore: number,
  remainingWeightPct: number,
  maxCeiling: number,
  remainingItems: readonly RubricItem[],
): TargetLadderEntry {
  const label = targetScoreLabel(targetScore);
  const singleRemaining = remainingItems.length === 1 ? remainingItems[0] : null;

  if (earnedWeightedScore + SCORE_EPSILON >= targetScore) {
    return {
      targetScore,
      label,
      status: 'achieved',
      requiredPctOnRemaining: 0,
      requiredRawScore: singleRemaining ? 0 : remainingItems.length === 0 ? 0 : null,
      requiredRawMaxScore: singleRemaining ? singleRemaining.maxScore : null,
      requiredRawByItem: remainingItems.map((item) => ({
        itemId: item.id,
        label: item.label,
        weightPct: item.weightPct,
        maxScore: item.maxScore,
        requiredScore: 0,
      })),
      shortfall: 0,
    };
  }

  if (remainingWeightPct <= WEIGHT_SUM_TOLERANCE || remainingItems.length === 0) {
    return {
      targetScore,
      label,
      status: 'impossible',
      requiredPctOnRemaining: null,
      requiredRawScore: null,
      requiredRawMaxScore: null,
      requiredRawByItem: [],
      shortfall: roundScore(Math.max(0, targetScore - earnedWeightedScore), 4),
    };
  }

  const neededWeighted = targetScore - earnedWeightedScore;
  const rawRequiredPct = (neededWeighted / remainingWeightPct) * 100;

  if (maxCeiling + SCORE_EPSILON < targetScore) {
    const requiredPct = cleanZero(rawRequiredPct);
    const requiredRawByItem: RemainingItemTarget[] = remainingItems.map((item) => ({
      itemId: item.id,
      label: item.label,
      weightPct: item.weightPct,
      maxScore: item.maxScore,
      requiredScore: cleanZero((requiredPct / 100) * item.maxScore),
    }));
    return {
      targetScore,
      label,
      status: 'impossible',
      requiredPctOnRemaining: requiredPct,
      requiredRawScore: singleRemaining ? cleanZero((requiredPct / 100) * singleRemaining.maxScore) : null,
      requiredRawMaxScore: singleRemaining ? singleRemaining.maxScore : null,
      requiredRawByItem,
      shortfall: roundScore(Math.max(0, targetScore - maxCeiling), 4),
    };
  }

  const clampedPct = cleanZero(Math.min(100, Math.max(0, rawRequiredPct)));
  const requiredRawByItem: RemainingItemTarget[] = remainingItems.map((item) => ({
    itemId: item.id,
    label: item.label,
    weightPct: item.weightPct,
    maxScore: item.maxScore,
    requiredScore: cleanZero((clampedPct / 100) * item.maxScore),
  }));

  return {
    targetScore,
    label,
    status: 'reachable',
    requiredPctOnRemaining: clampedPct,
    requiredRawScore: singleRemaining ? cleanZero((clampedPct / 100) * singleRemaining.maxScore) : null,
    requiredRawMaxScore: singleRemaining ? singleRemaining.maxScore : null,
    requiredRawByItem,
    shortfall: 0,
  };
}

export function evaluateCourseRubric(
  course: CourseGradeRecord,
  customTargets?: readonly number[],
): CourseRubricEvaluation {
  const targets = normalizeTargets(customTargets);
  const personalTargetScore =
    course.targetScore !== undefined &&
    Number.isFinite(course.targetScore) &&
    course.targetScore > 0 &&
    course.targetScore <= 100
      ? course.targetScore
      : null;

  const rubric = Array.isArray(course.rubric) ? course.rubric : [];
  let structuralError: string | null = null;
  if (rubric.length === 0) {
    structuralError = '至少需要 1 项考核构成';
  } else if (rubric.length > MAX_RUBRIC_ITEMS) {
    structuralError = `考核项不能超过 ${MAX_RUBRIC_ITEMS} 项`;
  } else {
    for (let i = 0; i < rubric.length; i++) {
      const checked = validateRubricItem(rubric[i], i);
      if (!checked.ok) {
        structuralError = checked.error;
        break;
      }
    }
  }

  let totalWeightPct = 0;
  let gradedWeightPct = 0;
  let remainingWeightPct = 0;
  let earnedWeightedScore = 0;
  let gradedItemCount = 0;
  const remainingItems: RubricItem[] = [];

  if (!structuralError) {
    for (const item of rubric) {
      totalWeightPct += item.weightPct;
      if (item.score !== null) {
        gradedItemCount += 1;
        gradedWeightPct += item.weightPct;
        earnedWeightedScore += (item.score / item.maxScore) * item.weightPct;
      } else {
        remainingWeightPct += item.weightPct;
        remainingItems.push(item);
      }
    }
  }

  const weightsValid = !structuralError && Math.abs(totalWeightPct - 100) <= WEIGHT_SUM_TOLERANCE;
  const normalizedEarned = cleanZero(earnedWeightedScore);
  const rawCeiling = normalizedEarned + remainingWeightPct;
  const normalizedCeiling =
    weightsValid && Math.abs(rawCeiling - 100) <= WEIGHT_SUM_TOLERANCE
      ? 100
      : cleanZero(rawCeiling);

  if (!weightsValid) {
    const validationError =
      structuralError ??
      `考核权重之和为 ${formatNumber(totalWeightPct, 2)}%，须等于 100%`;
    return {
      courseId: course.id,
      courseName: course.name,
      status: 'invalid_weights',
      validationError,
      totalWeightPct: cleanZero(totalWeightPct),
      earnedWeightedScore: normalizedEarned,
      gradedWeightPct: cleanZero(gradedWeightPct),
      remainingWeightPct: cleanZero(remainingWeightPct),
      guaranteedFloor: normalizedEarned,
      maxCeiling: normalizedCeiling,
      finalScore: null,
      gradedItemCount,
      remainingItemCount: remainingItems.length,
      remainingItems,
      targetLadder: targets.map((target) => buildInvalidTargetEntry(target)),
      personalTarget:
        personalTargetScore !== null ? buildInvalidTargetEntry(personalTargetScore) : null,
    };
  }

  const status: CourseEvaluationStatus =
    remainingItems.length === 0
      ? 'completed'
      : gradedItemCount === 0
        ? 'not_started'
        : 'in_progress';

  const effectiveRemainingWeight = remainingItems.length === 0 ? 0 : cleanZero(remainingWeightPct);
  const targetLadder = targets.map((target) =>
    evaluateSingleTarget(
      target,
      normalizedEarned,
      effectiveRemainingWeight,
      normalizedCeiling,
      remainingItems,
    ),
  );
  const personalTarget =
    personalTargetScore !== null
      ? evaluateSingleTarget(
          personalTargetScore,
          normalizedEarned,
          effectiveRemainingWeight,
          normalizedCeiling,
          remainingItems,
        )
      : null;

  return {
    courseId: course.id,
    courseName: course.name,
    status,
    validationError: null,
    totalWeightPct: cleanZero(totalWeightPct),
    earnedWeightedScore: normalizedEarned,
    gradedWeightPct: cleanZero(gradedWeightPct),
    remainingWeightPct: effectiveRemainingWeight,
    guaranteedFloor: normalizedEarned,
    maxCeiling: normalizedCeiling,
    finalScore: status === 'completed' ? normalizedEarned : null,
    gradedItemCount,
    remainingItemCount: remainingItems.length,
    remainingItems,
    targetLadder,
    personalTarget,
  };
}

export function rubricItemContribution(item: RubricItem): number | null {
  if (item.score === null) return null;
  if (!Number.isFinite(item.score) || !Number.isFinite(item.maxScore) || item.maxScore <= 0) {
    return null;
  }
  return cleanZero((item.score / item.maxScore) * item.weightPct);
}

export function summarizeCoursesForDashboard(
  courses: readonly CourseGradeRecord[],
): DashboardCourseGradesSummary {
  let inProgressCount = 0;
  let completedCount = 0;
  let invalidWeightCount = 0;
  let guaranteedPassCount = 0;
  let passAtRiskCount = 0;
  const highlights: DashboardCourseHighlight[] = [];

  for (const course of courses) {
    const evaluation = evaluateCourseRubric(course);
    if (evaluation.status === 'invalid_weights') {
      invalidWeightCount += 1;
      continue;
    }
    const passEntry =
      evaluation.targetLadder.find((entry) => entry.targetScore === 60) ??
      evaluateSingleTarget(
        60,
        evaluation.earnedWeightedScore,
        evaluation.remainingWeightPct,
        evaluation.maxCeiling,
        evaluation.remainingItems,
      );

    if (passEntry.status === 'achieved') {
      guaranteedPassCount += 1;
    }

    if (evaluation.status === 'completed') {
      completedCount += 1;
      continue;
    }

    inProgressCount += 1;
    const defaultFocus =
      evaluation.personalTarget ??
      (passEntry.status === 'achieved'
        ? evaluation.targetLadder.find((entry) => entry.targetScore === 80) ?? passEntry
        : passEntry);

    if (
      passEntry.status === 'impossible' ||
      (passEntry.status === 'reachable' && (passEntry.requiredPctOnRemaining ?? 0) >= 60)
    ) {
      passAtRiskCount += 1;
    }

    let urgencyRank: number;
    if (passEntry.status === 'impossible') {
      urgencyRank = 1000 + passEntry.shortfall;
    } else if (passEntry.status === 'reachable') {
      urgencyRank = 500 + (passEntry.requiredPctOnRemaining ?? 0);
    } else if (defaultFocus.status === 'impossible') {
      urgencyRank = 300 + defaultFocus.shortfall;
    } else if (defaultFocus.status === 'reachable') {
      urgencyRank = 100 + (defaultFocus.requiredPctOnRemaining ?? 0);
    } else {
      urgencyRank = 0;
    }

    highlights.push({
      course,
      evaluation,
      passEntry,
      focusEntry: defaultFocus,
      urgencyRank,
    });
  }

  highlights.sort((left, right) => {
    if (right.urgencyRank !== left.urgencyRank) return right.urgencyRank - left.urgencyRank;
    return left.course.name.localeCompare(right.course.name, 'zh-CN');
  });

  return {
    totalCourses: courses.length,
    inProgressCount,
    completedCount,
    invalidWeightCount,
    guaranteedPassCount,
    passAtRiskCount,
    highlights,
  };
}

function statusText(status: TargetLadderStatus): string {
  switch (status) {
    case 'achieved':
      return '已达成';
    case 'reachable':
      return '可达';
    case 'impossible':
      return '不可达';
    case 'invalid_weights':
      return '权重无效';
  }
}

function formatEntryRequirementText(entry: TargetLadderEntry): string {
  if (entry.status === 'invalid_weights') return '权重须合计 100%';
  if (entry.status === 'achieved') return '已保底达成';
  if (entry.requiredPctOnRemaining === null) {
    return `已全部出分（差 ${formatNumber(entry.shortfall, 1)} 分）`;
  }
  const pct = `${formatNumber(entry.requiredPctOnRemaining, 1)}%`;
  if (entry.status === 'impossible') {
    return `需 ${pct}（超满分 ${formatNumber(entry.shortfall, 1)} 分）`;
  }
  if (entry.requiredRawScore !== null && entry.requiredRawMaxScore !== null) {
    return `需 ${pct}（${formatNumber(entry.requiredRawScore, 1)}/${formatNumber(entry.requiredRawMaxScore, 1)}）`;
  }
  if (entry.requiredRawByItem.length > 1) {
    const breakdown = entry.requiredRawByItem
      .map(
        (item) =>
          `${item.label} ${formatNumber(item.requiredScore, 1)}/${formatNumber(item.maxScore, 1)}`,
      )
      .join('、');
    return `剩余各项均需 ${pct}（${breakdown}）`;
  }
  return `需 ${pct}`;
}

export function formatCourseGradesMarkdown(courses: readonly CourseGradeRecord[]): string {
  const lines: string[] = ['# 课程平时分与期末保分报告', ''];
  if (courses.length === 0) {
    lines.push('当前暂无课程保分记录。');
    return lines.join('\n');
  }

  const summary = summarizeCoursesForDashboard(courses);
  lines.push(
    `> 共 ${summary.totalCourses} 门课程 · 进行中 ${summary.inProgressCount} 门 · 已出总评 ${summary.completedCount} 门${summary.invalidWeightCount > 0 ? ` · 权重待修正 ${summary.invalidWeightCount} 门` : ''}`,
    '',
  );

  for (const course of courses) {
    const evaluation = evaluateCourseRubric(course);
    const metaParts: string[] = [];
    if (course.semester) metaParts.push(course.semester);
    if (course.targetScore !== undefined) metaParts.push(`个人目标 ${formatNumber(course.targetScore, 1)} 分`);
    lines.push(`## ${course.name}${metaParts.length ? `（${metaParts.join(' · ')}）` : ''}`);
    lines.push('');

    if (evaluation.status === 'invalid_weights') {
      lines.push(`- 状态：权重无效（${evaluation.validationError}）`);
    } else if (evaluation.status === 'completed') {
      lines.push(`- 状态：已全部出分 · 最终总评 **${formatNumber(evaluation.finalScore ?? 0, 2)}** 分`);
    } else {
      lines.push(
        `- 已得加权分 / 保底分：**${formatNumber(evaluation.guaranteedFloor, 2)}** 分（已出分权重 ${formatNumber(evaluation.gradedWeightPct, 1)}%）`,
      );
      lines.push(
        `- 最高上限：**${formatNumber(evaluation.maxCeiling, 2)}** 分（剩余权重 ${formatNumber(evaluation.remainingWeightPct, 1)}%）`,
      );
    }
    if (course.note) {
      lines.push(`- 备注：${course.note}`);
    }
    lines.push('');

    lines.push('| 考核项 | 权重 | 满分 | 实得 | 加权贡献 |');
    lines.push('| --- | ---: | ---: | ---: | ---: |');
    for (const item of course.rubric) {
      const contribution = rubricItemContribution(item);
      const itemTitle = item.isFinal ? `${item.label}（期末）` : item.label;
      lines.push(
        `| ${itemTitle} | ${formatNumber(item.weightPct, 1)}% | ${formatNumber(item.maxScore, 1)} | ${item.score === null ? '待出分' : formatNumber(item.score, 1)} | ${contribution === null ? '—' : formatNumber(contribution, 2)} |`,
      );
    }
    lines.push('');

    const ladderEntries =
      evaluation.personalTarget &&
      !evaluation.targetLadder.some(
        (entry) => entry.targetScore === evaluation.personalTarget?.targetScore,
      )
        ? [...evaluation.targetLadder, evaluation.personalTarget].sort(
            (left, right) => left.targetScore - right.targetScore,
          )
        : evaluation.targetLadder;

    lines.push('| 目标总评 | 状态 | 剩余需达得分率 | 原始分说明 |');
    lines.push('| --- | --- | ---: | --- |');
    for (const entry of ladderEntries) {
      const pctCell =
        entry.requiredPctOnRemaining === null
          ? '—'
          : `${formatNumber(entry.requiredPctOnRemaining, 1)}%`;
      lines.push(
        `| ${formatNumber(entry.targetScore, 1)} 分（${entry.label}） | ${statusText(entry.status)} | ${pctCell} | ${formatEntryRequirementText(entry)} |`,
      );
    }
    lines.push('');
  }

  return lines.join('\n').trimEnd();
}

export function formatCourseGradesAiSummary(courses: readonly CourseGradeRecord[]): string {
  if (courses.length === 0) {
    return '当前还没有录入课程平时分与期末保分计划。可在「课程保分」页面添加课程与考核权重。';
  }

  const summary = summarizeCoursesForDashboard(courses);
  const header = `课程保分摘要（共 ${summary.totalCourses} 门：待考 ${summary.inProgressCount} 门，已出总评 ${summary.completedCount} 门${summary.invalidWeightCount > 0 ? `，权重待修正 ${summary.invalidWeightCount} 门` : ''}）：`;
  const lines = [header];

  for (const item of summary.highlights) {
    const { course, evaluation, passEntry, focusEntry } = item;
    const passPart = `及格(60)${formatEntryRequirementText(passEntry)}`;
    const focusPart =
      focusEntry.targetScore !== 60
        ? `；目标 ${formatNumber(focusEntry.targetScore, 1)} 分${formatEntryRequirementText(focusEntry)}`
        : '';
    lines.push(
      `- ${course.name}：已得 ${formatNumber(evaluation.earnedWeightedScore, 1)} 分（已占 ${formatNumber(evaluation.gradedWeightPct, 1)}%，保底 ${formatNumber(evaluation.guaranteedFloor, 1)} / 上限 ${formatNumber(evaluation.maxCeiling, 1)}），剩余权重 ${formatNumber(evaluation.remainingWeightPct, 1)}%，${passPart}${focusPart}`,
    );
  }

  for (const course of courses) {
    const evaluation = evaluateCourseRubric(course);
    if (evaluation.status === 'completed') {
      lines.push(
        `- ${course.name}：已全部出分，最终总评 ${formatNumber(evaluation.finalScore ?? 0, 1)} 分`,
      );
    } else if (evaluation.status === 'invalid_weights') {
      lines.push(`- ${course.name}：${evaluation.validationError ?? '考核权重待修正'}`);
    }
  }

  return lines.join('\n');
}

export function exportCourseGradesJson(courses: readonly CourseGradeRecord[]): string {
  const payload: CourseGradesExportEnvelope = {
    version: 1,
    kind: 'qishi-course-grades',
    courses,
  };
  return JSON.stringify(payload, null, 2);
}

export function parseCourseGradesImport(rawText: string): ValidationResult<CourseGradesImportPreview> {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    return { ok: false, error: '导入内容为空，请粘贴或选择 JSON 文件' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: 'JSON 解析失败，请检查格式是否完整' };
  }

  let candidateCourses: unknown;
  if (Array.isArray(parsed)) {
    candidateCourses = parsed;
  } else if (isPlainObject(parsed)) {
    if (parsed.version !== undefined && parsed.version !== 1) {
      return { ok: false, error: `不支持的导入版本：${JSON.stringify(parsed.version)}` };
    }
    if (parsed.kind !== undefined && parsed.kind !== 'qishi-course-grades') {
      return { ok: false, error: `导入文件类型不匹配：${JSON.stringify(parsed.kind)}` };
    }
    candidateCourses = parsed.courses;
  } else {
    return { ok: false, error: '导入数据须为课程数组或导出包对象' };
  }

  const validated = validateCoursesList(candidateCourses);
  if (!validated.ok) return validated;

  let validWeights = 0;
  let invalidWeights = 0;
  for (const course of validated.value) {
    const evaluation = evaluateCourseRubric(course);
    if (evaluation.status === 'invalid_weights') invalidWeights += 1;
    else validWeights += 1;
  }

  return {
    ok: true,
    value: {
      courses: validated.value,
      total: validated.value.length,
      validWeights,
      invalidWeights,
    },
  };
}

export function createSampleCourses(): CourseGradeRecord[] {
  return [
    {
      id: 'sample-calculus',
      name: '高等数学（示例）',
      semester: '2026 秋',
      targetScore: 85,
      note: '平时作业已全部批改，期末闭卷满分 100',
      rubric: [
        { id: 'sample-calc-1', label: '平时作业', weightPct: 20, maxScore: 25, score: 22 },
        { id: 'sample-calc-2', label: '期中考试', weightPct: 30, maxScore: 100, score: 78 },
        { id: 'sample-calc-3', label: '期末考试', weightPct: 50, maxScore: 100, score: null, isFinal: true },
      ],
    },
    {
      id: 'sample-ds',
      name: '数据结构与算法（示例）',
      semester: '2026 秋',
      targetScore: 90,
      note: '期末机考满分 150 分',
      rubric: [
        { id: 'sample-ds-1', label: '考勤与课堂', weightPct: 10, maxScore: 10, score: 9.5 },
        { id: 'sample-ds-2', label: '实验报告', weightPct: 30, maxScore: 100, score: 92 },
        { id: 'sample-ds-3', label: '期末考试', weightPct: 60, maxScore: 150, score: null, isFinal: true },
      ],
    },
    {
      id: 'sample-linear',
      name: '线性代数（示例）',
      semester: '2026 秋',
      targetScore: 80,
      rubric: [
        { id: 'sample-la-1', label: '平时成绩', weightPct: 30, maxScore: 100, score: 88 },
        { id: 'sample-la-2', label: '期末考试', weightPct: 70, maxScore: 100, score: 82, isFinal: true },
      ],
    },
  ];
}
