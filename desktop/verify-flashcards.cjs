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
        const full = path.join(root, candidate);
        if (fs.existsSync(full) && fs.statSync(full).isFile()) {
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
      for (const listener of Array.from(listeners)) {
        listener(event);
      }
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

void test('Beijing clock boundaries and pure UTC calendar rollover arithmetic', () => {
  const model = loadTsModule('modules/flashcards/model.ts');

  assert.equal(model.getTodayBeijingDate(new Date('2026-12-31T15:59:59Z')), '2026-12-31');
  assert.equal(model.getTodayBeijingDate(new Date('2026-12-31T16:00:00Z')), '2027-01-01');
  assert.equal(model.getTodayBeijingDate(new Date('2024-02-28T16:00:00Z')), '2024-02-29');

  assert.equal(model.isValidDateString('2024-02-29'), true);
  assert.equal(model.isValidDateString('2028-02-29'), true);
  assert.equal(model.isValidDateString('2026-02-29'), false);
  assert.equal(model.isValidDateString('2026-02-30'), false);
  assert.equal(model.isValidDateString('2026-04-31'), false);
  assert.equal(model.isValidDateString('2026-13-01'), false);
  assert.equal(model.isValidDateString('2026-1-1'), false);
  assert.equal(model.isValidDateString(null), false);

  assert.equal(model.addDaysToDate('2024-02-28', 1), '2024-02-29');
  assert.equal(model.addDaysToDate('2024-02-29', 1), '2024-03-01');
  assert.equal(model.addDaysToDate('2026-02-28', 1), '2026-03-01');
  assert.equal(model.addDaysToDate('2026-01-31', 1), '2026-02-01');
  assert.equal(model.addDaysToDate('2026-12-31', 1), '2027-01-01');
  assert.equal(model.addDaysToDate('2026-12-31', 0), '2026-12-31');
  assert.equal(model.diffCalendarDays('2024-02-28', '2024-03-01'), 2);
  assert.equal(model.diffCalendarDays('2026-02-28', '2026-03-01'), 1);

  assert.throws(() => model.addDaysToDate('2026-02-29', 1), /无效日期/);
  assert.throws(() => model.addDaysToDate('2026-03-01', 1.5), /无效天数/);
  assert.throws(() => model.addDaysToDate('2026-03-01', Number.NaN), /无效天数/);
});

void test('SM-2 deterministic reviewCard scheduling, ease clamping, interval caps, and zero NaN', () => {
  const model = loadTsModule('modules/flashcards/model.ts');
  const base = model.createFlashcard(
    {
      deck: '线性代数',
      category: '公式',
      front: '矩阵可逆的充要条件是什么？',
      back: '行列式非零（det(A) ≠ 0）且满秩。',
      hint: '联系行列式',
      tag: '第二章',
    },
    '2026-02-28',
    'fc-20260228-0001',
  );

  // First review across all 4 ratings
  const rAgain = model.reviewCard(base, 'again', '2026-02-28');
  assert.equal(rAgain.repetitions, 0);
  assert.equal(rAgain.intervalDays, 0);
  assert.equal(rAgain.nextReviewDate, '2026-02-28');
  assert.equal(rAgain.easeFactor, 2.3);
  assert.equal(rAgain.lapses, 1);
  assert.equal(rAgain.reviewCount, 1);
  assert.equal(base.reviewCount, 0, 'reviewCard must not mutate input card');

  const rHard = model.reviewCard(base, 'hard', '2026-02-28');
  assert.equal(rHard.repetitions, 1);
  assert.equal(rHard.intervalDays, 1);
  assert.equal(rHard.nextReviewDate, '2026-03-01');
  assert.equal(rHard.easeFactor, 2.36);

  const rGood1 = model.reviewCard(base, 'good', '2026-02-28');
  assert.equal(rGood1.repetitions, 1);
  assert.equal(rGood1.intervalDays, 1);
  assert.equal(rGood1.nextReviewDate, '2026-03-01');
  assert.equal(rGood1.easeFactor, 2.5);
  assert.equal(model.getCardMastery(rGood1), 'learning');

  const rEasy1 = model.reviewCard(base, 'easy', '2026-02-28');
  assert.equal(rEasy1.repetitions, 1);
  assert.equal(rEasy1.intervalDays, 4);
  assert.equal(rEasy1.nextReviewDate, '2026-03-04');
  assert.equal(rEasy1.easeFactor, 2.65);

  // Multi-step SM-2 progression across leap year boundary into mastered state
  const rGood2 = model.reviewCard(rGood1, 'good', '2026-03-01');
  assert.equal(rGood2.repetitions, 2);
  assert.equal(rGood2.intervalDays, 6);
  assert.equal(rGood2.nextReviewDate, '2026-03-07');
  assert.equal(model.getCardMastery(rGood2), 'learning');

  const rGood3 = model.reviewCard(rGood2, 'good', '2026-03-07');
  assert.equal(rGood3.repetitions, 3);
  assert.equal(rGood3.intervalDays, 15);
  assert.equal(rGood3.nextReviewDate, '2026-03-22');
  assert.equal(model.getCardMastery(rGood3), 'mastered');

  // Preview matches reviewCard exactly
  const previews = model.previewReviewIntervals(rGood2, '2026-03-07');
  for (const rating of model.REVIEW_RATINGS) {
    const simulated = model.reviewCard(rGood2, rating, '2026-03-07');
    assert.equal(previews[rating].intervalDays, simulated.intervalDays);
    assert.equal(previews[rating].nextReviewDate, simulated.nextReviewDate);
    assert.equal(previews[rating].nextEaseFactor, simulated.easeFactor);
  }

  // Lapsing a mastered card resets streak and drops mastery back to learning
  const lapsed = model.reviewCard(rGood3, 'again', '2026-03-22');
  assert.equal(lapsed.repetitions, 0);
  assert.equal(lapsed.intervalDays, 0);
  assert.equal(lapsed.lapses, 1);
  assert.equal(model.getCardMastery(lapsed), 'learning');

  // Repeated 'again' strictly clamps easeFactor >= 1.3
  let cur = base;
  for (let i = 0; i < 20; i += 1) {
    cur = model.reviewCard(cur, 'again', '2026-12-31');
    assert.ok(cur.easeFactor >= 1.3, `easeFactor dropped below 1.3: ${cur.easeFactor}`);
  }
  assert.equal(cur.easeFactor, 1.3);

  // Repeated 'easy' strictly clamps easeFactor <= 3.5 and intervalDays <= 3650
  let high = base;
  for (let i = 0; i < 25; i += 1) {
    high = model.reviewCard(high, 'easy', '2026-12-31');
    assert.ok(high.easeFactor <= 3.5);
    assert.ok(high.intervalDays <= 3650);
    assertNoNaNOrInfinity(high, `high[${i}]`);
  }
  assert.equal(high.easeFactor, 3.5);
  assert.equal(high.intervalDays, 3650);

  // Corrupted numeric inputs still produce finite clamped SM-2 outputs
  const noisy = {
    ...base,
    easeFactor: Number.NaN,
    intervalDays: Number.POSITIVE_INFINITY,
    repetitions: -5,
    reviewCount: Number.NaN,
    lapses: Number.NaN,
  };
  const recovered = model.reviewCard(noisy, 'good', '2024-02-28');
  assertNoNaNOrInfinity(recovered, 'recovered');
  assert.equal(recovered.easeFactor, 2.5);
  assert.equal(recovered.nextReviewDate, '2024-02-29');

  assert.throws(() => model.reviewCard(base, 'invalid', '2026-03-01'), /无效复习评分/);
  assert.throws(() => model.reviewCard(base, 'good', '2026-02-29'), /无效复习日期/);
});

void test('selectDueCards queue ordering and summarizeFlashcards zero-NaN stats', () => {
  const model = loadTsModule('modules/flashcards/model.ts');

  const emptySummary = model.summarizeFlashcards([], '2026-05-01');
  assertNoNaNOrInfinity(emptySummary, 'emptySummary');
  assert.equal(emptySummary.totalCards, 0);
  assert.equal(emptySummary.dueCount, 0);
  assert.equal(emptySummary.masteryRate, 0);
  assert.equal(emptySummary.retentionRate, 0);
  assert.equal(emptySummary.averageEase, 2.5);
  assert.equal(emptySummary.nextDueDate, null);

  const cOverdue = {
    ...model.createFlashcard(
      { deck: '数据结构', category: '概念', front: '红黑树性质', back: '黑高一致', hint: '', tag: '' },
      '2026-04-20',
      'fc-1',
    ),
    nextReviewDate: '2026-04-29',
    reviewCount: 2,
    repetitions: 1,
    intervalDays: 3,
    lapses: 1,
    lastReviewedDate: '2026-04-26',
  };
  const cDueFresh = {
    ...model.createFlashcard(
      { deck: '数据结构', category: '错题', front: '堆排序稳定性', back: '不稳定', hint: '', tag: '' },
      '2026-05-01',
      'fc-2',
    ),
    nextReviewDate: '2026-05-01',
  };
  const cRetriedToday = model.reviewCard(
    model.createFlashcard(
      { deck: '数据结构', category: '词汇', front: 'Amortized', back: '均摊分析', hint: '', tag: '' },
      '2026-05-01',
      'fc-3',
    ),
    'again',
    '2026-05-01',
  );
  const cMasteredFuture = {
    ...model.createFlashcard(
      { deck: '大学英语', category: '词汇', front: 'ubiquitous', back: '无处不在的', hint: '', tag: '' },
      '2026-03-01',
      'fc-4',
    ),
    repetitions: 4,
    intervalDays: 30,
    easeFactor: 2.6,
    nextReviewDate: '2026-05-20',
    lastReviewedDate: '2026-04-20',
    reviewCount: 4,
    lapses: 0,
  };

  const all = [cRetriedToday, cMasteredFuture, cDueFresh, cOverdue];
  const dueAll = model.selectDueCards(all, '2026-05-01');
  assert.deepEqual(
    dueAll.map((c) => c.id),
    ['fc-1', 'fc-2', 'fc-3'],
    'overdue comes first, then due-today unreviewed, then retried-today rotated to back',
  );

  const dueEnglish = model.selectDueCards(all, '2026-05-01', '大学英语');
  assert.deepEqual(dueEnglish, []);

  const summary = model.summarizeFlashcards(all, '2026-05-01');
  assertNoNaNOrInfinity(summary, 'summary');
  assert.equal(summary.totalCards, 4);
  assert.equal(summary.dueCount, 3);
  assert.equal(summary.overdueCount, 1);
  assert.equal(summary.reviewedTodayCount, 1);
  assert.equal(summary.newCount, 1);
  assert.equal(summary.learningCount, 2);
  assert.equal(summary.masteredCount, 1);
  assert.equal(summary.masteryRate, 25);
  assert.equal(summary.retentionRate, Math.round(((7 - 2) / 7) * 100));
  assert.equal(summary.decks.length, 2);
  assert.equal(summary.decks[0].deck, '数据结构');
  assert.equal(summary.decks[0].dueCount, 3);
  assert.equal(summary.decks[1].deck, '大学英语');
  assert.equal(summary.decks[1].masteryRate, 100);
});

void test('bulk TSV / Q :: A parser validation and 500-card capacity bounds', () => {
  const model = loadTsModule('modules/flashcards/model.ts');

  const raw = [
    '',
    'std::vector :: 动态连续数组 :: STL 容器 :: C++',
    '快排最坏复杂度\tO(n^2)\t已有序数组\t排序',
    '无效单列行没有分隔符',
    'std::vector :: 重复的正面问题',
    'a :: b :: c :: d :: 多余第五列',
    ' :: 缺少正面',
  ].join('\n');

  const parsed = model.parseBulkFlashcards(raw, '数据结构', '概念', 0);
  assert.equal(parsed.ignoredBlankLines, 1);
  assert.equal(parsed.valid.length, 2);
  assert.equal(parsed.valid[0].front, 'std::vector');
  assert.equal(parsed.valid[0].back, '动态连续数组');
  assert.equal(parsed.valid[0].hint, 'STL 容器');
  assert.equal(parsed.valid[0].tag, 'C++');
  assert.equal(parsed.valid[1].front, '快排最坏复杂度');
  assert.equal(parsed.valid[1].back, 'O(n^2)');
  assert.equal(parsed.errors.length, 4);
  assert.equal(parsed.errors[0].lineNumber, 4);
  assert.equal(parsed.errors[1].lineNumber, 5);
  assert.equal(parsed.errors[2].lineNumber, 6);
  assert.equal(parsed.errors[3].lineNumber, 7);

  // Capacity bound enforcement at 500 cards
  const nearFull = model.parseBulkFlashcards('Q1 :: A1\nQ2 :: A2', '高等数学', '公式', 499);
  assert.equal(nearFull.valid.length, 1);
  assert.equal(nearFull.truncatedByCapacity, 1);
  assert.equal(nearFull.errors.length, 1);
  assert.match(nearFull.errors[0].message, /500/);

  let state = model.createEmptyState('2026-05-01');
  const bulk500 = Array.from({ length: 500 }, (_, idx) => ({
    deck: '满载测试',
    category: '概念',
    front: `问题 ${idx + 1}`,
    back: `答案 ${idx + 1}`,
    hint: '',
    tag: '',
  }));
  const applied = model.applyBulkFlashcards(state, bulk500, '2026-05-01');
  assert.equal(applied.ok, true);
  state = applied.state;
  assert.equal(state.cards.length, 500);

  const overflowAdd = model.addFlashcard(
    state,
    { deck: '满载测试', category: '概念', front: '501', back: '超限' },
    '2026-05-01',
  );
  assert.equal(overflowAdd.ok, false);
  assert.match(overflowAdd.error, /500/);
});

void test('versioned JSON export/import validation and ID-free/path-free Markdown & AI summaries', () => {
  const model = loadTsModule('modules/flashcards/model.ts');
  let state = model.createEmptyState('2026-06-01');
  const added1 = model.addFlashcard(
    state,
    {
      deck: '概率论',
      category: '公式',
      front: '贝叶斯公式是什么？',
      back: 'P(A|B) = P(B|A)P(A) / P(B)',
      hint: '条件概率反转',
      tag: '第一章',
    },
    '2026-06-01',
  );
  assert.equal(added1.ok, true);
  state = added1.state;
  const cardId = added1.affectedCard.id;

  const json = model.serializeFlashcardsJson(state);
  const parsed = model.parseFlashcardsJson(json, '2026-06-01');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.preview.cardCount, 1);
  assert.equal(parsed.preview.deckCount, 1);

  // Reject invalid JSON payloads
  assert.equal(model.parseFlashcardsJson('{bad', '2026-06-01').ok, false);
  assert.equal(
    model.parseFlashcardsJson(JSON.stringify({ schemaVersion: 2, cards: [] }), '2026-06-01').ok,
    false,
  );
  const badDatePayload = JSON.parse(json);
  badDatePayload.cards[0].nextReviewDate = '2026-02-29';
  assert.equal(model.parseFlashcardsJson(JSON.stringify(badDatePayload), '2026-06-01').ok, false);

  const badEasePayload = JSON.parse(json);
  badEasePayload.cards[0].easeFactor = 1.1;
  assert.equal(model.parseFlashcardsJson(JSON.stringify(badEasePayload), '2026-06-01').ok, false);

  const badLapsePayload = JSON.parse(json);
  badLapsePayload.cards[0].lapses = 3;
  badLapsePayload.cards[0].reviewCount = 1;
  assert.equal(model.parseFlashcardsJson(JSON.stringify(badLapsePayload), '2026-06-01').ok, false);

  const protoPayload = `{"schemaVersion":1,"updatedAt":"2026-06-01","cards":[${JSON.stringify(state.cards[0]).replace('{', '{"__proto__":{},')}]}`;
  assert.equal(model.parseFlashcardsJson(protoPayload, '2026-06-01').ok, false);

  // ID-free & path-free Markdown & AI summary
  const md = model.formatFlashcardsMarkdown(state, '2026-06-01');
  const ai = model.formatFlashcardsAiSummary(state, '2026-06-01');
  const emptyAi = model.formatFlashcardsAiSummary(model.createEmptyState('2026-06-01'), '2026-06-01');

  for (const output of [md, ai, emptyAi]) {
    assert.ok(!output.includes(cardId), 'output must not leak internal card ID');
    assert.ok(!output.includes('qishi-standalone-flashcards-v1'), 'output must not leak storage key');
    assert.ok(!/[A-Za-z]:\\|\/home\/|\/Users\//.test(output), 'output must not contain filesystem paths');
    assert.ok(!output.includes('NaN') && !output.includes('undefined'), 'output must not contain NaN/undefined');
  }
  assert.match(md, /贝叶斯公式/);
  assert.match(ai, /概率论/);
  assert.match(emptyAi, /暂无闪卡/);
});

void test('isolated store: SSR, SecurityError, cross-realm QuotaExceededError, non-destructive corrupt recovery, and cross-tab cleanup', () => {
  const storeMod = loadTsModule('modules/flashcards/store.ts');
  const model = loadTsModule('modules/flashcards/model.ts');
  assert.equal(storeMod.FLASHCARDS_STORAGE_KEY, 'qishi-standalone-flashcards-v1');

  // 1. SSR safety + referential stability
  const ssrStore = storeMod.createFlashcardsStore({
    storage: null,
    eventTarget: null,
    now: () => new Date('2026-06-10T04:00:00Z'),
  });
  const snapA = ssrStore.getSnapshot();
  const snapB = ssrStore.getSnapshot();
  assert.strictEqual(snapA, snapB, 'getSnapshot must be referentially stable');
  assert.equal(snapA.status, 'memory-only');

  const memAdd = ssrStore.addCard({
    deck: '操作系统',
    category: '概念',
    front: '什么是死锁？',
    back: '多个进程循环等待彼此持有的资源。',
  });
  assert.equal(memAdd.ok, true);
  assert.equal(ssrStore.getSnapshot().state.cards.length, 1);

  // 2. SecurityError when accessing window.localStorage getter itself AND on getItem/setItem
  const throwingWindow = {};
  Object.defineProperty(throwingWindow, 'localStorage', {
    get() {
      const err = new Error('Storage access is denied');
      err.name = 'SecurityError';
      throw err;
    },
    enumerable: true,
    configurable: true,
  });
  const secMod = loadTsModule('modules/flashcards/store.ts', {}, { window: throwingWindow });
  const secSnap = secMod.flashcardsStore.getSnapshot();
  assert.equal(secSnap.status, 'memory-only');
  assert.match(secSnap.storageError, /安全策略/);

  const secGetStorage = createMemoryStorage({}, {
    onGet() {
      const err = new Error('Storage access is denied');
      err.name = 'SecurityError';
      throw err;
    },
  });
  const secGetStore = storeMod.createFlashcardsStore({
    storage: secGetStorage,
    eventTarget: null,
    now: () => new Date('2026-06-10T04:00:00Z'),
  });
  assert.equal(secGetStore.getSnapshot().status, 'memory-only');
  assert.match(secGetStore.getSnapshot().storageError, /安全策略/);

  // 3. Cross-realm QuotaExceededError (not instanceof host Error / DOMException)
  const crossRealmQuota = vm.runInNewContext(
    '(() => { const e = new Error("quota exceeded"); e.name = "QuotaExceededError"; e.code = 22; return e; })()',
  );
  assert.equal(crossRealmQuota instanceof Error, false, 'must be cross-realm error');
  assert.equal(storeMod.isQuotaExceededError(crossRealmQuota), true);
  assert.equal(storeMod.isQuotaExceededError({ name: 'NS_ERROR_DOM_QUOTA_REACHED', code: 1014 }), true);

  let failWrites = false;
  const quotaStorage = createMemoryStorage({}, {
    onSet() {
      if (failWrites) throw crossRealmQuota;
    },
  });
  const quotaStore = storeMod.createFlashcardsStore({
    storage: quotaStorage,
    eventTarget: null,
    now: () => new Date('2026-06-10T04:00:00Z'),
  });
  assert.equal(
    quotaStore.addCard({ deck: '计网', category: '概念', front: 'TCP', back: '面向连接可靠传输' }).ok,
    true,
  );
  failWrites = true;
  const failedAdd = quotaStore.addCard({ deck: '计网', category: '概念', front: 'UDP', back: '无连接' });
  assert.equal(failedAdd.ok, false);
  assert.match(failedAdd.error, /存储空间已满/);
  assert.equal(quotaStore.getSnapshot().state.cards.length, 1, 'failed write must preserve prior committed state');
  quotaStore.dismissStorageError();
  assert.equal(quotaStore.getSnapshot().storageError, null);

  // 4. Non-destructive corrupt fallback preserving rawBackup
  const corruptRaw = '{"schemaVersion":1,"cards":[{"id":"broken"';
  const corruptStorage = createMemoryStorage({ [storeMod.FLASHCARDS_STORAGE_KEY]: corruptRaw });
  const corruptStore = storeMod.createFlashcardsStore({
    storage: corruptStorage,
    eventTarget: null,
    now: () => new Date('2026-06-10T04:00:00Z'),
  });
  const corruptSnap = corruptStore.getSnapshot();
  assert.equal(corruptSnap.status, 'corrupt');
  assert.equal(corruptSnap.rawBackup, corruptRaw);
  assert.equal(
    corruptStorage.data.get(storeMod.FLASHCARDS_STORAGE_KEY),
    corruptRaw,
    'corrupt storage must NOT be overwritten on load',
  );

  // Normal writes blocked while corrupt
  const blockedAdd = corruptStore.addCard({ deck: 'A', category: '概念', front: 'Q', back: 'A' });
  assert.equal(blockedAdd.ok, false);
  assert.equal(corruptStorage.data.get(storeMod.FLASHCARDS_STORAGE_KEY), corruptRaw);

  // Explicit recovery via replaceWithImportedState
  const validImport = model.addFlashcard(
    model.createEmptyState('2026-06-10'),
    { deck: '编译原理', category: '概念', front: 'LL(1)', back: '自顶向下预测分析' },
    '2026-06-10',
  ).state;
  const recovered = corruptStore.replaceWithImportedState(validImport);
  assert.equal(recovered.ok, true);
  assert.equal(corruptStore.getSnapshot().status, 'ready');
  assert.equal(corruptStore.getSnapshot().rawBackup, null);
  assert.equal(corruptStore.getSnapshot().state.cards.length, 1);

  // 5. Cross-tab storage listener registration & cleanup on final unsubscribe
  const sharedStorage = createMemoryStorage();
  const bus = createMockEventTarget();
  const syncStore = storeMod.createFlashcardsStore({
    storage: sharedStorage,
    eventTarget: bus,
    now: () => new Date('2026-06-10T04:00:00Z'),
  });
  assert.equal(bus.listenerCount, 0);

  let notifications = 0;
  const unsub1 = syncStore.subscribe(() => {
    notifications += 1;
  });
  const unsub2 = syncStore.subscribe(() => {
    notifications += 1;
  });
  assert.equal(bus.listenerCount, 1, 'should attach exactly one window storage listener');
  assert.equal(bus.addCount, 1);

  // Unrelated key ignored
  bus.dispatchStorage({ key: 'other-key', newValue: '123', storageArea: sharedStorage });
  assert.equal(notifications, 0);

  // Matching key syncs snapshot
  const externalSerialized = model.serializeFlashcardsJson(validImport);
  sharedStorage.data.set(storeMod.FLASHCARDS_STORAGE_KEY, externalSerialized);
  bus.dispatchStorage({
    key: storeMod.FLASHCARDS_STORAGE_KEY,
    newValue: externalSerialized,
    storageArea: sharedStorage,
  });
  assert.equal(syncStore.getSnapshot().state.cards.length, 1);
  assert.equal(notifications, 2);

  // Double unsubscribe safe; listener removed only when last subscriber detaches
  unsub1();
  unsub1();
  assert.equal(bus.listenerCount, 1);
  unsub2();
  assert.equal(bus.listenerCount, 0);
  assert.equal(bus.removeCount, 1);
});

void test('StandaloneModule manifest, module-registry registration, boundary purity, and CSS token audit', async () => {
  const manifestSource = fs.readFileSync(path.join(root, 'modules/flashcards/manifest.ts'), 'utf8');
  const modelSource = fs.readFileSync(path.join(root, 'modules/flashcards/model.ts'), 'utf8');
  const storeSource = fs.readFileSync(path.join(root, 'modules/flashcards/store.ts'), 'utf8');

  assert.ok(!/\.css['"]/.test(manifestSource), 'manifest.ts must not import CSS');
  assert.ok(!/<[A-Za-z]/.test(manifestSource), 'manifest.ts must be pure .ts without JSX');
  assert.ok(!/\.css['"]|personal-os-model|node:|document|window/.test(modelSource), 'model.ts must stay pure');
  assert.ok(!/\.css['"]|personal-os-model|node:/.test(storeSource), 'store.ts must not import CSS/Node/legacy model');

  const manifestMod = loadTsModule('modules/flashcards/manifest.ts');
  const mod = manifestMod.flashcards;
  assert.equal(mod.id, 'flashcards');
  assert.equal(mod.standalone, true);
  assert.equal(mod.contractVersion, 1);
  assert.deepEqual(Array.from(mod.requires), []);
  assert.deepEqual(Array.from(mod.optional), []);
  assert.deepEqual(Array.from(mod.pages, (p) => p.id), ['flashcards.page']);
  assert.deepEqual(Array.from(mod.navigation, (n) => n.id), ['flashcards.nav']);
  assert.equal(mod.navigation[0].target, 'flashcards.page');
  assert.deepEqual(Array.from(mod.dashboardCards, (c) => c.id), ['flashcards.card']);
  assert.equal(mod.context.title, '引用课程闪卡摘要');
  const aiSummary = await mod.context.readSummary();
  assert.equal(typeof aiSummary, 'string');
  assert.ok(aiSummary.length > 0 && !aiSummary.includes('NaN'));

  // Validate registry registration
  const registrySource = fs.readFileSync(path.join(root, 'application/module-registry.ts'), 'utf8');
  assert.match(registrySource, /modules\/flashcards\/manifest/);
  assert.match(registrySource, /standaloneModules\s*:\s*readonly\s+StandaloneModule\[\]\s*=\s*\[[^\]]*\bflashcards\b/);

  // Validate CSS uses only defined var(--color-*) theme tokens and zero hardcoded colors
  const themeCss = fs.readFileSync(path.join(root, 'lib/theme/themes.css'), 'utf8');
  const definedColorTokens = new Set();
  const themeRoot = postcss.parse(themeCss);
  themeRoot.walkDecls((decl) => {
    if (decl.prop.startsWith('--color-') || decl.prop.startsWith('--shadow-')) {
      definedColorTokens.add(decl.prop);
    }
  });

  const flashCss = fs.readFileSync(path.join(root, 'modules/flashcards/styles.css'), 'utf8');
  const flashRoot = postcss.parse(flashCss);
  const hardcodedColorRe = /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/i;
  const namedColorRe = /\b(white|black|red|blue|green|yellow|orange|purple|gray|grey)\b/i;

  flashRoot.walkDecls((decl) => {
    assert.ok(
      !hardcodedColorRe.test(decl.value),
      `Hardcoded color forbidden in styles.css: ${decl.prop}: ${decl.value}`,
    );
    if (/color|background|border|shadow|fill|stroke/i.test(decl.prop)) {
      assert.ok(
        !namedColorRe.test(decl.value),
        `Named color literal forbidden in styles.css: ${decl.prop}: ${decl.value}`,
      );
    }
    for (const match of decl.value.matchAll(/var\((--color-[a-z0-9-]+|--shadow-[a-z0-9-]+)\)/g)) {
      const token = match[1];
      assert.ok(
        definedColorTokens.has(token),
        `Undefined theme token ${token} referenced in styles.css`,
      );
    }
  });
});

void test('react-dom/server SSR renders FlashcardsCard and FlashcardsPage in empty, populated, and corrupt states', () => {
  const model = loadTsModule('modules/flashcards/model.ts');
  const storeMod = loadTsModule('modules/flashcards/store.ts');

  // 1. Empty state SSR
  const emptyStore = storeMod.createFlashcardsStore({
    storage: null,
    eventTarget: null,
    now: () => new Date('2026-07-01T04:00:00Z'),
  });
  const emptyCardMod = loadTsModule('modules/flashcards/FlashcardsCard.tsx', {
    './store': { ...storeMod, flashcardsStore: emptyStore },
  });
  const emptyPageMod = loadTsModule('modules/flashcards/FlashcardsPage.tsx', {
    './store': { ...storeMod, flashcardsStore: emptyStore },
  });

  const emptyCardHtml = renderToStaticMarkup(React.createElement(emptyCardMod.FlashcardsCard));
  const emptyPageHtml = renderToStaticMarkup(React.createElement(emptyPageMod.FlashcardsPage));
  assert.match(emptyCardHtml, /课程闪卡/);
  assert.match(emptyCardHtml, /暂未建卡/);
  assert.ok(!emptyCardHtml.includes('NaN'));
  assert.match(emptyPageHtml, /课程闪卡 · SM-2 间隔记忆本/);
  assert.match(emptyPageHtml, /还没有课程闪卡/);
  assert.ok(!emptyPageHtml.includes('NaN'));

  // 2. Populated state SSR
  const populatedStore = storeMod.createFlashcardsStore({
    storage: createMemoryStorage(),
    eventTarget: null,
    now: () => new Date('2026-07-01T04:00:00Z'),
  });
  populatedStore.addCard({
    deck: '高等数学',
    category: '公式',
    front: '洛必达法则适用条件',
    back: '0/0 或 ∞/∞ 型未定式且导数之比极限存在。',
    hint: '先验证未定式类型',
    tag: '微积分',
  });
  const popCardMod = loadTsModule('modules/flashcards/FlashcardsCard.tsx', {
    './store': { ...storeMod, flashcardsStore: populatedStore },
  });
  const popPageMod = loadTsModule('modules/flashcards/FlashcardsPage.tsx', {
    './store': { ...storeMod, flashcardsStore: populatedStore },
  });

  const popCardHtml = renderToStaticMarkup(React.createElement(popCardMod.FlashcardsCard));
  const popPageHtml = renderToStaticMarkup(React.createElement(popPageMod.FlashcardsPage));
  assert.match(popCardHtml, /待复习 1 张/);
  assert.match(popCardHtml, /高等数学/);
  assert.match(popPageHtml, /洛必达法则适用条件/);
  assert.match(popPageHtml, /显示答案并评分/);
  assert.ok(!popPageHtml.includes('NaN'));

  // 3. Corrupt state SSR (exposes rawBackup inside readOnly textarea without crashing)
  const badPayload = '{"schemaVersion":1,"cards":"not-an-array"}';
  const corruptStore = storeMod.createFlashcardsStore({
    storage: createMemoryStorage({ [storeMod.FLASHCARDS_STORAGE_KEY]: badPayload }),
    eventTarget: null,
    now: () => new Date('2026-07-01T04:00:00Z'),
  });
  const corruptCardMod = loadTsModule('modules/flashcards/FlashcardsCard.tsx', {
    './store': { ...storeMod, flashcardsStore: corruptStore },
  });
  const corruptPageMod = loadTsModule('modules/flashcards/FlashcardsPage.tsx', {
    './store': { ...storeMod, flashcardsStore: corruptStore },
  });

  const corruptCardHtml = renderToStaticMarkup(React.createElement(corruptCardMod.FlashcardsCard));
  const corruptPageHtml = renderToStaticMarkup(React.createElement(corruptPageMod.FlashcardsPage));
  assert.match(corruptCardHtml, /数据待恢复/);
  assert.match(corruptPageHtml, /检测到本地闪卡数据损坏/);
  assert.match(corruptPageHtml, /readonly=""/i);
  assert.match(corruptPageHtml, /not-an-array/);
  assert.ok(!corruptPageHtml.includes('NaN'));

  // Sanity check model export usage
  assert.equal(model.MAX_FLASHCARDS, 500);
});
