/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const postcss = require('postcss');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const root = path.resolve(__dirname, '..');

function loadTsModule(relPath, customMocks = {}, globals = {}) {
  const cache = new Map();

  function resolveFile(fromRel, specifier) {
    if (specifier.endsWith('.css')) return { css: true };
    if (Object.hasOwn(customMocks, specifier)) return { mock: customMocks[specifier] };
    if (specifier === 'react') return { mock: React };
    if (specifier === 'react/jsx-runtime') return { mock: require('react/jsx-runtime') };
    if (specifier.startsWith('.')) {
      const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), specifier));
      for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`]) {
        if (fs.existsSync(path.join(root, candidate)) && fs.statSync(path.join(root, candidate)).isFile()) {
          return { file: candidate };
        }
      }
    }
    throw new Error(`Unexpected module import "${specifier}" from ${fromRel}`);
  }

  function load(currentRel) {
    if (cache.has(currentRel)) return cache.get(currentRel);
    const fullPath = path.join(root, currentRel);
    const source = fs.readFileSync(fullPath, 'utf8');
    const transpiled = ts.transpileModule(source, {
      fileName: fullPath,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    }).outputText;

    const moduleObj = { exports: {} };
    cache.set(currentRel, moduleObj.exports);

    const localRequire = (specifier) => {
      const resolved = resolveFile(currentRel, specifier);
      if (resolved.css) return {};
      if ('mock' in resolved) return resolved.mock;
      return load(resolved.file);
    };

    const sandbox = {
      exports: moduleObj.exports,
      module: moduleObj,
      require: localRequire,
      console,
      Date,
      Math,
      JSON,
      Object,
      Array,
      Set,
      Map,
      Number,
      String,
      Boolean,
      Error,
      TypeError,
      RangeError,
      RegExp,
      Promise,
      URL,
      Blob,
      setTimeout,
      clearTimeout,
    };
    Object.defineProperties(sandbox, Object.getOwnPropertyDescriptors(globals));
    sandbox.globalThis = sandbox;
    vm.runInNewContext(transpiled, sandbox, { filename: fullPath });
    cache.set(currentRel, moduleObj.exports);
    return moduleObj.exports;
  }

  return load(relPath);
}

function assertNoNaNOrInfinity(value, label = 'value') {
  if (typeof value === 'number') {
    assert.ok(Number.isFinite(value), `${label} must be finite, got ${value}`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => assertNoNaNOrInfinity(entry, `${label}[${index}]`));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      assertNoNaNOrInfinity(entry, `${label}.${key}`);
    }
  }
}

function createMemoryStorage(initial = {}, hooks = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem(key) {
      if (hooks.onGet) hooks.onGet(key);
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      if (hooks.onSet) hooks.onSet(key, value);
      data.set(key, String(value));
    },
    removeItem(key) {
      if (hooks.onRemove) hooks.onRemove(key);
      data.delete(key);
    },
  };
}

function createMockEventTarget() {
  const listeners = new Set();
  let addCount = 0;
  let removeCount = 0;
  return {
    addEventListener(type, listener) {
      if (type === 'storage') {
        addCount += 1;
        listeners.add(listener);
      }
    },
    removeEventListener(type, listener) {
      if (type === 'storage') {
        removeCount += 1;
        listeners.delete(listener);
      }
    },
    dispatchStorage(event) {
      for (const listener of Array.from(listeners)) listener(event);
    },
    get listenerCount() {
      return listeners.size;
    },
    get addCount() {
      return addCount;
    },
    get removeCount() {
      return removeCount;
    },
  };
}

void test('date validation, Beijing clock boundary, and pure UTC day arithmetic', () => {
  const model = loadTsModule('modules/reading-log/model.ts');

  assert.equal(model.isValidIsoDate('2024-02-29'), true);
  assert.equal(model.isValidIsoDate('2000-02-29'), true);
  assert.equal(model.isValidIsoDate('2026-05-01'), true);

  for (const invalid of [
    '',
    '2026-02-29',
    '2026-02-31',
    '2026-04-31',
    '2100-02-29',
    '2026-13-01',
    '2026-00-10',
    '2026-05-00',
    '2026/05/01',
    'not-a-date',
  ]) {
    assert.equal(model.isValidIsoDate(invalid), false, `expected invalid date: ${invalid}`);
  }

  assert.equal(model.getBeijingToday(new Date('2026-05-01T15:59:59Z')), '2026-05-01');
  assert.equal(model.getBeijingToday(new Date('2026-05-01T16:00:00Z')), '2026-05-02');
  assert.equal(model.diffIsoDays('2024-02-28', '2024-03-01'), 2);
  assert.equal(model.diffIsoDays('2026-02-28', '2026-03-01'), 1);
  assert.equal(model.diffIsoDays('2026-05-10', '2026-05-07'), -3);
});

void test('deterministic analytics: pace, 7-day rolling velocity, urgency, and zero NaN/Infinity', () => {
  const model = loadTsModule('modules/reading-log/model.ts');
  const today = '2026-05-10';

  const empty = model.createEmptySnapshot(today);
  const emptySummary = model.summarizeReadingLog(empty, today);
  assertNoNaNOrInfinity(emptySummary, 'emptySummary');
  assert.equal(emptySummary.totalItems, 0);
  assert.equal(emptySummary.activeCount, 0);
  assert.equal(emptySummary.averageProgressPercent, 0);
  assert.equal(emptySummary.recent7dVelocity, 0);
  assert.equal(emptySummary.tightestItem, null);

  let snap = empty;
  // 1. Overdue paper
  snap = model.addReadingItem(snap, {
    type: 'paper',
    title: 'Attention Is All You Need',
    tag: 'NLP 研讨课',
    unit: '页',
    totalUnits: 15,
    completedUnits: 5,
    targetDate: '2026-05-08',
  }, today).value;

  // 2. Due today (daysLeft === 0 -> no divide-by-zero!)
  snap = model.addReadingItem(snap, {
    type: 'notes',
    title: '编译原理期中讲义',
    tag: 'CS302',
    unit: '节',
    totalUnits: 10,
    completedUnits: 6,
    targetDate: '2026-05-10',
  }, today).value;

  // 3. On-track textbook with 7d reading logs (including boundary day today-6 and out-of-window today-7)
  snap = model.addReadingItem(snap, {
    type: 'textbook',
    title: '深入理解计算机系统',
    tag: 'ICS',
    unit: '页',
    totalUnits: 300,
    completedUnits: 120,
    targetDate: '2026-05-20',
  }, today).value;
  const icsId = snap.items[2].id;
  // Out-of-window log (today - 7 = 2026-05-03) -> must NOT count toward 7d velocity
  snap = model.logReadingSession(snap, icsId, { date: '2026-05-03', deltaUnits: 30, note: '旧记录' }, today).value;
  // Boundary in-window log (today - 6 = 2026-05-04) -> MUST count
  snap = model.logReadingSession(snap, icsId, { date: '2026-05-04', deltaUnits: 70, note: '第三章' }, today).value;
  // Today log -> MUST count
  snap = model.logReadingSession(snap, icsId, { date: '2026-05-10', deltaUnits: 70, note: '第四章' }, today).value;
  // Total completed for ICS = 120 + 30 + 70 + 70 = 290, remaining = 10, daysLeft = 10 -> pace = 1, 7d units = 140, vel = 20/d -> on_track!

  // 4. Tight book (required pace 34/day vs velocity 5/day)
  snap = model.addReadingItem(snap, {
    type: 'book',
    title: '算法导论',
    tag: '算法',
    unit: '页',
    totalUnits: 200,
    completedUnits: 65,
    targetDate: '2026-05-13',
  }, today).value;
  const clrsId = snap.items[3].id;
  snap = model.logReadingSession(snap, clrsId, { date: '2026-05-09', deltaUnits: 35, note: '动态规划' }, today).value;
  // Completed = 100, remaining = 100, daysLeft = 3 -> pace = Math.ceil(100/3) = 34, 7d velocity = 5.0 -> tight!

  // 5. Completed item (even with past targetDate -> completed, NOT overdue!)
  snap = model.addReadingItem(snap, {
    type: 'paper',
    title: 'MapReduce',
    tag: '分布式系统',
    unit: '页',
    totalUnits: 13,
    completedUnits: 13,
    targetDate: '2026-05-01',
  }, today).value;

  // 6. No deadline item
  snap = model.addReadingItem(snap, {
    type: 'book',
    title: '计算机程序的构造和解释',
    unit: '章',
    totalUnits: 5,
    completedUnits: 2,
    targetDate: '',
  }, today).value;

  const summary = model.summarizeReadingLog(snap, today);
  assertNoNaNOrInfinity(summary, 'populatedSummary');

  assert.equal(summary.totalItems, 6);
  assert.equal(summary.activeCount, 5);
  assert.equal(summary.completedCount, 1);
  assert.equal(summary.overdueCount, 1);
  assert.equal(summary.tightCount, 2); // due-today + tight book
  assert.equal(summary.onTrackCount, 1);
  assert.equal(summary.noDeadlineCount, 1);

  const byTitle = new Map(summary.items.map((entry) => [entry.item.title, entry.metrics]));

  // Overdue paper
  assert.equal(byTitle.get('Attention Is All You Need').urgency, 'overdue');
  assert.equal(byTitle.get('Attention Is All You Need').daysLeft, -2);
  assert.equal(byTitle.get('Attention Is All You Need').dailyRequiredPace, null);
  assert.equal(byTitle.get('Attention Is All You Need').progressPercent, 33.3);

  // Due today (zero divide-by-zero)
  assert.equal(byTitle.get('编译原理期中讲义').urgency, 'tight');
  assert.equal(byTitle.get('编译原理期中讲义').daysLeft, 0);
  assert.equal(byTitle.get('编译原理期中讲义').dailyRequiredPace, 4);

  // On-track textbook with exact 7d window
  assert.equal(byTitle.get('深入理解计算机系统').urgency, 'on_track');
  assert.equal(byTitle.get('深入理解计算机系统').remainingUnits, 10);
  assert.equal(byTitle.get('深入理解计算机系统').dailyRequiredPace, 1);
  assert.equal(byTitle.get('深入理解计算机系统').recent7dUnits, 140);
  assert.equal(byTitle.get('深入理解计算机系统').recent7dVelocity, 20);

  // Tight book (Math.ceil(100 / 3) === 34)
  assert.equal(byTitle.get('算法导论').urgency, 'tight');
  assert.equal(byTitle.get('算法导论').dailyRequiredPace, 34);
  assert.equal(byTitle.get('算法导论').recent7dVelocity, 5);

  // Completed overrides past deadline
  assert.equal(byTitle.get('MapReduce').urgency, 'completed');
  assert.equal(byTitle.get('MapReduce').dailyRequiredPace, 0);
  assert.equal(byTitle.get('MapReduce').progressPercent, 100);

  // No deadline
  assert.equal(byTitle.get('计算机程序的构造和解释').urgency, 'no_deadline');
  assert.equal(byTitle.get('计算机程序的构造和解释').daysLeft, null);
  assert.equal(byTitle.get('计算机程序的构造和解释').dailyRequiredPace, null);

  // Tightest item should be the overdue paper (daysLeft = -2)
  assert.equal(summary.tightestItem.item.title, 'Attention Is All You Need');
  assert.equal(summary.recent7dByUnit['页'], 175);
});

void test('100-item capacity bound, strict CRUD validators, and versioned JSON import/export', () => {
  const model = loadTsModule('modules/reading-log/model.ts');
  const today = '2026-05-10';
  let snap = model.createEmptySnapshot(today);

  // Reject invalid inputs
  assert.equal(model.addReadingItem(snap, { type: 'book', title: '   ', unit: '页', totalUnits: 10 }, today).ok, false);
  assert.equal(model.addReadingItem(snap, { type: 'invalid', title: '书', unit: '页', totalUnits: 10 }, today).ok, false);
  assert.equal(model.addReadingItem(snap, { type: 'book', title: '书', unit: '卷', totalUnits: 10 }, today).ok, false);
  assert.equal(model.addReadingItem(snap, { type: 'book', title: '书', unit: '页', totalUnits: 0 }, today).ok, false);
  assert.equal(model.addReadingItem(snap, { type: 'book', title: '书', unit: '页', totalUnits: -5 }, today).ok, false);
  assert.equal(model.addReadingItem(snap, { type: 'book', title: '书', unit: '页', totalUnits: 10.5 }, today).ok, false);
  assert.equal(model.addReadingItem(snap, { type: 'book', title: '书', unit: '页', totalUnits: 10, completedUnits: 11 }, today).ok, false);
  assert.equal(model.addReadingItem(snap, { type: 'book', title: '书', unit: '页', totalUnits: 10, completedUnits: -1 }, today).ok, false);
  assert.equal(model.addReadingItem(snap, { type: 'book', title: '书', unit: '页', totalUnits: 10, targetDate: '2026-02-31' }, today).ok, false);

  // Fill to MAX_READING_ITEMS (100)
  for (let i = 1; i <= model.MAX_READING_ITEMS; i += 1) {
    const res = model.addReadingItem(snap, {
      type: 'book',
      title: `合成书目 ${i}`,
      unit: '页',
      totalUnits: 100,
      completedUnits: 10,
    }, today);
    assert.equal(res.ok, true, `item ${i} should succeed`);
    snap = res.value;
  }
  assert.equal(snap.items.length, 100);

  // 101st item must be rejected
  const overflow = model.addReadingItem(snap, {
    type: 'book',
    title: '第 101 本书',
    unit: '页',
    totalUnits: 50,
  }, today);
  assert.equal(overflow.ok, false);
  assert.match(overflow.error, /100/);

  // Session validation on first item
  const firstId = snap.items[0].id;
  assert.equal(model.logReadingSession(snap, firstId, { date: '2026-02-30', deltaUnits: 5 }, today).ok, false);
  assert.equal(model.logReadingSession(snap, firstId, { date: today, deltaUnits: 0 }, today).ok, false);
  assert.equal(model.logReadingSession(snap, firstId, { date: today, deltaUnits: 91 }, today).ok, false);
  const logged = model.logReadingSession(snap, firstId, { date: today, deltaUnits: 25, note: '完成第一章' }, today);
  assert.equal(logged.ok, true);
  assert.equal(logged.value.items[0].completedUnits, 35);

  // Export & import round-trip
  const exported = model.serializeReadingLogExport(logged.value);
  const imported = model.parseReadingLogImport(exported);
  assert.equal(imported.ok, true);
  assert.equal(imported.preview.itemCount, 100);
  assert.equal(imported.preview.logCount, 1);
  assert.equal(imported.snapshot.items[0].completedUnits, 35);

  // Reject bad imports
  assert.equal(model.parseReadingLogImport('{not-json').ok, false);
  assert.equal(model.parseReadingLogImport(JSON.stringify({ version: 2, updatedAt: today, items: [] })).ok, false);
  assert.equal(model.parseReadingLogImport(JSON.stringify({ format: 'wrong-module', version: 1, updatedAt: today, items: [] })).ok, false);
  assert.equal(model.parseReadingLogImport(JSON.stringify({
    version: 1,
    updatedAt: today,
    items: Array.from({ length: 101 }, (_, idx) => ({
      id: `item-${idx}`,
      type: 'book',
      title: `书 ${idx}`,
      tag: '',
      unit: '页',
      totalUnits: 10,
      completedUnits: 0,
      targetDate: '',
      logs: [],
      createdAt: today,
      updatedAt: today,
    })),
  })).ok, false);

  // Reject duplicate IDs in import
  const dupItem = logged.value.items[0];
  assert.equal(model.parseReadingLogImport(JSON.stringify({
    version: 1,
    updatedAt: today,
    items: [dupItem, dupItem],
  })).ok, false);
});

void test('Markdown report and AI summary are strictly ID-free, path-free, and NaN-free', () => {
  const model = loadTsModule('modules/reading-log/model.ts');
  const today = '2026-05-10';
  let snap = model.createEmptySnapshot(today);
  snap = model.addReadingItem(snap, {
    type: 'paper',
    title: 'Raft 共识算法 C:\\Users\\secret\\raft.pdf',
    tag: '/home/alice/distributed-systems',
    unit: '页',
    totalUnits: 18,
    completedUnits: 6,
    targetDate: '2026-05-14',
  }, today).value;
  const item = snap.items[0];
  snap = model.logReadingSession(snap, item.id, { date: today, deltaUnits: 4, note: '选举机制' }, today).value;
  const logId = snap.items[0].logs[0].id;

  const md = model.formatReadingLogMarkdown(snap, today);
  const ai = model.formatReadingLogAiSummary(snap, today);
  const emptyMd = model.formatReadingLogMarkdown(model.createEmptySnapshot(today), today);
  const emptyAi = model.formatReadingLogAiSummary(model.createEmptySnapshot(today), today);

  for (const text of [md, ai, emptyMd, emptyAi]) {
    assert.ok(text.length > 0);
    assert.doesNotMatch(text, /\bNaN\b|\bInfinity\b/);
    assert.equal(text.includes(item.id), false, 'output must not leak item.id');
    assert.equal(text.includes(logId), false, 'output must not leak log.id');
    assert.equal(text.includes('qishi-standalone-reading-log-v1'), false, 'output must not leak storage key');
    assert.doesNotMatch(text, /[A-Za-z]:\\|\/Users\/|\/home\//, 'output must not leak local paths');
  }
  assert.match(md, /Raft 共识算法/);
  assert.match(ai, /阅读进度摘要/);
});

void test('isolated store: SSR, SecurityError, cross-realm QuotaExceededError, non-destructive corrupt recovery, and cross-tab sync cleanup', () => {
  const storeMod = loadTsModule('modules/reading-log/store.ts');
  assert.equal(storeMod.READING_LOG_STORAGE_KEY, 'qishi-standalone-reading-log-v1');

  // 1. SSR (no window, no localStorage)
  const ssrStore = storeMod.createReadingLogStore({ storage: null, eventTarget: null, now: () => new Date('2026-05-10T04:00:00Z') });
  assert.equal(ssrStore.getState().status, 'memory-only');
  assert.equal(ssrStore.getState().persistent, false);
  const ssrAdd = ssrStore.addItem({ type: 'book', title: 'SSR 书目', unit: '页', totalUnits: 50 });
  assert.equal(ssrAdd.ok, true);
  assert.equal(ssrStore.getSnapshot().items.length, 1);

  // 2. SecurityError on global localStorage getter AND getItem
  const secMod = loadTsModule('modules/reading-log/store.ts', {}, {
    get localStorage() {
      const err = new Error('Storage denied');
      err.name = 'SecurityError';
      throw err;
    },
  });
  assert.equal(secMod.readingLogStore.getState().status, 'memory-only');
  assert.equal(secMod.readingLogStore.getState().persistent, false);
  assert.equal(secMod.readingLogStore.addItem({ type: 'paper', title: '沙箱论文', unit: '页', totalUnits: 12 }).ok, true);

  // 2b. SecurityError on getItem AND setItem
  const getDeniedStorage = createMemoryStorage({}, {
    onGet() {
      throw { name: 'SecurityError', code: 18 };
    },
  });
  const getDeniedStore = storeMod.createReadingLogStore({ storage: getDeniedStorage, eventTarget: null });
  assert.equal(getDeniedStore.getState().status, 'memory-only');
  assert.equal(getDeniedStore.getState().persistent, false);

  const setDeniedStorage = createMemoryStorage({}, {
    onSet() {
      throw { name: 'SecurityError', code: 18 };
    },
  });
  const setDeniedStore = storeMod.createReadingLogStore({ storage: setDeniedStorage, eventTarget: null });
  const setDeniedRes = setDeniedStore.addItem({ type: 'book', title: '受限写', unit: '页', totalUnits: 30 });
  assert.equal(setDeniedRes.ok, false);
  assert.equal(setDeniedStore.getState().persistent, false);
  assert.equal(setDeniedStore.getSnapshot().items.length, 0);

  // 3. Cross-realm QuotaExceededError (plain object without DOMException prototype!)
  let failQuota = false;
  const quotaStorage = createMemoryStorage({}, {
    onSet() {
      if (failQuota) {
        // Cross-realm / plain object quota error
        throw { name: 'QuotaExceededError', message: 'Quota exceeded' };
      }
    },
  });
  const quotaStore = storeMod.createReadingLogStore({ storage: quotaStorage, eventTarget: null, now: () => new Date('2026-05-10T04:00:00Z') });
  assert.equal(quotaStore.addItem({ type: 'book', title: '第一本', unit: '页', totalUnits: 100 }).ok, true);
  const firstQuotaId = quotaStore.getSnapshot().items[0].id;
  assert.equal(quotaStore.updateItem(firstQuotaId, { type: 'book', title: '第一本（修订）', unit: '页', totalUnits: 120, completedUnits: 20 }).ok, true);
  assert.equal(quotaStore.getSnapshot().items[0].title, '第一本（修订）');
  const beforeQuotaJson = quotaStorage.data.get(storeMod.READING_LOG_STORAGE_KEY);
  failQuota = true;
  const quotaRes = quotaStore.addItem({ type: 'book', title: '超出配额的书', unit: '页', totalUnits: 100 });
  assert.equal(quotaRes.ok, false);
  assert.equal(quotaStore.getState().status, 'quota-exceeded');
  assert.equal(quotaStore.getSnapshot().items.length, 1);
  assert.equal(quotaStorage.data.get(storeMod.READING_LOG_STORAGE_KEY), beforeQuotaJson);
  // Also verify code === 22 and NS_ERROR_DOM_QUOTA_REACHED detection
  assert.equal(storeMod.isQuotaExceededError({ code: 22 }), true);
  assert.equal(storeMod.isQuotaExceededError({ name: 'NS_ERROR_DOM_QUOTA_REACHED' }), true);
  // Explicit resetAll uses removeItem so it works even while quota is full!
  const resetUnderQuota = quotaStore.resetAll();
  assert.equal(resetUnderQuota.ok, true);
  assert.equal(quotaStore.getSnapshot().items.length, 0);

  // 4. Non-destructive corrupt JSON fallback preserving rawBackup
  const corruptRaw = '{"version":1,"items":[{"broken":true}';
  const corruptStorage = createMemoryStorage({ [storeMod.READING_LOG_STORAGE_KEY]: corruptRaw });
  const corruptStore = storeMod.createReadingLogStore({ storage: corruptStorage, eventTarget: null });
  assert.equal(corruptStore.getState().status, 'corrupt');
  assert.equal(corruptStore.getState().rawBackup, corruptRaw);
  assert.equal(corruptStorage.data.get(storeMod.READING_LOG_STORAGE_KEY), corruptRaw, 'corrupt payload must NOT be overwritten on load');
  // Normal writes are blocked until explicit reset or import
  const blockedWrite = corruptStore.addItem({ type: 'book', title: '误覆盖', unit: '页', totalUnits: 20 });
  assert.equal(blockedWrite.ok, false);
  assert.equal(corruptStorage.data.get(storeMod.READING_LOG_STORAGE_KEY), corruptRaw, 'corrupt payload must stay intact');
  // Explicit import recovers directly from corrupt state
  const validImportJson = JSON.stringify({
    format: 'qishi-reading-log',
    version: 1,
    updatedAt: '2026-05-10',
    items: [{
      id: 'recovered-1',
      type: 'textbook',
      title: '恢复的教材',
      tag: '导论',
      unit: '章',
      totalUnits: 12,
      completedUnits: 3,
      targetDate: '2026-06-01',
      logs: [],
      createdAt: '2026-05-01',
      updatedAt: '2026-05-10',
    }],
  });
  const recovered = corruptStore.importSnapshot(validImportJson);
  assert.equal(recovered.ok, true);
  assert.equal(corruptStore.getState().status, 'ok');
  assert.equal(corruptStore.getState().rawBackup, null);
  assert.equal(corruptStore.getSnapshot().items.length, 1);
  assert.equal(corruptStore.deleteItem('recovered-1').ok, true);
  assert.equal(corruptStore.getSnapshot().items.length, 0);
  // Explicit reset recovers cleanly too
  corruptStorage.data.set(storeMod.READING_LOG_STORAGE_KEY, corruptRaw);
  corruptStore.reload();
  assert.equal(corruptStore.getState().status, 'corrupt');
  assert.equal(corruptStore.resetAll().ok, true);
  assert.equal(corruptStore.getState().status, 'ok');
  assert.equal(corruptStore.getState().rawBackup, null);

  // 5. Referential stability + cross-tab storage sync & final unsubscribe cleanup
  const syncStorage = createMemoryStorage();
  const target = createMockEventTarget();
  const syncStore = storeMod.createReadingLogStore({ storage: syncStorage, eventTarget: target, now: () => new Date('2026-05-10T04:00:00Z') });

  assert.equal(Object.is(syncStore.getState(), syncStore.getState()), true);
  assert.equal(Object.is(syncStore.getSnapshot(), syncStore.getSnapshot()), true);
  assert.equal(target.listenerCount, 0);

  let notifyCount = 0;
  const unsub1 = syncStore.subscribe(() => { notifyCount += 1; });
  assert.equal(target.listenerCount, 1);
  assert.equal(target.addCount, 1);

  const unsub2 = syncStore.subscribe(() => {});
  assert.equal(target.listenerCount, 1);

  // Unrelated key must be ignored
  const stateBeforeUnrelated = syncStore.getState();
  target.dispatchStorage({ key: 'qishi-other', newValue: '{}' });
  assert.equal(notifyCount, 0);
  assert.equal(Object.is(syncStore.getState(), stateBeforeUnrelated), true);

  // Valid cross-tab update
  const remotePayload = JSON.stringify({
    version: 1,
    updatedAt: '2026-05-10',
    items: [{
      id: 'remote-1',
      type: 'paper',
      title: '跨标签同步论文',
      tag: '系统',
      unit: '页',
      totalUnits: 20,
      completedUnits: 10,
      targetDate: '2026-05-15',
      logs: [],
      createdAt: '2026-05-10',
      updatedAt: '2026-05-10',
    }],
  });
  syncStorage.data.set(storeMod.READING_LOG_STORAGE_KEY, remotePayload);
  target.dispatchStorage({ key: storeMod.READING_LOG_STORAGE_KEY, newValue: remotePayload });
  assert.equal(notifyCount, 1);
  assert.equal(syncStore.getSnapshot().items.length, 1);
  assert.equal(syncStore.getSnapshot().items[0].title, '跨标签同步论文');

  // Cross-tab clear (key === null) resets cleanly
  target.dispatchStorage({ key: null, newValue: null });
  assert.equal(notifyCount, 2);
  assert.equal(syncStore.getSnapshot().items.length, 0);

  // Cross-tab corrupt payload enters corrupt state preserving rawBackup
  target.dispatchStorage({ key: storeMod.READING_LOG_STORAGE_KEY, newValue: '{corrupt-tab' });
  assert.equal(syncStore.getState().status, 'corrupt');
  assert.equal(syncStore.getState().rawBackup, '{corrupt-tab');

  // Unsubscribe first listener: eventTarget listener still attached
  unsub1();
  unsub1(); // idempotent
  assert.equal(target.listenerCount, 1);

  // Unsubscribe final listener: eventTarget listener removed cleanly
  unsub2();
  assert.equal(target.listenerCount, 0);
  assert.equal(target.removeCount, 1);
});

void test('manifest purity, registry registration, module boundaries, and semantic CSS tokens', async () => {
  const manifestSource = fs.readFileSync(path.join(root, 'modules/reading-log/manifest.ts'), 'utf8');
  const modelSource = fs.readFileSync(path.join(root, 'modules/reading-log/model.ts'), 'utf8');
  const storeSource = fs.readFileSync(path.join(root, 'modules/reading-log/store.ts'), 'utf8');
  const registrySource = fs.readFileSync(path.join(root, 'application/module-registry.ts'), 'utf8');

  // Manifest must be pure .ts (no CSS import, no JSX, no Node/personal-os-model imports)
  assert.doesNotMatch(manifestSource, /\.css['"]/);
  assert.doesNotMatch(manifestSource, /<[A-Za-z][^>]*>/);
  assert.doesNotMatch(manifestSource, /personal-os-model|node:/);

  // Model must have zero DOM/CSS/Node/personal-os-model imports
  assert.doesNotMatch(modelSource, /\.css['"]|personal-os-model|node:|localStorage|\bwindow\b|\bdocument\b/);
  // Store must have zero CSS/Node/personal-os-model imports
  assert.doesNotMatch(storeSource, /\.css['"]|personal-os-model|node:/);

  // Registry registration
  assert.match(registrySource, /modules\/reading-log\/manifest/);
  assert.match(registrySource, /standaloneModules[^\n]*readingLog/);

  // Load manifest and validate metadata + validateRegistry
  const { readingLog } = loadTsModule('modules/reading-log/manifest.ts');
  assert.equal(readingLog.id, 'reading-log');
  assert.equal(readingLog.standalone, true);
  assert.equal(readingLog.contractVersion, 1);
  assert.deepEqual([...readingLog.requires], []);
  assert.deepEqual([...readingLog.optional], []);
  assert.equal(readingLog.pages[0].id, 'reading-log.page');
  assert.equal(readingLog.navigation[0].id, 'reading-log.nav');
  assert.equal(readingLog.navigation[0].target, 'reading-log.page');
  assert.equal(readingLog.dashboardCards[0].id, 'reading-log.card');
  assert.equal(readingLog.context.title, '引用阅读进度摘要');
  const summaryText = await readingLog.context.readSummary();
  assert.equal(typeof summaryText, 'string');
  assert.match(summaryText, /阅读进度摘要/);

  const { validateRegistry } = loadTsModule('application/renderer-shell/registry.ts');
  const states = validateRegistry([readingLog]);
  assert.equal(states.get('reading-log').available, true);

  // CSS token audit: zero hardcoded hex/rgb/rgba/hsl and every --color-* token must exist in themes.css
  const themesCss = fs.readFileSync(path.join(root, 'lib/theme/themes.css'), 'utf8');
  const definedColorTokens = new Set([...themesCss.matchAll(/(--color-[\w-]+):/g)].map((m) => m[1]));
  const stylesCss = fs.readFileSync(path.join(root, 'modules/reading-log/styles.css'), 'utf8');
  postcss.parse(stylesCss).walkDecls((decl) => {
    assert.doesNotMatch(decl.value, /#[\da-f]{3,8}\b|rgba?\(|hsla?\(/i, `hardcoded color in styles.css: ${decl.prop}: ${decl.value}`);
  });
  for (const [, token] of stylesCss.matchAll(/var\((--color-[\w-]+)/g)) {
    assert.ok(definedColorTokens.has(token), `undefined theme color token in styles.css: ${token}`);
  }
  for (const tsxFile of ['modules/reading-log/ReadingLogPage.tsx', 'modules/reading-log/ReadingLogCard.tsx']) {
    const tsxSource = fs.readFileSync(path.join(root, tsxFile), 'utf8');
    assert.match(tsxSource, /import\s+['"]\.\/styles\.css['"]/);
    assert.doesNotMatch(tsxSource, /#[\da-f]{3,8}\b|rgba?\(|hsla?\(/i, `hardcoded color in ${tsxFile}`);
  }
});

void test('SSR rendering of ReadingLogCard and ReadingLogPage via react-dom/server', () => {
  const storeMod = loadTsModule('modules/reading-log/store.ts');
  const { ReadingLogCard } = loadTsModule('modules/reading-log/ReadingLogCard.tsx');
  const { ReadingLogPage } = loadTsModule('modules/reading-log/ReadingLogPage.tsx');
  const today = '2026-05-10';

  // Empty state SSR
  const emptyStore = storeMod.createReadingLogStore({ storage: null, eventTarget: null, now: () => new Date('2026-05-10T04:00:00Z') });
  const emptyCardHtml = renderToStaticMarkup(React.createElement(ReadingLogCard, { store: emptyStore, todayIso: today }));
  const emptyPageHtml = renderToStaticMarkup(React.createElement(ReadingLogPage, { store: emptyStore, todayIso: today }));
  assert.match(emptyCardHtml, /阅读进度/);
  assert.match(emptyPageHtml, /学术文献与阅读进度/);
  assert.doesNotMatch(emptyCardHtml + emptyPageHtml, /\bNaN\b|\bInfinity\b/);

  // Populated state SSR
  const storage = createMemoryStorage();
  const popStore = storeMod.createReadingLogStore({ storage, eventTarget: null, now: () => new Date('2026-05-10T04:00:00Z') });
  popStore.addItem({
    type: 'paper',
    title: 'Dynamo 高可用键值存储',
    tag: '分布式系统',
    unit: '页',
    totalUnits: 20,
    completedUnits: 8,
    targetDate: '2026-05-12',
  });
  const addedId = popStore.getSnapshot().items[0].id;
  popStore.logSession(addedId, { date: today, deltaUnits: 4, note: '一致性哈希' });

  const popCardHtml = renderToStaticMarkup(React.createElement(ReadingLogCard, { store: popStore, todayIso: today }));
  const popPageHtml = renderToStaticMarkup(React.createElement(ReadingLogPage, { store: popStore, todayIso: today }));
  assert.match(popCardHtml, /Dynamo 高可用键值存储/);
  assert.match(popCardHtml, /在读/);
  assert.match(popPageHtml, /Dynamo 高可用键值存储/);
  assert.match(popPageHtml, /分布式系统/);
  assert.match(popPageHtml, /\+5/);
  assert.match(popPageHtml, /Markdown/);
  assert.doesNotMatch(popCardHtml + popPageHtml, /\bNaN\b|\bInfinity\b/);

  // Corrupt state SSR shows read-only rawBackup textarea
  const corruptRaw = '{"version":1,"items":[corrupt}';
  const corruptStorage = createMemoryStorage({ [storeMod.READING_LOG_STORAGE_KEY]: corruptRaw });
  const corruptStore = storeMod.createReadingLogStore({ storage: corruptStorage, eventTarget: null });
  const corruptCardHtml = renderToStaticMarkup(React.createElement(ReadingLogCard, { store: corruptStore, todayIso: today }));
  const corruptPageHtml = renderToStaticMarkup(React.createElement(ReadingLogPage, { store: corruptStore, todayIso: today }));
  assert.match(corruptCardHtml, /损坏/);
  assert.match(corruptPageHtml, /<textarea[^>]*readonly/i);
  assert.match(corruptPageHtml, /corrupt/);
});
