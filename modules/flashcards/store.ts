import {
  addFlashcard,
  applyBulkFlashcards,
  applyCardReview,
  createEmptyState,
  deleteFlashcard,
  getTodayBeijingDate,
  serializeFlashcardsJson,
  updateFlashcard,
  validateFlashcardsState,
  type Flashcard,
  type FlashcardDraftInput,
  type FlashcardsState,
  type NormalizedFlashcardDraft,
  type ReviewRating,
} from './model';

export const FLASHCARDS_STORAGE_KEY = 'qishi-standalone-flashcards-v1';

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
  addEventListener: (type: string, listener: (event: StorageEventLike) => void) => void;
  removeEventListener: (type: string, listener: (event: StorageEventLike) => void) => void;
}>;

export type FlashcardsStoreStatus = 'ready' | 'corrupt' | 'memory-only';

export type FlashcardsStoreSnapshot = Readonly<{
  status: FlashcardsStoreStatus;
  state: FlashcardsState;
  rawBackup: string | null;
  corruptReason: string | null;
  storageError: string | null;
}>;

export type StoreActionResult =
  | Readonly<{ ok: true; snapshot: FlashcardsStoreSnapshot; affectedCard?: Flashcard }>
  | Readonly<{ ok: false; error: string; snapshot: FlashcardsStoreSnapshot }>;

export type FlashcardsStoreOptions = Readonly<{
  storage?: StorageLike | null;
  eventTarget?: StorageEventTargetLike | null;
  storageKey?: string;
  now?: () => Date;
}>;

export type FlashcardsStore = Readonly<{
  getSnapshot: () => FlashcardsStoreSnapshot;
  getServerSnapshot: () => FlashcardsStoreSnapshot;
  subscribe: (listener: () => void) => () => void;
  addCard: (input: FlashcardDraftInput) => StoreActionResult;
  updateCard: (id: string, input: FlashcardDraftInput) => StoreActionResult;
  deleteCard: (id: string) => StoreActionResult;
  reviewCard: (id: string, rating: ReviewRating) => StoreActionResult;
  bulkImportCards: (drafts: readonly NormalizedFlashcardDraft[]) => StoreActionResult;
  replaceWithImportedState: (nextState: FlashcardsState) => StoreActionResult;
  resetAll: () => StoreActionResult;
  reloadFromStorage: () => FlashcardsStoreSnapshot;
  dismissStorageError: () => void;
}>;

function readErrorProps(error: unknown): { name: string; code: number | null; message: string } {
  if (!error || typeof error !== 'object') {
    return { name: '', code: null, message: typeof error === 'string' ? error : '' };
  }
  const record = error as Record<string, unknown>;
  const name = typeof record.name === 'string' ? record.name : '';
  const code = typeof record.code === 'number' && Number.isFinite(record.code) ? record.code : null;
  const message = typeof record.message === 'string' ? record.message : '';
  return { name, code, message };
}

export function isQuotaExceededError(error: unknown): boolean {
  const { name, code, message } = readErrorProps(error);
  if (name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED') return true;
  if (code === 22 || code === 1014) return true;
  return /quota/i.test(message);
}

export function isSecurityStorageError(error: unknown): boolean {
  const { name, code, message } = readErrorProps(error);
  if (name === 'SecurityError' || code === 18) return true;
  return /security|access is denied|storage is disabled/i.test(message);
}

function resolveDefaultStorage(): { storage: StorageLike | null; error: string | null } {
  try {
    const scope =
      typeof window !== 'undefined'
        ? (window as unknown as { localStorage?: unknown })
        : typeof globalThis !== 'undefined'
          ? (globalThis as { localStorage?: unknown })
          : null;
    const candidate = scope?.localStorage;
    if (
      candidate &&
      typeof candidate === 'object' &&
      typeof (candidate as StorageLike).getItem === 'function' &&
      typeof (candidate as StorageLike).setItem === 'function' &&
      typeof (candidate as StorageLike).removeItem === 'function'
    ) {
      return { storage: candidate as StorageLike, error: null };
    }
    return { storage: null, error: null };
  } catch (error) {
    return {
      storage: null,
      error: isSecurityStorageError(error)
        ? '浏览器安全策略限制了本地存储，当前仅在内存中暂存闪卡。'
        : '无法访问本地存储，当前仅在内存中暂存闪卡。',
    };
  }
}

function resolveDefaultEventTarget(): StorageEventTargetLike | null {
  if (typeof window === 'undefined') return null;
  if (
    typeof window.addEventListener === 'function' &&
    typeof window.removeEventListener === 'function'
  ) {
    return window as unknown as StorageEventTargetLike;
  }
  return null;
}

function formatWriteError(error: unknown): string {
  if (isQuotaExceededError(error)) {
    return '浏览器本地存储空间已满，本次修改未能保存。请先导出 JSON 备份或清理旧闪卡。';
  }
  if (isSecurityStorageError(error)) {
    return '浏览器安全策略拒绝写入本地存储，本次修改未能保存。';
  }
  return '写入本地存储失败，本次修改未能保存。';
}

function snapshotsEqual(left: FlashcardsStoreSnapshot, right: FlashcardsStoreSnapshot): boolean {
  if (
    left.status !== right.status ||
    left.rawBackup !== right.rawBackup ||
    left.corruptReason !== right.corruptReason ||
    left.storageError !== right.storageError
  ) {
    return false;
  }
  if (left.state === right.state) return true;
  if (
    left.state.updatedAt !== right.state.updatedAt ||
    left.state.cards.length !== right.state.cards.length
  ) {
    return false;
  }
  return serializeFlashcardsJson(left.state) === serializeFlashcardsJson(right.state);
}

export function createFlashcardsStore(options: FlashcardsStoreOptions = {}): FlashcardsStore {
  const storageKey = options.storageKey ?? FLASHCARDS_STORAGE_KEY;
  const nowFn = options.now ?? (() => new Date());
  const today = () => getTodayBeijingDate(nowFn());

  const resolvedStorage =
    'storage' in options
      ? { storage: options.storage ?? null, error: null }
      : resolveDefaultStorage();
  const storage = resolvedStorage.storage;
  const eventTarget =
    'eventTarget' in options ? (options.eventTarget ?? null) : resolveDefaultEventTarget();

  function parseRawSnapshot(raw: string | null): FlashcardsStoreSnapshot {
    const todayDate = today();
    if (raw === null || raw.trim() === '') {
      return {
        status: 'ready',
        state: createEmptyState(todayDate),
        rawBackup: null,
        corruptReason: null,
        storageError: null,
      };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return {
        status: 'corrupt',
        state: createEmptyState(todayDate),
        rawBackup: raw,
        corruptReason: '本地闪卡数据 JSON 解析失败，已保留原始内容供备份恢复。',
        storageError: null,
      };
    }

    const validated = validateFlashcardsState(parsed, todayDate);
    if (!validated.ok) {
      return {
        status: 'corrupt',
        state: createEmptyState(todayDate),
        rawBackup: raw,
        corruptReason: `本地闪卡数据结构校验失败：${validated.error}`,
        storageError: null,
      };
    }

    return {
      status: 'ready',
      state: validated.value,
      rawBackup: null,
      corruptReason: null,
      storageError: null,
    };
  }

  function readStorageSnapshot(): FlashcardsStoreSnapshot {
    const todayDate = today();
    if (!storage) {
      return {
        status: 'memory-only',
        state: createEmptyState(todayDate),
        rawBackup: null,
        corruptReason: null,
        storageError: resolvedStorage.error,
      };
    }
    try {
      const raw = storage.getItem(storageKey);
      return parseRawSnapshot(raw);
    } catch (error) {
      return {
        status: 'memory-only',
        state: createEmptyState(todayDate),
        rawBackup: null,
        corruptReason: null,
        storageError: isSecurityStorageError(error)
          ? '浏览器安全策略拒绝读取本地存储，当前仅在内存中运行。'
          : '读取本地存储失败，当前仅在内存中运行。',
      };
    }
  }

  let snapshot: FlashcardsStoreSnapshot = readStorageSnapshot();
  const listeners = new Set<() => void>();
  let listening = false;

  function emit(): void {
    for (const listener of Array.from(listeners)) {
      listener();
    }
  }

  function setSnapshotIfChanged(next: FlashcardsStoreSnapshot): void {
    if (snapshotsEqual(snapshot, next)) return;
    snapshot = next;
    emit();
  }

  function handleStorageEvent(event: StorageEventLike): void {
    if (event.key !== null && event.key !== storageKey) return;
    if (event.storageArea !== undefined && event.storageArea !== null && storage && event.storageArea !== storage) {
      return;
    }
    const next =
      event.key === storageKey && event.newValue !== undefined
        ? parseRawSnapshot(event.newValue)
        : readStorageSnapshot();
    setSnapshotIfChanged(next);
  }

  function ensureWriteAllowed(allowFromCorrupt: boolean): string | null {
    if (snapshot.status === 'corrupt' && !allowFromCorrupt) {
      return '检测到损坏的本地闪卡数据，已保护原始备份不被覆盖；请先导出原始文本，再通过覆盖导入或重置恢复。';
    }
    return null;
  }

  function persistState(
    nextState: FlashcardsState,
    optionsPersist: { allowFromCorrupt: boolean; affectedCard?: Flashcard },
  ): StoreActionResult {
    const blocked = ensureWriteAllowed(optionsPersist.allowFromCorrupt);
    if (blocked) {
      return { ok: false, error: blocked, snapshot };
    }

    if (!storage) {
      snapshot = {
        status: 'memory-only',
        state: nextState,
        rawBackup: null,
        corruptReason: null,
        storageError: snapshot.storageError,
      };
      emit();
      return { ok: true, snapshot, affectedCard: optionsPersist.affectedCard };
    }

    try {
      storage.setItem(storageKey, serializeFlashcardsJson(nextState));
    } catch (error) {
      const message = formatWriteError(error);
      setSnapshotIfChanged({
        ...snapshot,
        storageError: message,
      });
      return { ok: false, error: message, snapshot };
    }

    snapshot = {
      status: 'ready',
      state: nextState,
      rawBackup: null,
      corruptReason: null,
      storageError: null,
    };
    emit();
    return { ok: true, snapshot, affectedCard: optionsPersist.affectedCard };
  }

  return {
    getSnapshot() {
      return snapshot;
    },

    getServerSnapshot() {
      return snapshot;
    },

    subscribe(listener) {
      listeners.add(listener);
      if (!listening && listeners.size === 1 && eventTarget) {
        eventTarget.addEventListener('storage', handleStorageEvent);
        listening = true;
      }
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        listeners.delete(listener);
        if (listening && listeners.size === 0 && eventTarget) {
          eventTarget.removeEventListener('storage', handleStorageEvent);
          listening = false;
        }
      };
    },

    addCard(input) {
      const blocked = ensureWriteAllowed(false);
      if (blocked) return { ok: false, error: blocked, snapshot };
      const result = addFlashcard(snapshot.state, input, today());
      if (!result.ok) return { ok: false, error: result.error, snapshot };
      return persistState(result.state, {
        allowFromCorrupt: false,
        affectedCard: result.affectedCard,
      });
    },

    updateCard(id, input) {
      const blocked = ensureWriteAllowed(false);
      if (blocked) return { ok: false, error: blocked, snapshot };
      const result = updateFlashcard(snapshot.state, id, input, today());
      if (!result.ok) return { ok: false, error: result.error, snapshot };
      return persistState(result.state, {
        allowFromCorrupt: false,
        affectedCard: result.affectedCard,
      });
    },

    deleteCard(id) {
      const blocked = ensureWriteAllowed(false);
      if (blocked) return { ok: false, error: blocked, snapshot };
      const result = deleteFlashcard(snapshot.state, id, today());
      if (!result.ok) return { ok: false, error: result.error, snapshot };
      return persistState(result.state, {
        allowFromCorrupt: false,
        affectedCard: result.affectedCard,
      });
    },

    reviewCard(id, rating) {
      const blocked = ensureWriteAllowed(false);
      if (blocked) return { ok: false, error: blocked, snapshot };
      const result = applyCardReview(snapshot.state, id, rating, today());
      if (!result.ok) return { ok: false, error: result.error, snapshot };
      return persistState(result.state, {
        allowFromCorrupt: false,
        affectedCard: result.affectedCard,
      });
    },

    bulkImportCards(drafts) {
      const blocked = ensureWriteAllowed(false);
      if (blocked) return { ok: false, error: blocked, snapshot };
      const result = applyBulkFlashcards(snapshot.state, drafts, today());
      if (!result.ok) return { ok: false, error: result.error, snapshot };
      return persistState(result.state, { allowFromCorrupt: false });
    },

    replaceWithImportedState(nextState) {
      const validated = validateFlashcardsState(nextState, today());
      if (!validated.ok) {
        return { ok: false, error: validated.error, snapshot };
      }
      return persistState(validated.value, { allowFromCorrupt: true });
    },

    resetAll() {
      const empty = createEmptyState(today());
      if (storage) {
        try {
          storage.removeItem(storageKey);
        } catch (error) {
          const message = formatWriteError(error);
          setSnapshotIfChanged({
            ...snapshot,
            storageError: message,
          });
          return { ok: false, error: message, snapshot };
        }
      }
      snapshot = {
        status: storage ? 'ready' : 'memory-only',
        state: empty,
        rawBackup: null,
        corruptReason: null,
        storageError: null,
      };
      emit();
      return { ok: true, snapshot };
    },

    reloadFromStorage() {
      const next = readStorageSnapshot();
      setSnapshotIfChanged(next);
      return snapshot;
    },

    dismissStorageError() {
      if (!snapshot.storageError) return;
      snapshot = { ...snapshot, storageError: null };
      emit();
    },
  };
}

export const flashcardsStore = createFlashcardsStore();
