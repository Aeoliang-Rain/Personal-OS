const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const postcss = require('postcss');
const { load } = require('../tooling/module-dev/load-test-module.cjs');

const root = path.resolve(__dirname, '..');
const courseGrades = load(path.join(root, 'modules/course-grades/index.ts'));
const manifestModule = load(path.join(root, 'modules/course-grades/manifest.ts'));

// load-test-module executes inside node:vm, so normalize realm prototypes before deepStrictEqual.
const plain = (value) => JSON.parse(JSON.stringify(value));

function assertNoNonFiniteNumbers(value, trace = 'root') {
  if (typeof value === 'number') {
    assert.equal(Number.isFinite(value), true, `Expected finite number at ${trace}, got ${value}`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoNonFiniteNumbers(item, `${trace}[${index}]`));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value)) {
      assertNoNonFiniteNumbers(nested, `${trace}.${key}`);
    }
  }
}

function loadStoreInSandbox(globals) {
  const calcSource = fs.readFileSync(path.join(root, 'modules/course-grades/calculator.ts'), 'utf8');
  const storeSource = fs.readFileSync(path.join(root, 'modules/course-grades/store.ts'), 'utf8');
  const transpile = (source) =>
    ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;

  const calcScope = { exports: {}, Object, Number, Math, Array, Set, JSON, Date, Error };
  vm.runInNewContext(transpile(calcSource), calcScope);

  const storeScope = {
    exports: {},
    Object,
    Number,
    Math,
    Array,
    Set,
    JSON,
    Date,
    Error,
    require: (specifier) => {
      if (specifier === './calculator') return calcScope.exports;
      throw new Error(`Unexpected require in store.ts: ${specifier}`);
    },
    ...globals,
  };
  vm.runInNewContext(transpile(storeSource), storeScope);
  return storeScope.exports;
}

function makeMemoryStorage(initial = {}) {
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
  };
}

void test('all built-in Chinese university rubric templates sum to 100 and create valid courses', () => {
  const expectedIds = ['30-70', '20-30-50', '10-30-60', '40-60'];
  assert.deepEqual(
    plain(courseGrades.RUBRIC_TEMPLATES.map((template) => template.id)),
    expectedIds,
  );

  for (const id of expectedIds) {
    const course = courseGrades.createCourseFromTemplate(id, `合成课程-${id}`, {
      id: `tpl-${id}`,
      semester: '2026 秋',
      targetScore: 85,
    });
    const validated = courseGrades.validateCourseRecord(course);
    assert.equal(validated.ok, true, `Template ${id} should validate cleanly`);
    const weightSum = course.rubric.reduce((sum, item) => sum + item.weightPct, 0);
    assert.equal(weightSum, 100);
    assert.equal(course.rubric.some((item) => item.isFinal), true);
    assert.equal(course.rubric.every((item) => item.score === null), true);

    const evaluation = courseGrades.evaluateCourseRubric(course);
    assert.equal(evaluation.status, 'not_started');
    assert.equal(evaluation.earnedWeightedScore, 0);
    assert.equal(evaluation.gradedWeightPct, 0);
    assert.equal(evaluation.remainingWeightPct, 100);
    assert.equal(evaluation.guaranteedFloor, 0);
    assert.equal(evaluation.maxCeiling, 100);
    assertNoNonFiniteNumbers(evaluation);
  }

  assert.throws(() => courseGrades.getRubricTemplate('unknown-template'), /未知/);
});

void test('evaluateCourseRubric computes exact target ladder for [60, 75, 80, 85, 90] and custom targets', () => {
  const course = {
    id: 'calc-1',
    name: '高等数学',
    targetScore: 85,
    rubric: [
      { id: 'r1', label: '平时成绩', weightPct: 30, maxScore: 100, score: 80 },
      { id: 'r2', label: '期末考试', weightPct: 70, maxScore: 100, score: null, isFinal: true },
    ],
  };

  const evaluation = courseGrades.evaluateCourseRubric(course);
  assert.equal(evaluation.status, 'in_progress');
  assert.equal(evaluation.earnedWeightedScore, 24);
  assert.equal(evaluation.gradedWeightPct, 30);
  assert.equal(evaluation.remainingWeightPct, 70);
  assert.equal(evaluation.guaranteedFloor, 24);
  assert.equal(evaluation.maxCeiling, 94);
  assert.equal(evaluation.finalScore, null);
  assert.deepEqual(
    plain(evaluation.targetLadder.map((entry) => entry.targetScore)),
    [60, 75, 80, 85, 90],
  );

  const expectedRequiredPcts = [
    (36 / 70) * 100,
    (51 / 70) * 100,
    (56 / 70) * 100,
    (61 / 70) * 100,
    (66 / 70) * 100,
  ];
  evaluation.targetLadder.forEach((entry, index) => {
    assert.equal(entry.status, 'reachable');
    assert.ok(Math.abs(entry.requiredPctOnRemaining - expectedRequiredPcts[index]) < 1e-9);
    assert.ok(Math.abs(entry.requiredRawScore - expectedRequiredPcts[index]) < 1e-9);
    assert.equal(entry.requiredRawMaxScore, 100);
    assert.equal(entry.shortfall, 0);
  });

  // Exact ceiling boundary (94 -> reachable at 100%) and impossible (95 -> impossible, shortfall 1)
  const customEval = courseGrades.evaluateCourseRubric(course, [95, 24, 94, 24, Number.NaN, -5]);
  assert.deepEqual(
    plain(customEval.targetLadder.map((entry) => entry.targetScore)),
    [24, 94, 95],
  );
  assert.equal(customEval.targetLadder[0].status, 'achieved');
  assert.equal(customEval.targetLadder[0].requiredPctOnRemaining, 0);
  assert.equal(customEval.targetLadder[0].requiredRawScore, 0);

  assert.equal(customEval.targetLadder[1].status, 'reachable');
  assert.equal(customEval.targetLadder[1].requiredPctOnRemaining, 100);
  assert.equal(customEval.targetLadder[1].requiredRawScore, 100);

  assert.equal(customEval.targetLadder[2].status, 'impossible');
  assert.ok(Math.abs(customEval.targetLadder[2].requiredPctOnRemaining - (71 / 70) * 100) < 1e-9);
  assert.equal(customEval.targetLadder[2].shortfall, 1);
  assertNoNonFiniteNumbers(customEval);
});

void test('non-100 maxScore (e.g. 20/25 and 120/150) converts weighted and raw requirements accurately', () => {
  const singleRemainingCourse = {
    id: 'non100-1',
    name: '离散数学',
    rubric: [
      { id: 'hw', label: '平时作业', weightPct: 20, maxScore: 25, score: 20 },
      { id: 'lab', label: '上机实验', weightPct: 20, maxScore: 150, score: 120 },
      { id: 'final', label: '期末笔试', weightPct: 60, maxScore: 150, score: null, isFinal: true },
    ],
  };

  const evaluation = courseGrades.evaluateCourseRubric(singleRemainingCourse);
  assert.equal(evaluation.status, 'in_progress');
  assert.equal(evaluation.earnedWeightedScore, 32);
  assert.equal(evaluation.gradedWeightPct, 40);
  assert.equal(evaluation.remainingWeightPct, 60);
  assert.equal(evaluation.guaranteedFloor, 32);
  assert.equal(evaluation.maxCeiling, 92);

  const target80 = evaluation.targetLadder.find((entry) => entry.targetScore === 80);
  assert.ok(target80);
  assert.equal(target80.status, 'reachable');
  assert.ok(Math.abs(target80.requiredPctOnRemaining - 80) < 1e-9);
  assert.ok(Math.abs(target80.requiredRawScore - 120) < 1e-9);
  assert.equal(target80.requiredRawMaxScore, 150);

  // Multiple remaining items with heterogeneous maxScore expose exact per-item raw scores without misleading sum
  const multiRemainingCourse = {
    id: 'non100-2',
    name: '大学物理',
    rubric: [
      { id: 'att', label: '考勤', weightPct: 20, maxScore: 25, score: 20 },
      { id: 'mid', label: '期中', weightPct: 30, maxScore: 50, score: null },
      { id: 'fin', label: '期末', weightPct: 50, maxScore: 150, score: null, isFinal: true },
    ],
  };
  const multiEval = courseGrades.evaluateCourseRubric(multiRemainingCourse, [80]);
  const multiTarget80 = multiEval.targetLadder[0];
  assert.equal(multiTarget80.status, 'reachable');
  assert.ok(Math.abs(multiTarget80.requiredPctOnRemaining - 80) < 1e-9);
  assert.equal(multiTarget80.requiredRawScore, null);
  assert.equal(multiTarget80.requiredRawByItem.length, 2);
  assert.ok(Math.abs(multiTarget80.requiredRawByItem[0].requiredScore - 40) < 1e-9);
  assert.ok(Math.abs(multiTarget80.requiredRawByItem[1].requiredScore - 120) < 1e-9);
  assertNoNonFiniteNumbers(multiEval);
});

void test('weight sum mismatch returns invalid_weights while tolerance 1e-6 is accepted', () => {
  const underWeight = {
    id: 'w-under',
    name: '权重不足课程',
    rubric: [
      { id: 'a', label: '平时', weightPct: 30, maxScore: 100, score: 90 },
      { id: 'b', label: '期末', weightPct: 60, maxScore: 100, score: null },
    ],
  };
  const underEval = courseGrades.evaluateCourseRubric(underWeight);
  assert.equal(underEval.status, 'invalid_weights');
  assert.match(underEval.validationError, /90%/);
  assert.equal(underEval.targetLadder.every((entry) => entry.status === 'invalid_weights'), true);
  assert.equal(
    underEval.targetLadder.every(
      (entry) => entry.requiredPctOnRemaining === null && entry.requiredRawScore === null,
    ),
    true,
  );
  assertNoNonFiniteNumbers(underEval);

  const overWeight = {
    id: 'w-over',
    name: '权重超额课程',
    rubric: [
      { id: 'a', label: '平时', weightPct: 40, maxScore: 100, score: 80 },
      { id: 'b', label: '期末', weightPct: 70, maxScore: 100, score: null },
    ],
  };
  assert.equal(courseGrades.evaluateCourseRubric(overWeight).status, 'invalid_weights');

  const outsideTolerance = {
    id: 'w-tol-bad',
    name: '超容差课程',
    rubric: [
      { id: 'a', label: '平时', weightPct: 33.333, maxScore: 100, score: 90 },
      { id: 'b', label: '期中', weightPct: 33.333, maxScore: 100, score: 90 },
      { id: 'c', label: '期末', weightPct: 33.333, maxScore: 100, score: null },
    ],
  };
  assert.equal(courseGrades.evaluateCourseRubric(outsideTolerance).status, 'invalid_weights');

  const withinTolerance = {
    id: 'w-tol-ok',
    name: '容差内三等分课程',
    rubric: [
      { id: 'a', label: '阶段一', weightPct: 33.333333, maxScore: 100, score: 90 },
      { id: 'b', label: '阶段二', weightPct: 33.333333, maxScore: 100, score: 90 },
      { id: 'c', label: '期末', weightPct: 33.3333335, maxScore: 100, score: null },
    ],
  };
  const tolEval = courseGrades.evaluateCourseRubric(withinTolerance);
  assert.equal(tolEval.status, 'in_progress');
  assert.equal(tolEval.validationError, null);
  assertNoNonFiniteNumbers(tolEval);
});

void test('remainingWeightPct === 0 returns achieved/impossible with zero NaN or Infinity', () => {
  const completedCourse = {
    id: 'done-1',
    name: '线性代数',
    targetScore: 85,
    rubric: [
      { id: 'a', label: '平时成绩', weightPct: 30, maxScore: 100, score: 90 },
      { id: 'b', label: '期末考试', weightPct: 70, maxScore: 100, score: 80, isFinal: true },
    ],
  };

  const evaluation = courseGrades.evaluateCourseRubric(completedCourse);
  assert.equal(evaluation.status, 'completed');
  assert.equal(evaluation.earnedWeightedScore, 83);
  assert.equal(evaluation.finalScore, 83);
  assert.equal(evaluation.gradedWeightPct, 100);
  assert.equal(evaluation.remainingWeightPct, 0);
  assert.equal(evaluation.guaranteedFloor, 83);
  assert.equal(evaluation.maxCeiling, 83);

  const byTarget = new Map(evaluation.targetLadder.map((entry) => [entry.targetScore, entry]));
  for (const achievedTarget of [60, 75, 80]) {
    const entry = byTarget.get(achievedTarget);
    assert.equal(entry.status, 'achieved');
    assert.equal(entry.requiredPctOnRemaining, 0);
    assert.equal(entry.requiredRawScore, 0);
    assert.equal(entry.shortfall, 0);
  }
  for (const [missedTarget, shortfall] of [
    [85, 2],
    [90, 7],
  ]) {
    const entry = byTarget.get(missedTarget);
    assert.equal(entry.status, 'impossible');
    assert.equal(entry.requiredPctOnRemaining, null);
    assert.equal(entry.requiredRawScore, null);
    assert.equal(entry.shortfall, shortfall);
  }
  assert.equal(evaluation.personalTarget.status, 'impossible');
  assert.equal(evaluation.personalTarget.requiredPctOnRemaining, null);
  assertNoNonFiniteNumbers(evaluation);
});

void test('validation enforces 50-course max, 20-item max, score bounds, and unique IDs', () => {
  const fiftyCourses = Array.from({ length: 50 }, (_, index) =>
    courseGrades.createCourseFromTemplate('30-70', `课程 ${index + 1}`, { id: `c-${index + 1}` }),
  );
  assert.equal(courseGrades.validateCoursesList(fiftyCourses).ok, true);

  const fiftyOneCourses = [
    ...fiftyCourses,
    courseGrades.createCourseFromTemplate('30-70', '第 51 门', { id: 'c-51' }),
  ];
  assert.equal(courseGrades.validateCoursesList(fiftyOneCourses).ok, false);

  const twentyItems = Array.from({ length: 20 }, (_, index) => ({
    id: `it-${index + 1}`,
    label: `项 ${index + 1}`,
    weightPct: 5,
    maxScore: 100,
    score: null,
  }));
  assert.equal(
    courseGrades.validateCourseRecord({ id: 'c20', name: '二十项课程', rubric: twentyItems }).ok,
    true,
  );
  assert.equal(
    courseGrades.validateCourseRecord({
      id: 'c21',
      name: '二十一项课程',
      rubric: [...twentyItems, { id: 'it-21', label: '超限项', weightPct: 5, maxScore: 100, score: null }],
    }).ok,
    false,
  );

  // Invalid bounds
  assert.equal(
    courseGrades.validateRubricItem({ id: 'i1', label: '负分', weightPct: 30, maxScore: 100, score: -1 }).ok,
    false,
  );
  assert.equal(
    courseGrades.validateRubricItem({ id: 'i1', label: '超满分', weightPct: 30, maxScore: 25, score: 26 }).ok,
    false,
  );
  assert.equal(
    courseGrades.validateRubricItem({ id: 'i1', label: '零权重', weightPct: 0, maxScore: 100, score: null }).ok,
    false,
  );
  assert.equal(
    courseGrades.validateRubricItem({ id: 'i1', label: '超大满分', weightPct: 50, maxScore: 1001, score: null }).ok,
    false,
  );
  assert.equal(
    courseGrades.validateRubricItem({ id: 'i1', label: 'NaN得分', weightPct: 50, maxScore: 100, score: Number.NaN }).ok,
    false,
  );
  assert.equal(
    courseGrades.validateCoursesList([
      courseGrades.createCourseFromTemplate('40-60', '重复一', { id: 'dup' }),
      courseGrades.createCourseFromTemplate('40-60', '重复二', { id: 'dup' }),
    ]).ok,
    false,
  );
});

void test('store uses isolated localStorage key, recovers non-destructively from corrupt JSON, and handles SSR/SecurityError/cross-realm QuotaExceededError', () => {
  assert.equal(courseGrades.COURSE_GRADES_STORAGE_KEY, 'qishi-standalone-course-grades-v1');

  // 1. SSR-safe (no window / no localStorage)
  const ssrStoreMod = loadStoreInSandbox({});
  assert.deepEqual(plain(ssrStoreMod.courseGradesStore.getSnapshot().courses), []);
  assert.equal(ssrStoreMod.courseGradesStore.getSnapshot().persistent, false);
  assert.equal(ssrStoreMod.courseGradesStore.getServerSnapshot().courses.length, 0);

  // 2. Non-destructive corrupt JSON fallback
  const corruptRaw = '{"version":1,"courses":[broken-json';
  const corruptStorage = makeMemoryStorage({
    [courseGrades.COURSE_GRADES_STORAGE_KEY]: corruptRaw,
  });
  const corruptStore = courseGrades.createCourseGradesStore({ storage: corruptStorage });
  assert.deepEqual(plain(corruptStore.getSnapshot().courses), []);
  assert.equal(corruptStore.getSnapshot().corruptStorageDetected, true);
  assert.match(corruptStore.getSnapshot().storageWarning, /格式异常/);
  assert.equal(corruptStorage.setCalls, 0);
  assert.equal(corruptStorage.removeCalls, 0);
  assert.equal(corruptStorage.getItem(courseGrades.COURSE_GRADES_STORAGE_KEY), corruptRaw);

  // 3. SecurityError when accessing window.localStorage getter
  const securityWindow = {};
  Object.defineProperty(securityWindow, 'localStorage', {
    get() {
      const err = new Error('Storage access denied');
      err.name = 'SecurityError';
      throw err;
    },
  });
  const securityStoreMod = loadStoreInSandbox({ window: securityWindow });
  assert.equal(securityStoreMod.courseGradesStore.getSnapshot().persistent, false);
  assert.match(securityStoreMod.courseGradesStore.getSnapshot().storageWarning, /限制读取/);
  const secWrite = securityStoreMod.courseGradesStore.addCourse(
    courseGrades.createCourseFromTemplate('30-70', '内存课程', { id: 'mem-1' }),
  );
  assert.equal(secWrite.ok, true);
  assert.equal(secWrite.persisted, false);
  assert.equal(securityStoreMod.courseGradesStore.getSnapshot().courses.length, 1);

  // 4. Cross-realm QuotaExceededError (error created inside another VM realm)
  const foreignQuotaError = vm.runInNewContext(`
    const e = new Error('The quota has been exceeded.');
    e.name = 'QuotaExceededError';
    e.code = 22;
    e;
  `);
  assert.equal(foreignQuotaError instanceof Error, false);
  const quotaStorage = {
    getItem: () => null,
    setItem() {
      throw foreignQuotaError;
    },
  };
  const quotaStore = courseGrades.createCourseGradesStore({ storage: quotaStorage });
  const quotaResult = quotaStore.addCourse(
    courseGrades.createCourseFromTemplate('40-60', '满容量课程', { id: 'q-1' }),
  );
  assert.equal(quotaResult.ok, true);
  assert.equal(quotaResult.persisted, false);
  assert.match(quotaResult.warning, /QuotaExceededError/);
  assert.equal(quotaStore.getSnapshot().courses.length, 1);
});

void test('store pub/sub reacts to mutations and storage events and unsubscribes cleanly', () => {
  const storage = makeMemoryStorage();
  const externalListeners = new Set();
  const eventTarget = {
    addEventListener(type, listener) {
      if (type === 'storage') externalListeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === 'storage') externalListeners.delete(listener);
    },
  };

  const store = courseGrades.createCourseGradesStore({ storage, eventTarget });
  assert.equal(externalListeners.size, 0);

  let countA = 0;
  let countB = 0;
  const unsubA = store.subscribe(() => {
    countA += 1;
  });
  const unsubB = store.subscribe(() => {
    countB += 1;
  });
  assert.equal(store.listenerCount(), 2);
  assert.equal(externalListeners.size, 1);

  const course = courseGrades.createCourseFromTemplate('20-30-50', '数据结构', { id: 'ds-1' });
  const addResult = store.addCourse(course);
  assert.equal(addResult.ok, true);
  assert.equal(addResult.persisted, true);
  assert.equal(countA, 1);
  assert.equal(countB, 1);

  // Unsubscribing A is idempotent and stops notifications for A while keeping B active
  unsubA();
  unsubA();
  assert.equal(store.listenerCount(), 1);
  assert.equal(externalListeners.size, 1);

  const updated = {
    ...course,
    rubric: course.rubric.map((item, idx) => (idx === 0 ? { ...item, score: 95 } : item)),
  };
  assert.equal(store.updateCourse(updated).ok, true);
  assert.equal(countA, 1);
  assert.equal(countB, 2);

  // Unrelated storage event does not notify; matching key notifies
  for (const listener of externalListeners) listener({ key: 'other-key', newValue: '[]' });
  assert.equal(countB, 2);

  const syncedCourse = courseGrades.createCourseFromTemplate('10-30-60', '跨标签课程', { id: 'tab-2' });
  storage.setItem(
    courseGrades.COURSE_GRADES_STORAGE_KEY,
    courseGrades.exportCourseGradesJson([syncedCourse]),
  );
  for (const listener of externalListeners) {
    listener({ key: courseGrades.COURSE_GRADES_STORAGE_KEY });
  }
  assert.equal(countB, 3);
  assert.equal(store.getSnapshot().courses[0].id, 'tab-2');

  // Unsubscribing last listener detaches external window storage listener
  unsubB();
  assert.equal(store.listenerCount(), 0);
  assert.equal(externalListeners.size, 0);
});

void test('Markdown export, AI summary, JSON import/export, and Dashboard ranking work end-to-end', () => {
  const emptyMd = courseGrades.formatCourseGradesMarkdown([]);
  assert.match(emptyMd, /暂无课程保分记录/);
  assert.match(courseGrades.formatCourseGradesAiSummary([]), /还没有录入/);

  const tightCourse = {
    id: 'c-tight',
    name: '编译原理',
    semester: '2026 秋',
    targetScore: 80,
    rubric: [
      { id: 't1', label: '平时成绩', weightPct: 40, maxScore: 100, score: 30 },
      { id: 't2', label: '期末考试', weightPct: 60, maxScore: 100, score: null, isFinal: true },
    ],
  };
  const comfortableCourse = {
    id: 'c-safe',
    name: '工程伦理',
    targetScore: 85,
    rubric: [
      { id: 's1', label: '平时论文', weightPct: 70, maxScore: 100, score: 90 },
      { id: 's2', label: '期末答辩', weightPct: 30, maxScore: 100, score: null, isFinal: true },
    ],
  };
  const doneCourse = {
    id: 'c-done',
    name: '概率论',
    rubric: [
      { id: 'd1', label: '平时', weightPct: 30, maxScore: 100, score: 85 },
      { id: 'd2', label: '期末', weightPct: 70, maxScore: 100, score: 85, isFinal: true },
    ],
  };

  const allCourses = [comfortableCourse, doneCourse, tightCourse];
  const dashboard = courseGrades.summarizeCoursesForDashboard(allCourses);
  assert.equal(dashboard.totalCourses, 3);
  assert.equal(dashboard.inProgressCount, 2);
  assert.equal(dashboard.completedCount, 1);
  assert.equal(dashboard.guaranteedPassCount, 2);
  assert.equal(dashboard.passAtRiskCount, 1);
  // Tightest pass course ('编译原理', needs 80% on remaining to pass) must rank ahead of already-passed '工程伦理'
  assert.equal(dashboard.highlights[0].course.id, 'c-tight');
  assert.equal(dashboard.highlights[1].course.id, 'c-safe');

  const md = courseGrades.formatCourseGradesMarkdown(allCourses);
  assert.match(md, /# 课程平时分与期末保分报告/);
  assert.match(md, /## 编译原理/);
  assert.match(md, /\| 目标总评 \| 状态 \|/);
  assert.match(md, /80%/);

  const aiSummary = courseGrades.formatCourseGradesAiSummary(allCourses);
  assert.match(aiSummary, /课程保分摘要（共 3 门/);
  assert.match(aiSummary, /编译原理/);
  assert.match(aiSummary, /概率论：已全部出分，最终总评 85 分/);

  const exportedJson = courseGrades.exportCourseGradesJson(allCourses);
  const imported = courseGrades.parseCourseGradesImport(exportedJson);
  assert.equal(imported.ok, true);
  assert.equal(imported.value.total, 3);
  assert.equal(imported.value.validWeights, 3);
  assert.equal(imported.value.invalidWeights, 0);
  assert.deepEqual(plain(imported.value.courses), allCourses);

  assert.equal(courseGrades.parseCourseGradesImport('not json').ok, false);
  assert.equal(courseGrades.parseCourseGradesImport('{"version":2,"courses":[]}').ok, false);
  assert.equal(courseGrades.parseCourseGradesImport('{"version":1,"kind":"other","courses":[]}').ok, false);
});

void test('StandaloneModule manifest, registry validation, pure-domain isolation, and theme CSS token hygiene pass', async () => {
  const manifest = manifestModule.courseGrades;
  assert.equal(manifest.id, 'course-grades');
  assert.equal(manifest.standalone, true);
  assert.equal(manifest.contractVersion, 1);
  assert.deepEqual(plain(manifest.requires), []);
  assert.deepEqual(plain(manifest.optional), []);
  assert.equal(manifest.pages.length, 1);
  assert.equal(manifest.pages[0].id, 'course-grades.page');
  assert.equal(manifest.navigation.length, 1);
  assert.equal(manifest.navigation[0].id, 'course-grades.nav');
  assert.equal(manifest.navigation[0].target, 'course-grades.page');
  assert.equal(manifest.dashboardCards.length, 1);
  assert.equal(manifest.dashboardCards[0].id, 'course-grades.card');
  assert.equal(manifest.context.title, '引用课程保分摘要');
  const summaryText = await manifest.context.readSummary();
  assert.equal(typeof summaryText, 'string');
  assert.ok(summaryText.length > 0);

  // Validate against application/renderer-shell/registry.ts
  const registrySource = fs.readFileSync(path.join(root, 'application/renderer-shell/registry.ts'), 'utf8');
  const registryScope = { exports: {} };
  vm.runInNewContext(
    ts.transpileModule(registrySource, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    registryScope,
  );
  const statuses = registryScope.exports.validateRegistry([manifest]);
  assert.equal(statuses.get('course-grades').available, true);

  // Verify registration in application/module-registry.ts
  const appRegistrySource = fs.readFileSync(path.join(root, 'application/module-registry.ts'), 'utf8');
  assert.match(appRegistrySource, /modules\/course-grades\/manifest/);
  assert.match(appRegistrySource, /standaloneModules[\s\S]*courseGrades/);

  // Verify manifest.ts is pure .ts (zero JSX, lazy dynamic imports) and domain files have zero CSS/legacy imports
  const manifestSource = fs.readFileSync(path.join(root, 'modules/course-grades/manifest.ts'), 'utf8');
  assert.doesNotMatch(manifestSource, /<\w+/);
  assert.match(manifestSource, /import\(['"]\.\/CourseGradesPage['"]\)/);
  assert.match(manifestSource, /import\(['"]\.\/CourseGradesCard['"]\)/);

  for (const pureFile of ['modules/course-grades/calculator.ts', 'modules/course-grades/store.ts', 'modules/course-grades/index.ts']) {
    const content = fs.readFileSync(path.join(root, pureFile), 'utf8');
    assert.doesNotMatch(content, /\.css['"]/, `${pureFile} must not import CSS`);
    assert.doesNotMatch(content, /personal-os-model/, `${pureFile} must not import lib/personal-os-model`);
  }

  // Verify styles.css uses only theme semantic --color-* tokens defined in lib/theme/themes.css and zero hardcoded hex/rgb
  const themeCss = fs.readFileSync(path.join(root, 'lib/theme/themes.css'), 'utf8');
  const definedTokens = new Set([...themeCss.matchAll(/(--color-[\w-]+):/g)].map((match) => match[1]));
  const moduleCss = fs.readFileSync(path.join(root, 'modules/course-grades/styles.css'), 'utf8');
  for (const [, token] of moduleCss.matchAll(/var\((--color-[\w-]+)/g)) {
    assert.equal(definedTokens.has(token), true, `Undefined semantic token in styles.css: ${token}`);
  }
  postcss.parse(moduleCss).walkDecls((decl) => {
    assert.doesNotMatch(
      decl.value,
      /#[\da-f]{3,8}\b|rgba?\(/i,
      `Hardcoded color in modules/course-grades/styles.css: ${decl.prop}: ${decl.value}`,
    );
  });
});
