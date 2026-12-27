export type GpaScaleId = 'standard_4' | 'pku_4' | 'scale_43' | 'scale_5';
export type CourseStatus = 'completed' | 'planned';
export type CourseGrading = 'graded' | 'pass_fail';
export type TargetSimulationStatus = 'achieved' | 'feasible' | 'impossible' | 'invalid';

export interface GpaScalePreset {
  readonly label: string;
  readonly targetGpa: number;
}

export interface GpaScaleSpec {
  readonly id: GpaScaleId;
  readonly label: string;
  readonly shortLabel: string;
  readonly maxGpa: number;
  readonly defaultTargetGpa: number;
  readonly formulaHint: string;
  readonly presets: readonly GpaScalePreset[];
}

export interface GpaCourse {
  readonly id: string;
  readonly name: string;
  readonly term: string;
  readonly credits: number;
  readonly score: number;
  readonly status: CourseStatus;
  readonly grading: CourseGrading;
}

export interface GpaCourseInput {
  readonly id?: string;
  readonly name: string;
  readonly term?: string;
  readonly credits: number;
  readonly score: number;
  readonly status: CourseStatus;
  readonly grading: CourseGrading;
}

export interface GpaTargetDraft {
  readonly targetGpa: number;
  readonly remainingCredits: number;
}

export interface GpaPlannerSnapshot {
  readonly version: 1;
  readonly scale: GpaScaleId;
  readonly courses: readonly GpaCourse[];
  readonly target: GpaTargetDraft;
  readonly updatedAt: string;
}

export interface GpaSummary {
  readonly scale: GpaScaleId;
  readonly maxGpa: number;
  readonly confirmedGpa: number | null;
  readonly projectedGpa: number | null;
  readonly gradedCredits: number;
  readonly earnedCredits: number;
  readonly plannedCredits: number;
  readonly plannedGradedCredits: number;
  readonly courseCount: number;
  readonly completedCount: number;
  readonly plannedCount: number;
  readonly weightedAvgScore: number | null;
}

export interface TargetSimulationInput {
  readonly currentGpa: number | null;
  readonly completedGradedCredits: number;
  readonly remainingCredits: number;
  readonly targetGpa: number;
  readonly maxGpa: number;
}

export interface TargetSimulationResult {
  readonly status: TargetSimulationStatus;
  readonly requiredGpa: number | null;
  readonly minPossibleGpa: number | null;
  readonly maxPossibleGpa: number | null;
  readonly alreadyAboveTarget: boolean;
  readonly message: string;
}

export type ValidationResult<T> =
  | Readonly<{ ok: true; value: T }>
  | Readonly<{ ok: false; error: string }>;

export const GPA_SNAPSHOT_VERSION = 1 as const;
export const MAX_GPA_COURSES = 500;
export const MIN_COURSE_CREDITS = 0.5;
export const MAX_COURSE_CREDITS = 30;
export const MIN_COURSE_SCORE = 0;
export const MAX_COURSE_SCORE = 100;
export const PASSING_SCORE = 60;
export const MAX_REMAINING_CREDITS = 300;
export const DEFAULT_REMAINING_CREDITS = 20;

const FLOAT_EPSILON = 1e-9;

export const GPA_SCALES: readonly GpaScaleSpec[] = [
  {
    id: 'standard_4',
    label: '标准 4.0 分段制',
    shortLabel: '标准 4.0',
    maxGpa: 4.0,
    defaultTargetGpa: 3.7,
    formulaHint: '90+→4.0 · 85→3.7 · 82→3.3 · 78→3.0 · 75→2.7 · 72→2.3 · 68→2.0 · 64→1.5 · 60→1.0 · <60→0',
    presets: [
      { label: '保研冲刺 3.85', targetGpa: 3.85 },
      { label: '奖学金线 3.60', targetGpa: 3.6 },
      { label: '稳健线 3.30', targetGpa: 3.3 },
    ],
  },
  {
    id: 'pku_4',
    label: '北大 4.0 连续算法',
    shortLabel: '北大 4.0',
    maxGpa: 4.0,
    defaultTargetGpa: 3.7,
    formulaHint: 'x ≥ 60 时 GPA = 4 - 3 × (100 - x)² / 1600（保留两位小数），<60→0',
    presets: [
      { label: '保研冲刺 3.80', targetGpa: 3.8 },
      { label: '奖学金线 3.60', targetGpa: 3.6 },
      { label: '稳健线 3.30', targetGpa: 3.3 },
    ],
  },
  {
    id: 'scale_43',
    label: '4.3 分段制',
    shortLabel: '4.3 制',
    maxGpa: 4.3,
    defaultTargetGpa: 3.9,
    formulaHint: '95+→4.3 · 90→4.0 · 85→3.7 · 82→3.3 · 78→3.0 · 75→2.7 · 72→2.3 · 68→2.0 · 64→1.5 · 60→1.0',
    presets: [
      { label: '保研冲刺 4.05', targetGpa: 4.05 },
      { label: '奖学金线 3.80', targetGpa: 3.8 },
      { label: '稳健线 3.50', targetGpa: 3.5 },
    ],
  },
  {
    id: 'scale_5',
    label: '5.0 连续算法',
    shortLabel: '5.0 制',
    maxGpa: 5.0,
    defaultTargetGpa: 4.2,
    formulaHint: 'x ≥ 60 时 GPA = (x - 50) / 10（保留两位小数），<60→0',
    presets: [
      { label: '保研冲刺 4.40', targetGpa: 4.4 },
      { label: '奖学金线 4.00', targetGpa: 4.0 },
      { label: '稳健线 3.60', targetGpa: 3.6 },
    ],
  },
] as const;

const SCALE_MAP: ReadonlyMap<GpaScaleId, GpaScaleSpec> = new Map(
  GPA_SCALES.map(spec => [spec.id, spec]),
);

const VALID_SCALES = new Set<string>(GPA_SCALES.map(spec => spec.id));
const VALID_STATUSES = new Set<string>(['completed', 'planned']);
const VALID_GRADINGS = new Set<string>(['graded', 'pass_fail']);

export function round2(value: number): number {
  const scaled = Math.round((value + Math.sign(value) * 1e-12) * 100) / 100;
  return Object.is(scaled, -0) ? 0 : scaled;
}

export function round4(value: number): number {
  const scaled = Math.round((value + Math.sign(value) * 1e-12) * 10000) / 10000;
  return Object.is(scaled, -0) ? 0 : scaled;
}

export function isGpaScaleId(value: unknown): value is GpaScaleId {
  return typeof value === 'string' && VALID_SCALES.has(value);
}

export function getScaleSpec(scale: GpaScaleId): GpaScaleSpec {
  const spec = SCALE_MAP.get(scale);
  if (!spec) {
    throw new RangeError(`不支持的绩点制：${String(scale)}`);
  }
  return spec;
}

export function scoreToGradePoint(score: number, scale: GpaScaleId): number {
  if (typeof score !== 'number' || !Number.isFinite(score) || score < MIN_COURSE_SCORE || score > MAX_COURSE_SCORE) {
    throw new RangeError('成绩必须在 0 到 100 之间');
  }
  if (!isGpaScaleId(scale)) {
    throw new RangeError(`不支持的绩点制：${String(scale)}`);
  }
  if (score < PASSING_SCORE) return 0;

  switch (scale) {
    case 'standard_4': {
      if (score >= 90) return 4.0;
      if (score >= 85) return 3.7;
      if (score >= 82) return 3.3;
      if (score >= 78) return 3.0;
      if (score >= 75) return 2.7;
      if (score >= 72) return 2.3;
      if (score >= 68) return 2.0;
      if (score >= 64) return 1.5;
      return 1.0;
    }
    case 'pku_4': {
      const diff = 100 - score;
      return round2(4 - (3 * diff * diff) / 1600);
    }
    case 'scale_43': {
      if (score >= 95) return 4.3;
      if (score >= 90) return 4.0;
      if (score >= 85) return 3.7;
      if (score >= 82) return 3.3;
      if (score >= 78) return 3.0;
      if (score >= 75) return 2.7;
      if (score >= 72) return 2.3;
      if (score >= 68) return 2.0;
      if (score >= 64) return 1.5;
      return 1.0;
    }
    case 'scale_5': {
      return round2((score - 50) / 10);
    }
  }
}

export function isCoursePassed(course: Pick<GpaCourse, 'score'>): boolean {
  return course.score >= PASSING_SCORE;
}

export function summarizeGpa(courses: readonly GpaCourse[], scale: GpaScaleId): GpaSummary {
  const spec = getScaleSpec(scale);
  let confirmedWeightedPoints = 0;
  let confirmedWeightedScores = 0;
  let gradedCredits = 0;
  let earnedCredits = 0;
  let plannedCredits = 0;
  let plannedGradedCredits = 0;
  let plannedWeightedPoints = 0;
  let completedCount = 0;
  let plannedCount = 0;

  for (const course of courses) {
    if (course.status === 'completed') {
      completedCount += 1;
      if (isCoursePassed(course)) {
        earnedCredits += course.credits;
      }
      if (course.grading === 'graded') {
        const gp = scoreToGradePoint(course.score, scale);
        gradedCredits += course.credits;
        confirmedWeightedPoints += gp * course.credits;
        confirmedWeightedScores += course.score * course.credits;
      }
    } else {
      plannedCount += 1;
      plannedCredits += course.credits;
      if (course.grading === 'graded') {
        const gp = scoreToGradePoint(course.score, scale);
        plannedGradedCredits += course.credits;
        plannedWeightedPoints += gp * course.credits;
      }
    }
  }

  const totalGradedCredits = gradedCredits + plannedGradedCredits;
  const confirmedGpa = gradedCredits > 0 ? round4(confirmedWeightedPoints / gradedCredits) : null;
  const projectedGpa = totalGradedCredits > 0
    ? round4((confirmedWeightedPoints + plannedWeightedPoints) / totalGradedCredits)
    : null;
  const weightedAvgScore = gradedCredits > 0 ? round2(confirmedWeightedScores / gradedCredits) : null;

  return {
    scale,
    maxGpa: spec.maxGpa,
    confirmedGpa,
    projectedGpa,
    gradedCredits: round2(gradedCredits),
    earnedCredits: round2(earnedCredits),
    plannedCredits: round2(plannedCredits),
    plannedGradedCredits: round2(plannedGradedCredits),
    courseCount: courses.length,
    completedCount,
    plannedCount,
    weightedAvgScore,
  };
}

export function simulateTargetGpa(input: TargetSimulationInput): TargetSimulationResult {
  const { currentGpa, completedGradedCredits, remainingCredits, targetGpa, maxGpa } = input;
  const invalid = (message: string): TargetSimulationResult => ({
    status: 'invalid',
    requiredGpa: null,
    minPossibleGpa: null,
    maxPossibleGpa: null,
    alreadyAboveTarget: false,
    message,
  });

  if (!Number.isFinite(maxGpa) || maxGpa <= 0) {
    return invalid('绩点上限必须为大于 0 的有效数值。');
  }
  if (!Number.isFinite(completedGradedCredits) || completedGradedCredits < 0) {
    return invalid('已修计绩点学分不能为负数。');
  }
  if (!Number.isFinite(remainingCredits) || remainingCredits < 0) {
    return invalid('剩余计绩点学分不能为负数。');
  }
  if (!Number.isFinite(targetGpa) || targetGpa < 0 || targetGpa > maxGpa + FLOAT_EPSILON) {
    return invalid(`目标绩点须在 0 到 ${maxGpa.toFixed(2)} 之间。`);
  }
  if (completedGradedCredits === 0 && remainingCredits === 0) {
    return invalid('请先录入已修课程或填写大于 0 的剩余学分。');
  }

  let effectiveCurrentGpa = 0;
  if (completedGradedCredits > 0) {
    if (currentGpa === null || !Number.isFinite(currentGpa) || currentGpa < 0 || currentGpa > maxGpa + FLOAT_EPSILON) {
      return invalid(`当前绩点须在 0 到 ${maxGpa.toFixed(2)} 之间。`);
    }
    effectiveCurrentGpa = currentGpa;
  } else if (currentGpa !== null) {
    if (!Number.isFinite(currentGpa) || currentGpa < 0 || currentGpa > maxGpa + FLOAT_EPSILON) {
      return invalid(`当前绩点须在 0 到 ${maxGpa.toFixed(2)} 之间。`);
    }
    effectiveCurrentGpa = currentGpa;
  }

  const alreadyAboveTarget = completedGradedCredits > 0 && effectiveCurrentGpa + FLOAT_EPSILON >= targetGpa;

  if (remainingCredits === 0) {
    const fixedGpa = round4(effectiveCurrentGpa);
    if (effectiveCurrentGpa + FLOAT_EPSILON >= targetGpa) {
      return {
        status: 'achieved',
        requiredGpa: 0,
        minPossibleGpa: fixedGpa,
        maxPossibleGpa: fixedGpa,
        alreadyAboveTarget: true,
        message: `当前已确认绩点 ${fixedGpa.toFixed(2)} 已达到目标线 ${targetGpa.toFixed(2)}。`,
      };
    }
    return {
      status: 'impossible',
      requiredGpa: null,
      minPossibleGpa: fixedGpa,
      maxPossibleGpa: fixedGpa,
      alreadyAboveTarget: false,
      message: `剩余学分为 0，当前绩点 ${fixedGpa.toFixed(2)} 无法提升至 ${targetGpa.toFixed(2)}。`,
    };
  }

  const totalCredits = completedGradedCredits + remainingCredits;
  const currentPoints = completedGradedCredits * effectiveCurrentGpa;
  const minPossibleGpa = round4(currentPoints / totalCredits);
  const maxPossibleGpa = round4((currentPoints + remainingCredits * maxGpa) / totalCredits);
  const requiredRaw = (targetGpa * totalCredits - currentPoints) / remainingCredits;

  if (requiredRaw <= FLOAT_EPSILON) {
    return {
      status: 'achieved',
      requiredGpa: 0,
      minPossibleGpa,
      maxPossibleGpa,
      alreadyAboveTarget: true,
      message: `目标线 ${targetGpa.toFixed(2)} 已锁定达成，即使剩余 ${round2(remainingCredits)} 学分不计绩点也不会低于目标。`,
    };
  }

  if (requiredRaw > maxGpa + FLOAT_EPSILON) {
    const exactRequired = round4(requiredRaw);
    return {
      status: 'impossible',
      requiredGpa: exactRequired,
      minPossibleGpa,
      maxPossibleGpa,
      alreadyAboveTarget,
      message: `剩余 ${round2(remainingCredits)} 学分需均绩 ${exactRequired.toFixed(2)}，已超出上限 ${maxGpa.toFixed(2)}（最高可达 ${maxPossibleGpa.toFixed(2)}）。`,
    };
  }

  const exactRequired = round4(Math.min(requiredRaw, maxGpa));
  return {
    status: 'feasible',
    requiredGpa: exactRequired,
    minPossibleGpa,
    maxPossibleGpa,
    alreadyAboveTarget,
    message: alreadyAboveTarget
      ? `当前已超过目标线，剩余 ${round2(remainingCredits)} 学分保持均绩 ≥ ${exactRequired.toFixed(2)} 即可稳住 ${targetGpa.toFixed(2)}。`
      : `剩余 ${round2(remainingCredits)} 学分需达到均绩 ${exactRequired.toFixed(2)} / ${maxGpa.toFixed(2)} 方可达成目标。`,
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function validateCourseInput(raw: unknown): ValidationResult<GpaCourseInput> {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: '课程数据必须是对象。' };
  }

  if (raw.id !== undefined) {
    if (typeof raw.id !== 'string') {
      return { ok: false, error: '课程标识必须是字符串。' };
    }
    const id = raw.id.trim();
    if (!id || id.length > 80) {
      return { ok: false, error: '课程标识长度须在 1 到 80 个字符之间。' };
    }
  }

  if (typeof raw.name !== 'string') {
    return { ok: false, error: '请填写课程名称。' };
  }
  const name = raw.name.trim();
  if (!name || name.length > 100) {
    return { ok: false, error: '课程名称不能为空，且不超过 100 个字符。' };
  }

  let term = '';
  if (raw.term !== undefined) {
    if (typeof raw.term !== 'string') {
      return { ok: false, error: '学期必须为文本。' };
    }
    term = raw.term.trim();
    if (term.length > 40) {
      return { ok: false, error: '学期名称不能超过 40 个字符。' };
    }
  }

  if (typeof raw.credits !== 'number' || !Number.isFinite(raw.credits)) {
    return { ok: false, error: '学分必须是有效数字。' };
  }
  if (raw.credits < MIN_COURSE_CREDITS || raw.credits > MAX_COURSE_CREDITS) {
    return { ok: false, error: `学分须在 ${MIN_COURSE_CREDITS} 到 ${MAX_COURSE_CREDITS} 之间。` };
  }

  if (typeof raw.score !== 'number' || !Number.isFinite(raw.score)) {
    return { ok: false, error: '成绩必须是 0 到 100 之间的有效数字。' };
  }
  if (raw.score < MIN_COURSE_SCORE || raw.score > MAX_COURSE_SCORE) {
    return { ok: false, error: `成绩须在 ${MIN_COURSE_SCORE} 到 ${MAX_COURSE_SCORE} 之间。` };
  }

  if (typeof raw.status !== 'string' || !VALID_STATUSES.has(raw.status)) {
    return { ok: false, error: '课程状态仅支持已确认（completed）或模拟（planned）。' };
  }

  if (typeof raw.grading !== 'string' || !VALID_GRADINGS.has(raw.grading)) {
    return { ok: false, error: '评分方式仅支持计绩点（graded）或通过/不通过（pass_fail）。' };
  }

  return {
    ok: true,
    value: {
      ...(typeof raw.id === 'string' ? { id: raw.id.trim() } : {}),
      name,
      term,
      credits: round2(raw.credits),
      score: round2(raw.score),
      status: raw.status as CourseStatus,
      grading: raw.grading as CourseGrading,
    },
  };
}

export function createDefaultSnapshot(scale: GpaScaleId = 'standard_4'): GpaPlannerSnapshot {
  const spec = getScaleSpec(scale);
  return {
    version: GPA_SNAPSHOT_VERSION,
    scale,
    courses: [],
    target: {
      targetGpa: spec.defaultTargetGpa,
      remainingCredits: DEFAULT_REMAINING_CREDITS,
    },
    updatedAt: '',
  };
}

export function validateGpaSnapshot(raw: unknown): ValidationResult<GpaPlannerSnapshot> {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: '快照必须是 JSON 对象。' };
  }

  if (raw.version !== GPA_SNAPSHOT_VERSION) {
    return { ok: false, error: `不支持的快照版本：${String(raw.version)}（仅支持版本 ${GPA_SNAPSHOT_VERSION}）。` };
  }

  if (!isGpaScaleId(raw.scale)) {
    return { ok: false, error: `无效的绩点制：${String(raw.scale)}。` };
  }
  const spec = getScaleSpec(raw.scale);

  if (!Array.isArray(raw.courses)) {
    return { ok: false, error: '快照中的课程列表必须为数组。' };
  }
  if (raw.courses.length > MAX_GPA_COURSES) {
    return { ok: false, error: `课程数量不能超过 ${MAX_GPA_COURSES} 门。` };
  }

  const seenIds = new Set<string>();
  const courses: GpaCourse[] = [];
  for (let index = 0; index < raw.courses.length; index += 1) {
    const item = raw.courses[index];
    const validated = validateCourseInput(item);
    if (!validated.ok) {
      return { ok: false, error: `第 ${index + 1} 门课程无效：${validated.error}` };
    }
    if (!validated.value.id) {
      return { ok: false, error: `第 ${index + 1} 门课程缺少唯一标识 id。` };
    }
    if (seenIds.has(validated.value.id)) {
      return { ok: false, error: `课程标识重复：${validated.value.id}。` };
    }
    seenIds.add(validated.value.id);
    courses.push({
      id: validated.value.id,
      name: validated.value.name,
      term: validated.value.term ?? '',
      credits: validated.value.credits,
      score: validated.value.score,
      status: validated.value.status,
      grading: validated.value.grading,
    });
  }

  let target: GpaTargetDraft = {
    targetGpa: spec.defaultTargetGpa,
    remainingCredits: DEFAULT_REMAINING_CREDITS,
  };
  if (raw.target !== undefined) {
    if (!isPlainRecord(raw.target)) {
      return { ok: false, error: '目标绩点配置必须为对象。' };
    }
    const { targetGpa, remainingCredits } = raw.target;
    if (typeof targetGpa !== 'number' || !Number.isFinite(targetGpa) || targetGpa < 0 || targetGpa > spec.maxGpa + FLOAT_EPSILON) {
      return { ok: false, error: `目标绩点须在 0 到 ${spec.maxGpa.toFixed(2)} 之间。` };
    }
    if (typeof remainingCredits !== 'number' || !Number.isFinite(remainingCredits) || remainingCredits < 0 || remainingCredits > MAX_REMAINING_CREDITS) {
      return { ok: false, error: `剩余学分须在 0 到 ${MAX_REMAINING_CREDITS} 之间。` };
    }
    target = {
      targetGpa: round2(Math.min(targetGpa, spec.maxGpa)),
      remainingCredits: round2(remainingCredits),
    };
  }

  let updatedAt = '';
  if (raw.updatedAt !== undefined) {
    if (typeof raw.updatedAt !== 'string' || raw.updatedAt.length > 64) {
      return { ok: false, error: '更新时间字段无效。' };
    }
    updatedAt = raw.updatedAt;
  }

  return {
    ok: true,
    value: {
      version: GPA_SNAPSHOT_VERSION,
      scale: raw.scale,
      courses,
      target,
      updatedAt,
    },
  };
}

export function formatGpaSummaryText(snapshot: GpaPlannerSnapshot): string {
  const spec = getScaleSpec(snapshot.scale);
  const summary = summarizeGpa(snapshot.courses, snapshot.scale);

  if (summary.courseCount === 0) {
    return `学分绩点摘要（${spec.label}）：暂未录入课程成绩。`;
  }

  const parts: string[] = [];
  if (summary.confirmedGpa !== null) {
    parts.push(`已确认绩点 ${summary.confirmedGpa.toFixed(2)} / ${spec.maxGpa.toFixed(1)}`);
  } else {
    parts.push('暂无已确认计绩点课程');
  }

  parts.push(`已获学分 ${summary.earnedCredits.toFixed(1)}（计绩点 ${summary.gradedCredits.toFixed(1)} 学分）`);

  if (summary.weightedAvgScore !== null) {
    parts.push(`加权均分 ${summary.weightedAvgScore.toFixed(1)}`);
  }

  if (summary.plannedCount > 0) {
    const projectedLabel = summary.projectedGpa !== null ? `${summary.projectedGpa.toFixed(2)} / ${spec.maxGpa.toFixed(1)}` : '—';
    parts.push(`含 ${summary.plannedCount} 门模拟课程（${summary.plannedCredits.toFixed(1)} 学分）预估绩点 ${projectedLabel}`);
  }

  const sim = simulateTargetGpa({
    currentGpa: summary.confirmedGpa,
    completedGradedCredits: summary.gradedCredits,
    remainingCredits: snapshot.target.remainingCredits,
    targetGpa: snapshot.target.targetGpa,
    maxGpa: spec.maxGpa,
  });

  if (sim.status === 'achieved') {
    parts.push(`目标线 ${snapshot.target.targetGpa.toFixed(2)} 已达成`);
  } else if (sim.status === 'feasible' && sim.requiredGpa !== null) {
    parts.push(`目标线 ${snapshot.target.targetGpa.toFixed(2)}（剩余 ${snapshot.target.remainingCredits.toFixed(1)} 学分）需均绩 ${sim.requiredGpa.toFixed(2)}`);
  } else if (sim.status === 'impossible') {
    parts.push(`目标线 ${snapshot.target.targetGpa.toFixed(2)}（剩余 ${snapshot.target.remainingCredits.toFixed(1)} 学分）超出上限，最高可达 ${sim.maxPossibleGpa?.toFixed(2) ?? '—'}`);
  }

  return `学分绩点摘要（${spec.label}，共 ${summary.courseCount} 门课）：${parts.join('；')}。`;
}

export function createSyntheticSampleCourses(): readonly GpaCourse[] {
  return [
    {
      id: 'sample-calculus',
      name: '高等数学（合成示例）',
      term: '2025-2026 秋',
      credits: 4,
      score: 91,
      status: 'completed',
      grading: 'graded',
    },
    {
      id: 'sample-ds',
      name: '数据结构与算法（合成示例）',
      term: '2025-2026 秋',
      credits: 3.5,
      score: 86,
      status: 'completed',
      grading: 'graded',
    },
    {
      id: 'sample-pe',
      name: '大学体育（合成示例）',
      term: '2025-2026 秋',
      credits: 1,
      score: 85,
      status: 'completed',
      grading: 'pass_fail',
    },
    {
      id: 'sample-ml',
      name: '机器学习导论（模拟课程）',
      term: '2025-2026 春',
      credits: 3,
      score: 93,
      status: 'planned',
      grading: 'graded',
    },
  ];
}
