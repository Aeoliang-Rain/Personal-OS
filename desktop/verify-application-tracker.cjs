const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const postcss = require('postcss');
const React = require('react');
const ReactDOMServer = require('react-dom/server');

const root = path.resolve(__dirname, '..');

function createTsLoader(extraGlobals = {}, options = {}) {
  const cache = new Map();
  const ignoreCss = options.ignoreCss !== false;

  function resolveFile(fromDir, specifier) {
    const base = specifier.startsWith('@/')
      ? path.join(root, specifier.slice(2))
      : path.resolve(fromDir, specifier);
    const candidates = [
      base,
      `${base}.ts`,
      `${base}.tsx`,
      `${base}.js`,
      `${base}.cjs`,
      path.join(base, 'index.ts'),
      path.join(base, 'index.tsx'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    }
    throw new Error(`Cannot resolve module ${specifier} from ${fromDir}`);
  }

  function loadFile(absPath) {
    const normalized = path.resolve(absPath);
    if (cache.has(normalized)) return cache.get(normalized).exports;

    if (ignoreCss && normalized.endsWith('.css')) {
      const empty = { exports: {} };
      cache.set(normalized, empty);
      return empty.exports;
    }

    const source = fs.readFileSync(normalized, 'utf8');
    const isTsx = normalized.endsWith('.tsx');
    const transpiled = ts.transpileModule(source, {
      fileName: normalized,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: isTsx ? ts.JsxEmit.ReactJSX : ts.JsxEmit.Preserve,
        esModuleInterop: true,
      },
    }).outputText;

    const mod = { exports: {} };
    cache.set(normalized, mod);

    const localRequire = specifier => {
      if (specifier.endsWith('.css') && ignoreCss) return {};
      if (specifier === 'react') return React;
      if (specifier === 'react/jsx-runtime') return require('react/jsx-runtime');
      if (specifier === 'react-dom/server') return ReactDOMServer;
      if (specifier.startsWith('.') || specifier.startsWith('@/')) {
        return loadFile(resolveFile(path.dirname(normalized), specifier));
      }
      return require(specifier);
    };

    const sandbox = {
      module: mod,
      exports: mod.exports,
      require: localRequire,
      __filename: normalized,
      __dirname: path.dirname(normalized),
      console,
      setTimeout,
      clearTimeout,
      Promise,
      Date,
      Math,
      JSON,
      Object,
      Array,
      Set,
      Map,
      RegExp,
      Error,
      Number,
      String,
      Boolean,
      ...extraGlobals,
    };
    sandbox.globalThis = sandbox;

    vm.runInNewContext(transpiled, sandbox, { filename: normalized });
    return mod.exports;
  }

  return { loadFile };
}

function createMockStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  let setCalls = 0;
  let removeCalls = 0;
  return {
    map,
    get setCalls() {
      return setCalls;
    },
    get removeCalls() {
      return removeCalls;
    },
    storage: {
      getItem(key) {
        return map.has(key) ? map.get(key) : null;
      },
      setItem(key, value) {
        setCalls += 1;
        map.set(key, String(value));
      },
      removeItem(key) {
        removeCalls += 1;
        map.delete(key);
      },
    },
  };
}

function createMockEventTarget() {
  const listeners = new Set();
  return {
    get count() {
      return listeners.size;
    },
    target: {
      addEventListener(type, fn) {
        if (type === 'storage') listeners.add(fn);
      },
      removeEventListener(type, fn) {
        if (type === 'storage') listeners.delete(fn);
      },
    },
    dispatch(event) {
      for (const fn of Array.from(listeners)) fn(event);
    },
  };
}

const domainLoader = createTsLoader();
const model = domainLoader.loadFile(path.join(root, 'modules/application-tracker/model.ts'));
const storeMod = domainLoader.loadFile(path.join(root, 'modules/application-tracker/store.ts'));

void test('Beijing calendar validation, shanghaiClock rollover, and UTC countdown arithmetic', () => {
  assert.equal(model.getBeijingToday(new Date('2026-05-01T15:59:59Z')), '2026-05-01');
  assert.equal(model.getBeijingToday(new Date('2026-05-01T16:00:00Z')), '2026-05-02');

  assert.equal(model.isValidCalendarDate('2024-02-29'), true);
  assert.equal(model.isValidCalendarDate('2026-02-28'), true);
  assert.equal(model.isValidCalendarDate('2026-02-29'), false);
  assert.equal(model.isValidCalendarDate('2026-04-31'), false);
  assert.equal(model.isValidCalendarDate('2026-13-01'), false);
  assert.equal(model.isValidCalendarDate('2026-00-10'), false);
  assert.equal(model.isValidCalendarDate('2026-5-1'), false);
  assert.equal(model.isValidCalendarDate('2026-05-01T08:00:00+08:00'), false);

  assert.equal(model.diffCalendarDays('2026-05-01', '2026-05-01'), 0);
  assert.equal(model.diffCalendarDays('2026-05-01', '2026-05-04'), 3);
  assert.equal(model.diffCalendarDays('2026-05-04', '2026-05-01'), -3);
  assert.equal(model.diffCalendarDays('2024-02-28', '2024-03-01'), 2);
  assert.equal(model.diffCalendarDays('2026-02-28', '2026-03-01'), 1);

  assert.equal(model.formatCountdownLabel(0), '今天');
  assert.equal(model.formatCountdownLabel(5), '剩余 5 天');
  assert.equal(model.formatCountdownLabel(-2), '已逾期 2 天');
});

void test('summarizeApplications funnel, checklist percentage, chronological ordering, and zero-NaN guards', () => {
  const empty = model.summarizeApplications([], '2026-05-01');
  assert.equal(empty.totalCount, 0);
  assert.equal(empty.activeCount, 0);
  assert.equal(empty.checklistPercent, 0);
  assert.equal(empty.funnel.submittedCount, 0);
  assert.equal(empty.funnel.interviewCount, 0);
  assert.equal(empty.funnel.offerCount, 0);
  assert.equal(empty.funnel.submittedToInterviewRate, 0);
  assert.equal(empty.funnel.interviewToOfferRate, 0);
  assert.equal(empty.funnel.submittedToOfferRate, 0);
  assert.equal(Number.isNaN(empty.checklistPercent), false);
  assert.equal(Number.isNaN(empty.funnel.submittedToInterviewRate), false);
  assert.equal(Number.isNaN(empty.funnel.interviewToOfferRate), false);
  assert.equal(Number.isNaN(empty.funnel.submittedToOfferRate), false);

  const mk = (id, overrides) => {
    const res = model.createApplicationRecord(
      {
        category: '实习',
        organization: '测试机构',
        role: '研发岗',
        stage: '准备材料',
        ...overrides,
      },
      { id, todayDate: '2026-05-01' },
    );
    assert.equal(res.ok, true);
    return res.value;
  };

  // Case with submitted > 0 and interview === 0: interviewToOfferRate must be 0, never NaN.
  const onlySubmitted = model.summarizeApplications(
    [mk('app-sub', { stage: '已投递', checklist: [] })],
    '2026-05-01',
  );
  assert.equal(onlySubmitted.funnel.submittedCount, 1);
  assert.equal(onlySubmitted.funnel.interviewCount, 0);
  assert.equal(onlySubmitted.funnel.interviewToOfferRate, 0);
  assert.equal(onlySubmitted.checklistPercent, 0);

  const items = [
    mk('app-1', {
      category: '实习',
      organization: '云帆实验室',
      role: '后端实习生',
      stage: '准备材料',
      deadlineDate: '2026-04-29',
      checklist: [
        { id: 'chk-1', label: '简历', done: true },
        { id: 'chk-2', label: '成绩单', done: false },
      ],
    }),
    mk('app-2', {
      category: '科研进组',
      organization: '智能系统课题组',
      role: '本科生科研助理',
      stage: '已投递',
      deadlineDate: '2026-05-05',
      checklist: [
        { id: 'chk-3', label: '简历', done: true },
        { id: 'chk-4', label: '推荐信', done: true },
      ],
    }),
    mk('app-3', {
      category: '奖学金',
      organization: '国家奖学金',
      role: '本科生组',
      stage: '笔试测评',
      deadlineDate: '2026-05-03',
    }),
    mk('app-4', {
      category: '竞赛',
      organization: '算法创新大赛',
      role: '人工智能赛道',
      stage: '面试中',
      deadlineDate: '2026-05-03',
      interviewDate: '2026-05-03',
      checklist: [{ id: 'chk-5', label: '作品集', done: true }],
    }),
    mk('app-5', {
      category: '深造',
      organization: '未来研究院',
      role: '直博夏令营',
      stage: '已录用',
      interviewDate: '2026-05-01',
    }),
    mk('app-6', {
      category: '实习',
      organization: '已结束项目',
      role: '测试岗',
      stage: '已归档',
      deadlineDate: '2026-05-02',
      interviewDate: '2026-05-02',
    }),
  ];

  const summary = model.summarizeApplications(items, '2026-05-01');
  assert.equal(summary.totalCount, 6);
  assert.equal(summary.activeCount, 5);
  assert.equal(summary.inProgressCount, 4);
  assert.equal(summary.archivedCount, 1);
  assert.equal(summary.stageCounts['准备材料'], 1);
  assert.equal(summary.stageCounts['已投递'], 1);
  assert.equal(summary.stageCounts['笔试测评'], 1);
  assert.equal(summary.stageCounts['面试中'], 1);
  assert.equal(summary.stageCounts['已录用'], 1);
  assert.equal(summary.stageCounts['已归档'], 1);

  assert.equal(summary.checklistCompleted, 4);
  assert.equal(summary.checklistTotal, 5);
  assert.equal(summary.checklistPercent, 80);

  // Cumulative funnel: submitted = 4 (已投递/笔试测评/面试中/已录用), interview = 2, offer = 1
  assert.equal(summary.funnel.submittedCount, 4);
  assert.equal(summary.funnel.assessmentCount, 3);
  assert.equal(summary.funnel.interviewCount, 2);
  assert.equal(summary.funnel.offerCount, 1);
  assert.equal(summary.funnel.submittedToInterviewRate, 50);
  assert.equal(summary.funnel.interviewToOfferRate, 50);
  assert.equal(summary.funnel.submittedToOfferRate, 25);

  // Archived item dates must be excluded; overdue & upcoming sorted chronologically
  assert.equal(summary.overdueDeadlines.length, 1);
  assert.equal(summary.overdueDeadlines[0].recordId, 'app-1');
  assert.equal(summary.overdueDeadlines[0].daysRemaining, -2);

  assert.deepEqual(
    Array.from(summary.upcomingDeadlines.map(e => `${e.recordId}:${e.daysRemaining}`)),
    ['app-3:2', 'app-4:2', 'app-2:4'],
  );
  assert.deepEqual(
    Array.from(summary.upcomingInterviews.map(e => `${e.recordId}:${e.daysRemaining}`)),
    ['app-5:0', 'app-4:2'],
  );
  // Same-day tie on 2026-05-03 places interview before deadline
  assert.equal(summary.upcomingEvents[0].recordId, 'app-5');
  assert.equal(summary.upcomingEvents[0].kind, 'interview');
  assert.equal(summary.upcomingEvents[1].recordId, 'app-4');
  assert.equal(summary.upcomingEvents[1].kind, 'interview');
  assert.equal(summary.upcomingEvents[2].kind, 'deadline');

  // Quick stage advancement progression and terminal guard
  let progressed = items[0];
  progressed = model.advanceApplicationStage(progressed, '2026-05-02');
  assert.equal(progressed.stage, '已投递');
  progressed = model.advanceApplicationStage(progressed, '2026-05-02');
  assert.equal(progressed.stage, '笔试测评');
  progressed = model.advanceApplicationStage(progressed, '2026-05-02');
  assert.equal(progressed.stage, '面试中');
  progressed = model.advanceApplicationStage(progressed, '2026-05-02');
  assert.equal(progressed.stage, '已录用');
  const terminal = model.advanceApplicationStage(progressed, '2026-05-02');
  assert.equal(terminal, progressed);
});

void test('200-item and 15-checklist bounds, strict schema keys, and path-free validation', () => {
  const valid200 = Array.from({ length: 200 }, (_, i) => ({
    id: `app-${i + 1}`,
    category: '实习',
    organization: `研发中心 ${i + 1}`,
    role: '前端/后端开发',
    stage: '准备材料',
    deadlineDate: null,
    interviewDate: null,
    checklist: [],
    note: '支持 C++/Rust 与 ACM/ICPC 文本',
    updatedAt: '2026-05-01',
  }));
  const parsed200 = model.parseApplicationTrackerImport(
    JSON.stringify({ schemaVersion: 1, items: valid200 }),
  );
  assert.equal(parsed200.ok, true);
  assert.equal(parsed200.value.items.length, 200);

  const overLimitCreate = model.createApplicationRecord(
    {
      category: '实习',
      organization: '第 201 条',
      role: '研发岗',
      stage: '准备材料',
    },
    { existingCount: 200, todayDate: '2026-05-01' },
  );
  assert.equal(overLimitCreate.ok, false);
  assert.match(overLimitCreate.error, /200/);

  const parsed201 = model.parseApplicationTrackerImport(
    JSON.stringify({
      schemaVersion: 1,
      items: [
        ...valid200,
        {
          ...valid200[0],
          id: 'app-201',
        },
      ],
    }),
  );
  assert.equal(parsed201.ok, false);
  assert.match(parsed201.error, /200/);

  // Checklist 15 ok, 16 rejected, duplicates rejected
  const fifteen = Array.from({ length: 15 }, (_, i) => ({ label: `材料 ${i + 1}`, done: false }));
  assert.equal(
    model.validateApplicationDraft({
      category: '深造',
      organization: '计算机学院',
      role: '推免夏令营',
      stage: '准备材料',
      checklist: fifteen,
    }).ok,
    true,
  );
  assert.equal(
    model.validateApplicationDraft({
      category: '深造',
      organization: '计算机学院',
      role: '推免夏令营',
      stage: '准备材料',
      checklist: [...fifteen, { label: '材料 16', done: false }],
    }).ok,
    false,
  );
  assert.equal(
    model.validateApplicationDraft({
      category: '深造',
      organization: '计算机学院',
      role: '推免夏令营',
      stage: '准备材料',
      checklist: [
        { label: '简历', done: false },
        { label: ' 简历 ', done: true },
      ],
    }).ok,
    false,
  );

  // Reject local disk paths while allowing ordinary slash text
  for (const bad of [
    'C:\\Users\\alice\\resume.pdf',
    'D:/docs/transcript.pdf',
    '/Users/alice/Documents/cv.pdf',
    '/home/student/portfolio.zip',
    '\\\\fileserver\\share\\cv.pdf',
    'file:///tmp/resume.pdf',
    '~/Desktop/letter.txt',
  ]) {
    assert.equal(model.containsLocalDiskPath(bad), true, `should reject path: ${bad}`);
    assert.equal(
      model.validateApplicationDraft({
        category: '实习',
        organization: '合规机构',
        role: '研发岗',
        stage: '准备材料',
        checklist: [{ label: bad, done: false }],
      }).ok,
      false,
    );
    assert.equal(
      model.validateApplicationDraft({
        category: '实习',
        organization: '合规机构',
        role: '研发岗',
        stage: '准备材料',
        note: `见文件 ${bad}`,
      }).ok,
      false,
    );
  }
  assert.equal(model.containsLocalDiskPath('前端/后端 C++/Rust ACM/ICPC'), false);

  // Reject invalid dates, unknown keys, wrong schemaVersion, duplicate record IDs, NUL byte
  assert.equal(
    model.validateApplicationDraft({
      category: '实习',
      organization: '合规机构',
      role: '研发岗',
      stage: '准备材料',
      deadlineDate: '2026-02-29',
    }).ok,
    false,
  );
  assert.equal(
    model.validateApplicationDraft({
      category: '实习',
      organization: '机构\0名称',
      role: '研发岗',
      stage: '准备材料',
    }).ok,
    false,
  );
  assert.equal(
    model.parseApplicationTrackerImport(JSON.stringify({ schemaVersion: 2, items: [] })).ok,
    false,
  );
  assert.equal(
    model.parseApplicationTrackerImport(
      JSON.stringify({ schemaVersion: 1, items: [], injected: true }),
    ).ok,
    false,
  );
  assert.equal(
    model.parseApplicationTrackerImport(
      JSON.stringify({
        schemaVersion: 1,
        items: [{ ...valid200[0], extraSecret: 'nope' }],
      }),
    ).ok,
    false,
  );
  assert.equal(
    model.parseApplicationTrackerImport(
      JSON.stringify({
        schemaVersion: 1,
        items: [valid200[0], { ...valid200[0] }],
      }),
    ).ok,
    false,
  );
});

void test('store SSR, SecurityError, cross-realm QuotaExceededError, non-destructive corrupt backup, and cross-tab sync cleanup', () => {
  // 1. SSR safety (no storage, no eventTarget)
  const ssrStore = storeMod.createApplicationTrackerStore({
    storage: null,
    eventTarget: null,
    now: () => new Date('2026-05-01T04:00:00Z'),
  });
  const snapA = ssrStore.getSnapshot();
  const snapB = ssrStore.getSnapshot();
  assert.equal(Object.is(snapA, snapB), true, 'getSnapshot must be referentially stable');
  assert.equal(snapA.status, 'storage-unavailable');
  assert.equal(snapA.persistent, false);
  const ssrAdd = ssrStore.addItem({
    category: '实习',
    organization: '内存机构',
    role: '前端实习',
    stage: '准备材料',
  });
  assert.equal(ssrAdd.ok, true);
  assert.equal(ssrStore.getSnapshot().items.length, 1);

  // 2. SecurityError on storage access & read
  const secStore = storeMod.createApplicationTrackerStore({
    storage: {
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
      removeItem() {
        const err = new Error('denied');
        err.name = 'SecurityError';
        throw err;
      },
    },
    eventTarget: null,
  });
  assert.equal(secStore.getSnapshot().status, 'storage-unavailable');
  assert.equal(secStore.getSnapshot().persistent, false);
  assert.match(secStore.getSnapshot().error, /安全策略/);

  // Also test window.localStorage getter throwing SecurityError
  const throwingWindow = {};
  Object.defineProperty(throwingWindow, 'localStorage', {
    get() {
      const err = new Error('Storage access denied by browser policy');
      err.name = 'SecurityError';
      throw err;
    },
  });
  const secGlobalLoader = createTsLoader({ window: throwingWindow });
  const secGlobalStoreMod = secGlobalLoader.loadFile(
    path.join(root, 'modules/application-tracker/store.ts'),
  );
  const secGlobalSnap = secGlobalStoreMod.applicationTrackerStore.getSnapshot();
  assert.equal(secGlobalSnap.status, 'storage-unavailable');
  assert.equal(secGlobalSnap.persistent, false);
  assert.match(secGlobalSnap.error, /拒绝访问本地存储/);

  // 3. Cross-realm QuotaExceededError
  const crossRealmQuota = vm.runInNewContext(
    "Object.assign(new Error('Storage quota exceeded'), { name: 'QuotaExceededError', code: 22 })",
  );
  const firefoxQuota = vm.runInNewContext(
    "Object.assign(new Error('Reached quota'), { name: 'NS_ERROR_DOM_QUOTA_REACHED', code: 1014 })",
  );
  assert.equal(crossRealmQuota instanceof Error, false, 'sanity: cross-realm Error');
  assert.equal(storeMod.isQuotaExceededError(crossRealmQuota), true);
  assert.equal(storeMod.isQuotaExceededError(firefoxQuota), true);
  assert.equal(storeMod.isQuotaExceededError(new Error('ordinary')), false);

  const backing = createMockStorage();
  let failQuota = false;
  const quotaStore = storeMod.createApplicationTrackerStore({
    storage: {
      getItem: key => backing.storage.getItem(key),
      setItem(key, value) {
        if (failQuota) throw crossRealmQuota;
        backing.storage.setItem(key, value);
      },
      removeItem: key => backing.storage.removeItem(key),
    },
    eventTarget: null,
    now: () => new Date('2026-05-01T04:00:00Z'),
  });
  assert.equal(
    quotaStore.addItem({
      category: '竞赛',
      organization: '数模竞赛',
      role: '建模手',
      stage: '准备材料',
    }).ok,
    true,
  );
  assert.equal(quotaStore.getSnapshot().items.length, 1);

  failQuota = true;
  const quotaRes = quotaStore.addItem({
    category: '实习',
    organization: '超额机构',
    role: '研发',
    stage: '已投递',
  });
  assert.equal(quotaRes.ok, false);
  assert.match(quotaRes.error, /空间已满/);
  assert.equal(quotaStore.getSnapshot().items.length, 1, 'existing items must stay intact');

  // 4. Non-destructive corrupt fallback preserving rawBackup
  const corruptRaw = '{"schemaVersion":1,"items":[{"broken":true}';
  const corruptBacking = createMockStorage({
    [storeMod.APPLICATION_TRACKER_STORAGE_KEY]: corruptRaw,
  });
  const corruptStore = storeMod.createApplicationTrackerStore({
    storage: corruptBacking.storage,
    eventTarget: null,
    now: () => new Date('2026-05-01T04:00:00Z'),
  });
  const corruptSnap = corruptStore.getSnapshot();
  assert.equal(corruptSnap.status, 'corrupt');
  assert.equal(corruptSnap.rawBackup, corruptRaw);
  assert.equal(corruptSnap.items.length, 0);
  assert.equal(corruptBacking.setCalls, 0, 'corrupt load must never overwrite storage');
  assert.equal(corruptBacking.removeCalls, 0, 'corrupt load must never delete storage');
  assert.equal(
    corruptBacking.map.get(storeMod.APPLICATION_TRACKER_STORAGE_KEY),
    corruptRaw,
  );

  // Normal edits are blocked while corrupt
  const blockedAdd = corruptStore.addItem({
    category: '实习',
    organization: '阻止写入',
    role: '研发',
    stage: '准备材料',
  });
  assert.equal(blockedAdd.ok, false);
  assert.equal(corruptBacking.setCalls, 0);

  // Explicit reset recovers cleanly
  const resetRes = corruptStore.resetAll();
  assert.equal(resetRes.ok, true);
  assert.equal(corruptStore.getSnapshot().status, 'ready');
  assert.equal(corruptStore.getSnapshot().rawBackup, null);

  // 5. Cross-tab storage sync and cleanup on final unsubscribe
  const syncBacking = createMockStorage();
  const bus = createMockEventTarget();
  const syncStore = storeMod.createApplicationTrackerStore({
    storage: syncBacking.storage,
    eventTarget: bus.target,
    now: () => new Date('2026-05-01T04:00:00Z'),
  });
  assert.equal(bus.count, 0, 'no storage listener before first subscribe');

  let callsA = 0;
  let callsB = 0;
  const unsubA = syncStore.subscribe(() => {
    callsA += 1;
  });
  assert.equal(bus.count, 1);
  const unsubB = syncStore.subscribe(() => {
    callsB += 1;
  });
  assert.equal(bus.count, 1, 'multiple subscribers share one window storage listener');

  // Unrelated key ignored
  bus.dispatch({ key: 'qishi-milestones', newValue: '[]' });
  assert.equal(callsA, 0);
  assert.equal(callsB, 0);

  // Valid cross-tab update
  const syncedJson = model.exportApplicationTrackerJson([
    model.createApplicationRecord(
      {
        category: '奖学金',
        organization: '校级一等奖学金',
        role: '综合评优',
        stage: '已投递',
      },
      { id: 'app-remote-1', todayDate: '2026-05-01' },
    ).value,
  ]);
  bus.dispatch({
    key: storeMod.APPLICATION_TRACKER_STORAGE_KEY,
    newValue: syncedJson,
    storageArea: syncBacking.storage,
  });
  assert.equal(callsA, 1);
  assert.equal(callsB, 1);
  assert.equal(syncStore.getSnapshot().items.length, 1);
  assert.equal(syncStore.getSnapshot().items[0].organization, '校级一等奖学金');

  // Duplicate event does not churn reference or re-notify
  const snapBeforeDup = syncStore.getSnapshot();
  bus.dispatch({
    key: storeMod.APPLICATION_TRACKER_STORAGE_KEY,
    newValue: syncedJson,
    storageArea: syncBacking.storage,
  });
  assert.equal(Object.is(syncStore.getSnapshot(), snapBeforeDup), true);
  assert.equal(callsA, 1);

  // Clear storage event (key: null)
  bus.dispatch({ key: null, newValue: null, storageArea: syncBacking.storage });
  assert.equal(syncStore.getSnapshot().items.length, 0);
  assert.equal(callsA, 2);

  // Idempotent unsubscribe & final cleanup
  unsubA();
  unsubA();
  assert.equal(bus.count, 1, 'double unsubscribe must not tear down active sibling');
  unsubB();
  assert.equal(bus.count, 0, 'final unsubscribe must remove storage event listener');
});

void test('ID-free and path-free Markdown report and AI summary', () => {
  const emptyMd = model.formatApplicationTrackerMarkdown([], '2026-05-01');
  const emptyAi = model.formatApplicationTrackerAiSummary([], '2026-05-01');
  assert.match(emptyMd, /当前暂无申请投递记录/);
  assert.match(emptyAi, /当前暂无申请记录/);

  // Pass a synthetic record (even with a raw path injected directly into unvalidated object)
  const record = {
    id: 'app-internal-secret-id-999',
    category: '实习',
    organization: '星河科技',
    role: '算法实习生',
    stage: '面试中',
    deadlineDate: '2026-05-04',
    interviewDate: '2026-05-02',
    checklist: [
      { id: 'chk-internal-secret-id-888', label: '简历', done: true },
      { id: 'chk-internal-secret-id-777', label: '作品集', done: false },
    ],
    note: '参考文件 C:\\Users\\alice\\secret.pdf 与 /Users/alice/private.txt',
    updatedAt: '2026-05-01',
  };

  const md = model.formatApplicationTrackerMarkdown([record], '2026-05-01');
  const ai = model.formatApplicationTrackerAiSummary([record], '2026-05-01');

  for (const output of [md, ai]) {
    assert.doesNotMatch(output, /app-internal-secret-id-999/);
    assert.doesNotMatch(output, /chk-internal-secret-id-888/);
    assert.doesNotMatch(output, /chk-internal-secret-id-777/);
    assert.doesNotMatch(output, /C:\\Users\\alice/i);
    assert.doesNotMatch(output, /\/Users\/alice/i);
    assert.doesNotMatch(output, /\bNaN\b/);
    assert.match(output, /星河科技/);
    assert.match(output, /算法实习生/);
  }
  assert.match(md, /\[x\] 简历/);
  assert.match(md, /\[ \] 作品集/);
  assert.match(md, /投递明细/);
  assert.match(ai, /转化漏斗/);
});

void test('StandaloneModule manifest purity, registry validation, and CSS semantic token compliance', async () => {
  const manifestSrc = fs.readFileSync(
    path.join(root, 'modules/application-tracker/manifest.ts'),
    'utf8',
  );
  const modelSrc = fs.readFileSync(
    path.join(root, 'modules/application-tracker/model.ts'),
    'utf8',
  );
  const storeSrc = fs.readFileSync(
    path.join(root, 'modules/application-tracker/store.ts'),
    'utf8',
  );
  const indexSrc = fs.readFileSync(
    path.join(root, 'modules/application-tracker/index.ts'),
    'utf8',
  );

  // Pure TS checks: zero CSS imports in non-UI files, zero JSX in manifest.ts, zero legacy model/Node imports
  for (const [name, src] of [
    ['manifest.ts', manifestSrc],
    ['model.ts', modelSrc],
    ['store.ts', storeSrc],
    ['index.ts', indexSrc],
  ]) {
    assert.doesNotMatch(src, /\.css['"]/, `${name} must not import CSS`);
    assert.doesNotMatch(src, /personal-os-model/, `${name} must not import personal-os-model`);
    assert.doesNotMatch(src, /from\s+['"]node:/, `${name} must not import node builtins`);
  }
  assert.doesNotMatch(manifestSrc, /<[A-Za-z][^>]*>/, 'manifest.ts must contain zero JSX');

  const manifestMod = domainLoader.loadFile(
    path.join(root, 'modules/application-tracker/manifest.ts'),
  );
  const manifest = manifestMod.applicationTracker;
  assert.equal(manifest.id, 'application-tracker');
  assert.equal(manifest.standalone, true);
  assert.equal(manifest.contractVersion, 1);
  assert.deepEqual(Array.from(manifest.requires), []);
  assert.deepEqual(Array.from(manifest.optional), []);
  assert.equal(manifest.pages[0].id, 'application-tracker.page');
  assert.equal(manifest.navigation[0].id, 'application-tracker.nav');
  assert.equal(manifest.navigation[0].target, 'application-tracker.page');
  assert.equal(manifest.dashboardCards[0].id, 'application-tracker.card');
  assert.equal(manifest.context.title, '引用申请投递摘要');
  const summaryText = await manifest.context.readSummary();
  assert.equal(typeof summaryText, 'string');
  assert.match(summaryText, /申请投递追踪/);

  // Validate registration in application/module-registry.ts
  const registrySrc = fs.readFileSync(path.join(root, 'application/module-registry.ts'), 'utf8');
  assert.match(registrySrc, /modules\/application-tracker\/manifest/);
  assert.match(registrySrc, /standaloneModules[\s\S]*applicationTracker/);

  const registryValidator = domainLoader.loadFile(
    path.join(root, 'application/renderer-shell/registry.ts'),
  );
  const statuses = registryValidator.validateRegistry([manifest]);
  assert.equal(statuses.get('application-tracker').available, true);

  // CSS semantic token audit against lib/theme/themes.css
  const themesCss = fs.readFileSync(path.join(root, 'lib/theme/themes.css'), 'utf8');
  const definedColorTokens = new Set(
    [...themesCss.matchAll(/(--color-[\w-]+):/g)].map(match => match[1]),
  );
  const moduleCss = fs.readFileSync(
    path.join(root, 'modules/application-tracker/styles.css'),
    'utf8',
  );
  const parsedCss = postcss.parse(moduleCss);
  parsedCss.walkDecls(decl => {
    assert.doesNotMatch(
      decl.value,
      /#[\da-f]{3,8}\b|rgba?\(|hsla?\(/i,
      `Hardcoded color forbidden in styles.css (${decl.prop}: ${decl.value})`,
    );
    for (const [, token] of decl.value.matchAll(/var\((--color-[\w-]+)/g)) {
      assert.equal(
        definedColorTokens.has(token),
        true,
        `Undefined theme token in styles.css: ${token}`,
      );
    }
  });
});

void test('react-dom/server SSR rendering for ApplicationTrackerCard and ApplicationTrackerPage', () => {
  const mockStorage = createMockStorage();
  const ssrLoader = createTsLoader({
    localStorage: mockStorage.storage,
    window: {
      localStorage: mockStorage.storage,
      addEventListener() {},
      removeEventListener() {},
    },
  });

  const ssrModel = ssrLoader.loadFile(path.join(root, 'modules/application-tracker/model.ts'));
  const ssrStore = ssrLoader.loadFile(
    path.join(root, 'modules/application-tracker/store.ts'),
  ).applicationTrackerStore;
  const Card = ssrLoader.loadFile(
    path.join(root, 'modules/application-tracker/ApplicationTrackerCard.tsx'),
  ).ApplicationTrackerCard;
  const Page = ssrLoader.loadFile(
    path.join(root, 'modules/application-tracker/ApplicationTrackerPage.tsx'),
  ).ApplicationTrackerPage;

  // 1. Empty state SSR
  const emptyCardHtml = ReactDOMServer.renderToStaticMarkup(React.createElement(Card));
  const emptyPageHtml = ReactDOMServer.renderToStaticMarkup(React.createElement(Page));
  assert.match(emptyCardHtml, /申请投递追踪/);
  assert.match(emptyCardHtml, /还没有申请记录/);
  assert.match(emptyPageHtml, /投递转化漏斗与准备进度/);
  assert.match(emptyPageHtml, /<textarea[^>]*readonly/i);
  assert.doesNotMatch(emptyCardHtml, /\bNaN\b/);
  assert.doesNotMatch(emptyPageHtml, /\bNaN\b/);

  // 2. Populated state SSR
  const today = ssrModel.getBeijingToday();
  const seedRecord = ssrModel.createApplicationRecord(
    {
      category: '科研进组',
      organization: '清源人工智能实验室',
      role: '多模态方向科研助理',
      stage: '面试中',
      deadlineDate: today,
      interviewDate: today,
      checklist: [
        { id: 'chk-ssr-1', label: '简历', done: true },
        { id: 'chk-ssr-2', label: '成绩单', done: false },
      ],
      note: '准备论文汇报幻灯片',
    },
    { id: 'app-ssr-secret-1', todayDate: today },
  );
  assert.equal(seedRecord.ok, true);
  mockStorage.map.set(
    'qishi-standalone-application-tracker-v1',
    ssrModel.exportApplicationTrackerJson([seedRecord.value]),
  );
  ssrStore.reload();

  const populatedCardHtml = ReactDOMServer.renderToStaticMarkup(React.createElement(Card));
  const populatedPageHtml = ReactDOMServer.renderToStaticMarkup(React.createElement(Page));
  assert.match(populatedCardHtml, /清源人工智能实验室/);
  assert.match(populatedCardHtml, /转化漏斗/);
  assert.match(populatedCardHtml, /今天/);
  assert.match(populatedPageHtml, /清源人工智能实验室/);
  assert.match(populatedPageHtml, /多模态方向科研助理/);
  assert.match(populatedPageHtml, /<progress/);
  assert.match(populatedPageHtml, /推进至「已录用」/);
  assert.doesNotMatch(populatedCardHtml, /\bNaN\b/);
  assert.doesNotMatch(populatedPageHtml, /\bNaN\b/);

  // 3. Corrupt state SSR (raw backup preserved & surfaced cleanly)
  mockStorage.map.set('qishi-standalone-application-tracker-v1', '{corrupt-ssr-backup');
  ssrStore.reload();
  const corruptCardHtml = ReactDOMServer.renderToStaticMarkup(React.createElement(Card));
  const corruptPageHtml = ReactDOMServer.renderToStaticMarkup(React.createElement(Page));
  assert.match(corruptCardHtml, /存储备份待处理/);
  assert.match(corruptPageHtml, /本地存储数据损坏/);
  assert.match(corruptPageHtml, /\{corrupt-ssr-backup/);
});
