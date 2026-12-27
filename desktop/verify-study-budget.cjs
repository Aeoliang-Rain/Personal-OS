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
    for (const candidate of [
      base,
      `${base}.ts`,
      `${base}.tsx`,
      path.join(base, 'index.ts'),
    ]) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile())
        return candidate;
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
        throw new Error(
          `Unexpected CSS import in Node-loaded file ${normalized}: ${specifier}`,
        );
      }
      if (specifier.startsWith('.') || specifier.startsWith('@/')) {
        return load(resolveFile(dir, specifier));
      }
      return require(specifier);
    };
    const fn = vm.runInThisContext(
      `(function(exports, require, module){${transpiled}\n})`,
      {
        filename: normalized,
      },
    );
    fn(mod.exports, localRequire, mod);
    cache.set(normalized, mod.exports);
    return mod.exports;
  }

  return { load };
}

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

const loader = createTsLoader();
const model = loader.load(path.join(root, 'modules/study-budget/model.ts'));
const storeMod = loader.load(path.join(root, 'modules/study-budget/store.ts'));
const publicIndex = loader.load(
  path.join(root, 'modules/study-budget/index.ts'),
);
const manifestMod = loader.load(
  path.join(root, 'modules/study-budget/manifest.ts'),
);
const registryShell = loader.load(
  path.join(root, 'application/renderer-shell/registry.ts'),
);

void test('Integer-cent parsing and formatting eliminate IEEE-754 float drift', () => {
  const ten = model.parseAmountToCents('0.1');
  const twenty = model.parseAmountToCents('0.2');
  const thirty = model.parseAmountToCents('0.3');
  assert.equal(ten.ok, true);
  assert.equal(twenty.ok, true);
  assert.equal(thirty.ok, true);
  assert.equal(ten.cents, 10);
  assert.equal(twenty.cents, 20);
  assert.equal(ten.cents + twenty.cents, thirty.cents);
  assert.equal(model.formatCents(ten.cents + twenty.cents), '¥0.30');

  assert.equal(model.parseAmountToCents('19.99').cents, 1999);
  assert.equal(model.parseAmountToCents(19.99).cents, 1999);
  assert.equal(model.parseAmountToCents('¥12.5').cents, 1250);
  assert.equal(model.parseAmountToCents('￥0.01').cents, 1);
  assert.equal(model.parseAmountToCents('1000').cents, 100000);
  assert.equal(model.parseAmountToCents('0', { allowZero: true }).cents, 0);
  assert.equal(model.parseAmountToCents('0.00', { allowZero: true }).cents, 0);

  // Summing 30 items of ¥0.10 equals exact 300 cents with zero float drift
  let sumCents = 0;
  for (let i = 0; i < 30; i += 1) {
    const parsed = model.parseAmountToCents('0.10');
    assert.equal(parsed.ok, true);
    sumCents += parsed.cents;
  }
  assert.equal(sumCents, 300);
  assert.equal(model.formatCents(sumCents), '¥3.00');

  // Strict rejections
  for (const bad of [
    '',
    '   ',
    '0',
    '-5',
    '-0.01',
    '12.345',
    '1e2',
    'abc',
    'NaN',
    'Infinity',
    '9999999999',
  ]) {
    assert.equal(
      model.parseAmountToCents(bad).ok,
      false,
      `Expected rejection for ${bad}`,
    );
  }
  assert.equal(model.parseAmountToCents(Number.NaN).ok, false);
  assert.equal(model.parseAmountToCents(Number.POSITIVE_INFINITY).ok, false);
  assert.equal(model.parseAmountToCents(-1).ok, false);
  assert.equal(model.parseAmountToCents(1.234).ok, false);

  assert.equal(model.formatCents(1250), '¥12.50');
  assert.equal(model.formatCents(0), '¥0.00');
  assert.equal(model.formatCents(-350), '-¥3.50');
  assert.equal(model.formatCents(505, { prefix: '' }), '5.05');
  assert.equal(model.formatCents(505, { signed: true }), '+¥5.05');
  assert.equal(model.formatCents(Number.NaN), '¥0.00');
  assert.equal(model.formatCents(Number.POSITIVE_INFINITY), '¥0.00');
});

void test('Beijing calendar, leap-year, and month-length arithmetic are exact', () => {
  // 2026-02-28T16:30:00Z === 2026-03-01 00:30:00 Asia/Shanghai
  const rollover = new Date('2026-02-28T16:30:00Z');
  assert.equal(model.getBeijingToday(rollover), '2026-03-01');
  assert.equal(model.getBeijingCurrentMonth(rollover), '2026-03');

  assert.equal(model.isLeapYear(2024), true);
  assert.equal(model.isLeapYear(2026), false);
  assert.equal(model.isLeapYear(2000), true);
  assert.equal(model.isLeapYear(2100), false);

  assert.equal(model.getDaysInMonth('2024-02'), 29);
  assert.equal(model.getDaysInMonth('2026-02'), 28);
  assert.equal(model.getDaysInMonth('2000-02'), 29);
  assert.equal(model.getDaysInMonth('2100-02'), 28);
  assert.equal(model.getDaysInMonth('2026-04'), 30);
  assert.equal(model.getDaysInMonth('2026-01'), 31);

  assert.equal(model.isValidDateIso('2024-02-29'), true);
  assert.equal(model.isValidDateIso('2026-02-29'), false);
  assert.equal(model.isValidDateIso('2026-04-31'), false);
  assert.equal(model.isValidMonthKey('2026-02'), true);
  assert.equal(model.isValidMonthKey('2026-13'), false);

  assert.equal(model.shiftMonth('2026-01', -1), '2025-12');
  assert.equal(model.shiftMonth('2026-12', 1), '2027-01');

  // Leap year 2024-02 (29 days) vs non-leap 2026-02 (28 days) daily allowance
  let snap = model.createEmptySnapshot();
  snap = model.setMonthlyBudgetPlan(
    snap,
    '2024-02',
    290000,
    model.createEmptyCategoryBudgets(),
  ).snapshot;
  snap = model.setMonthlyBudgetPlan(
    snap,
    '2026-02',
    280000,
    model.createEmptyCategoryBudgets(),
  ).snapshot;

  const leapSummary = model.summarizeMonthlyBudget(
    snap,
    '2024-02',
    '2024-02-01',
  );
  assert.equal(leapSummary.daysInMonth, 29);
  assert.equal(leapSummary.elapsedDays, 1);
  assert.equal(leapSummary.remainingDays, 29);
  assert.equal(leapSummary.dailySafeSpendCents, 10000);

  const nonLeapSummary = model.summarizeMonthlyBudget(
    snap,
    '2026-02',
    '2026-02-01',
  );
  assert.equal(nonLeapSummary.daysInMonth, 28);
  assert.equal(nonLeapSummary.elapsedDays, 1);
  assert.equal(nonLeapSummary.remainingDays, 28);
  assert.equal(nonLeapSummary.dailySafeSpendCents, 10000);

  const lastDaySummary = model.summarizeMonthlyBudget(
    snap,
    '2026-02',
    '2026-02-28',
  );
  assert.equal(lastDaySummary.remainingDays, 1);
  assert.equal(lastDaySummary.dailySafeSpendCents, 280000);
});

void test('Monthly summary computes burn rate, safe spend, category statuses, and zero NaN/Infinity', () => {
  assert.deepEqual(model.BUDGET_CATEGORIES, [
    '餐饮',
    '教材与学习',
    '考试与报名',
    '交通出行',
    '日用生活',
    '其他',
  ]);

  // 0 budget & 0 expenses -> zero NaN/Infinity
  const emptySummary = model.summarizeMonthlyBudget(
    model.createEmptySnapshot(),
    '2026-05',
    '2026-05-10',
  );
  assert.equal(emptySummary.overallStatus, 'unbudgeted');
  assert.equal(emptySummary.utilizationPercent, 0);
  assert.equal(emptySummary.dailySafeSpendCents, 0);
  assert.equal(emptySummary.dailyAverageSpentCents, 0);
  assert.equal(emptySummary.projectedMonthEndCents, 0);
  assert.equal(Number.isFinite(emptySummary.utilizationPercent), true);
  assert.equal(
    emptySummary.categories.every(
      (cat) =>
        cat.status === 'unbudgeted' && Number.isFinite(cat.utilizationPercent),
    ),
    true,
  );

  // Build snapshot exercising safe / watch / over / unbudgeted
  let snap = model.createEmptySnapshot();
  snap = model.setMonthlyBudgetPlan(snap, '2026-05', 200000, {
    餐饮: 100000,
    教材与学习: 50000,
    考试与报名: 20000,
    交通出行: 10000,
    日用生活: 20000,
    其他: 0,
  }).snapshot;

  const entries = [
    {
      date: '2026-05-01',
      category: '餐饮',
      amountCents: 79999,
      title: '食堂月伙食',
      note: '',
    }, // 79.999% -> safe
    {
      date: '2026-05-03',
      category: '教材与学习',
      amountCents: 40000,
      title: '高数与算法教材',
      note: '',
    }, // 80% exact -> watch
    {
      date: '2026-05-05',
      category: '考试与报名',
      amountCents: 25000,
      title: '专业资格报名费',
      note: '',
    }, // 125% -> over
    {
      date: '2026-05-06',
      category: '其他',
      amountCents: 5001,
      title: '社团活动分摊',
      note: '',
    }, // budget 0 -> unbudgeted
  ];
  for (const entry of entries) {
    const res = model.addExpense(snap, entry);
    assert.equal(res.ok, true);
    snap = res.snapshot;
  }

  // Current month on day 10 of 31: elapsed=10, remaining=22
  const current = model.summarizeMonthlyBudget(snap, '2026-05', '2026-05-10');
  assert.equal(current.totalSpentCents, 150000);
  assert.equal(current.remainingBudgetCents, 50000);
  assert.equal(current.utilizationPercent, 75);
  assert.equal(current.overallStatus, 'safe');
  assert.equal(current.elapsedDays, 10);
  assert.equal(current.remainingDays, 22);
  assert.equal(current.dailyAverageSpentCents, 15000); // 150000 / 10
  assert.equal(current.dailySafeSpendCents, Math.floor(50000 / 22)); // 2272
  assert.equal(current.projectedMonthEndCents, Math.round((150000 * 31) / 10)); // 465000
  assert.equal(current.hasOverspendAlert, true);

  const byCat = Object.fromEntries(
    current.categories.map((c) => [c.category, c]),
  );
  assert.equal(byCat['餐饮'].status, 'safe');
  assert.equal(byCat['教材与学习'].status, 'watch');
  assert.equal(byCat['考试与报名'].status, 'over');
  assert.equal(byCat['考试与报名'].overspentCents, 5000);
  assert.equal(byCat['其他'].status, 'unbudgeted');
  assert.equal(byCat['其他'].utilizationPercent, 0);

  // Future month (0 elapsed days): ZERO NaN/Infinity
  const future = model.summarizeMonthlyBudget(snap, '2026-05', '2026-04-20');
  assert.equal(future.monthPhase, 'future');
  assert.equal(future.elapsedDays, 0);
  assert.equal(future.remainingDays, 31);
  assert.equal(future.dailyAverageSpentCents, 0);
  assert.equal(future.projectedMonthEndCents, 150000);
  assert.equal(future.dailySafeSpendCents, Math.floor(50000 / 31));
  assert.equal(Number.isFinite(future.projectedMonthEndCents), true);

  // Past month (0 remaining days): ZERO NaN/Infinity
  const past = model.summarizeMonthlyBudget(snap, '2026-05', '2026-06-05');
  assert.equal(past.monthPhase, 'past');
  assert.equal(past.elapsedDays, 31);
  assert.equal(past.remainingDays, 0);
  assert.equal(past.dailySafeSpendCents, 0);
  assert.equal(past.projectedMonthEndCents, 150000);
  assert.equal(Number.isFinite(past.dailyAverageSpentCents), true);
});

void test('Expense validation, 1000-entry cap, explicit-click recurring templates, and versioned JSON import', () => {
  let snap = model.createEmptySnapshot();

  // Validation guards
  assert.equal(
    model.addExpense(snap, {
      date: '2026-02-29',
      category: '餐饮',
      amountCents: 100,
      title: '非法闰日',
      note: '',
    }).ok,
    false,
  );
  assert.equal(
    model.addExpense(snap, {
      date: '2026-05-01',
      category: '餐饮',
      amountCents: 0,
      title: '零元',
      note: '',
    }).ok,
    false,
  );
  assert.equal(
    model.addExpense(snap, {
      date: '2026-05-01',
      category: '餐饮',
      amountCents: 12.5,
      title: '小数分',
      note: '',
    }).ok,
    false,
  );
  assert.equal(
    model.addExpense(snap, {
      date: '2026-05-01',
      category: '餐饮',
      amountCents: 500,
      title: '   ',
      note: '',
    }).ok,
    false,
  );
  assert.equal(
    model.addExpense(snap, {
      date: '2026-05-01',
      category: '餐饮',
      amountCents: 500,
      title: '含控制符\u0007',
      note: '',
    }).ok,
    false,
  );
  assert.equal(
    model.addExpense(snap, {
      date: '2026-05-01',
      category: '非法分类',
      amountCents: 500,
      title: '测试',
      note: '',
    }).ok,
    false,
  );

  // Recurring template NEVER auto-inserts
  const tplRes = model.addRecurringTemplate(snap, {
    title: '校园网与流量月卡',
    category: '日用生活',
    amountCents: 3900,
    dayOfMonth: 31,
    note: '月初手动确认后入账',
  });
  assert.equal(tplRes.ok, true);
  snap = tplRes.snapshot;
  assert.equal(snap.expenses.length, 0);
  assert.equal(
    model.summarizeMonthlyBudget(snap, '2026-02', '2026-02-15').totalSpentCents,
    0,
  );

  // Explicit click inserts with month-length date clamping (31 -> Feb 28 in 2026, Feb 29 in 2024)
  const appliedNonLeap = model.applyRecurringTemplate(
    snap,
    tplRes.template.id,
    '2026-02',
  );
  assert.equal(appliedNonLeap.ok, true);
  assert.equal(appliedNonLeap.expense.date, '2026-02-28');
  assert.equal(appliedNonLeap.expense.amountCents, 3900);
  assert.equal(appliedNonLeap.expense.templateId, tplRes.template.id);

  const appliedLeap = model.applyRecurringTemplate(
    appliedNonLeap.snapshot,
    tplRes.template.id,
    '2024-02',
  );
  assert.equal(appliedLeap.ok, true);
  assert.equal(appliedLeap.expense.date, '2024-02-29');

  // 1,000-entry cap enforcement
  const expensesAtCap = [];
  for (let i = 0; i < model.MAX_EXPENSES; i += 1) {
    expensesAtCap.push({
      id: `exp-${i}`,
      date: '2026-05-01',
      category: '餐饮',
      amountCents: 100,
      title: `支出 ${i + 1}`,
      note: '',
    });
  }
  const fullSnap = {
    version: 1,
    monthlyPlans: {},
    expenses: expensesAtCap,
    templates: [],
  };
  assert.equal(model.validateStudyBudgetSnapshot(fullSnap).ok, true);
  const overCap = model.addExpense(fullSnap, {
    date: '2026-05-02',
    category: '餐饮',
    amountCents: 100,
    title: '第 1001 条',
    note: '',
  });
  assert.equal(overCap.ok, false);
  assert.match(overCap.error, /1000/);

  // Versioned JSON export / import validation
  const exported = model.serializeStudyBudgetSnapshot(appliedLeap.snapshot);
  const imported = model.parseStudyBudgetImportJson(exported);
  assert.equal(imported.ok, true);
  assert.equal(imported.preview.expenseCount, 2);
  assert.equal(imported.preview.templateCount, 1);
  assert.equal(imported.preview.totalExpenseCents, 7800);

  assert.equal(model.parseStudyBudgetImportJson('{bad json').ok, false);
  assert.equal(
    model.parseStudyBudgetImportJson(
      JSON.stringify({
        version: 2,
        monthlyPlans: {},
        expenses: [],
        templates: [],
      }),
    ).ok,
    false,
  );
  assert.equal(
    model.validateStudyBudgetSnapshot({
      version: 1,
      monthlyPlans: {},
      expenses: [
        {
          id: 'dup',
          date: '2026-05-01',
          category: '餐饮',
          amountCents: 100,
          title: 'A',
          note: '',
        },
        {
          id: 'dup',
          date: '2026-05-02',
          category: '餐饮',
          amountCents: 200,
          title: 'B',
          note: '',
        },
      ],
      templates: [],
    }).ok,
    false,
  );
});

void test('Store isolates localStorage key, handles SSR/SecurityError/QuotaExceededError, corrupt recovery, and cross-tab cleanup', () => {
  assert.equal(
    storeMod.STUDY_BUDGET_STORAGE_KEY,
    'qishi-standalone-study-budget-v1',
  );

  // SSR / null storage mode + referential stability
  const ssrStore = storeMod.createStudyBudgetStore({
    storage: null,
    eventTarget: null,
  });
  const ref1 = ssrStore.getState();
  const ref2 = ssrStore.getState();
  assert.equal(ref1, ref2);
  assert.equal(ref1.persistent, false);
  assert.equal(ref1.status, 'ready');
  assert.equal(
    ssrStore.addExpense({
      date: '2026-05-01',
      category: '餐饮',
      amountCents: 1500,
      title: '午餐',
      note: '',
    }).ok,
    true,
  );
  assert.equal(ssrStore.getState().snapshot.expenses.length, 1);

  // SecurityError on read degrades gracefully to session memory
  const secStore = storeMod.createStudyBudgetStore({
    storage: {
      getItem() {
        throw { name: 'SecurityError', code: 18 };
      },
      setItem() {
        throw { name: 'SecurityError', code: 18 };
      },
    },
    eventTarget: null,
  });
  assert.equal(secStore.getState().status, 'ready');
  assert.equal(secStore.getState().persistent, false);
  assert.ok(secStore.getState().storageNotice);

  // Cross-realm QuotaExceededError keeps previous snapshot intact
  const memQuota = createMemoryStorage();
  let failQuota = false;
  let quotaErrorShape = { name: 'QuotaExceededError', code: 22 };
  const quotaStorage = {
    getItem: (k) => memQuota.getItem(k),
    setItem(k, v) {
      if (failQuota) throw quotaErrorShape;
      memQuota.setItem(k, v);
    },
    removeItem: (k) => memQuota.removeItem(k),
  };
  const quotaStore = storeMod.createStudyBudgetStore({
    storage: quotaStorage,
    eventTarget: null,
  });
  assert.equal(
    quotaStore.addExpense({
      date: '2026-05-01',
      category: '餐饮',
      amountCents: 1800,
      title: '早饭',
      note: '',
    }).ok,
    true,
  );
  assert.equal(quotaStore.getState().snapshot.expenses.length, 1);

  for (const errObj of [
    { name: 'QuotaExceededError' },
    { name: 'NS_ERROR_DOM_QUOTA_REACHED' },
    { code: 22 },
    { code: 1014 },
  ]) {
    failQuota = true;
    quotaErrorShape = errObj;
    const failed = quotaStore.addExpense({
      date: '2026-05-02',
      category: '餐饮',
      amountCents: 2000,
      title: '超配额',
      note: '',
    });
    assert.equal(failed.ok, false);
    assert.match(failed.error, /空间不足/);
    assert.equal(quotaStore.getState().snapshot.expenses.length, 1);
  }

  // Non-destructive corrupt recovery preserving rawBackup
  const rawCorrupt = '{"version":1,"expenses":[{"bad":true}';
  const corruptMem = createMemoryStorage({
    [storeMod.STUDY_BUDGET_STORAGE_KEY]: rawCorrupt,
  });
  const corruptStore = storeMod.createStudyBudgetStore({
    storage: corruptMem,
    eventTarget: null,
  });
  assert.equal(corruptStore.getState().status, 'corrupt');
  assert.equal(corruptStore.getState().rawBackup, rawCorrupt);
  assert.equal(
    corruptMem.getItem(storeMod.STUDY_BUDGET_STORAGE_KEY),
    rawCorrupt,
  );

  // Normal mutations blocked while corrupt without clobbering rawBackup
  const blocked = corruptStore.addExpense({
    date: '2026-05-01',
    category: '餐饮',
    amountCents: 500,
    title: '应被拦截',
    note: '',
  });
  assert.equal(blocked.ok, false);
  assert.equal(
    corruptMem.getItem(storeMod.STUDY_BUDGET_STORAGE_KEY),
    rawCorrupt,
  );

  // Explicit reset recovers cleanly
  const reset = corruptStore.resetAll();
  assert.equal(reset.ok, true);
  assert.equal(corruptStore.getState().status, 'ready');
  assert.equal(corruptStore.getState().rawBackup, null);

  // Cross-tab storage listener attach/detach & filtering
  const syncMem = createMemoryStorage();
  const target = createFakeEventTarget();
  const syncStore = storeMod.createStudyBudgetStore({
    storage: syncMem,
    eventTarget: target,
  });
  assert.equal(target.listenerCount('storage'), 0);

  let countA = 0;
  let countB = 0;
  const unsubA = syncStore.subscribe(() => {
    countA += 1;
  });
  assert.equal(target.listenerCount('storage'), 1);
  const unsubB = syncStore.subscribe(() => {
    countB += 1;
  });
  assert.equal(target.listenerCount('storage'), 1);

  // Unrelated key ignored
  target.dispatch('storage', { key: 'unrelated-key', newValue: '{}' });
  assert.equal(countA, 0);
  assert.equal(countB, 0);

  // External tab writes valid snapshot
  const externalSnap = model.createSampleSnapshot('2026-05-12');
  const externalJson = JSON.stringify(externalSnap);
  syncMem.setItem(storeMod.STUDY_BUDGET_STORAGE_KEY, externalJson);
  target.dispatch('storage', {
    key: storeMod.STUDY_BUDGET_STORAGE_KEY,
    newValue: externalJson,
  });
  assert.equal(countA, 1);
  assert.equal(countB, 1);
  assert.equal(
    syncStore.getState().snapshot.expenses.length,
    externalSnap.expenses.length,
  );

  // Idempotent double unsubscribe keeps listener active for B
  unsubA();
  unsubA();
  assert.equal(target.listenerCount('storage'), 1);

  // localStorage.clear() (key === null)
  syncMem.map.clear();
  target.dispatch('storage', { key: null, newValue: null });
  assert.equal(countA, 1);
  assert.equal(countB, 2);
  assert.equal(syncStore.getState().snapshot.expenses.length, 0);

  // Final unsubscribe cleans up storage listener
  unsubB();
  assert.equal(target.listenerCount('storage'), 0);
  assert.equal(target.stats().addCalls, 1);
  assert.equal(target.stats().removeCalls, 1);
});

void test('Markdown report and AI summary are ID-free, path-free, and NaN-free', () => {
  let snap = model.createEmptySnapshot();
  snap = model.setMonthlyBudgetPlan(snap, '2026-05', 150000, {
    餐饮: 80000,
    教材与学习: 30000,
    考试与报名: 15000,
    交通出行: 10000,
    日用生活: 10000,
    其他: 5000,
  }).snapshot;
  snap = {
    ...snap,
    expenses: [
      {
        id: 'secret-expense-id-777',
        date: '2026-05-08',
        category: '教材与学习',
        amountCents: 4250,
        title: '数据结构|习题集',
        note: '二手书|带笔记',
        templateId: 'secret-tpl-id-888',
      },
    ],
  };

  const md = model.formatStudyBudgetMarkdown(snap, '2026-05', '2026-05-10');
  assert.match(md, /# 学习与生活费月度预算报告（2026-05）/);
  assert.match(md, /数据结构\\\|习题集/);
  assert.match(md, /¥42\.50/);
  assert.equal(md.includes('secret-expense-id-777'), false);
  assert.equal(md.includes('secret-tpl-id-888'), false);
  assert.equal(md.includes('/home/'), false);
  assert.equal(md.includes('NaN'), false);
  assert.equal(md.includes('Infinity'), false);

  const ai = model.formatStudyBudgetAiSummary(snap, '2026-05', '2026-05-10');
  assert.match(ai, /【学习预算摘要 · 2026-05】/);
  assert.match(ai, /¥42\.50/);
  assert.equal(ai.includes('secret-expense-id-777'), false);
  assert.equal(ai.includes('secret-tpl-id-888'), false);
  assert.equal(ai.includes('NaN'), false);
  assert.equal(ai.includes('Infinity'), false);

  const emptyAi = model.formatStudyBudgetAiSummary(
    model.createEmptySnapshot(),
    '2026-05',
    '2026-05-10',
  );
  assert.match(emptyAi, /【学习预算摘要 · 2026-05】/);
  assert.equal(emptyAi.includes('NaN'), false);
});

void test('StandaloneModule manifest, registry contract, pure logic boundaries, and semantic CSS tokens pass', async () => {
  assert.equal(typeof publicIndex.parseAmountToCents, 'function');
  assert.equal(typeof publicIndex.summarizeMonthlyBudget, 'function');
  assert.equal(typeof publicIndex.createStudyBudgetStore, 'function');

  // Verify pure TS files have zero CSS / personal-os-model / Node imports
  for (const rel of [
    'modules/study-budget/model.ts',
    'modules/study-budget/store.ts',
    'modules/study-budget/manifest.ts',
    'modules/study-budget/index.ts',
  ]) {
    const text = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.doesNotMatch(text, /\.css['"]/, `${rel} must not import CSS`);
    assert.doesNotMatch(
      text,
      /personal-os-model/,
      `${rel} must not import personal-os-model`,
    );
    assert.doesNotMatch(
      text,
      /from\s+['"]node:/,
      `${rel} must not import Node builtins`,
    );
  }

  const manifest = manifestMod.studyBudget;
  assert.equal(manifest.id, 'study-budget');
  assert.equal(manifest.standalone, true);
  assert.equal(manifest.contractVersion, 1);
  assert.deepEqual(manifest.requires, []);
  assert.deepEqual(manifest.optional, []);
  assert.equal(manifest.pages.length, 1);
  assert.equal(manifest.pages[0].id, 'study-budget.page');
  assert.equal(typeof manifest.pages[0].load, 'function');
  assert.equal(manifest.navigation.length, 1);
  assert.equal(manifest.navigation[0].id, 'study-budget.nav');
  assert.equal(manifest.navigation[0].target, 'study-budget.page');
  assert.equal(manifest.dashboardCards.length, 1);
  assert.equal(manifest.dashboardCards[0].id, 'study-budget.card');
  assert.equal(typeof manifest.dashboardCards[0].load, 'function');
  assert.equal(manifest.context.title, '引用学习预算摘要');
  const summary = await manifest.context.readSummary();
  assert.equal(typeof summary, 'string');
  assert.match(summary, /【学习预算摘要/);

  const registrySource = fs.readFileSync(
    path.join(root, 'application/module-registry.ts'),
    'utf8',
  );
  assert.match(registrySource, /modules\/study-budget\/manifest/);
  assert.match(
    registrySource,
    /standaloneModules:\s*readonly StandaloneModule\[\]\s*=\s*\[[^\]]*\bstudyBudget\b[^\]]*\]/,
  );

  const statuses = registryShell.validateRegistry([manifest]);
  assert.equal(statuses.get('study-budget')?.available, true);

  // Verify styles.css uses ONLY defined --color-* tokens and zero raw hex/rgb/rgba literals
  const themesCss = fs.readFileSync(
    path.join(root, 'lib/theme/themes.css'),
    'utf8',
  );
  const definedTokens = new Set(
    [...themesCss.matchAll(/(--color-[\w-]+):/g)].map((m) => m[1]),
  );
  const moduleCss = fs.readFileSync(
    path.join(root, 'modules/study-budget/styles.css'),
    'utf8',
  );
  let tokenUsageCount = 0;
  for (const [, token] of moduleCss.matchAll(/var\((--[\w-]+)/g)) {
    assert.match(
      token,
      /^--color-/,
      `Only semantic --color-* tokens allowed in styles.css, found: ${token}`,
    );
    assert.ok(
      definedTokens.has(token),
      `Undefined theme token in styles.css: ${token}`,
    );
    tokenUsageCount += 1;
  }
  assert.ok(
    tokenUsageCount > 0,
    'styles.css must use semantic --color-* tokens',
  );
  postcss.parse(moduleCss).walkDecls((decl) => {
    assert.doesNotMatch(
      decl.value,
      /#[\da-f]{3,8}\b|rgba?\(/i,
      `Raw color literal forbidden in styles.css: ${decl.prop}: ${decl.value}`,
    );
  });
});

void test('StudyBudgetCard and StudyBudgetPage render cleanly in SSR across empty, populated, overspent, and corrupt states', () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const uiLoader = createTsLoader({ './styles.css': {} });
  const sharedStore = uiLoader.load(
    path.join(root, 'modules/study-budget/store.ts'),
  );
  const Card = uiLoader.load(
    path.join(root, 'modules/study-budget/StudyBudgetCard.tsx'),
  ).default;
  const Page = uiLoader.load(
    path.join(root, 'modules/study-budget/StudyBudgetPage.tsx'),
  ).default;

  // Empty state
  sharedStore.studyBudgetStore.resetAll();
  const emptyCardHtml = renderToStaticMarkup(React.createElement(Card));
  assert.match(emptyCardHtml, /学习预算/);
  assert.equal(emptyCardHtml.includes('NaN'), false);
  assert.equal(emptyCardHtml.includes('Infinity'), false);

  const emptyPageHtml = renderToStaticMarkup(React.createElement(Page));
  assert.match(emptyPageHtml, /学习预算簿/);
  assert.match(emptyPageHtml, /载入示例/);
  assert.equal(emptyPageHtml.includes('NaN'), false);
  assert.equal(emptyPageHtml.includes('Infinity'), false);

  // Populated sample state
  sharedStore.studyBudgetStore.loadSamples();
  const activeCardHtml = renderToStaticMarkup(React.createElement(Card));
  assert.match(activeCardHtml, /<progress/);
  assert.match(activeCardHtml, /¥/);
  assert.equal(activeCardHtml.includes('NaN'), false);

  const activePageHtml = renderToStaticMarkup(React.createElement(Page));
  assert.match(activePageHtml, /餐饮/);
  assert.match(activePageHtml, /教材与学习/);
  assert.match(activePageHtml, /<progress/);
  assert.match(activePageHtml, /校园网与流量月卡/);
  assert.equal(activePageHtml.includes('NaN'), false);

  // Overspent alert state
  const currentMonth = model.getBeijingCurrentMonth();
  const todayIso = model.getBeijingToday();
  sharedStore.studyBudgetStore.saveMonthBudget(currentMonth, 5000, {
    餐饮: 5000,
    教材与学习: 0,
    考试与报名: 0,
    交通出行: 0,
    日用生活: 0,
    其他: 0,
  });
  sharedStore.studyBudgetStore.addExpense({
    date: todayIso,
    category: '餐饮',
    amountCents: 12000,
    title: '聚餐超支测试',
    note: '',
  });
  const overCardHtml = renderToStaticMarkup(React.createElement(Card));
  assert.match(overCardHtml, /超支/);
  assert.equal(overCardHtml.includes('NaN'), false);

  sharedStore.studyBudgetStore.resetAll();

  // Corrupt recovery state SSR rendering (preserving rawBackup in readOnly textarea)
  const hadWindow = Object.hasOwn(globalThis, 'window');
  const prevWindow = globalThis.window;
  try {
    const rawCorrupt = '{"version":1,"expenses":"corrupted-ssr-payload"';
    globalThis.window = {
      localStorage: createMemoryStorage({
        [storeMod.STUDY_BUDGET_STORAGE_KEY]: rawCorrupt,
      }),
    };
    const corruptUiLoader = createTsLoader({ './styles.css': {} });
    const CorruptCard = corruptUiLoader.load(
      path.join(root, 'modules/study-budget/StudyBudgetCard.tsx'),
    ).default;
    const CorruptPage = corruptUiLoader.load(
      path.join(root, 'modules/study-budget/StudyBudgetPage.tsx'),
    ).default;

    const corruptCardHtml = renderToStaticMarkup(
      React.createElement(CorruptCard),
    );
    assert.match(corruptCardHtml, /需恢复/);
    assert.equal(corruptCardHtml.includes('NaN'), false);

    const corruptPageHtml = renderToStaticMarkup(
      React.createElement(CorruptPage),
    );
    assert.match(corruptPageHtml, /本地预算数据损坏/);
    assert.match(corruptPageHtml, /<textarea[^>]*readonly/i);
    assert.match(corruptPageHtml, /corrupted-ssr-payload/);
    assert.equal(corruptPageHtml.includes('NaN'), false);
  } finally {
    if (hadWindow) {
      globalThis.window = prevWindow;
    } else {
      delete globalThis.window;
    }
  }
});
