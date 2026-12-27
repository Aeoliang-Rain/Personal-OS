import {
  addReadingItem,
  createEmptySnapshot,
  deleteReadingItem,
  getBeijingToday,
  logReadingSession,
  parseReadingLogImport,
  updateReadingItem,
  validateReadingLogSnapshot,
  type ParseReadingLogImportResult,
  type ReadingItemInput,
  type ReadingLogSnapshot,
  type ReadingSessionInput,
} from './model';

export const READING_LOG_STORAGE_KEY = 'qishi-standalone-reading-log-v1' as const;

export type StorageHealth = 'ok' | 'memory-only' | 'corrupt' | 'quota-exceeded' | 'error';

export type ReadingLogStoreState = Readonly<{
  snapshot: ReadingLogSnapshot;
  status: StorageHealth;
  persistent: boolean;
  rawBackup: string | null;
  storageError: string | null;
}>;

export type StorageLike = Readonly<{
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}>;

export type StorageEventLike = Readonly<{
  key: string | null;
  newValue?: string | null;
}>;

export type StorageEventTargetLike = Readonly<{
  addEventListener(type: 'storage', listener: (event: StorageEventLike) => void): void;
  removeEventListener(type: 'storage', listener: (event: StorageEventLike) => void): void;
}>;

export type StoreActionResult =
  | Readonly<{ ok: true; snapshot: ReadingLogSnapshot }>
  | Readonly<{ ok: false; error: string }>;

export type ReadingLogStoreOptions = Readonly<{
  storage?: StorageLike | null;
  eventTarget?: StorageEventTargetLike | null;
  key?: string;
  now?: () => Date;
}>;

export type ReadingLogStore = Readonly<{
  key: string;
  getState(): ReadingLogStoreState;
  getServerState(): ReadingLogStoreState;
  getSnapshot(): ReadingLogSnapshot;
  getServerSnapshot(): ReadingLogSnapshot;
  subscribe(listener: () => void): () => void;
  reload(): ReadingLogStoreState;
  addItem(input: ReadingItemInput): StoreActionResult;
  updateItem(itemId: string, input: ReadingItemInput): StoreActionResult;
  logSession(itemId: string, input: ReadingSessionInput): StoreActionResult;
  deleteItem(itemId: string): StoreActionResult;
  importSnapshot(rawJson: string): ParseReadingLogImportResult;
  resetAll(): StoreActionResult;
}>;

export function isQuotaExceededError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { name?: unknown; code?: unknown };
  return (
    candidate.name === 'QuotaExceededError' ||
    candidate.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    candidate.code === 22 ||
    candidate.code === 1014
  );
}

export function isSecurityStorageError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { name?: unknown; code?: unknown };
  return candidate.name === 'SecurityError' || candidate.code === 18;
}

function resolveDefaultStorage(): { storage: StorageLike | null; denied: boolean } {
  try {
    const candidate = (globalThis as { localStorage?: unknown }).localStorage;
    if (
      candidate &&
      typeof candidate === 'object' &&
      typeof (candidate as StorageLike).getItem === 'function' &&
      typeof (candidate as StorageLike).setItem === 'function' &&
      typeof (candidate as StorageLike).removeItem === 'function'
    ) {
      return { storage: candidate as StorageLike, denied: false };
    }
    return { storage: null, denied: false };
  } catch (error) {
    return { storage: null, denied: isSecurityStorageError(error) || true };
  }
}

function resolveDefaultEventTarget(): StorageEventTargetLike | null {
  try {
    const candidate = (globalThis as { window?: unknown }).window;
    if (
      candidate &&
      typeof candidate === 'object' &&
      typeof (candidate as StorageEventTargetLike).addEventListener === 'function' &&
      typeof (candidate as StorageEventTargetLike).removeEventListener === 'function'
    ) {
      return candidate as StorageEventTargetLike;
    }
    return null;
  } catch {
    return null;
  }
}

function statesEquivalent(left: ReadingLogStoreState, right: ReadingLogStoreState): boolean {
  if (
    left.status !== right.status ||
    left.persistent !== right.persistent ||
    left.rawBackup !== right.rawBackup ||
    left.storageError !== right.storageError
  ) {
    return false;
  }
  return JSON.stringify(left.snapshot) === JSON.stringify(right.snapshot);
}

export function createReadingLogStore(options: ReadingLogStoreOptions = {}): ReadingLogStore {
  const storageKey = options.key ?? READING_LOG_STORAGE_KEY;
  const nowFn = options.now ?? (() => new Date());
  const resolved = 'storage' in options
    ? { storage: options.storage ?? null, denied: false }
    : resolveDefaultStorage();
  const storage = resolved.storage;
  let readDenied = resolved.denied;
  const eventTarget = 'eventTarget' in options
    ? (options.eventTarget ?? null)
    : resolveDefaultEventTarget();

  function today(): string {
    return getBeijingToday(nowFn());
  }

  function parseRawToState(raw: string | null): ReadingLogStoreState {
    if (raw === null || raw === '') {
      return Object.freeze({
        snapshot: createEmptySnapshot(today()),
        status: 'ok',
        persistent: true,
        rawBackup: null,
        storageError: null,
      });
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return Object.freeze({
        snapshot: createEmptySnapshot(today()),
        status: 'corrupt',
        persistent: false,
        rawBackup: raw,
        storageError: '本地阅读记录数据损坏，已保留原始备份以避免覆盖。请复制备份后确认重置或导入有效 JSON。',
      });
    }

    const validated = validateReadingLogSnapshot(parsed);
    if (!validated.ok) {
      return Object.freeze({
        snapshot: createEmptySnapshot(today()),
        status: 'corrupt',
        persistent: false,
        rawBackup: raw,
        storageError: `本地阅读记录校验失败（${validated.error}），已保留原始备份以避免覆盖。`,
      });
    }

    return Object.freeze({
      snapshot: validated.value,
      status: 'ok',
      persistent: true,
      rawBackup: null,
      storageError: null,
    });
  }

  function loadInitialState(): ReadingLogStoreState {
    if (!storage) {
      return Object.freeze({
        snapshot: createEmptySnapshot(today()),
        status: 'memory-only',
        persistent: false,
        rawBackup: null,
        storageError: readDenied ? '当前环境禁止访问本地存储（SecurityError），更改仅保留在本次会话中。' : null,
      });
    }
    try {
      const raw = storage.getItem(storageKey);
      return parseRawToState(raw);
    } catch (error) {
      readDenied = true;
      return Object.freeze({
        snapshot: createEmptySnapshot(today()),
        status: 'memory-only',
        persistent: false,
        rawBackup: null,
        storageError: isSecurityStorageError(error)
          ? '本地存储读取被安全策略拒绝（SecurityError），当前以内存模式运行。'
          : '无法读取本地存储，当前以内存模式运行。',
      });
    }
  }

  let state: ReadingLogStoreState = loadInitialState();
  const listeners = new Set<() => void>();
  let listeningToStorage = false;

  function notify() {
    for (const listener of Array.from(listeners)) {
      listener();
    }
  }

  function setState(next: ReadingLogStoreState) {
    if (statesEquivalent(state, next)) return;
    state = next;
    notify();
  }

  function readRawSafely(): { ok: true; raw: string | null } | { ok: false; error: unknown } {
    if (!storage) return { ok: true, raw: null };
    try {
      return { ok: true, raw: storage.getItem(storageKey) };
    } catch (error) {
      return { ok: false, error };
    }
  }

  function onStorageEvent(event: StorageEventLike) {
    if (event.key !== null && event.key !== storageKey) return;
    if (event.key === null) {
      setState(parseRawToState(null));
      return;
    }
    if (event.newValue !== undefined) {
      setState(parseRawToState(event.newValue));
      return;
    }
    const read = readRawSafely();
    if (read.ok) {
      setState(parseRawToState(read.raw));
    }
  }

  function persistSnapshot(
    nextSnapshot: ReadingLogSnapshot,
    mode: 'write' | 'reset',
    allowOverwriteCorrupt: boolean,
  ): StoreActionResult {
    if (state.status === 'corrupt' && !allowOverwriteCorrupt) {
      return {
        ok: false,
        error: '检测到已损坏的本地数据备份，请先复制备份并确认重置或导入有效备份后再编辑。',
      };
    }

    if (!storage || readDenied) {
      const nextState: ReadingLogStoreState = Object.freeze({
        snapshot: nextSnapshot,
        status: 'memory-only',
        persistent: false,
        rawBackup: null,
        storageError: state.storageError,
      });
      setState(nextState);
      return { ok: true, snapshot: nextSnapshot };
    }

    try {
      if (mode === 'reset') {
        storage.removeItem(storageKey);
      } else {
        storage.setItem(storageKey, JSON.stringify(nextSnapshot));
      }
    } catch (error) {
      if (isQuotaExceededError(error)) {
        const message = '浏览器本地存储空间已满，未能保存此次更改。请先导出备份或清理旧条目后重试。';
        setState(Object.freeze({
          ...state,
          status: 'quota-exceeded',
          storageError: message,
        }));
        return { ok: false, error: message };
      }
      if (isSecurityStorageError(error)) {
        const message = '本地存储写入被安全策略拒绝（SecurityError），此次更改未能持久化。';
        setState(Object.freeze({
          ...state,
          status: 'error',
          persistent: false,
          storageError: message,
        }));
        return { ok: false, error: message };
      }
      const message = '写入本地存储失败，此次更改未保存。';
      setState(Object.freeze({
        ...state,
        status: 'error',
        storageError: message,
      }));
      return { ok: false, error: message };
    }

    setState(Object.freeze({
      snapshot: nextSnapshot,
      status: 'ok',
      persistent: true,
      rawBackup: null,
      storageError: null,
    }));
    return { ok: true, snapshot: nextSnapshot };
  }

  function subscribe(listener: () => void): () => void {
    const wasEmpty = listeners.size === 0;
    listeners.add(listener);
    if (wasEmpty && eventTarget && !listeningToStorage) {
      try {
        eventTarget.addEventListener('storage', onStorageEvent);
        listeningToStorage = true;
      } catch {
        listeningToStorage = false;
      }
    }
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      listeners.delete(listener);
      if (listeners.size === 0 && eventTarget && listeningToStorage) {
        listeningToStorage = false;
        try {
          eventTarget.removeEventListener('storage', onStorageEvent);
        } catch {
          // Ignore teardown errors in restricted environments.
        }
      }
    };
  }

  return {
    key: storageKey,
    getState: () => state,
    getServerState: () => state,
    getSnapshot: () => state.snapshot,
    getServerSnapshot: () => state.snapshot,
    subscribe,
    reload() {
      const refreshed = loadInitialState();
      setState(refreshed);
      return state;
    },
    addItem(input) {
      if (state.status === 'corrupt') {
        return { ok: false, error: '本地数据损坏，请先确认重置或导入有效备份后再添加条目。' };
      }
      const res = addReadingItem(state.snapshot, input, today());
      if (!res.ok) return res;
      return persistSnapshot(res.value, 'write', false);
    },
    updateItem(itemId, input) {
      if (state.status === 'corrupt') {
        return { ok: false, error: '本地数据损坏，请先确认重置或导入有效备份后再编辑条目。' };
      }
      const res = updateReadingItem(state.snapshot, itemId, input, today());
      if (!res.ok) return res;
      return persistSnapshot(res.value, 'write', false);
    },
    logSession(itemId, input) {
      if (state.status === 'corrupt') {
        return { ok: false, error: '本地数据损坏，请先确认重置或导入有效备份后再记录进度。' };
      }
      const res = logReadingSession(state.snapshot, itemId, input, today());
      if (!res.ok) return res;
      return persistSnapshot(res.value, 'write', false);
    },
    deleteItem(itemId) {
      if (state.status === 'corrupt') {
        return { ok: false, error: '本地数据损坏，请先确认重置或导入有效备份后再删除条目。' };
      }
      const res = deleteReadingItem(state.snapshot, itemId, today());
      if (!res.ok) return res;
      return persistSnapshot(res.value, 'write', false);
    },
    importSnapshot(rawJson) {
      const parsed = parseReadingLogImport(rawJson);
      if (!parsed.ok) return parsed;
      const persisted = persistSnapshot(parsed.snapshot, 'write', true);
      if (!persisted.ok) return persisted;
      return { ok: true, snapshot: persisted.snapshot, preview: parsed.preview };
    },
    resetAll() {
      const empty = createEmptySnapshot(today());
      return persistSnapshot(empty, 'reset', true);
    },
  };
}

export const readingLogStore: ReadingLogStore = createReadingLogStore();
