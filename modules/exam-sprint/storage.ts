import {
  advanceChapterReview,
  buildChapterCheckpoints,
  getBeijingTodayIso,
  isReviewDifficulty,
  isValidIsoDate,
  undoChapterReview,
  type ExamChapter,
  type ExamPlan,
  type ReviewDifficulty,
  type ReviewHistoryEntry,
} from './scheduler';

export const EXAM_SPRINT_STORAGE_KEY = 'qishi-standalone-exam-sprint-v1';
export const EXAM_SPRINT_SCHEMA_VERSION = 1;
export const MAX_EXAMS = 50;
export const MAX_CHAPTERS_PER_EXAM = 100;
export const MAX_TITLE_LENGTH = 80;
export const MAX_SUBJECT_LENGTH = 40;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type StorageStatus =
  | 'ready'
  | 'corrupt'
  | 'storage-unavailable'
  | 'quota-exceeded'
  | 'write-error';

export interface ExamSprintSnapshot {
  readonly version: number;
  readonly exams: readonly ExamPlan[];
  readonly status: StorageStatus;
  readonly error: string | null;
  readonly hasCorruptRawBackup: boolean;
}

export type MutationResult<T = ExamSprintSnapshot> =
  | Readonly<{ ok: true; snapshot: T }>
  | Readonly<{ ok: false; error: string; snapshot: ExamSprintSnapshot }>;

export interface AddExamInput {
  readonly title: string;
  readonly subject?: string;
  readonly examDate: string;
}

export interface AddChapterInput {
  readonly title: string;
  readonly difficulty: ReviewDifficulty;
  readonly startDate?: string;
}

export type ImportPreviewResult =
  | Readonly<{
      ok: true;
      exams: readonly ExamPlan[];
      examCount: number;
      chapterCount: number;
      totalCheckpoints: number;
      completedCheckpoints: number;
    }>
  | Readonly<{ ok: false; error: string }>;

export interface ExamSprintStore {
  readonly getSnapshot: () => ExamSprintSnapshot;
  readonly getServerSnapshot: () => ExamSprintSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSubscriberCount: () => number;
  readonly reload: () => ExamSprintSnapshot;
  readonly readRawStorage: () => string | null;
  readonly addExam: (input: AddExamInput) => MutationResult;
  readonly deleteExam: (examId: string) => MutationResult;
  readonly addChapter: (examId: string, input: AddChapterInput) => MutationResult;
  readonly deleteChapter: (examId: string, chapterId: string) => MutationResult;
  readonly advanceChapter: (examId: string, chapterId: string, todayIso?: string) => MutationResult;
  readonly undoChapter: (examId: string, chapterId: string) => MutationResult;
  readonly applyImport: (exams: readonly ExamPlan[]) => MutationResult;
  readonly resetAll: () => MutationResult;
}

const SERVER_SNAPSHOT: ExamSprintSnapshot = Object.freeze({
  version: EXAM_SPRINT_SCHEMA_VERSION,
  exams: Object.freeze([]),
  status: 'ready',
  error: null,
  hasCorruptRawBackup: false,
});

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function classifyStorageError(error: unknown): { status: StorageStatus; message: string } {
  const name = error instanceof Error ? error.name : '';
  const rawMessage = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  if (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    /quota/i.test(rawMessage)
  ) {
    return {
      status: 'quota-exceeded',
      message: '浏览器本地存储空间不足，本次修改未能保存，请先导出备份或清理部分考试后重试。',
    };
  }
  if (name === 'SecurityError' || /security|denied|access/i.test(rawMessage)) {
    return {
      status: 'storage-unavailable',
      message: '当前浏览器环境限制了本地存储访问，考前冲刺数据无法持久化。',
    };
  }
  return {
    status: 'write-error',
    message: '本地存储读写失败，本次修改未写入持久层。',
  };
}

function resolveDefaultStorage(): { storage: StorageLike | null; unavailableError: string | null } {
  try {
    if (typeof globalThis === 'undefined' || !('localStorage' in globalThis)) {
      return { storage: null, unavailableError: null };
    }
    const candidate = globalThis.localStorage;
    if (
      !candidate ||
      typeof candidate.getItem !== 'function' ||
      typeof candidate.setItem !== 'function' ||
      typeof candidate.removeItem !== 'function'
    ) {
      return { storage: null, unavailableError: null };
    }
    return { storage: candidate, unavailableError: null };
  } catch (error) {
    return { storage: null, unavailableError: classifyStorageError(error).message };
  }
}

let idSequence = 0;

function generateId(prefix: string): string {
  idSequence += 1;
  try {
    if (typeof globalThis !== 'undefined' && 'crypto' in globalThis) {
      const webCrypto = globalThis.crypto;
      if (webCrypto && typeof webCrypto.randomUUID === 'function') {
        return `${prefix}-${webCrypto.randomUUID()}`;
      }
    }
  } catch {
    // Fall through to deterministic-safe timestamp + random suffix.
  }
  const timePart = Date.now().toString(36);
  const randPart = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${timePart}-${idSequence.toString(36)}-${randPart}`;
}

function validateHistoryEntry(
  raw: unknown,
  checkpoints: readonly string[],
): { ok: true; entry: ReviewHistoryEntry } | { ok: false; error: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, error: '复习历史记录必须是对象' };
  }
  const stage = raw.completedStage;
  if (typeof stage !== 'number' || !Number.isInteger(stage) || stage < 0 || stage >= checkpoints.length) {
    return { ok: false, error: '复习历史记录的轮次索引越界' };
  }
  if (!isValidIsoDate(raw.checkpointDate)) {
    return { ok: false, error: '复习历史记录缺少有效计划日期' };
  }
  if (!isValidIsoDate(raw.completedAt)) {
    return { ok: false, error: '复习历史记录缺少有效完成日期' };
  }
  return {
    ok: true,
    entry: {
      completedStage: stage,
      checkpointDate: raw.checkpointDate,
      completedAt: raw.completedAt,
    },
  };
}

function validateChapter(
  raw: unknown,
  examDate: string,
  seenIds: Set<string>,
): { ok: true; chapter: ExamChapter } | { ok: false; error: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, error: '章节条目格式无效' };
  }
  if (typeof raw.id !== 'string' || !raw.id.trim()) {
    return { ok: false, error: '章节缺少有效 ID' };
  }
  const id = raw.id.trim();
  if (seenIds.has(id)) {
    return { ok: false, error: `章节 ID 重复：${id}` };
  }
  seenIds.add(id);

  if (typeof raw.title !== 'string' || !raw.title.trim()) {
    return { ok: false, error: '章节名称不能为空' };
  }
  const title = raw.title.trim();
  if (title.length > MAX_TITLE_LENGTH) {
    return { ok: false, error: `章节名称不能超过 ${MAX_TITLE_LENGTH} 个字符` };
  }
  if (!isReviewDifficulty(raw.difficulty)) {
    return { ok: false, error: `章节难度无效：${String(raw.difficulty)}` };
  }
  if (!isValidIsoDate(raw.startDate)) {
    return { ok: false, error: `章节「${title}」缺少有效开始日期` };
  }
  if (!Array.isArray(raw.checkpoints)) {
    return { ok: false, error: `章节「${title}」缺少检查点列表` };
  }

  const checkpoints: string[] = [];
  let previousDate = '';
  for (const item of raw.checkpoints) {
    if (!isValidIsoDate(item)) {
      return { ok: false, error: `章节「${title}」包含无效复习日期` };
    }
    if (item >= examDate) {
      return { ok: false, error: `章节「${title}」的复习日期必须严格早于考试日期` };
    }
    if (previousDate && item <= previousDate) {
      return { ok: false, error: `章节「${title}」的复习日期必须严格递增且不重复` };
    }
    previousDate = item;
    checkpoints.push(item);
  }

  const stage = raw.completedStage;
  if (typeof stage !== 'number' || !Number.isInteger(stage) || stage < 0 || stage > checkpoints.length) {
    return { ok: false, error: `章节「${title}」的已完成轮次无效` };
  }

  const rawHistory = raw.history === undefined ? [] : raw.history;
  if (!Array.isArray(rawHistory)) {
    return { ok: false, error: `章节「${title}」的复习历史格式无效` };
  }
  if (rawHistory.length > checkpoints.length) {
    return { ok: false, error: `章节「${title}」的复习历史条数超出检查点总数` };
  }

  const history: ReviewHistoryEntry[] = [];
  for (const entryRaw of rawHistory) {
    const parsedEntry = validateHistoryEntry(entryRaw, checkpoints);
    if (!parsedEntry.ok) return parsedEntry;
    history.push(parsedEntry.entry);
  }

  return {
    ok: true,
    chapter: {
      id,
      title,
      difficulty: raw.difficulty,
      startDate: raw.startDate,
      checkpoints,
      completedStage: stage,
      history,
    },
  };
}

export function validateExamSprintPayload(
  raw: unknown,
): { ok: true; exams: ExamPlan[] } | { ok: false; error: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, error: '数据根节点必须是 JSON 对象' };
  }
  if (raw.version !== EXAM_SPRINT_SCHEMA_VERSION) {
    return { ok: false, error: `不支持的数据版本：${String(raw.version)}` };
  }
  if (!Array.isArray(raw.exams)) {
    return { ok: false, error: '缺少有效的 exams 数组' };
  }
  if (raw.exams.length > MAX_EXAMS) {
    return { ok: false, error: `考试数量超过上限（最多 ${MAX_EXAMS} 场）` };
  }

  const exams: ExamPlan[] = [];
  const seenExamIds = new Set<string>();
  for (const examRaw of raw.exams) {
    if (!isPlainObject(examRaw)) {
      return { ok: false, error: '考试条目格式无效' };
    }
    if (typeof examRaw.id !== 'string' || !examRaw.id.trim()) {
      return { ok: false, error: '考试缺少有效 ID' };
    }
    const id = examRaw.id.trim();
    if (seenExamIds.has(id)) {
      return { ok: false, error: `考试 ID 重复：${id}` };
    }
    seenExamIds.add(id);

    if (typeof examRaw.title !== 'string' || !examRaw.title.trim()) {
      return { ok: false, error: '考试名称不能为空' };
    }
    const title = examRaw.title.trim();
    if (title.length > MAX_TITLE_LENGTH) {
      return { ok: false, error: `考试名称不能超过 ${MAX_TITLE_LENGTH} 个字符` };
    }

    const subjectRaw = examRaw.subject === undefined ? '' : examRaw.subject;
    if (typeof subjectRaw !== 'string') {
      return { ok: false, error: `考试「${title}」的科目字段无效` };
    }
    const subject = subjectRaw.trim();
    if (subject.length > MAX_SUBJECT_LENGTH) {
      return { ok: false, error: `科目名称不能超过 ${MAX_SUBJECT_LENGTH} 个字符` };
    }

    if (!isValidIsoDate(examRaw.examDate)) {
      return { ok: false, error: `考试「${title}」缺少有效考试日期（YYYY-MM-DD）` };
    }
    if (!isValidIsoDate(examRaw.createdAt)) {
      return { ok: false, error: `考试「${title}」缺少有效创建日期（YYYY-MM-DD）` };
    }
    if (!Array.isArray(examRaw.chapters)) {
      return { ok: false, error: `考试「${title}」缺少 chapters 数组` };
    }
    if (examRaw.chapters.length > MAX_CHAPTERS_PER_EXAM) {
      return {
        ok: false,
        error: `考试「${title}」章节数超过上限（最多 ${MAX_CHAPTERS_PER_EXAM} 章）`,
      };
    }

    const chapters: ExamChapter[] = [];
    const seenChapterIds = new Set<string>();
    for (const chapterRaw of examRaw.chapters) {
      const parsedChapter = validateChapter(chapterRaw, examRaw.examDate, seenChapterIds);
      if (!parsedChapter.ok) return parsedChapter;
      chapters.push(parsedChapter.chapter);
    }

    exams.push({
      id,
      title,
      subject,
      examDate: examRaw.examDate,
      createdAt: examRaw.createdAt,
      chapters,
    });
  }

  return { ok: true, exams };
}

export function exportExamSprintJson(
  exams: readonly ExamPlan[],
  todayIso: string = getBeijingTodayIso(),
): string {
  return JSON.stringify(
    {
      version: EXAM_SPRINT_SCHEMA_VERSION,
      exportedAt: isValidIsoDate(todayIso) ? todayIso : getBeijingTodayIso(),
      exams,
    },
    null,
    2,
  );
}

export function parseExamSprintImport(rawJson: string): ImportPreviewResult {
  if (typeof rawJson !== 'string' || !rawJson.trim()) {
    return { ok: false, error: '请输入要导入的 JSON 内容' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: 'JSON 语法无效，请检查括号与引号格式' };
  }
  const validated = validateExamSprintPayload(parsed);
  if (!validated.ok) {
    return { ok: false, error: validated.error };
  }
  let chapterCount = 0;
  let totalCheckpoints = 0;
  let completedCheckpoints = 0;
  for (const exam of validated.exams) {
    chapterCount += exam.chapters.length;
    for (const chapter of exam.chapters) {
      totalCheckpoints += chapter.checkpoints.length;
      completedCheckpoints += chapter.completedStage;
    }
  }
  return {
    ok: true,
    exams: validated.exams,
    examCount: validated.exams.length,
    chapterCount,
    totalCheckpoints,
    completedCheckpoints,
  };
}

export interface CreateExamSprintStoreOptions {
  readonly storage?: StorageLike | null;
  readonly key?: string;
  readonly getTodayIso?: () => string;
}

export function createExamSprintStore(options: CreateExamSprintStoreOptions = {}): ExamSprintStore {
  const key = options.key ?? EXAM_SPRINT_STORAGE_KEY;
  const getTodayIso = options.getTodayIso ?? (() => getBeijingTodayIso());
  const customStorageProvided = options.storage !== undefined;
  const listeners = new Set<() => void>();
  let storageEventBound = false;

  function resolveStorage(): { storage: StorageLike | null; unavailableError: string | null } {
    if (customStorageProvided) {
      return { storage: options.storage ?? null, unavailableError: null };
    }
    return resolveDefaultStorage();
  }

  function loadSnapshotFromStorage(): ExamSprintSnapshot {
    const { storage, unavailableError } = resolveStorage();
    if (!storage) {
      return {
        version: EXAM_SPRINT_SCHEMA_VERSION,
        exams: [],
        status: unavailableError ? 'storage-unavailable' : 'ready',
        error: unavailableError,
        hasCorruptRawBackup: false,
      };
    }

    let raw: string | null;
    try {
      raw = storage.getItem(key);
    } catch (error) {
      const classified = classifyStorageError(error);
      return {
        version: EXAM_SPRINT_SCHEMA_VERSION,
        exams: [],
        status: classified.status,
        error: classified.message,
        hasCorruptRawBackup: false,
      };
    }

    if (raw === null || raw === '') {
      return {
        version: EXAM_SPRINT_SCHEMA_VERSION,
        exams: [],
        status: 'ready',
        error: null,
        hasCorruptRawBackup: false,
      };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // Non-destructive fallback: never overwrite or delete raw corrupt storage automatically.
      return {
        version: EXAM_SPRINT_SCHEMA_VERSION,
        exams: [],
        status: 'corrupt',
        error: '本地考前冲刺数据 JSON 已损坏，原始数据已完整保留未覆盖；请导出备份或确认重置后再写入。',
        hasCorruptRawBackup: true,
      };
    }

    const validated = validateExamSprintPayload(parsed);
    if (!validated.ok) {
      return {
        version: EXAM_SPRINT_SCHEMA_VERSION,
        exams: [],
        status: 'corrupt',
        error: `本地考前冲刺数据校验失败（${validated.error}），原始数据已保留未覆盖；请导出备份或确认重置。`,
        hasCorruptRawBackup: true,
      };
    }

    return {
      version: EXAM_SPRINT_SCHEMA_VERSION,
      exams: validated.exams,
      status: 'ready',
      error: null,
      hasCorruptRawBackup: false,
    };
  }

  let snapshot: ExamSprintSnapshot = loadSnapshotFromStorage();

  function notify() {
    for (const listener of Array.from(listeners)) {
      listener();
    }
  }

  function handleWindowStorage(event: StorageEvent) {
    if (event.key !== null && event.key !== key) return;
    snapshot = loadSnapshotFromStorage();
    notify();
  }

  function syncWindowListener() {
    if (customStorageProvided) return;
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    if (listeners.size > 0 && !storageEventBound) {
      window.addEventListener('storage', handleWindowStorage);
      storageEventBound = true;
    } else if (listeners.size === 0 && storageEventBound) {
      window.removeEventListener('storage', handleWindowStorage);
      storageEventBound = false;
    }
  }

  function persistExams(
    nextExams: readonly ExamPlan[],
    allowOverwriteCorrupt = false,
  ): MutationResult {
    if (snapshot.hasCorruptRawBackup && !allowOverwriteCorrupt) {
      const error = '检测到本地存储包含损坏数据且尚未处理，请先备份原始数据或确认重置后再保存。';
      return { ok: false, error, snapshot };
    }

    const validated = validateExamSprintPayload({
      version: EXAM_SPRINT_SCHEMA_VERSION,
      exams: nextExams,
    });
    if (!validated.ok) {
      return { ok: false, error: validated.error, snapshot };
    }

    const { storage, unavailableError } = resolveStorage();
    if (unavailableError) {
      snapshot = {
        ...snapshot,
        status: 'storage-unavailable',
        error: unavailableError,
      };
      notify();
      return { ok: false, error: unavailableError, snapshot };
    }

    if (storage) {
      try {
        storage.setItem(
          key,
          JSON.stringify({
            version: EXAM_SPRINT_SCHEMA_VERSION,
            exams: validated.exams,
          }),
        );
      } catch (error) {
        const classified = classifyStorageError(error);
        snapshot = {
          ...snapshot,
          status: classified.status,
          error: classified.message,
        };
        notify();
        return { ok: false, error: classified.message, snapshot };
      }
    }

    snapshot = {
      version: EXAM_SPRINT_SCHEMA_VERSION,
      exams: validated.exams,
      status: 'ready',
      error: null,
      hasCorruptRawBackup: false,
    };
    notify();
    return { ok: true, snapshot };
  }

  return {
    getSnapshot() {
      return snapshot;
    },

    getServerSnapshot() {
      return SERVER_SNAPSHOT;
    },

    subscribe(listener: () => void) {
      listeners.add(listener);
      syncWindowListener();
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        listeners.delete(listener);
        syncWindowListener();
      };
    },

    getSubscriberCount() {
      return listeners.size;
    },

    reload() {
      snapshot = loadSnapshotFromStorage();
      notify();
      return snapshot;
    },

    readRawStorage() {
      const { storage } = resolveStorage();
      if (!storage) return null;
      try {
        return storage.getItem(key);
      } catch {
        return null;
      }
    },

    addExam(input: AddExamInput) {
      const title = typeof input.title === 'string' ? input.title.trim() : '';
      const subject = typeof input.subject === 'string' ? input.subject.trim() : '';
      if (!title) {
        return { ok: false, error: '请填写考试名称', snapshot };
      }
      if (title.length > MAX_TITLE_LENGTH) {
        return { ok: false, error: `考试名称不能超过 ${MAX_TITLE_LENGTH} 个字符`, snapshot };
      }
      if (subject.length > MAX_SUBJECT_LENGTH) {
        return { ok: false, error: `科目名称不能超过 ${MAX_SUBJECT_LENGTH} 个字符`, snapshot };
      }
      if (!isValidIsoDate(input.examDate)) {
        return { ok: false, error: '请选择有效的考试日期（YYYY-MM-DD）', snapshot };
      }
      if (snapshot.exams.length >= MAX_EXAMS) {
        return { ok: false, error: `最多只能管理 ${MAX_EXAMS} 场考试`, snapshot };
      }
      const createdAt = getTodayIso();
      const exam: ExamPlan = {
        id: generateId('exam'),
        title,
        subject,
        examDate: input.examDate,
        createdAt: isValidIsoDate(createdAt) ? createdAt : getBeijingTodayIso(),
        chapters: [],
      };
      return persistExams([...snapshot.exams, exam]);
    },

    deleteExam(examId: string) {
      const exists = snapshot.exams.some(exam => exam.id === examId);
      if (!exists) {
        return { ok: false, error: '找不到要删除的考试', snapshot };
      }
      return persistExams(snapshot.exams.filter(exam => exam.id !== examId));
    },

    addChapter(examId: string, input: AddChapterInput) {
      const target = snapshot.exams.find(exam => exam.id === examId);
      if (!target) {
        return { ok: false, error: '找不到目标考试', snapshot };
      }
      const title = typeof input.title === 'string' ? input.title.trim() : '';
      if (!title) {
        return { ok: false, error: '请填写章节名称', snapshot };
      }
      if (title.length > MAX_TITLE_LENGTH) {
        return { ok: false, error: `章节名称不能超过 ${MAX_TITLE_LENGTH} 个字符`, snapshot };
      }
      if (!isReviewDifficulty(input.difficulty)) {
        return { ok: false, error: '请选择有效的章节难度', snapshot };
      }
      if (target.chapters.length >= MAX_CHAPTERS_PER_EXAM) {
        return { ok: false, error: `单场考试最多添加 ${MAX_CHAPTERS_PER_EXAM} 个章节`, snapshot };
      }
      const startDate = input.startDate ?? getTodayIso();
      if (!isValidIsoDate(startDate)) {
        return { ok: false, error: '开始复习日期无效（YYYY-MM-DD）', snapshot };
      }

      const checkpoints = buildChapterCheckpoints(startDate, target.examDate, input.difficulty);
      const chapter: ExamChapter = {
        id: generateId('chap'),
        title,
        difficulty: input.difficulty,
        startDate,
        checkpoints,
        completedStage: 0,
        history: [],
      };
      const nextExams = snapshot.exams.map(exam =>
        exam.id === examId ? { ...exam, chapters: [...exam.chapters, chapter] } : exam,
      );
      return persistExams(nextExams);
    },

    deleteChapter(examId: string, chapterId: string) {
      const target = snapshot.exams.find(exam => exam.id === examId);
      if (!target) {
        return { ok: false, error: '找不到目标考试', snapshot };
      }
      if (!target.chapters.some(chapter => chapter.id === chapterId)) {
        return { ok: false, error: '找不到要删除的章节', snapshot };
      }
      const nextExams = snapshot.exams.map(exam =>
        exam.id === examId
          ? { ...exam, chapters: exam.chapters.filter(chapter => chapter.id !== chapterId) }
          : exam,
      );
      return persistExams(nextExams);
    },

    advanceChapter(examId: string, chapterId: string, todayIso?: string) {
      const target = snapshot.exams.find(exam => exam.id === examId);
      if (!target) {
        return { ok: false, error: '找不到目标考试', snapshot };
      }
      const chapter = target.chapters.find(item => item.id === chapterId);
      if (!chapter) {
        return { ok: false, error: '找不到目标章节', snapshot };
      }
      const resolvedToday = todayIso ?? getTodayIso();
      const updated = advanceChapterReview(chapter, resolvedToday);
      if (updated === chapter) {
        return { ok: true, snapshot };
      }
      const nextExams = snapshot.exams.map(exam =>
        exam.id === examId
          ? {
              ...exam,
              chapters: exam.chapters.map(item => (item.id === chapterId ? updated : item)),
            }
          : exam,
      );
      return persistExams(nextExams);
    },

    undoChapter(examId: string, chapterId: string) {
      const target = snapshot.exams.find(exam => exam.id === examId);
      if (!target) {
        return { ok: false, error: '找不到目标考试', snapshot };
      }
      const chapter = target.chapters.find(item => item.id === chapterId);
      if (!chapter) {
        return { ok: false, error: '找不到目标章节', snapshot };
      }
      const updated = undoChapterReview(chapter);
      if (updated === chapter) {
        return { ok: true, snapshot };
      }
      const nextExams = snapshot.exams.map(exam =>
        exam.id === examId
          ? {
              ...exam,
              chapters: exam.chapters.map(item => (item.id === chapterId ? updated : item)),
            }
          : exam,
      );
      return persistExams(nextExams);
    },

    applyImport(exams: readonly ExamPlan[]) {
      return persistExams(exams, true);
    },

    resetAll() {
      const { storage, unavailableError } = resolveStorage();
      if (unavailableError) {
        snapshot = {
          ...snapshot,
          status: 'storage-unavailable',
          error: unavailableError,
        };
        notify();
        return { ok: false, error: unavailableError, snapshot };
      }
      if (storage) {
        try {
          storage.removeItem(key);
        } catch (error) {
          const classified = classifyStorageError(error);
          snapshot = {
            ...snapshot,
            status: classified.status,
            error: classified.message,
          };
          notify();
          return { ok: false, error: classified.message, snapshot };
        }
      }
      snapshot = {
        version: EXAM_SPRINT_SCHEMA_VERSION,
        exams: [],
        status: 'ready',
        error: null,
        hasCorruptRawBackup: false,
      };
      notify();
      return { ok: true, snapshot };
    },
  };
}

export const examSprintStore: ExamSprintStore = createExamSprintStore();
