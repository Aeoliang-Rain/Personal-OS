import {
  advanceApplicationStage,
  createApplicationRecord,
  exportApplicationTrackerJson,
  getBeijingToday,
  MAX_APPLICATIONS,
  parseApplicationTrackerImport,
  setApplicationStage,
  toggleChecklistItem,
  updateApplicationRecord,
  type ApplicationDraft,
  type ApplicationRecord,
  type ApplicationStage,
} from './model';

export const APPLICATION_TRACKER_STORAGE_KEY = 'qishi-standalone-application-tracker-v1';

export type StorageLike = Readonly<{
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}>;

export type StorageEventLike = Readonly<{
  key: string | null;
  newValue?: string | null;
  storageArea?: unknown;
}>;

export type StorageEventTargetLike = Readonly<{
  addEventListener: (type: 'storage', listener: (event: StorageEventLike) => void) => void;
  removeEventListener: (type: 'storage', listener: (event: StorageEventLike) => void) => void;
}>;

export type ApplicationTrackerStoreStatus = 'ready' | 'corrupt' | 'storage-unavailable';

export type ApplicationTrackerStoreState = Readonly<{
  status: ApplicationTrackerStoreStatus;
  items: readonly ApplicationRecord[];
  persistent: boolean;
  rawBackup: string | null;
  error: string | null;
}>;

export type StoreActionResult =
  | Readonly<{ ok: true; state: ApplicationTrackerStoreState }>
  | Readonly<{ ok: false; error: string; state: ApplicationTrackerStoreState }>;

export type ApplicationTrackerStoreOptions = Readonly<{
  storage?: StorageLike | null;
  eventTarget?: StorageEventTargetLike | null;
  storageKey?: string;
  now?: () => Date;
}>;

export type ApplicationTrackerStore = Readonly<{
  getState: () => ApplicationTrackerStoreState;
  getSnapshot: () => ApplicationTrackerStoreState;
  subscribe: (listener: () => void) => () => void;
  reload: () => ApplicationTrackerStoreState;
  addItem: (draft: ApplicationDraft) => StoreActionResult;
  updateItem: (id: string, draft: ApplicationDraft) => StoreActionResult;
  deleteItem: (id: string) => StoreActionResult;
  advanceStage: (id: string) => StoreActionResult;
  setStage: (id: string, stage: ApplicationStage) => StoreActionResult;
  toggleChecklist: (id: string, checklistItemId: string) => StoreActionResult;
  importJson: (raw: string) => StoreActionResult;
  resetAll: () => StoreActionResult;
  clearError: () => void;
}>;

export function isQuotaExceededError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { name?: unknown; code?: unknown; message?: unknown };
  const name = typeof candidate.name === 'string' ? candidate.name : '';
  const code = typeof candidate.code === 'number' ? candidate.code : -1;
  if (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    name === 'QUOTA_EXCEEDED_ERR'
  ) {
    return true;
  }
  if (code === 22 || code === 1014) {
    return true;
  }
  if (name === 'DOMException' && typeof candidate.message === 'string' && /quota/i.test(candidate.message)) {
    return true;
  }
  return false;
}

function isSecurityError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { name?: unknown; code?: unknown };
  return candidate.name === 'SecurityError' || candidate.code === 18;
}

function resolveDefaultStorage(): { storage: StorageLike | null; accessDenied: boolean } {
  if (typeof globalThis === 'undefined') {
    return { storage: null, accessDenied: false };
  }
  try {
    const scope = globalThis as { localStorage?: unknown; window?: { localStorage?: unknown } };
    const candidate = scope.localStorage ?? scope.window?.localStorage ?? null;
    if (
      candidate &&
      typeof candidate === 'object' &&
      typeof (candidate as StorageLike).getItem === 'function' &&
      typeof (candidate as StorageLike).setItem === 'function' &&
      typeof (candidate as StorageLike).removeItem === 'function'
    ) {
      return { storage: candidate as StorageLike, accessDenied: false };
    }
    return { storage: null, accessDenied: false };
  } catch (error) {
    return { storage: null, accessDenied: isSecurityError(error) || true };
  }
}

function resolveDefaultEventTarget(): StorageEventTargetLike | null {
  if (typeof globalThis === 'undefined') return null;
  try {
    const scope = globalThis as { window?: unknown };
    const win = scope.window;
    if (
      win &&
      typeof win === 'object' &&
      typeof (win as StorageEventTargetLike).addEventListener === 'function' &&
      typeof (win as StorageEventTargetLike).removeEventListener === 'function'
    ) {
      return win as StorageEventTargetLike;
    }
    return null;
  } catch {
    return null;
  }
}

function statesEqual(a: ApplicationTrackerStoreState, b: ApplicationTrackerStoreState): boolean {
  if (a === b) return true;
  if (
    a.status !== b.status ||
    a.persistent !== b.persistent ||
    a.rawBackup !== b.rawBackup ||
    a.error !== b.error ||
    a.items.length !== b.items.length
  ) {
    return false;
  }
  return JSON.stringify(a.items) === JSON.stringify(b.items);
}

const CORRUPT_BLOCK_ERROR = '检测到损坏的本地存储备份，请先导出备份并确认重置或导入有效 JSON 后再继续编辑。';

export function createApplicationTrackerStore(
  options: ApplicationTrackerStoreOptions = {},
): ApplicationTrackerStore {
  const storageKey = options.storageKey ?? APPLICATION_TRACKER_STORAGE_KEY;
  const getNow = options.now ?? (() => new Date());
  const hasExplicitStorage = Object.prototype.hasOwnProperty.call(options, 'storage');
  const hasExplicitEventTarget = Object.prototype.hasOwnProperty.call(options, 'eventTarget');

  let activeStorage: StorageLike | null = null;
  let hydrated = false;
  let currentState: ApplicationTrackerStoreState = {
    status: 'storage-unavailable',
    items: [],
    persistent: false,
    rawBackup: null,
    error: null,
  };

  const listeners = new Set<() => void>();
  let boundEventTarget: StorageEventTargetLike | null = null;

  function notify() {
    for (const listener of Array.from(listeners)) {
      listener();
    }
  }

  function setState(next: ApplicationTrackerStoreState) {
    if (statesEqual(currentState, next)) return;
    currentState = next;
    notify();
  }

  function decodeRawToState(raw: string | null, persistent: boolean): ApplicationTrackerStoreState {
    if (raw === null || raw.trim() === '') {
      return {
        status: persistent ? 'ready' : 'storage-unavailable',
        items: [],
        persistent,
        rawBackup: null,
        error: null,
      };
    }
    const parsed = parseApplicationTrackerImport(raw);
    if (!parsed.ok) {
      return {
        status: 'corrupt',
        items: [],
        persistent,
        rawBackup: raw,
        error: `本地存储数据格式异常（${parsed.error}），已保留原始备份且未自动覆盖。`,
      };
    }
    return {
      status: 'ready',
      items: parsed.value.items,
      persistent,
      rawBackup: null,
      error: null,
    };
  }

  function getResolvedStorage(): { storage: StorageLike | null; accessDenied: boolean } {
    if (hasExplicitStorage) {
      return { storage: options.storage ?? null, accessDenied: false };
    }
    return resolveDefaultStorage();
  }

  function getResolvedEventTarget(): StorageEventTargetLike | null {
    if (hasExplicitEventTarget) {
      return options.eventTarget ?? null;
    }
    return resolveDefaultEventTarget();
  }

  function hydrate(force = false): ApplicationTrackerStoreState {
    if (hydrated && !force) return currentState;
    hydrated = true;

    const { storage, accessDenied } = getResolvedStorage();
    activeStorage = storage;

    if (!storage) {
      const next: ApplicationTrackerStoreState = {
        status: 'storage-unavailable',
        items: force ? currentState.items : [],
        persistent: false,
        rawBackup: null,
        error: accessDenied ? '当前环境拒绝访问本地存储，改动仅保存在本次会话内存中。' : null,
      };
      if (!statesEqual(currentState, next)) {
        currentState = next;
        if (force) notify();
      }
      return currentState;
    }

    try {
      const raw = storage.getItem(storageKey);
      const next = decodeRawToState(raw, true);
      if (!statesEqual(currentState, next)) {
        currentState = next;
        if (force) notify();
      }
      return currentState;
    } catch (error) {
      const next: ApplicationTrackerStoreState = {
        status: 'storage-unavailable',
        items: force ? currentState.items : [],
        persistent: false,
        rawBackup: null,
        error: isSecurityError(error)
          ? '浏览器安全策略阻止读取本地存储，改动仅保存在本次会话内存中。'
          : '读取本地存储失败，改动仅保存在本次会话内存中。',
      };
      if (!statesEqual(currentState, next)) {
        currentState = next;
        if (force) notify();
      }
      return currentState;
    }
  }

  function handleStorageEvent(event: StorageEventLike) {
    if (!event || typeof event !== 'object') return;
    if (event.storageArea != null && activeStorage != null && event.storageArea !== activeStorage) {
      return;
    }
    if (event.key !== null && event.key !== storageKey) {
      return;
    }

    hydrated = true;
    const { storage } = getResolvedStorage();
    activeStorage = storage;

    if (event.key === null) {
      setState(decodeRawToState(null, storage !== null));
      return;
    }

    if (typeof event.newValue === 'string' || event.newValue === null) {
      setState(decodeRawToState(event.newValue, true));
      return;
    }

    hydrate(true);
  }

  function ensureStorageSubscription() {
    if (boundEventTarget) return;
    const target = getResolvedEventTarget();
    if (!target) return;
    target.addEventListener('storage', handleStorageEvent);
    boundEventTarget = target;
  }

  function teardownStorageSubscription() {
    if (!boundEventTarget) return;
    boundEventTarget.removeEventListener('storage', handleStorageEvent);
    boundEventTarget = null;
  }

  function commitItems(nextItems: readonly ApplicationRecord[]): StoreActionResult {
    const state = hydrate();
    if (nextItems.length > MAX_APPLICATIONS) {
      const error = `最多保存 ${MAX_APPLICATIONS} 条申请记录`;
      return { ok: false, error, state };
    }

    if (!activeStorage || !state.persistent) {
      const nextState: ApplicationTrackerStoreState = {
        status: 'storage-unavailable',
        items: nextItems,
        persistent: false,
        rawBackup: null,
        error: state.error,
      };
      setState(nextState);
      return { ok: true, state: currentState };
    }

    const serialized = exportApplicationTrackerJson(nextItems);
    try {
      activeStorage.setItem(storageKey, serialized);
      const nextState: ApplicationTrackerStoreState = {
        status: 'ready',
        items: nextItems,
        persistent: true,
        rawBackup: null,
        error: null,
      };
      setState(nextState);
      return { ok: true, state: currentState };
    } catch (error) {
      if (isQuotaExceededError(error)) {
        const message = '浏览器本地存储空间已满，未能保存本次更改。请先导出备份或清理部分记录。';
        const nextState: ApplicationTrackerStoreState = {
          ...state,
          error: message,
        };
        setState(nextState);
        return { ok: false, error: message, state: currentState };
      }

      if (isSecurityError(error)) {
        const message = '浏览器安全策略阻止写入本地存储，本次改动仅保存在会话内存中。';
        const nextState: ApplicationTrackerStoreState = {
          status: 'storage-unavailable',
          items: nextItems,
          persistent: false,
          rawBackup: null,
          error: message,
        };
        setState(nextState);
        return { ok: true, state: currentState };
      }

      const message = '写入本地存储失败，未能保存本次更改。';
      const nextState: ApplicationTrackerStoreState = {
        ...state,
        error: message,
      };
      setState(nextState);
      return { ok: false, error: message, state: currentState };
    }
  }

  function guardNotCorrupt(): StoreActionResult | null {
    const state = hydrate();
    if (state.status === 'corrupt') {
      return { ok: false, error: CORRUPT_BLOCK_ERROR, state };
    }
    return null;
  }

  return {
    getState() {
      return hydrate();
    },

    getSnapshot() {
      return hydrate();
    },

    subscribe(listener) {
      hydrate();
      const wasEmpty = listeners.size === 0;
      listeners.add(listener);
      if (wasEmpty) {
        ensureStorageSubscription();
      }
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        listeners.delete(listener);
        if (listeners.size === 0) {
          teardownStorageSubscription();
        }
      };
    },

    reload() {
      return hydrate(true);
    },

    addItem(draft) {
      const blocked = guardNotCorrupt();
      if (blocked) return blocked;
      const state = hydrate();
      const today = getBeijingToday(getNow());
      const created = createApplicationRecord(draft, {
        todayDate: today,
        existingCount: state.items.length,
      });
      if (!created.ok) {
        return { ok: false, error: created.error, state };
      }
      return commitItems([created.value, ...state.items]);
    },

    updateItem(id, draft) {
      const blocked = guardNotCorrupt();
      if (blocked) return blocked;
      const state = hydrate();
      const index = state.items.findIndex(item => item.id === id);
      if (index < 0) {
        return { ok: false, error: '未找到要编辑的申请记录', state };
      }
      const today = getBeijingToday(getNow());
      const updated = updateApplicationRecord(state.items[index], draft, today);
      if (!updated.ok) {
        return { ok: false, error: updated.error, state };
      }
      const nextItems = state.items.map((item, idx) => (idx === index ? updated.value : item));
      return commitItems(nextItems);
    },

    deleteItem(id) {
      const blocked = guardNotCorrupt();
      if (blocked) return blocked;
      const state = hydrate();
      if (!state.items.some(item => item.id === id)) {
        return { ok: false, error: '未找到要删除的申请记录', state };
      }
      const nextItems = state.items.filter(item => item.id !== id);
      return commitItems(nextItems);
    },

    advanceStage(id) {
      const blocked = guardNotCorrupt();
      if (blocked) return blocked;
      const state = hydrate();
      const target = state.items.find(item => item.id === id);
      if (!target) {
        return { ok: false, error: '未找到目标申请记录', state };
      }
      const today = getBeijingToday(getNow());
      const advanced = advanceApplicationStage(target, today);
      if (advanced === target) {
        return { ok: true, state };
      }
      const nextItems = state.items.map(item => (item.id === id ? advanced : item));
      return commitItems(nextItems);
    },

    setStage(id, stage) {
      const blocked = guardNotCorrupt();
      if (blocked) return blocked;
      const state = hydrate();
      const target = state.items.find(item => item.id === id);
      if (!target) {
        return { ok: false, error: '未找到目标申请记录', state };
      }
      const today = getBeijingToday(getNow());
      const next = setApplicationStage(target, stage, today);
      if (next === target) {
        return { ok: true, state };
      }
      const nextItems = state.items.map(item => (item.id === id ? next : item));
      return commitItems(nextItems);
    },

    toggleChecklist(id, checklistItemId) {
      const blocked = guardNotCorrupt();
      if (blocked) return blocked;
      const state = hydrate();
      const target = state.items.find(item => item.id === id);
      if (!target) {
        return { ok: false, error: '未找到目标申请记录', state };
      }
      const today = getBeijingToday(getNow());
      const next = toggleChecklistItem(target, checklistItemId, today);
      if (next === target) {
        return { ok: false, error: '未找到目标材料清单项', state };
      }
      const nextItems = state.items.map(item => (item.id === id ? next : item));
      return commitItems(nextItems);
    },

    importJson(raw) {
      const state = hydrate();
      const parsed = parseApplicationTrackerImport(raw);
      if (!parsed.ok) {
        return { ok: false, error: parsed.error, state };
      }
      return commitItems(parsed.value.items);
    },

    resetAll() {
      const state = hydrate();
      if (!activeStorage || !state.persistent) {
        const nextState: ApplicationTrackerStoreState = {
          status: 'storage-unavailable',
          items: [],
          persistent: false,
          rawBackup: null,
          error: null,
        };
        setState(nextState);
        return { ok: true, state: currentState };
      }
      try {
        activeStorage.removeItem(storageKey);
        const nextState: ApplicationTrackerStoreState = {
          status: 'ready',
          items: [],
          persistent: true,
          rawBackup: null,
          error: null,
        };
        setState(nextState);
        return { ok: true, state: currentState };
      } catch (error) {
        if (isSecurityError(error)) {
          const nextState: ApplicationTrackerStoreState = {
            status: 'storage-unavailable',
            items: [],
            persistent: false,
            rawBackup: null,
            error: '浏览器安全策略阻止清理本地存储，已清空当前会话内存数据。',
          };
          setState(nextState);
          return { ok: true, state: currentState };
        }
        const message = '清空本地存储失败，请稍后重试。';
        const nextState: ApplicationTrackerStoreState = {
          ...state,
          error: message,
        };
        setState(nextState);
        return { ok: false, error: message, state: currentState };
      }
    },

    clearError() {
      const state = hydrate();
      if (!state.error) return;
      setState({ ...state, error: null });
    },
  };
}

export const applicationTrackerStore = createApplicationTrackerStore();
