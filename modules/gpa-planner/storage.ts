import {
  createDefaultSnapshot,
  formatGpaSummaryText,
  getScaleSpec,
  MAX_GPA_COURSES,
  round2,
  validateCourseInput,
  validateGpaSnapshot,
  type CourseStatus,
  type GpaCourse,
  type GpaCourseInput,
  type GpaPlannerSnapshot,
  type GpaScaleId,
  type GpaTargetDraft,
} from './domain';

export const GPA_STORAGE_KEY = 'qishi-standalone-gpa-v1';

export type GpaStorageStatus = 'ready' | 'memory-only' | 'corrupted' | 'write-error';

export interface GpaStoreState {
  readonly snapshot: GpaPlannerSnapshot;
  readonly status: GpaStorageStatus;
  readonly persistent: boolean;
  readonly notice: string | null;
}

export interface GpaWriteResult {
  readonly ok: boolean;
  readonly state: GpaStoreState;
  readonly error?: string;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface StorageEventLike {
  readonly key: string | null;
}

export interface WindowStorageEventTarget {
  addEventListener(type: 'storage', listener: (event: StorageEventLike) => void): void;
  removeEventListener(type: 'storage', listener: (event: StorageEventLike) => void): void;
}

export interface GpaStoreOptions {
  readonly key?: string;
  readonly storage?: StorageLike | null;
  readonly eventTarget?: WindowStorageEventTarget | null;
  readonly now?: () => string;
  readonly generateId?: () => string;
}

export interface GpaStore {
  readonly key: string;
  getState(this: void): GpaStoreState;
  getServerState(this: void): GpaStoreState;
  reload(): GpaStoreState;
  subscribe(this: void, listener: () => void): () => void;
  listenerCount(): number;
  readRawCorrupted(): string | null;
  setScale(scale: GpaScaleId): GpaWriteResult;
  setTarget(target: GpaTargetDraft): GpaWriteResult;
  addCourse(input: GpaCourseInput): GpaWriteResult;
  updateCourse(id: string, input: GpaCourseInput): GpaWriteResult;
  deleteCourse(id: string): GpaWriteResult;
  toggleCourseStatus(id: string): GpaWriteResult;
  importSnapshot(raw: unknown): GpaWriteResult;
  importJson(jsonText: string): GpaWriteResult;
  exportJson(): string;
  resetAll(scale?: GpaScaleId): GpaWriteResult;
}

const SERVER_STATE: GpaStoreState = Object.freeze({
  snapshot: createDefaultSnapshot('standard_4'),
  status: 'memory-only',
  persistent: false,
  notice: null,
});

function isQuotaError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { name?: unknown; code?: unknown };
  if (candidate.name === 'QuotaExceededError' || candidate.name === 'NS_ERROR_DOM_QUOTA_REACHED') {
    return true;
  }
  return candidate.code === 22 || candidate.code === 1014;
}

function resolveBrowserStorage(): { storage: StorageLike | null; error: string | null } {
  if (typeof window === 'undefined') {
    return { storage: null, error: null };
  }
  try {
    const candidate = window.localStorage;
    if (!candidate) {
      return { storage: null, error: '当前环境未提供浏览器本地存储，修改仅保留在本次会话中。' };
    }
    return { storage: candidate, error: null };
  } catch {
    return { storage: null, error: '浏览器存储被安全策略禁止，修改仅保留在本次会话中。' };
  }
}

function resolveBrowserEventTarget(): WindowStorageEventTarget | null {
  if (typeof window === 'undefined') return null;
  if (typeof window.addEventListener !== 'function' || typeof window.removeEventListener !== 'function') {
    return null;
  }
  return window;
}

function defaultGenerateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `gpa-${crypto.randomUUID()}`;
  }
  return `gpa-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createGpaStore(options: GpaStoreOptions = {}): GpaStore {
  const key = options.key ?? GPA_STORAGE_KEY;
  const now = options.now ?? (() => new Date().toISOString());
  const generateId = options.generateId ?? defaultGenerateId;
  const listeners = new Set<() => void>();
  let initialized = false;
  let state: GpaStoreState = SERVER_STATE;

  function getStorage(): { storage: StorageLike | null; error: string | null } {
    if (options.storage !== undefined) {
      return { storage: options.storage, error: null };
    }
    return resolveBrowserStorage();
  }

  function getEventTarget(): WindowStorageEventTarget | null {
    if (options.eventTarget !== undefined) {
      return options.eventTarget;
    }
    return resolveBrowserEventTarget();
  }

  function readFromStorage(): GpaStoreState {
    const { storage, error } = getStorage();
    if (!storage) {
      return {
        snapshot: createDefaultSnapshot('standard_4'),
        status: 'memory-only',
        persistent: false,
        notice: error,
      };
    }

    let raw: string | null;
    try {
      raw = storage.getItem(key);
    } catch {
      return {
        snapshot: createDefaultSnapshot('standard_4'),
        status: 'memory-only',
        persistent: false,
        notice: '无法读取浏览器本地存储，修改仅保留在本次会话中。',
      };
    }

    if (raw === null || raw === '') {
      return {
        snapshot: createDefaultSnapshot('standard_4'),
        status: 'ready',
        persistent: true,
        notice: null,
      };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // Non-destructive fallback: never overwrite or remove corrupted raw storage on read.
      return {
        snapshot: createDefaultSnapshot('standard_4'),
        status: 'corrupted',
        persistent: true,
        notice: '检测到本地绩点数据损坏，已安全回退为空白视图且未覆盖原始存储。请先导入有效备份或确认重置后再继续编辑。',
      };
    }

    const validated = validateGpaSnapshot(parsed);
    if (!validated.ok) {
      return {
        snapshot: createDefaultSnapshot('standard_4'),
        status: 'corrupted',
        persistent: true,
        notice: `本地绩点数据校验未通过（${validated.error}），已安全回退为空白视图且未覆盖原始存储。请导入有效备份或确认重置。`,
      };
    }

    return {
      snapshot: validated.value,
      status: 'ready',
      persistent: true,
      notice: null,
    };
  }

  function ensureInitialized(): GpaStoreState {
    if (!initialized) {
      state = readFromStorage();
      initialized = true;
    }
    return state;
  }

  function notify(): void {
    for (const listener of Array.from(listeners)) {
      listener();
    }
  }

  const handleStorageEvent = (event: StorageEventLike): void => {
    if (event.key !== null && event.key !== key) return;
    state = readFromStorage();
    initialized = true;
    notify();
  };

  function commit(
    nextSnapshot: GpaPlannerSnapshot,
    commitOptions: { allowOverwriteCorrupted?: boolean } = {},
  ): GpaWriteResult {
    const current = ensureInitialized();
    if (current.status === 'corrupted' && !commitOptions.allowOverwriteCorrupted) {
      return {
        ok: false,
        state: current,
        error: '检测到未处理的损坏存储数据，请先确认重置本地存储或导入有效 JSON 备份，以免覆盖原始数据。',
      };
    }

    const validated = validateGpaSnapshot(nextSnapshot);
    if (!validated.ok) {
      return {
        ok: false,
        state: current,
        error: validated.error,
      };
    }

    const { storage, error: storageInitError } = getStorage();
    if (!storage) {
      state = {
        snapshot: validated.value,
        status: 'memory-only',
        persistent: false,
        notice: storageInitError ?? current.notice,
      };
      notify();
      return { ok: true, state };
    }

    try {
      storage.setItem(key, JSON.stringify(validated.value));
      state = {
        snapshot: validated.value,
        status: 'ready',
        persistent: true,
        notice: null,
      };
      notify();
      return { ok: true, state };
    } catch (cause) {
      if (isQuotaError(cause)) {
        const message = '浏览器本地存储空间不足，本次修改未能写入。请导出 JSON 备份或清理旧记录。';
        state = {
          snapshot: current.snapshot,
          status: 'write-error',
          persistent: true,
          notice: message,
        };
        notify();
        return { ok: false, state, error: message };
      }
      const message = '浏览器存储拒绝写入，当前修改仅暂存在内存中，刷新后可能丢失。';
      state = {
        snapshot: validated.value,
        status: 'memory-only',
        persistent: false,
        notice: message,
      };
      notify();
      return { ok: true, state };
    }
  }

  function ensureUniqueId(courses: readonly GpaCourse[], candidate?: string): string {
    const existing = new Set(courses.map(item => item.id));
    if (candidate && !existing.has(candidate)) {
      return candidate;
    }
    let nextId = generateId();
    let suffix = 1;
    while (existing.has(nextId)) {
      nextId = `${generateId()}-${suffix}`;
      suffix += 1;
    }
    return nextId;
  }

  function importSnapshotInternal(raw: unknown): GpaWriteResult {
    const current = ensureInitialized();
    const validated = validateGpaSnapshot(raw);
    if (!validated.ok) {
      return { ok: false, state: current, error: validated.error };
    }
    return commit(
      { ...validated.value, updatedAt: now() },
      { allowOverwriteCorrupted: true },
    );
  }

  return {
    key,
    getState() {
      return ensureInitialized();
    },
    getServerState() {
      return SERVER_STATE;
    },
    reload() {
      state = readFromStorage();
      initialized = true;
      notify();
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) {
        const target = getEventTarget();
        target?.addEventListener('storage', handleStorageEvent);
      }
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        listeners.delete(listener);
        if (listeners.size === 0) {
          const target = getEventTarget();
          target?.removeEventListener('storage', handleStorageEvent);
        }
      };
    },
    listenerCount() {
      return listeners.size;
    },
    readRawCorrupted() {
      const current = ensureInitialized();
      if (current.status !== 'corrupted') return null;
      const { storage } = getStorage();
      if (!storage) return null;
      try {
        return storage.getItem(key);
      } catch {
        return null;
      }
    },
    setScale(scale) {
      const current = ensureInitialized();
      const spec = getScaleSpec(scale);
      const clampedTarget = Math.min(current.snapshot.target.targetGpa, spec.maxGpa);
      return commit({
        ...current.snapshot,
        scale,
        target: {
          ...current.snapshot.target,
          targetGpa: round2(clampedTarget),
        },
        updatedAt: now(),
      });
    },
    setTarget(target) {
      const current = ensureInitialized();
      return commit({
        ...current.snapshot,
        target,
        updatedAt: now(),
      });
    },
    addCourse(input) {
      const current = ensureInitialized();
      if (current.snapshot.courses.length >= MAX_GPA_COURSES) {
        return {
          ok: false,
          state: current,
          error: `最多支持录入 ${MAX_GPA_COURSES} 门课程。`,
        };
      }
      const validated = validateCourseInput(input);
      if (!validated.ok) {
        return { ok: false, state: current, error: validated.error };
      }
      const course: GpaCourse = {
        id: ensureUniqueId(current.snapshot.courses, validated.value.id),
        name: validated.value.name,
        term: validated.value.term ?? '',
        credits: validated.value.credits,
        score: validated.value.score,
        status: validated.value.status,
        grading: validated.value.grading,
      };
      return commit({
        ...current.snapshot,
        courses: [...current.snapshot.courses, course],
        updatedAt: now(),
      });
    },
    updateCourse(id, input) {
      const current = ensureInitialized();
      const index = current.snapshot.courses.findIndex(item => item.id === id);
      if (index < 0) {
        return { ok: false, state: current, error: '未找到要编辑的课程记录。' };
      }
      const validated = validateCourseInput({ ...input, id });
      if (!validated.ok) {
        return { ok: false, state: current, error: validated.error };
      }
      const updated: GpaCourse = {
        id,
        name: validated.value.name,
        term: validated.value.term ?? '',
        credits: validated.value.credits,
        score: validated.value.score,
        status: validated.value.status,
        grading: validated.value.grading,
      };
      const courses = current.snapshot.courses.map((item, idx) => (idx === index ? updated : item));
      return commit({
        ...current.snapshot,
        courses,
        updatedAt: now(),
      });
    },
    deleteCourse(id) {
      const current = ensureInitialized();
      const exists = current.snapshot.courses.some(item => item.id === id);
      if (!exists) {
        return { ok: false, state: current, error: '未找到要删除的课程记录。' };
      }
      return commit({
        ...current.snapshot,
        courses: current.snapshot.courses.filter(item => item.id !== id),
        updatedAt: now(),
      });
    },
    toggleCourseStatus(id) {
      const current = ensureInitialized();
      const target = current.snapshot.courses.find(item => item.id === id);
      if (!target) {
        return { ok: false, state: current, error: '未找到要切换状态的课程。' };
      }
      const nextStatus: CourseStatus = target.status === 'completed' ? 'planned' : 'completed';
      return commit({
        ...current.snapshot,
        courses: current.snapshot.courses.map(item => (
          item.id === id ? { ...item, status: nextStatus } : item
        )),
        updatedAt: now(),
      });
    },
    importSnapshot: importSnapshotInternal,
    importJson(jsonText) {
      const current = ensureInitialized();
      let parsed: unknown;
      try {
        parsed = JSON.parse(jsonText);
      } catch {
        return { ok: false, state: current, error: 'JSON 格式无法解析，请检查语法。' };
      }
      return importSnapshotInternal(parsed);
    },
    exportJson() {
      const current = ensureInitialized();
      return JSON.stringify(current.snapshot, null, 2);
    },
    resetAll(scale = 'standard_4') {
      const fresh = createDefaultSnapshot(scale);
      return commit(
        { ...fresh, updatedAt: now() },
        { allowOverwriteCorrupted: true },
      );
    },
  };
}

export const gpaStore: GpaStore = createGpaStore();

export async function readGpaAiSummary(store: GpaStore = gpaStore): Promise<string> {
  const current = store.getState();
  return formatGpaSummaryText(current.snapshot);
}
