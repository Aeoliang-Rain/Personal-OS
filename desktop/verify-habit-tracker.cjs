/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const postcss = require('postcss');

const root = path.resolve(__dirname, '..');

function createTsLoader(overrides = {}) {
  const cache = new Map();
  function resolveFile(fromDir, specifier) {
    const base = specifier.startsWith('@/')
      ? path.join(root, specifier.slice(2))
      : path.resolve(fromDir, specifier);
    for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    }
    throw new Error(`Cannot resolve ${specifier} from ${fromDir}`);
  }

  function load(filePath) {
    const normalized = path.resolve(filePath);
    if (cache.has(normalized)) return cache.get(normalized);
    const source = fs.readFileSync(normalized, 'utf8');
    const transpiled = ts.transpileModule(source, {
      fileName: normalized,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText;
    const mod = { exports: {} };
    cache.set(normalized, mod.exports);
    const dir = path.dirname(normalized);
    const localRequire = (specifier) => {
      if (Object.hasOwn(overrides, specifier)) return overrides[specifier];
      if (specifier.endsWith('.css')) {
        throw new Error(`Unexpected CSS import in Node-loaded file ${normalized}: ${specifier}`);
      }
      if (specifier.startsWith('.') || specifier.startsWith('@/')) {
        return load(resolveFile(dir, specifier));
      }
      return require(specifier);
    };
    const fn = vm.runInThisContext(`(function(exports, require, module){${transpiled}\n})`, {
      filename: normalized,
    });
    fn(mod.exports, localRequire, mod);
    cache.set(normalized, mod.exports);
    return mod.exports;
  }

  return { load };
}

const loader = createTsLoader();
const model = loader.load(path.join(root, 'modules/habit-tracker/model.ts'));
const storeMod = loader.load(path.join(root, 'modules/habit-tracker/store.ts'));
const publicIndex = loader.load(path.join(root, 'modules/habit-tracker/index.ts'));
const manifestMod = loader.load(path.join(root, 'modules/habit-tracker/manifest.ts'));
const registryShell = loader.load(path.join(root, 'application/renderer-shell/registry.ts'));

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

function createFakeEventTarget() {
  const listeners = new Map();
  let addCalls = 0;
  let removeCalls = 0;
  return {
    addEventListener(type, listener) {
      addCalls += 1;
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) {
      removeCalls += 1;
      listeners.get(type)?.delete(listener);
    },
    dispatch(type, event) {
      for (const listener of Array.from(listeners.get(type) ?? [])) {
        listener(event);
      }
    },
    listenerCount(type = 'storage') {
      return listeners.get(type)?.size ?? 0;
    },
    stats() {
      return { addCalls, removeCalls };
    },
  };
}

void test('Beijing date helpers handle UTC boundaries, leap years, and month/year rollovers', () => {
  assert.equal(model.getBeijingToday(new Date('2026-02-28T15:59:59Z')), '2026-02-28');
  assert.equal(model.getBeijingToday(new Date('2026-02-28T16:00:00Z')), '2026-03-01');
  assert.equal(model.getBeijingToday(new Date('2024-02-28T16:30:00Z')), '2024-02-29');

  assert.equal(model.isValidIsoDate('2024-02-29'), true);
  assert.equal(model.isValidIsoDate('2026-02-29'), false);
  assert.equal(model.isValidIsoDate('2026-04-31'), false);
  assert.equal(model.isValidIsoDate('2026-13-01'), false);
  assert.equal(model.isValidIsoDate('2026-05-01T10:00:00Z'), false);
  assert.equal(model.isValidIsoDate(null), false);

  assert.equal(model.addDaysIso('2024-03-01', -1), '2024-02-29');
  assert.equal(model.addDaysIso('2024-02-29', 1), '2024-03-01');
  assert.equal(model.addDaysIso('2025-03-01', -1), '2025-02-28');
  assert.equal(model.addDaysIso('2026-01-01', -1), '2025-12-31');
  assert.equal(model.addDaysIso('2025-12-31', 1), '2026-01-01');
  assert.equal(model.addDaysIso('2026-01-31', 1), '2026-02-01');
  assert.equal(model.diffDaysIso('2024-03-01', '2024-02-28'), 2);
  assert.equal(model.diffDaysIso('2025-03-01', '2025-02-28'), 1);
});

void test('computeHabitStats handles leap-year, month/year rollovers, 7d/28d rates, weekly targets, and 0 days without NaN', () => {
  const emptyHabit = {
    id: 'h-empty',
    name: '零记录习惯',
    category: '学习',
    weeklyTarget: 5,
    archived: false,
    createdDate: '2026-05-01',
    checkins: [],
  };
  const emptyStats = model.computeHabitStats(emptyHabit, '2026-05-01');
  assert.equal(emptyStats.checkedToday, false);
  assert.equal(emptyStats.checkedYesterday, false);
  assert.equal(emptyStats.currentStreak, 0);
  assert.equal(emptyStats.longestStreak, 0);
  assert.equal(emptyStats.last7Count, 0);
  assert.equal(emptyStats.last7Rate, 0);
  assert.equal(emptyStats.last28Count, 0);
  assert.equal(emptyStats.last28Rate, 0);
  assert.equal(emptyStats.thisWeekCount, 0);
  assert.equal(emptyStats.weeklyTargetMet, false);
  assert.equal(emptyStats.heatmap28.length, 28);
  assert.equal(emptyStats.heatmap28[0].date, '2026-04-04');
  assert.equal(emptyStats.heatmap28[27].date, '2026-05-01');
  assert.equal(emptyStats.heatmap28[27].isToday, true);
  assert.equal(Number.isNaN(emptyStats.last7Rate), false);
  assert.equal(Number.isNaN(emptyStats.last28Rate), false);

  const emptyOverview = model.computeHabitOverview([], '2026-05-01');
  assert.equal(emptyOverview.todayCompletionRate, 0);
  assert.equal(Number.isNaN(emptyOverview.todayCompletionRate), false);
  assert.equal(emptyOverview.topActiveStreak, null);

  // Leap year continuous streak across Feb 28 -> Feb 29 -> Mar 1 -> Mar 2
  const leapHabit = {
    id: 'h-leap',
    name: '闰年连续阅读',
    category: '学习',
    weeklyTarget: 4,
    archived: false,
    createdDate: '2024-02-01',
    checkins: ['2024-02-27', '2024-02-28', '2024-02-29', '2024-03-01', '2024-03-02'],
  };
  const leapStats = model.computeHabitStats(leapHabit, '2024-03-02');
  assert.equal(leapStats.checkedToday, true);
  assert.equal(leapStats.currentStreak, 5);
  assert.equal(leapStats.longestStreak, 5);
  assert.equal(leapStats.last7Count, 5);
  assert.equal(leapStats.last7Rate, Math.round((5 / 7) * 100));
  assert.equal(leapStats.last28Count, 5);
  assert.equal(leapStats.last28Rate, Math.round((5 / 28) * 100));
  // 2024-03-02 is Saturday; Mon Feb 26 .. Sat Mar 2 includes all 5 checkins
  assert.equal(leapStats.thisWeekCount, 5);
  assert.equal(leapStats.weeklyTargetMet, true);

  // Non-leap Feb 28 -> Mar 1 rollover
  const nonLeapHabit = {
    id: 'h-non-leap',
    name: '平年跨月拉伸',
    category: '健康',
    weeklyTarget: 3,
    archived: false,
    createdDate: '2025-02-01',
    checkins: ['2025-02-27', '2025-02-28', '2025-03-01'],
  };
  const nonLeapStats = model.computeHabitStats(nonLeapHabit, '2025-03-01');
  assert.equal(nonLeapStats.currentStreak, 3);
  assert.equal(nonLeapStats.longestStreak, 3);

  // Year rollover where yesterday is checked and today is not yet checked (active streak stays alive)
  const yearRolloverHabit = {
    id: 'h-year',
    name: '跨年早睡',
    category: '作息',
    weeklyTarget: 4,
    archived: false,
    createdDate: '2025-11-01',
    checkins: [
      '2025-11-01',
      '2025-11-02',
      '2025-11-03',
      '2025-11-04',
      '2025-11-05',
      '2025-11-06',
      '2025-12-29',
      '2025-12-30',
      '2025-12-31',
      '2026-01-01',
    ],
  };
  const yearStats = model.computeHabitStats(yearRolloverHabit, '2026-01-02');
  assert.equal(yearStats.checkedToday, false);
  assert.equal(yearStats.checkedYesterday, true);
  assert.equal(yearStats.currentStreak, 4);
  assert.equal(yearStats.longestStreak, 6);
  // 2026-01-02 is Friday; Monday of that ISO week is 2025-12-29
  assert.equal(yearStats.thisWeekCount, 4);
  assert.equal(yearStats.weeklyTargetMet, true);

  // ISO week boundary check: Sunday checkin does not count on Monday
  const mondayHabit = {
    id: 'h-week',
    name: '周一边界',
    category: '生活',
    weeklyTarget: 2,
    archived: false,
    createdDate: '2026-04-01',
    checkins: ['2026-04-12', '2026-04-13'], // 2026-04-12 Sun, 2026-04-13 Mon
  };
  const mondayStats = model.computeHabitStats(mondayHabit, '2026-04-13');
  assert.equal(mondayStats.thisWeekCount, 1);
  assert.equal(mondayStats.weeklyTargetMet, false);
  assert.equal(mondayStats.currentStreak, 2);

  // Broken streak (gap > 1 day) drops currentStreak to 0 while keeping longestStreak
  const brokenHabit = {
    id: 'h-broken',
    name: '中断恢复',
    category: '健康',
    weeklyTarget: 3,
    archived: false,
    createdDate: '2026-04-01',
    checkins: ['2026-04-01', '2026-04-02', '2026-04-03', '2026-04-20'], // future ignored for Apr 10
  };
  const brokenStats = model.computeHabitStats(brokenHabit, '2026-04-10');
  assert.equal(brokenStats.currentStreak, 0);
  assert.equal(brokenStats.longestStreak, 3);
  assert.equal(brokenStats.last28Count, 3);
});

void test('toggleHabitCheckin supports today & yesterday backfill/undo and rejects future/invalid/archived', () => {
  const baseHabit = {
    id: 'h1',
    name: '每日英语听力',
    category: '学习',
    weeklyTarget: 5,
    archived: false,
    createdDate: '2026-05-01',
    checkins: ['2026-05-08'],
  };

  // Backfill yesterday (2026-05-09) on today 2026-05-10
  const backfill = model.toggleHabitCheckin(baseHabit, '2026-05-09', '2026-05-10');
  assert.equal(backfill.ok, true);
  assert.equal(backfill.checked, true);
  assert.deepEqual(backfill.habit.checkins, ['2026-05-08', '2026-05-09']);
  // Immutability check
  assert.deepEqual(baseHabit.checkins, ['2026-05-08']);

  // Check in today (2026-05-10)
  const checkToday = model.toggleHabitCheckin(backfill.habit, '2026-05-10', '2026-05-10');
  assert.equal(checkToday.ok, true);
  assert.equal(checkToday.checked, true);
  assert.deepEqual(checkToday.habit.checkins, ['2026-05-08', '2026-05-09', '2026-05-10']);

  // Undo yesterday
  const undoYesterday = model.toggleHabitCheckin(checkToday.habit, '2026-05-09', '2026-05-10');
  assert.equal(undoYesterday.ok, true);
  assert.equal(undoYesterday.checked, false);
  assert.deepEqual(undoYesterday.habit.checkins, ['2026-05-08', '2026-05-10']);

  // Reject future date
  const future = model.toggleHabitCheckin(baseHabit, '2026-05-11', '2026-05-10');
  assert.equal(future.ok, false);
  assert.match(future.error, /未来日期/);

  // Reject older than yesterday
  const tooOld = model.toggleHabitCheckin(baseHabit, '2026-05-08', '2026-05-10');
  assert.equal(tooOld.ok, false);
  assert.match(tooOld.error, /昨日补卡/);

  // Reject invalid date
  const invalidDate = model.toggleHabitCheckin(baseHabit, '2026-02-29', '2026-05-10');
  assert.equal(invalidDate.ok, false);

  // Reject archived habit
  const archived = model.toggleHabitCheckin({ ...baseHabit, archived: true }, '2026-05-10', '2026-05-10');
  assert.equal(archived.ok, false);
  assert.match(archived.error, /归档/);
});

void test('validateHabitInput, validateHabitSnapshot, and 30-habit limit enforce strict invariants', () => {
  assert.equal(model.validateHabitInput({ name: '  早起散步  ', category: '健康', weeklyTarget: 5 }).ok, true);
  assert.equal(model.validateHabitInput({ name: '   ', category: '健康', weeklyTarget: 5 }).ok, false);
  assert.equal(model.validateHabitInput({ name: '带控制符\u0007', category: '健康', weeklyTarget: 5 }).ok, false);
  assert.equal(model.validateHabitInput({ name: 'a'.repeat(41), category: '健康', weeklyTarget: 5 }).ok, false);
  assert.equal(model.validateHabitInput({ name: '测试', category: '其他', weeklyTarget: 5 }).ok, false);
  assert.equal(model.validateHabitInput({ name: '测试', category: '学习', weeklyTarget: 0 }).ok, false);
  assert.equal(model.validateHabitInput({ name: '测试', category: '学习', weeklyTarget: 8 }).ok, false);
  assert.equal(model.validateHabitInput({ name: '测试', category: '学习', weeklyTarget: 3.5 }).ok, false);

  // Enforce 30-habit limit
  let snapshot = model.createEmptySnapshot();
  for (let i = 1; i <= 30; i += 1) {
    const added = model.addHabit(
      snapshot,
      { name: `习惯 ${i}`, category: '学习', weeklyTarget: 3 },
      { id: `habit-${i}`, todayIso: '2026-05-10' },
    );
    assert.equal(added.ok, true);
    snapshot = added.snapshot;
  }
  assert.equal(snapshot.habits.length, 30);

  const overflow = model.addHabit(
    snapshot,
    { name: '第 31 个习惯', category: '生活', weeklyTarget: 2 },
    { id: 'habit-31', todayIso: '2026-05-10' },
  );
  assert.equal(overflow.ok, false);
  assert.match(overflow.error, /30/);

  // validateHabitSnapshot rejects bad version, >30 items, duplicate IDs, invalid checkins
  assert.equal(model.validateHabitSnapshot({ version: 2, habits: [] }).ok, false);
  assert.equal(
    model.validateHabitSnapshot({
      version: 1,
      habits: [
        ...snapshot.habits,
        {
          id: 'habit-31',
          name: '超限',
          category: '学习',
          weeklyTarget: 1,
          archived: false,
          createdDate: '2026-05-10',
          checkins: [],
        },
      ],
    }).ok,
    false,
  );
  assert.equal(
    model.validateHabitSnapshot({
      version: 1,
      habits: [snapshot.habits[0], snapshot.habits[0]],
    }).ok,
    false,
  );
  assert.equal(
    model.validateHabitSnapshot({
      version: 1,
      habits: [{ ...snapshot.habits[0], checkins: ['2026-02-29'] }],
    }).ok,
    false,
  );
  const deduped = model.validateHabitSnapshot({
    version: 1,
    habits: [{ ...snapshot.habits[0], checkins: ['2026-05-10', '2026-05-08', '2026-05-10'] }],
  });
  assert.equal(deduped.ok, true);
  assert.deepEqual(deduped.value.habits[0].checkins, ['2026-05-08', '2026-05-10']);
});

void test('createHabitStore isolates localStorage key, guards SSR/SecurityError/QuotaExceededError, and recovers corrupt JSON non-destructively', () => {
  assert.equal(storeMod.HABIT_TRACKER_STORAGE_KEY, 'qishi-standalone-habit-tracker-v1');

  // 1. SSR / null storage mode works cleanly in-memory
  const ssrStore = storeMod.createHabitStore({
    storage: null,
    eventTarget: null,
    now: () => new Date('2026-05-10T02:00:00Z'),
  });
  assert.equal(ssrStore.getState().persistent, false);
  assert.equal(ssrStore.getState(), ssrStore.getState()); // referential stability
  const ssrAdd = ssrStore.addHabit({ name: 'SSR 习惯', category: '学习', weeklyTarget: 4 });
  assert.equal(ssrAdd.ok, true);
  assert.equal(ssrStore.getState().snapshot.habits.length, 1);

  // 2. SecurityError on getItem falls back cleanly without throwing
  const deniedStorage = {
    getItem() {
      const err = new Error('denied');
      err.name = 'SecurityError';
      throw err;
    },
    setItem() {
      const err = new Error('denied');
      err.name = 'SecurityError';
      throw err;
    },
  };
  const deniedStore = storeMod.createHabitStore({ storage: deniedStorage, eventTarget: null });
  assert.equal(deniedStore.getState().persistent, false);
  assert.match(deniedStore.getState().storageNotice ?? '', /本地存储/);
  const deniedWrite = deniedStore.addHabit({ name: '受限习惯', category: '作息', weeklyTarget: 5 });
  assert.equal(deniedWrite.ok, false);
  assert.match(deniedWrite.error, /禁止写入/);
  assert.equal(deniedStore.getState().snapshot.habits.length, 0);

  // 3. Cross-realm QuotaExceededError (plain object, NOT instanceof DOMException) preserves prior snapshot
  const quotaMem = createMemoryStorage();
  let triggerQuota = false;
  const quotaStorage = {
    getItem: (k) => quotaMem.getItem(k),
    setItem(k, v) {
      if (triggerQuota) {
        const crossRealmErr = { name: 'QuotaExceededError', code: 22 };
        throw crossRealmErr;
      }
      quotaMem.setItem(k, v);
    },
  };
  const quotaStore = storeMod.createHabitStore({
    storage: quotaStorage,
    eventTarget: null,
    now: () => new Date('2026-05-10T02:00:00Z'),
  });
  assert.equal(quotaStore.addHabit({ name: '已保存习惯', category: '健康', weeklyTarget: 3 }).ok, true);
  triggerQuota = true;
  const quotaFail = quotaStore.addHabit({ name: '配额不足习惯', category: '生活', weeklyTarget: 2 });
  assert.equal(quotaFail.ok, false);
  assert.match(quotaFail.error, /存储空间不足/);
  assert.equal(quotaStore.getState().snapshot.habits.length, 1);
  assert.equal(quotaStore.getState().snapshot.habits[0].name, '已保存习惯');

  // 4. Non-destructive corrupt-JSON fallback preserves rawBackup & blocks accidental overwrite
  const rawCorrupt = '{"version":1,"habits":[corrupt_json';
  const corruptMem = createMemoryStorage({ [storeMod.HABIT_TRACKER_STORAGE_KEY]: rawCorrupt });
  const corruptStore = storeMod.createHabitStore({
    storage: corruptMem,
    eventTarget: null,
    now: () => new Date('2026-05-10T02:00:00Z'),
  });
  const corruptState = corruptStore.getState();
  assert.equal(corruptState.status, 'corrupt');
  assert.equal(corruptState.rawBackup, rawCorrupt);
  assert.equal(corruptMem.getItem(storeMod.HABIT_TRACKER_STORAGE_KEY), rawCorrupt);
  assert.match(corruptStore.readAiSummary('2026-05-10'), /待恢复/);

  // Normal mutations must be blocked while corrupt and must NOT overwrite rawBackup
  const blockedAdd = corruptStore.addHabit({ name: '不得覆写', category: '学习', weeklyTarget: 3 });
  assert.equal(blockedAdd.ok, false);
  assert.equal(corruptMem.getItem(storeMod.HABIT_TRACKER_STORAGE_KEY), rawCorrupt);

  // Explicit validated import resolves corrupt state cleanly
  const imported = corruptStore.importSnapshot({
    version: 1,
    habits: [
      {
        id: 'recovered-1',
        name: '恢复后的阅读',
        category: '学习',
        weeklyTarget: 5,
        archived: false,
        createdDate: '2026-05-01',
        checkins: ['2026-05-09', '2026-05-10'],
      },
    ],
  });
  assert.equal(imported.ok, true);
  assert.equal(corruptStore.getState().status, 'ready');
  assert.equal(corruptStore.getState().rawBackup, null);
  assert.equal(corruptStore.getState().snapshot.habits[0].id, 'recovered-1');

  // Explicit resetAll also resolves corrupt schema state cleanly
  const badSchemaMem = createMemoryStorage({
    [storeMod.HABIT_TRACKER_STORAGE_KEY]: JSON.stringify({ version: 99, habits: [] }),
  });
  const badSchemaStore = storeMod.createHabitStore({ storage: badSchemaMem, eventTarget: null });
  assert.equal(badSchemaStore.getState().status, 'corrupt');
  assert.equal(badSchemaStore.resetAll().ok, true);
  assert.equal(badSchemaStore.getState().status, 'ready');
  assert.equal(badSchemaStore.getState().snapshot.habits.length, 0);
});

void test('createHabitStore pub/sub syncs cross-tab storage events and cleans up listener on unsubscribe', () => {
  const mem = createMemoryStorage();
  const target = createFakeEventTarget();
  const store = storeMod.createHabitStore({
    storage: mem,
    eventTarget: target,
    now: () => new Date('2026-05-10T02:00:00Z'),
  });

  // Zero listeners attached before first subscribe
  assert.equal(target.listenerCount('storage'), 0);

  let countA = 0;
  let countB = 0;
  const unsubA = store.subscribe(() => {
    countA += 1;
  });
  assert.equal(target.listenerCount('storage'), 1);

  const unsubB = store.subscribe(() => {
    countB += 1;
  });
  assert.equal(target.listenerCount('storage'), 1); // shared single storage listener

  // Unrelated storage key must be ignored
  target.dispatch('storage', { key: 'qishi-unrelated-key', newValue: '123' });
  assert.equal(countA, 0);
  assert.equal(countB, 0);

  // Matching key updates state and notifies both subscribers
  const externalSnapshot = {
    version: 1,
    habits: [
      {
        id: 'ext-1',
        name: '跨标签习惯',
        category: '生活',
        weeklyTarget: 4,
        archived: false,
        createdDate: '2026-05-01',
        checkins: ['2026-05-10'],
      },
    ],
  };
  const serialized = JSON.stringify(externalSnapshot);
  mem.setItem(storeMod.HABIT_TRACKER_STORAGE_KEY, serialized);
  target.dispatch('storage', { key: storeMod.HABIT_TRACKER_STORAGE_KEY, newValue: serialized });
  assert.equal(countA, 1);
  assert.equal(countB, 1);
  assert.equal(store.getState().snapshot.habits[0].name, '跨标签习惯');

  // Unsubscribing first keeps listener alive for second
  unsubA();
  unsubA(); // idempotent double unsubscribe
  assert.equal(target.listenerCount('storage'), 1);

  // localStorage.clear() (key === null) resets state and notifies remaining subscriber only
  mem.map.clear();
  target.dispatch('storage', { key: null, newValue: null });
  assert.equal(countA, 1);
  assert.equal(countB, 2);
  assert.equal(store.getState().snapshot.habits.length, 0);

  // Unsubscribing last subscriber detaches storage listener cleanly
  unsubB();
  assert.equal(target.listenerCount('storage'), 0);
  assert.equal(target.stats().addCalls, 1);
  assert.equal(target.stats().removeCalls, 1);
});

void test('Markdown report and AI summary format cleanly with zero NaN and no internal IDs', () => {
  const habits = [
    {
      id: 'secret-internal-id-99',
      name: '早起|阅读',
      category: '学习',
      weeklyTarget: 5,
      archived: false,
      createdDate: '2026-05-01',
      checkins: ['2026-05-08', '2026-05-09', '2026-05-10'],
    },
    {
      id: 'secret-archived-88',
      name: '旧习惯',
      category: '生活',
      weeklyTarget: 3,
      archived: true,
      createdDate: '2026-04-01',
      checkins: ['2026-04-01'],
    },
  ];

  const md = model.formatHabitsMarkdown(habits, '2026-05-10');
  assert.match(md, /# 每日习惯打卡报告（2026-05-10）/);
  assert.match(md, /早起\\\|阅读/);
  assert.match(md, /今日完成：1 \/ 1 项（100%）/);
  assert.match(md, /已归档习惯（1 项）/);
  assert.equal(md.includes('secret-internal-id-99'), false);
  assert.equal(md.includes('secret-archived-88'), false);
  assert.equal(md.includes('NaN'), false);

  const aiSummary = model.formatHabitAiSummary(habits, '2026-05-10');
  assert.match(aiSummary, /【习惯打卡摘要 · 2026-05-10】/);
  assert.match(aiSummary, /早起\|阅读（学习）：连续 3 天/);
  assert.equal(aiSummary.includes('secret-internal-id-99'), false);
  assert.equal(aiSummary.includes('NaN'), false);

  const emptySummary = model.formatHabitAiSummary([], '2026-05-10');
  assert.match(emptySummary, /暂无进行中的习惯/);
  assert.equal(emptySummary.includes('NaN'), false);
});

void test('StandaloneModule manifest, registry contract, public index, and theme-token CSS pass all checks', async () => {
  assert.equal(typeof publicIndex.computeHabitStats, 'function');
  assert.equal(typeof publicIndex.createHabitStore, 'function');

  const manifest = manifestMod.habitTracker;
  assert.equal(manifest.id, 'habit-tracker');
  assert.equal(manifest.standalone, true);
  assert.equal(manifest.contractVersion, 1);
  assert.deepEqual(manifest.requires, []);
  assert.deepEqual(manifest.optional, []);
  assert.equal(manifest.pages.length, 1);
  assert.equal(manifest.pages[0].id, 'habit-tracker.page');
  assert.equal(typeof manifest.pages[0].load, 'function');
  assert.equal(manifest.navigation.length, 1);
  assert.equal(manifest.navigation[0].id, 'habit-tracker.nav');
  assert.equal(manifest.navigation[0].target, manifest.pages[0].id);
  assert.equal(manifest.dashboardCards.length, 1);
  assert.equal(manifest.dashboardCards[0].id, 'habit-tracker.card');
  assert.equal(typeof manifest.dashboardCards[0].load, 'function');
  assert.equal(manifest.context.title, '引用习惯打卡摘要');
  const summary = await manifest.context.readSummary();
  assert.equal(typeof summary, 'string');
  assert.match(summary, /【习惯打卡摘要/);

  // Validate against actual application/module-registry.ts
  const registrySource = fs.readFileSync(path.join(root, 'application/module-registry.ts'), 'utf8');
  assert.match(registrySource, /modules\/habit-tracker\/manifest/);
  assert.match(registrySource, /standaloneModules:\s*readonly StandaloneModule\[\]\s*=\s*\[[^\]]*\bhabitTracker\b[^\]]*\]/);

  const statuses = registryShell.validateRegistry([manifest]);
  assert.equal(statuses.get('habit-tracker')?.available, true);

  // Verify styles.css uses only defined --color-* semantic tokens and zero raw hex/rgb literals
  const themesCss = fs.readFileSync(path.join(root, 'lib/theme/themes.css'), 'utf8');
  const definedTokens = new Set([...themesCss.matchAll(/(--color-[\w-]+):/g)].map((m) => m[1]));
  const habitCss = fs.readFileSync(path.join(root, 'modules/habit-tracker/styles.css'), 'utf8');
  for (const [, token] of habitCss.matchAll(/var\((--color-[\w-]+)/g)) {
    assert.ok(definedTokens.has(token), `Undefined theme token in styles.css: ${token}`);
  }
  postcss.parse(habitCss).walkDecls((decl) => {
    assert.doesNotMatch(
      decl.value,
      /#[\da-f]{3,8}\b|rgba?\(/i,
      `Raw color literal forbidden in styles.css: ${decl.prop}: ${decl.value}`,
    );
  });
});

void test('HabitTrackerCard and HabitTrackerPage render cleanly in SSR across empty and populated states', () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const uiLoader = createTsLoader({ './styles.css': {} });
  const sharedStore = uiLoader.load(path.join(root, 'modules/habit-tracker/store.ts'));
  const Card = uiLoader.load(path.join(root, 'modules/habit-tracker/HabitTrackerCard.tsx')).default;
  const Page = uiLoader.load(path.join(root, 'modules/habit-tracker/HabitTrackerPage.tsx')).default;

  sharedStore.habitTrackerStore.resetAll();
  const emptyCardHtml = renderToStaticMarkup(React.createElement(Card));
  assert.match(emptyCardHtml, /每日习惯/);
  assert.match(emptyCardHtml, /暂无进行中的习惯/);
  assert.equal(emptyCardHtml.includes('NaN'), false);

  const emptyPageHtml = renderToStaticMarkup(React.createElement(Page));
  assert.match(emptyPageHtml, /每日习惯与连续打卡/);
  assert.match(emptyPageHtml, /载入示例习惯/);
  assert.equal(emptyPageHtml.includes('NaN'), false);

  sharedStore.habitTrackerStore.loadSamples();
  const activeCardHtml = renderToStaticMarkup(React.createElement(Card));
  assert.match(activeCardHtml, /晨间专业阅读/);
  assert.match(activeCardHtml, /progress/);
  assert.equal(activeCardHtml.includes('NaN'), false);

  const activePageHtml = renderToStaticMarkup(React.createElement(Page));
  assert.match(activePageHtml, /晨间专业阅读/);
  assert.match(activePageHtml, /近 28 天打卡热力图/);
  assert.equal(activePageHtml.includes('NaN'), false);
  sharedStore.habitTrackerStore.resetAll();
});

