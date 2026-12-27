import {
  addExpense as addExpenseToSnapshot,
  addRecurringTemplate as addTemplateToSnapshot,
  applyRecurringTemplate as applyTemplateToSnapshot,
  copyMonthlyBudgetPlan as copyPlanInSnapshot,
  createEmptySnapshot,
  createSampleSnapshot,
  deleteExpense as deleteExpenseFromSnapshot,
  deleteRecurringTemplate as deleteTemplateFromSnapshot,
  formatStudyBudgetAiSummary,
  getBeijingToday,
  serializeStudyBudgetSnapshot,
  setMonthlyBudgetPlan as setPlanInSnapshot,
  updateExpense as updateExpenseInSnapshot,
  updateRecurringTemplate as updateTemplateInSnapshot,
  validateStudyBudgetSnapshot,
  type CategoryBudgets,
  type ExpenseEntry,
  type ExpenseInput,
  type MonthlyBudgetPlan,
  type RecurringTemplate,
  type RecurringTemplateInput,
  type StudyBudgetSnapshot,
} from './model';

export const STUDY_BUDGET_STORAGE_KEY = 'qishi-standalone-study-budget-v1';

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
  addEventListener: (
    type: 'storage',
    listener: (event: StorageEventLike) => void,
  ) => void;
  removeEventListener: (
    type: 'storage',
    listener: (event: StorageEventLike) => void,
  ) => void;
}>;

export type StudyBudgetStoreState = Readonly<{
  status: 'ready' | 'corrupt';
  snapshot: StudyBudgetSnapshot;
  rawBackup: string | null;
  corruptReason: string | null;
  persistent: boolean;
  storageNotice: string | null;
}>;

export type StudyBudgetStoreResult =
  | Readonly<{
      ok: true;
      state: StudyBudgetStoreState;
      plan?: MonthlyBudgetPlan;
      expense?: ExpenseEntry;
      template?: RecurringTemplate;
    }>
  | Readonly<{ ok: false; error: string; state: StudyBudgetStoreState }>;

export type StudyBudgetStoreOptions = Readonly<{
  storage?: StorageLike | null;
  eventTarget?: StorageEventTargetLike | null;
  key?: string;
  now?: () => Date;
}>;

export type StudyBudgetStore = Readonly<{
  storageKey: string;
  getState: () => StudyBudgetStoreState;
  subscribe: (listener: () => void) => () => void;
  reload: () => StudyBudgetStoreState;
  saveMonthBudget: (
    month: string,
    totalBudgetCents: number,
    categoryBudgets: CategoryBudgets,
  ) => StudyBudgetStoreResult;
  copyMonthBudget: (
    fromMonth: string,
    toMonth: string,
  ) => StudyBudgetStoreResult;
  addExpense: (input: ExpenseInput) => StudyBudgetStoreResult;
  updateExpense: (
    expenseId: string,
    input: ExpenseInput,
  ) => StudyBudgetStoreResult;
  deleteExpense: (expenseId: string) => StudyBudgetStoreResult;
  addTemplate: (input: RecurringTemplateInput) => StudyBudgetStoreResult;
  updateTemplate: (
    templateId: string,
    input: RecurringTemplateInput,
  ) => StudyBudgetStoreResult;
  deleteTemplate: (templateId: string) => StudyBudgetStoreResult;
  applyTemplate: (
    templateId: string,
    month: string,
    overrideDateIso?: string,
  ) => StudyBudgetStoreResult;
  importSnapshot: (input: unknown) => StudyBudgetStoreResult;
  resetAll: () => StudyBudgetStoreResult;
  loadSamples: (todayIso?: string) => StudyBudgetStoreResult;
  exportJson: () => string;
  readAiSummary: (month?: string, todayIso?: string) => string;
}>;

const CORRUPT_BLOCK_ERROR =
  '本地学习预算数据损坏，已原样保留原始内容。请先复制备份，再选择二次确认清空重建或导入有效 JSON 备份';

function isQuotaExceededError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as { name?: unknown; code?: unknown };
  const name = typeof record.name === 'string' ? record.name : '';
  return (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    /quota/i.test(name) ||
    record.code === 22 ||
    record.code === 1014
  );
}

function isSecurityError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as { name?: unknown; code?: unknown };
  return record.name === 'SecurityError' || record.code === 18;
}

function resolveBrowserStorage(): {
  storage: StorageLike | null;
  blocked: boolean;
} {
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

function parseRawSnapshot(raw: string | null): StudyBudgetStoreState {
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
  const validated = validateStudyBudgetSnapshot(parsed);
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
    snapshot: validated.snapshot,
    rawBackup: null,
    corruptReason: null,
    persistent: true,
    storageNotice: null,
  };
}

function describeWriteError(error: unknown): string {
  if (isQuotaExceededError(error)) {
    return '本地存储空间不足，本次修改未能保存。请先导出备份或清理浏览器存储空间';
  }
  if (isSecurityError(error)) {
    return '浏览器禁止写入本地存储，本次修改未能保存';
  }
  return '本地存储写入失败，本次修改未能保存';
}

export function createStudyBudgetStore(
  options?: StudyBudgetStoreOptions,
): StudyBudgetStore {
  const storageKey = options?.key ?? STUDY_BUDGET_STORAGE_KEY;
  const clockNow = options?.now ?? (() => new Date());
  const listeners = new Set<() => void>();
  let hydrated = false;
  let storageEventAttached = false;

  let currentState: StudyBudgetStoreState = {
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

  function readFromStorage(): StudyBudgetStoreState {
    const { storage, blocked } = getStorage();
    if (!storage) {
      return {
        status: 'ready',
        snapshot: createEmptySnapshot(),
        rawBackup: null,
        corruptReason: null,
        persistent: false,
        storageNotice: blocked
          ? '当前环境禁止访问本地存储，改动仅在本次会话内存中生效'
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
          ? '当前环境禁止读取本地存储，已切换为仅本次会话内存有效'
          : '无法读取本地存储，已切换为仅本次会话内存有效',
      };
    }
  }

  function ensureHydrated(): StudyBudgetStoreState {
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
      // Ignore detach failures in restricted environments.
    }
  }

  function commitSnapshot(
    nextSnapshot: StudyBudgetSnapshot,
    extra?: Readonly<{
      plan?: MonthlyBudgetPlan;
      expense?: ExpenseEntry;
      template?: RecurringTemplate;
    }>,
  ): StudyBudgetStoreResult {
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
          (blocked
            ? '当前环境禁止访问本地存储，改动仅在本次会话内存中生效'
            : null),
      };
      emit();
      return {
        ok: true,
        state: currentState,
        plan: extra?.plan,
        expense: extra?.expense,
        template: extra?.template,
      };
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
    return {
      ok: true,
      state: currentState,
      plan: extra?.plan,
      expense: extra?.expense,
      template: extra?.template,
    };
  }

  function guardReady(): StudyBudgetStoreResult | null {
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
      if (listeners.size === 0) {
        attachStorageListener();
      }
      listeners.add(listener);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        listeners.delete(listener);
        if (listeners.size === 0) {
          detachStorageListener();
        }
      };
    },
    reload() {
      hydrated = true;
      currentState = readFromStorage();
      emit();
      return currentState;
    },
    saveMonthBudget(month, totalBudgetCents, categoryBudgets) {
      const blocked = guardReady();
      if (blocked) return blocked;
      const result = setPlanInSnapshot(
        currentState.snapshot,
        month,
        totalBudgetCents,
        categoryBudgets,
      );
      if (!result.ok)
        return { ok: false, error: result.error, state: currentState };
      return commitSnapshot(result.snapshot, { plan: result.plan });
    },
    copyMonthBudget(fromMonth, toMonth) {
      const blocked = guardReady();
      if (blocked) return blocked;
      const result = copyPlanInSnapshot(
        currentState.snapshot,
        fromMonth,
        toMonth,
      );
      if (!result.ok)
        return { ok: false, error: result.error, state: currentState };
      return commitSnapshot(result.snapshot, { plan: result.plan });
    },
    addExpense(input) {
      const blocked = guardReady();
      if (blocked) return blocked;
      const result = addExpenseToSnapshot(currentState.snapshot, input);
      if (!result.ok)
        return { ok: false, error: result.error, state: currentState };
      return commitSnapshot(result.snapshot, { expense: result.expense });
    },
    updateExpense(expenseId, input) {
      const blocked = guardReady();
      if (blocked) return blocked;
      const result = updateExpenseInSnapshot(
        currentState.snapshot,
        expenseId,
        input,
      );
      if (!result.ok)
        return { ok: false, error: result.error, state: currentState };
      return commitSnapshot(result.snapshot, { expense: result.expense });
    },
    deleteExpense(expenseId) {
      const blocked = guardReady();
      if (blocked) return blocked;
      const result = deleteExpenseFromSnapshot(
        currentState.snapshot,
        expenseId,
      );
      if (!result.ok)
        return { ok: false, error: result.error, state: currentState };
      return commitSnapshot(result.snapshot);
    },
    addTemplate(input) {
      const blocked = guardReady();
      if (blocked) return blocked;
      const result = addTemplateToSnapshot(currentState.snapshot, input);
      if (!result.ok)
        return { ok: false, error: result.error, state: currentState };
      return commitSnapshot(result.snapshot, { template: result.template });
    },
    updateTemplate(templateId, input) {
      const blocked = guardReady();
      if (blocked) return blocked;
      const result = updateTemplateInSnapshot(
        currentState.snapshot,
        templateId,
        input,
      );
      if (!result.ok)
        return { ok: false, error: result.error, state: currentState };
      return commitSnapshot(result.snapshot, { template: result.template });
    },
    deleteTemplate(templateId) {
      const blocked = guardReady();
      if (blocked) return blocked;
      const result = deleteTemplateFromSnapshot(
        currentState.snapshot,
        templateId,
      );
      if (!result.ok)
        return { ok: false, error: result.error, state: currentState };
      return commitSnapshot(result.snapshot);
    },
    applyTemplate(templateId, month, overrideDateIso) {
      const blocked = guardReady();
      if (blocked) return blocked;
      const result = applyTemplateToSnapshot(
        currentState.snapshot,
        templateId,
        month,
        overrideDateIso,
      );
      if (!result.ok)
        return { ok: false, error: result.error, state: currentState };
      return commitSnapshot(result.snapshot, { expense: result.expense });
    },
    importSnapshot(input) {
      ensureHydrated();
      const validated = validateStudyBudgetSnapshot(input);
      if (!validated.ok)
        return { ok: false, error: validated.error, state: currentState };
      return commitSnapshot(validated.snapshot);
    },
    resetAll() {
      const previous = ensureHydrated();
      const empty = createEmptySnapshot();
      const { storage, blocked } = getStorage();

      if (!storage) {
        currentState = {
          status: 'ready',
          snapshot: empty,
          rawBackup: null,
          corruptReason: null,
          persistent: false,
          storageNotice:
            previous.storageNotice ??
            (blocked
              ? '当前环境禁止访问本地存储，改动仅在本次会话内存中生效'
              : null),
        };
        emit();
        return { ok: true, state: currentState };
      }

      try {
        if (typeof storage.removeItem === 'function') {
          storage.removeItem(storageKey);
        } else {
          storage.setItem(storageKey, JSON.stringify(empty));
        }
      } catch (error) {
        return {
          ok: false,
          error: describeWriteError(error),
          state: previous,
        };
      }

      currentState = {
        status: 'ready',
        snapshot: empty,
        rawBackup: null,
        corruptReason: null,
        persistent: true,
        storageNotice: null,
      };
      emit();
      return { ok: true, state: currentState };
    },
    loadSamples(todayIso) {
      const blocked = guardReady();
      if (blocked) return blocked;
      const resolvedToday = todayIso ?? getBeijingToday(clockNow());
      return commitSnapshot(createSampleSnapshot(resolvedToday));
    },
    exportJson() {
      const state = ensureHydrated();
      return serializeStudyBudgetSnapshot(state.snapshot);
    },
    readAiSummary(month, todayIso) {
      const state = ensureHydrated();
      const resolvedToday = todayIso ?? getBeijingToday(clockNow());
      const targetMonth = month ?? resolvedToday.slice(0, 7);
      if (state.status === 'corrupt') {
        return `【学习预算摘要 · ${targetMonth}】本地预算数据暂处于异常保护态，请先前往学习预算簿完成备份与恢复。`;
      }
      return formatStudyBudgetAiSummary(
        state.snapshot,
        targetMonth,
        resolvedToday,
      );
    },
  };
}

export const studyBudgetStore = createStudyBudgetStore();

export function readStudyBudgetSummary(
  month?: string,
  todayIso?: string,
): string {
  return studyBudgetStore.readAiSummary(month, todayIso);
}
