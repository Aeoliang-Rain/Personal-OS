import {
  addHabit as addHabitToSnapshot,
  createEmptySnapshot,
  createSampleSnapshot,
  deleteHabit as deleteHabitFromSnapshot,
  formatHabitAiSummary,
  getBeijingToday,
  setHabitArchived,
  toggleSnapshotHabitCheckin,
  updateHabit as updateHabitInSnapshot,
  validateHabitSnapshot,
  type HabitInput,
  type HabitRecord,
  type HabitSnapshot,
} from './model';

export const HABIT_TRACKER_STORAGE_KEY = 'qishi-standalone-habit-tracker-v1';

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

export type HabitStoreState = Readonly<{
  status: 'ready' | 'corrupt';
  snapshot: HabitSnapshot;
  rawBackup: string | null;
  corruptReason: string | null;
  persistent: boolean;
  storageNotice: string | null;
}>;

export type HabitStoreResult =
  | Readonly<{ ok: true; state: HabitStoreState; habit?: HabitRecord; checked?: boolean }>
  | Readonly<{ ok: false; error: string; state: HabitStoreState }>;

export type HabitStoreOptions = Readonly<{
  storage?: StorageLike | null;
  eventTarget?: StorageEventTargetLike | null;
  key?: string;
  now?: () => Date;
}>;

export type HabitStore = Readonly<{
  storageKey: string;
  getState: () => HabitStoreState;
  subscribe: (listener: () => void) => () => void;
  reload: () => HabitStoreState;
  addHabit: (input: HabitInput, todayIso?: string) => HabitStoreResult;
  updateHabit: (habitId: string, input: HabitInput) => HabitStoreResult;
  setArchived: (habitId: string, archived: boolean) => HabitStoreResult;
  deleteHabit: (habitId: string) => HabitStoreResult;
  toggleCheckin: (habitId: string, dateIso: string, todayIso?: string) => HabitStoreResult;
  importSnapshot: (input: unknown) => HabitStoreResult;
  resetAll: () => HabitStoreResult;
  loadSamples: (todayIso?: string) => HabitStoreResult;
  exportJson: () => string;
  readAiSummary: (todayIso?: string) => string;
}>;

const CORRUPT_BLOCK_ERROR =
  '本地习惯数据损坏，已保留原始记录。请先复制备份，再选择清空重建或导入有效备份';

function isQuotaExceededError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as { name?: unknown; code?: unknown };
  return (
    record.name === 'QuotaExceededError' ||
    record.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    record.code === 22 ||
    record.code === 1014
  );
}

function isSecurityError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as { name?: unknown; code?: unknown };
  return record.name === 'SecurityError' || record.code === 18;
}

function resolveBrowserStorage(): { storage: StorageLike | null; blocked: boolean } {
  if (typeof window === 'undefined') {
    return { storage: null, blocked: false };
  }
  try {
    const candidate = window.localStorage;
    if (!candidate) return { storage: null, blocked: false };
    return { storage: candidate, blocked: false };
  } catch {
    return { storage: null, blocked: true };
  }
}

function resolveBrowserEventTarget(): StorageEventTargetLike | null {
  if (typeof window === 'undefined') return null;
  if (
    typeof window.addEventListener !== 'function' ||
    typeof window.removeEventListener !== 'function'
  ) {
    return null;
  }
  return window as unknown as StorageEventTargetLike;
}

function parseRawSnapshot(raw: string | null): HabitStoreState {
  if (raw === null || raw.trim() === '') {
    return {
      status: 'ready',
      snapshot: createEmptySnapshot(),
      rawBackup: null,
      corruptReason: null,
      persistent: true,
      storageNotice: null,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      status: 'corrupt',
      snapshot: createEmptySnapshot(),
      rawBackup: raw,
      corruptReason: 'JSON 格式无法解析',
      persistent: true,
      storageNotice: null,
    };
  }
  const validated = validateHabitSnapshot(parsed);
  if (!validated.ok) {
    return {
      status: 'corrupt',
      snapshot: createEmptySnapshot(),
      rawBackup: raw,
      corruptReason: validated.error,
      persistent: true,
      storageNotice: null,
    };
  }
  return {
    status: 'ready',
    snapshot: validated.value,
    rawBackup: null,
    corruptReason: null,
    persistent: true,
    storageNotice: null,
  };
}

function describeWriteError(error: unknown): string {
  if (isQuotaExceededError(error)) {
    return '本地存储空间不足，本次改动未能保存，请先导出备份或清理浏览器空间';
  }
  if (isSecurityError(error)) {
    return '浏览器禁止写入本地存储，本次改动未能保存';
  }
  return '本地存储写入失败，本次改动未能保存';
}

export function createHabitStore(options?: HabitStoreOptions): HabitStore {
  const storageKey = options?.key ?? HABIT_TRACKER_STORAGE_KEY;
  const clockNow = options?.now ?? (() => new Date());
  const listeners = new Set<() => void>();
  let hydrated = false;
  let storageEventAttached = false;

  let currentState: HabitStoreState = {
    status: 'ready',
    snapshot: createEmptySnapshot(),
    rawBackup: null,
    corruptReason: null,
    persistent: false,
    storageNotice: null,
  };

  function getStorage(): { storage: StorageLike | null; blocked: boolean } {
    if (options && 'storage' in options) {
      return { storage: options.storage ?? null, blocked: false };
    }
    return resolveBrowserStorage();
  }

  function getEventTarget(): StorageEventTargetLike | null {
    if (options && 'eventTarget' in options) {
      return options.eventTarget ?? null;
    }
    return resolveBrowserEventTarget();
  }

  function emit() {
    for (const listener of Array.from(listeners)) {
      listener();
    }
  }

  function readFromStorage(): HabitStoreState {
    const { storage, blocked } = getStorage();
    if (!storage) {
      return {
        status: 'ready',
        snapshot: createEmptySnapshot(),
        rawBackup: null,
        corruptReason: null,
        persistent: false,
        storageNotice: blocked
          ? '当前环境禁止访问本地存储，改动仅在本次会话内有效'
          : null,
      };
    }
    try {
      const raw = storage.getItem(storageKey);
      return parseRawSnapshot(raw);
    } catch (error) {
      return {
        status: 'ready',
        snapshot: createEmptySnapshot(),
        rawBackup: null,
        corruptReason: null,
        persistent: false,
        storageNotice: isSecurityError(error)
          ? '当前环境禁止读取本地存储，已切换为仅本次会话有效'
          : '无法读取本地存储，已切换为仅本次会话有效',
      };
    }
  }

  function ensureHydrated(): HabitStoreState {
    if (!hydrated) {
      hydrated = true;
      currentState = readFromStorage();
    }
    return currentState;
  }

  function handleStorageEvent(event: StorageEventLike) {
    if (event.key !== null && event.key !== storageKey) return;
    hydrated = true;
    if (event.key === null) {
      currentState = parseRawSnapshot(null);
    } else if (event.newValue !== undefined) {
      currentState = parseRawSnapshot(event.newValue);
    } else {
      currentState = readFromStorage();
    }
    emit();
  }

  function attachStorageListener() {
    if (storageEventAttached) return;
    const target = getEventTarget();
    if (!target) return;
    try {
      target.addEventListener('storage', handleStorageEvent);
      storageEventAttached = true;
    } catch {
      storageEventAttached = false;
    }
  }

  function detachStorageListener() {
    if (!storageEventAttached) return;
    storageEventAttached = false;
    const target = getEventTarget();
    if (!target) return;
    try {
      target.removeEventListener('storage', handleStorageEvent);
    } catch {
      // Ignore detach errors in restricted environments.
    }
  }

  function commitSnapshot(
    nextSnapshot: HabitSnapshot,
    extra?: Readonly<{ habit?: HabitRecord; checked?: boolean }>,
  ): HabitStoreResult {
    const previous = ensureHydrated();
    const { storage, blocked } = getStorage();

    if (!storage) {
      currentState = {
        status: 'ready',
        snapshot: nextSnapshot,
        rawBackup: null,
        corruptReason: null,
        persistent: false,
        storageNotice:
          previous.storageNotice ??
          (blocked ? '当前环境禁止访问本地存储，改动仅在本次会话内有效' : null),
      };
      emit();
      return { ok: true, state: currentState, habit: extra?.habit, checked: extra?.checked };
    }

    try {
      storage.setItem(storageKey, JSON.stringify(nextSnapshot));
    } catch (error) {
      return {
        ok: false,
        error: describeWriteError(error),
        state: previous,
      };
    }

    currentState = {
      status: 'ready',
      snapshot: nextSnapshot,
      rawBackup: null,
      corruptReason: null,
      persistent: true,
      storageNotice: null,
    };
    emit();
    return { ok: true, state: currentState, habit: extra?.habit, checked: extra?.checked };
  }

  function guardReady(): HabitStoreResult | null {
    const state = ensureHydrated();
    if (state.status === 'corrupt') {
      return { ok: false, error: CORRUPT_BLOCK_ERROR, state };
    }
    return null;
  }

  return {
    storageKey,
    getState() {
      return ensureHydrated();
    },
    subscribe(listener) {
      ensureHydrated();
      let active = true;
      if (listeners.size === 0) attachStorageListener();
      listeners.add(listener);
      return () => {
        if (!active) return;
        active = false;
        listeners.delete(listener);
        if (listeners.size === 0) detachStorageListener();
      };
    },
    reload() {
      hydrated = true;
      currentState = readFromStorage();
      emit();
      return currentState;
    },
    addHabit(input, todayIso) {
      const blocked = guardReady();
      if (blocked) return blocked;
      const result = addHabitToSnapshot(currentState.snapshot, input, {
        todayIso: todayIso ?? getBeijingToday(clockNow()),
      });
      if (!result.ok) return { ok: false, error: result.error, state: currentState };
      return commitSnapshot(result.snapshot, { habit: result.habit });
    },
    updateHabit(habitId, input) {
      const blocked = guardReady();
      if (blocked) return blocked;
      const result = updateHabitInSnapshot(currentState.snapshot, habitId, input);
      if (!result.ok) return { ok: false, error: result.error, state: currentState };
      return commitSnapshot(result.snapshot, { habit: result.habit });
    },
    setArchived(habitId, archived) {
      const blocked = guardReady();
      if (blocked) return blocked;
      const result = setHabitArchived(currentState.snapshot, habitId, archived);
      if (!result.ok) return { ok: false, error: result.error, state: currentState };
      return commitSnapshot(result.snapshot, { habit: result.habit });
    },
    deleteHabit(habitId) {
      const blocked = guardReady();
      if (blocked) return blocked;
      const result = deleteHabitFromSnapshot(currentState.snapshot, habitId);
      if (!result.ok) return { ok: false, error: result.error, state: currentState };
      return commitSnapshot(result.snapshot);
    },
    toggleCheckin(habitId, dateIso, todayIso) {
      const blocked = guardReady();
      if (blocked) return blocked;
      const result = toggleSnapshotHabitCheckin(
        currentState.snapshot,
        habitId,
        dateIso,
        todayIso ?? getBeijingToday(clockNow()),
      );
      if (!result.ok) return { ok: false, error: result.error, state: currentState };
      return commitSnapshot(result.snapshot, {
        habit: result.habit,
        checked: result.checked,
      });
    },
    importSnapshot(input) {
      const state = ensureHydrated();
      const validated = validateHabitSnapshot(input);
      if (!validated.ok) return { ok: false, error: validated.error, state };
      return commitSnapshot(validated.value);
    },
    resetAll() {
      return commitSnapshot(createEmptySnapshot());
    },
    loadSamples(todayIso) {
      const blocked = guardReady();
      if (blocked) return blocked;
      const sample = createSampleSnapshot(todayIso ?? getBeijingToday(clockNow()));
      return commitSnapshot(sample);
    },
    exportJson() {
      return JSON.stringify(ensureHydrated().snapshot, null, 2);
    },
    readAiSummary(todayIso) {
      const state = ensureHydrated();
      const date = todayIso ?? getBeijingToday(clockNow());
      if (state.status === 'corrupt') {
        return `【习惯打卡摘要 · ${date}】本地习惯数据待恢复，请先在「习惯」页面备份或导入后再引用。`;
      }
      return formatHabitAiSummary(state.snapshot.habits, date);
    },
  };
}

export const habitTrackerStore = createHabitStore();

export function readHabitTrackerSummary(todayIso?: string): string {
  return habitTrackerStore.readAiSummary(todayIso);
}
