import {
  MAX_COURSES,
  exportCourseGradesJson,
  parseCourseGradesImport,
  validateCourseRecord,
  validateCoursesList,
  type CourseGradeRecord,
} from './calculator';

export const COURSE_GRADES_STORAGE_KEY = 'qishi-standalone-course-grades-v1';

export type StorageLike = Readonly<{
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem?: (key: string) => void;
}>;

export type StorageEventLike = Readonly<{
  key: string | null;
  newValue?: string | null;
}>;

export type StorageEventTargetLike = Readonly<{
  addEventListener: (type: 'storage', listener: (event: StorageEventLike) => void) => void;
  removeEventListener: (type: 'storage', listener: (event: StorageEventLike) => void) => void;
}>;

export type CourseGradesStoreState = Readonly<{
  courses: readonly CourseGradeRecord[];
  persistent: boolean;
  corruptStorageDetected: boolean;
  storageWarning: string | null;
}>;

export type StoreMutationResult =
  | Readonly<{
      ok: true;
      state: CourseGradesStoreState;
      persisted: boolean;
      warning: string | null;
    }>
  | Readonly<{
      ok: false;
      error: string;
    }>;

export type CourseGradesStore = Readonly<{
  getSnapshot: () => CourseGradesStoreState;
  getServerSnapshot: () => CourseGradesStoreState;
  subscribe: (listener: () => void) => () => void;
  refresh: () => CourseGradesStoreState;
  addCourse: (course: CourseGradeRecord) => StoreMutationResult;
  updateCourse: (course: CourseGradeRecord) => StoreMutationResult;
  deleteCourse: (courseId: string) => StoreMutationResult;
  replaceCourses: (courses: readonly CourseGradeRecord[]) => StoreMutationResult;
  clearAll: () => StoreMutationResult;
  dismissWarning: () => void;
  listenerCount: () => number;
}>;

const SERVER_SNAPSHOT: CourseGradesStoreState = Object.freeze({
  courses: Object.freeze([]),
  persistent: false,
  corruptStorageDetected: false,
  storageWarning: null,
});

const CORRUPT_STORAGE_WARNING =
  '检测到本地保存的课程保分数据格式异常，已安全回退为空列表；原始存储内容未自动覆盖，可重新保存或导入有效备份。';

type StorageErrorKind = 'quota' | 'security' | 'unknown';

function classifyStorageError(error: unknown): StorageErrorKind {
  if (typeof error === 'object' && error !== null) {
    const record = error as { name?: unknown; code?: unknown; message?: unknown };
    const name = typeof record.name === 'string' ? record.name : '';
    const code = typeof record.code === 'number' ? record.code : -1;
    const message = typeof record.message === 'string' ? record.message : '';
    if (
      name === 'QuotaExceededError' ||
      name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
      name === 'QUOTA_EXCEEDED_ERR' ||
      code === 22 ||
      code === 1014 ||
      /quota/i.test(message)
    ) {
      return 'quota';
    }
    if (name === 'SecurityError' || code === 18 || /security|denied|access/i.test(message)) {
      return 'security';
    }
  }
  return 'unknown';
}

function warningForReadError(error: unknown): string {
  const kind = classifyStorageError(error);
  if (kind === 'security') {
    return '当前浏览器环境限制读取本地存储，已切换为仅本次会话内存模式。';
  }
  return '读取本地存储失败，已切换为仅本次会话内存模式。';
}

function warningForWriteError(error: unknown): string {
  const kind = classifyStorageError(error);
  if (kind === 'quota') {
    return '浏览器本地存储空间已满（QuotaExceededError），本次修改仅保存在当前会话内存，建议导出 JSON 备份。';
  }
  if (kind === 'security') {
    return '当前浏览器环境限制写入本地存储（SecurityError），本次修改仅保存在当前会话内存。';
  }
  return '写入本地存储失败，本次修改仅保存在当前会话内存，建议导出 JSON 备份。';
}

function resolveBrowserStorage(): { storage: StorageLike | null; warning: string | null } {
  if (typeof window === 'undefined') {
    return { storage: null, warning: null };
  }
  try {
    const candidate = window.localStorage;
    if (
      candidate &&
      typeof candidate.getItem === 'function' &&
      typeof candidate.setItem === 'function'
    ) {
      return { storage: candidate, warning: null };
    }
    return { storage: null, warning: null };
  } catch (error) {
    return { storage: null, warning: warningForReadError(error) };
  }
}

function resolveBrowserEventTarget(): StorageEventTargetLike | null {
  if (
    typeof window !== 'undefined' &&
    typeof window.addEventListener === 'function' &&
    typeof window.removeEventListener === 'function'
  ) {
    return window as unknown as StorageEventTargetLike;
  }
  return null;
}

function statesEqual(left: CourseGradesStoreState, right: CourseGradesStoreState): boolean {
  if (
    left.persistent !== right.persistent ||
    left.corruptStorageDetected !== right.corruptStorageDetected ||
    left.storageWarning !== right.storageWarning ||
    left.courses.length !== right.courses.length
  ) {
    return false;
  }
  return JSON.stringify(left.courses) === JSON.stringify(right.courses);
}

export function createCourseGradesStore(options?: Readonly<{
  storage?: StorageLike | null;
  storageKey?: string;
  eventTarget?: StorageEventTargetLike | null;
}>): CourseGradesStore {
  const storageKey = options?.storageKey ?? COURSE_GRADES_STORAGE_KEY;
  const hasExplicitStorage = options !== undefined && Object.hasOwn(options, 'storage');
  const hasExplicitEventTarget = options !== undefined && Object.hasOwn(options, 'eventTarget');

  function getStorage(): { storage: StorageLike | null; warning: string | null } {
    if (hasExplicitStorage) {
      return { storage: options?.storage ?? null, warning: null };
    }
    return resolveBrowserStorage();
  }

  function getEventTarget(): StorageEventTargetLike | null {
    if (hasExplicitEventTarget) {
      return options?.eventTarget ?? null;
    }
    if (hasExplicitStorage) {
      return null;
    }
    return resolveBrowserEventTarget();
  }

  function readStateFromStorage(): CourseGradesStoreState {
    const { storage, warning } = getStorage();
    if (!storage) {
      return {
        courses: [],
        persistent: false,
        corruptStorageDetected: false,
        storageWarning: warning,
      };
    }

    let raw: string | null;
    try {
      raw = storage.getItem(storageKey);
    } catch (error) {
      return {
        courses: [],
        persistent: false,
        corruptStorageDetected: false,
        storageWarning: warningForReadError(error),
      };
    }

    if (raw === null || raw === undefined) {
      return {
        courses: [],
        persistent: true,
        corruptStorageDetected: false,
        storageWarning: null,
      };
    }

    const parsed = parseCourseGradesImport(raw);
    if (!parsed.ok) {
      // Non-destructive fallback: never overwrite or remove corrupt storage on read.
      return {
        courses: [],
        persistent: true,
        corruptStorageDetected: true,
        storageWarning: CORRUPT_STORAGE_WARNING,
      };
    }

    return {
      courses: parsed.value.courses,
      persistent: true,
      corruptStorageDetected: false,
      storageWarning: null,
    };
  }

  let state: CourseGradesStoreState = readStateFromStorage();
  const listeners = new Set<() => void>();
  let storageListenerAttached = false;
  let attachedTarget: StorageEventTargetLike | null = null;

  function emit(): void {
    for (const listener of Array.from(listeners)) {
      listener();
    }
  }

  function onExternalStorage(event: StorageEventLike): void {
    if (event.key !== null && event.key !== storageKey) return;
    const next = readStateFromStorage();
    if (!statesEqual(state, next)) {
      state = next;
      emit();
    }
  }

  function attachExternalListener(): void {
    if (storageListenerAttached) return;
    const target = getEventTarget();
    if (!target) return;
    try {
      target.addEventListener('storage', onExternalStorage);
      storageListenerAttached = true;
      attachedTarget = target;
    } catch {
      storageListenerAttached = false;
      attachedTarget = null;
    }
  }

  function detachExternalListener(): void {
    if (!storageListenerAttached || !attachedTarget) return;
    try {
      attachedTarget.removeEventListener('storage', onExternalStorage);
    } catch {
      // Ignore detach failures during teardown.
    } finally {
      storageListenerAttached = false;
      attachedTarget = null;
    }
  }

  function commitCourses(nextCourses: readonly CourseGradeRecord[]): StoreMutationResult {
    const validated = validateCoursesList(nextCourses);
    if (!validated.ok) return validated;

    const { storage, warning: accessWarning } = getStorage();
    if (!storage) {
      const nextState: CourseGradesStoreState = {
        courses: validated.value,
        persistent: false,
        corruptStorageDetected: false,
        storageWarning: accessWarning,
      };
      state = nextState;
      emit();
      return { ok: true, state: nextState, persisted: false, warning: accessWarning };
    }

    const serialized = exportCourseGradesJson(validated.value);
    try {
      storage.setItem(storageKey, serialized);
      const nextState: CourseGradesStoreState = {
        courses: validated.value,
        persistent: true,
        corruptStorageDetected: false,
        storageWarning: null,
      };
      state = nextState;
      emit();
      return { ok: true, state: nextState, persisted: true, warning: null };
    } catch (error) {
      const warning = warningForWriteError(error);
      const nextState: CourseGradesStoreState = {
        courses: validated.value,
        persistent: false,
        corruptStorageDetected: state.corruptStorageDetected,
        storageWarning: warning,
      };
      state = nextState;
      emit();
      return { ok: true, state: nextState, persisted: false, warning };
    }
  }

  return {
    getSnapshot: () => state,
    getServerSnapshot: () => SERVER_SNAPSHOT,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1) {
        attachExternalListener();
      }
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        listeners.delete(listener);
        if (listeners.size === 0) {
          detachExternalListener();
        }
      };
    },
    refresh() {
      const next = readStateFromStorage();
      if (!statesEqual(state, next)) {
        state = next;
        emit();
      }
      return state;
    },
    addCourse(course: CourseGradeRecord) {
      const validated = validateCourseRecord(course, state.courses.length);
      if (!validated.ok) return validated;
      if (state.courses.length >= MAX_COURSES) {
        return { ok: false, error: `最多支持保存 ${MAX_COURSES} 门课程` };
      }
      if (state.courses.some((existing) => existing.id === validated.value.id)) {
        return { ok: false, error: `课程编号「${validated.value.id}」已存在` };
      }
      return commitCourses([...state.courses, validated.value]);
    },
    updateCourse(course: CourseGradeRecord) {
      const index = state.courses.findIndex((existing) => existing.id === course.id);
      if (index < 0) {
        return { ok: false, error: `未找到编号为「${course.id}」的课程` };
      }
      const validated = validateCourseRecord(course, index);
      if (!validated.ok) return validated;
      const nextCourses = state.courses.map((existing, currentIndex) =>
        currentIndex === index ? validated.value : existing,
      );
      return commitCourses(nextCourses);
    },
    deleteCourse(courseId: string) {
      const nextCourses = state.courses.filter((existing) => existing.id !== courseId);
      if (nextCourses.length === state.courses.length) {
        return { ok: false, error: `未找到编号为「${courseId}」的课程` };
      }
      return commitCourses(nextCourses);
    },
    replaceCourses(courses: readonly CourseGradeRecord[]) {
      return commitCourses(courses);
    },
    clearAll() {
      return commitCourses([]);
    },
    dismissWarning() {
      if (state.storageWarning === null) return;
      state = { ...state, storageWarning: null };
      emit();
    },
    listenerCount: () => listeners.size,
  };
}

export const courseGradesStore: CourseGradesStore = createCourseGradesStore();
