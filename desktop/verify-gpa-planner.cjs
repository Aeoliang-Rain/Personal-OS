/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const postcss = require('postcss');
const { test } = require('node:test');

const root = path.resolve(__dirname, '..');

function createTsLoader() {
  const cache = new Map();

  function resolveFile(fromFile, specifier) {
    const base = path.resolve(path.dirname(fromFile), specifier);
    const candidates = [
      base,
      `${base}.ts`,
      `${base}.tsx`,
      path.join(base, 'index.ts'),
      path.join(base, 'index.tsx'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    }
    throw new Error(`Cannot resolve ${specifier} from ${fromFile}`);
  }

  function load(relPath) {
    const file = path.isAbsolute(relPath) ? relPath : path.join(root, relPath);
    if (cache.has(file)) return cache.get(file);

    const source = fs.readFileSync(file, 'utf8');
    const transpiled = ts.transpileModule(source, {
      fileName: file,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText;

    const moduleExports = {};
    const moduleObj = { exports: moduleExports };
    cache.set(file, moduleExports);

    const localRequire = specifier => {
      if (specifier.startsWith('.')) {
        return load(resolveFile(file, specifier));
      }
      if (specifier.startsWith('@/')) {
        return load(resolveFile(path.join(root, 'index.ts'), `./${specifier.slice(2)}`));
      }
      return require(specifier);
    };

    const fn = vm.runInThisContext(
      `(function(exports, require, module) {${transpiled}\n})`,
      { filename: file },
    );
    fn(moduleExports, localRequire, moduleObj);
    cache.set(file, moduleObj.exports);
    return moduleObj.exports;
  }

  return load;
}

const load = createTsLoader();
const gpa = load('modules/gpa-planner/index.ts');

function createMemoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem(key) {
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      data.set(key, String(value));
    },
    removeItem(key) {
      data.delete(key);
    },
  };
}

function createFakeEventTarget() {
  const listeners = new Set();
  return {
    addEventListener(type, listener) {
      if (type === 'storage') listeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === 'storage') listeners.delete(listener);
    },
    dispatchStorage(key) {
      for (const listener of Array.from(listeners)) {
        listener({ key });
      }
    },
    count() {
      return listeners.size;
    },
  };
}

void test('all 4 Chinese university GPA scales match exact boundary score expectations', () => {
  const boundaries = [0, 59, 60, 64, 68, 72, 75, 78, 82, 85, 90, 95, 100];

  const expected = {
    standard_4: [0, 0, 1.0, 1.5, 2.0, 2.3, 2.7, 3.0, 3.3, 3.7, 4.0, 4.0, 4.0],
    pku_4: [0, 0, 1.0, 1.57, 2.08, 2.53, 2.83, 3.09, 3.39, 3.58, 3.81, 3.95, 4.0],
    scale_43: [0, 0, 1.0, 1.5, 2.0, 2.3, 2.7, 3.0, 3.3, 3.7, 4.0, 4.3, 4.3],
    scale_5: [0, 0, 1.0, 1.4, 1.8, 2.2, 2.5, 2.8, 3.2, 3.5, 4.0, 4.5, 5.0],
  };

  for (const [scale, points] of Object.entries(expected)) {
    boundaries.forEach((score, idx) => {
      assert.equal(
        gpa.scoreToGradePoint(score, scale),
        points[idx],
        `scale=${scale} score=${score}`,
      );
    });
  }

  // Verify upper-bound steps right below piecewise thresholds.
  assert.equal(gpa.scoreToGradePoint(63, 'standard_4'), 1.0);
  assert.equal(gpa.scoreToGradePoint(67, 'standard_4'), 1.5);
  assert.equal(gpa.scoreToGradePoint(71, 'standard_4'), 2.0);
  assert.equal(gpa.scoreToGradePoint(74, 'standard_4'), 2.3);
  assert.equal(gpa.scoreToGradePoint(77, 'standard_4'), 2.7);
  assert.equal(gpa.scoreToGradePoint(81, 'standard_4'), 3.0);
  assert.equal(gpa.scoreToGradePoint(84, 'standard_4'), 3.3);
  assert.equal(gpa.scoreToGradePoint(89, 'standard_4'), 3.7);
  assert.equal(gpa.scoreToGradePoint(94, 'scale_43'), 4.0);
  assert.equal(gpa.scoreToGradePoint(59.9, 'pku_4'), 0);
  assert.equal(gpa.scoreToGradePoint(59.9, 'scale_5'), 0);

  assert.throws(() => gpa.scoreToGradePoint(-0.1, 'standard_4'), RangeError);
  assert.throws(() => gpa.scoreToGradePoint(100.1, 'standard_4'), RangeError);
  assert.throws(() => gpa.scoreToGradePoint(Number.NaN, 'pku_4'), RangeError);
  assert.throws(() => gpa.scoreToGradePoint(90, 'unknown'), RangeError);
});

void test('summarizeGpa separates pass/fail and planned courses and never produces NaN', () => {
  const empty = gpa.summarizeGpa([], 'standard_4');
  assert.equal(empty.confirmedGpa, null);
  assert.equal(empty.projectedGpa, null);
  assert.equal(empty.weightedAvgScore, null);
  assert.equal(empty.gradedCredits, 0);
  assert.equal(empty.earnedCredits, 0);
  assert.equal(empty.plannedCredits, 0);
  assert.equal(empty.courseCount, 0);

  // Only pass/fail courses: earned credits increase when passed, GPA stays null (never NaN).
  const onlyPf = gpa.summarizeGpa([
    { id: 'pf-1', name: '体育', term: '', credits: 1, score: 85, status: 'completed', grading: 'pass_fail' },
    { id: 'pf-2', name: '劳动实践', term: '', credits: 2, score: 50, status: 'completed', grading: 'pass_fail' },
  ], 'standard_4');
  assert.equal(onlyPf.confirmedGpa, null);
  assert.equal(onlyPf.projectedGpa, null);
  assert.equal(onlyPf.weightedAvgScore, null);
  assert.equal(onlyPf.gradedCredits, 0);
  assert.equal(onlyPf.earnedCredits, 1);
  assert.equal(onlyPf.courseCount, 2);

  // Mixed completed graded (including a failed graded course), completed P/F, planned graded, planned P/F.
  const courses = [
    { id: 'c1', name: '高等数学', term: '2025秋', credits: 4, score: 90, status: 'completed', grading: 'graded' }, // 4.0 * 4 = 16.0
    { id: 'c2', name: '线性代数', term: '2025秋', credits: 2, score: 85, status: 'completed', grading: 'graded' }, // 3.7 * 2 = 7.4
    { id: 'c3', name: '选修失利', term: '2025秋', credits: 2, score: 55, status: 'completed', grading: 'graded' }, // 0.0 * 2 = 0 (counts in GPA denom, NOT earned)
    { id: 'c4', name: '体育', term: '2025秋', credits: 1, score: 95, status: 'completed', grading: 'pass_fail' }, // +1 earned, NOT GPA
    { id: 'p1', name: '数据结构模拟', term: '2026春', credits: 4, score: 92, status: 'planned', grading: 'graded' }, // 4.0 * 4 = 16.0
    { id: 'p2', name: '社团实践模拟', term: '2026春', credits: 1.5, score: 100, status: 'planned', grading: 'pass_fail' }, // planned credits only
  ];
  const mixed = gpa.summarizeGpa(courses, 'standard_4');
  assert.equal(mixed.gradedCredits, 8);
  assert.equal(mixed.earnedCredits, 7); // 4 + 2 + 1 (excludes failed c3 and planned p1/p2)
  assert.equal(mixed.plannedCredits, 5.5); // 4 + 1.5
  assert.equal(mixed.plannedGradedCredits, 4);
  assert.equal(mixed.courseCount, 6);
  // confirmed: (16.0 + 7.4 + 0) / 8 = 23.4 / 8 = 2.925
  assert.equal(mixed.confirmedGpa, 2.925);
  // projected: (23.4 + 16.0) / 12 = 39.4 / 12 = 3.2833
  assert.equal(mixed.projectedGpa, 3.2833);
  // weightedAvgScore: (90*4 + 85*2 + 55*2) / 8 = 640 / 8 = 80
  assert.equal(mixed.weightedAvgScore, 80);

  // Only planned graded courses: confirmedGpa is null, projectedGpa is computed.
  const onlyPlanned = gpa.summarizeGpa([courses[4]], 'scale_5');
  assert.equal(onlyPlanned.confirmedGpa, null);
  assert.equal(onlyPlanned.projectedGpa, 4.2);
  assert.equal(onlyPlanned.gradedCredits, 0);
  assert.equal(onlyPlanned.earnedCredits, 0);
  assert.equal(onlyPlanned.plannedCredits, 4);
});

void test('simulateTargetGpa computes exact requiredGpa across achieved, feasible, impossible and invalid cases', () => {
  const feasible = gpa.simulateTargetGpa({
    currentGpa: 3.5,
    completedGradedCredits: 60,
    remainingCredits: 20,
    targetGpa: 3.6,
    maxGpa: 4.0,
  });
  assert.equal(feasible.status, 'feasible');
  assert.equal(feasible.requiredGpa, 3.9);
  assert.equal(feasible.alreadyAboveTarget, false);

  // Exact upper boundary with float-sensitive inputs (3.7 * 3).
  const exactMax = gpa.simulateTargetGpa({
    currentGpa: 3.7,
    completedGradedCredits: 3,
    remainingCredits: 3,
    targetGpa: 3.85,
    maxGpa: 4.0,
  });
  assert.equal(exactMax.status, 'feasible');
  assert.equal(exactMax.requiredGpa, 4);

  // Above target right now, but still requires maintaining 3.4 on remaining credits.
  const maintain = gpa.simulateTargetGpa({
    currentGpa: 3.9,
    completedGradedCredits: 80,
    remainingCredits: 20,
    targetGpa: 3.8,
    maxGpa: 4.0,
  });
  assert.equal(maintain.status, 'feasible');
  assert.equal(maintain.requiredGpa, 3.4);
  assert.equal(maintain.alreadyAboveTarget, true);

  // Achieved even with 0 on remaining credits.
  const locked = gpa.simulateTargetGpa({
    currentGpa: 3.9,
    completedGradedCredits: 90,
    remainingCredits: 10,
    targetGpa: 3.5,
    maxGpa: 4.0,
  });
  assert.equal(locked.status, 'achieved');
  assert.equal(locked.requiredGpa, 0);

  // Achieved with 0 remaining credits.
  const zeroRemainingOk = gpa.simulateTargetGpa({
    currentGpa: 3.8,
    completedGradedCredits: 100,
    remainingCredits: 0,
    targetGpa: 3.8,
    maxGpa: 4.0,
  });
  assert.equal(zeroRemainingOk.status, 'achieved');
  assert.equal(zeroRemainingOk.requiredGpa, 0);

  // Impossible: required GPA exceeds maxGpa (returns exact requiredGpa).
  const impossible = gpa.simulateTargetGpa({
    currentGpa: 3.0,
    completedGradedCredits: 60,
    remainingCredits: 10,
    targetGpa: 3.5,
    maxGpa: 4.0,
  });
  assert.equal(impossible.status, 'impossible');
  assert.equal(impossible.requiredGpa, 6.5);
  assert.equal(impossible.maxPossibleGpa, 3.1429);

  // Impossible: 0 remaining credits and below target.
  const zeroRemainingFail = gpa.simulateTargetGpa({
    currentGpa: 3.4,
    completedGradedCredits: 100,
    remainingCredits: 0,
    targetGpa: 3.6,
    maxGpa: 4.0,
  });
  assert.equal(zeroRemainingFail.status, 'impossible');
  assert.equal(zeroRemainingFail.requiredGpa, null);

  // Fresh student with 0 completed credits and null currentGpa.
  const fresh = gpa.simulateTargetGpa({
    currentGpa: null,
    completedGradedCredits: 0,
    remainingCredits: 24,
    targetGpa: 3.75,
    maxGpa: 4.3,
  });
  assert.equal(fresh.status, 'feasible');
  assert.equal(fresh.requiredGpa, 3.75);

  // Invalid inputs.
  const invalidCases = [
    { currentGpa: 3.5, completedGradedCredits: 0, remainingCredits: 0, targetGpa: 3.5, maxGpa: 4.0 },
    { currentGpa: 3.5, completedGradedCredits: -1, remainingCredits: 10, targetGpa: 3.5, maxGpa: 4.0 },
    { currentGpa: 3.5, completedGradedCredits: 10, remainingCredits: -5, targetGpa: 3.5, maxGpa: 4.0 },
    { currentGpa: 3.5, completedGradedCredits: 10, remainingCredits: 10, targetGpa: 4.1, maxGpa: 4.0 },
    { currentGpa: 3.5, completedGradedCredits: 10, remainingCredits: 10, targetGpa: -0.1, maxGpa: 4.0 },
    { currentGpa: 3.5, completedGradedCredits: 10, remainingCredits: 10, targetGpa: 3.5, maxGpa: 0 },
    { currentGpa: null, completedGradedCredits: 10, remainingCredits: 10, targetGpa: 3.5, maxGpa: 4.0 },
    { currentGpa: Number.NaN, completedGradedCredits: 10, remainingCredits: 10, targetGpa: 3.5, maxGpa: 4.0 },
  ];
  for (const input of invalidCases) {
    const result = gpa.simulateTargetGpa(input);
    assert.equal(result.status, 'invalid');
    assert.equal(result.requiredGpa, null);
  }
});

void test('validateCourseInput and validateGpaSnapshot enforce strict bounds and limits', () => {
  assert.equal(gpa.validateCourseInput({
    name: ' 算法设计 ',
    term: ' 2025秋 ',
    credits: 0.5,
    score: 0,
    status: 'completed',
    grading: 'graded',
  }).ok, true);
  assert.equal(gpa.validateCourseInput({
    name: '毕业设计',
    credits: 30,
    score: 100,
    status: 'planned',
    grading: 'pass_fail',
  }).ok, true);

  assert.equal(gpa.validateCourseInput(null).ok, false);
  assert.equal(gpa.validateCourseInput({ name: '   ', credits: 2, score: 80, status: 'completed', grading: 'graded' }).ok, false);
  assert.equal(gpa.validateCourseInput({ name: '课', credits: 0.4, score: 80, status: 'completed', grading: 'graded' }).ok, false);
  assert.equal(gpa.validateCourseInput({ name: '课', credits: 30.5, score: 80, status: 'completed', grading: 'graded' }).ok, false);
  assert.equal(gpa.validateCourseInput({ name: '课', credits: '3', score: 80, status: 'completed', grading: 'graded' }).ok, false);
  assert.equal(gpa.validateCourseInput({ name: '课', credits: 3, score: -1, status: 'completed', grading: 'graded' }).ok, false);
  assert.equal(gpa.validateCourseInput({ name: '课', credits: 3, score: 100.5, status: 'completed', grading: 'graded' }).ok, false);
  assert.equal(gpa.validateCourseInput({ name: '课', credits: 3, score: 80, status: 'archived', grading: 'graded' }).ok, false);
  assert.equal(gpa.validateCourseInput({ name: '课', credits: 3, score: 80, status: 'completed', grading: 'letter' }).ok, false);

  const makeCourse = idx => ({
    id: `course-${idx}`,
    name: `课程 ${idx}`,
    term: '2025秋',
    credits: 2,
    score: 85,
    status: 'completed',
    grading: 'graded',
  });

  const exactly500 = gpa.validateGpaSnapshot({
    version: 1,
    scale: 'pku_4',
    courses: Array.from({ length: 500 }, (_, i) => makeCourse(i)),
  });
  assert.equal(exactly500.ok, true);

  const over500 = gpa.validateGpaSnapshot({
    version: 1,
    scale: 'pku_4',
    courses: Array.from({ length: 501 }, (_, i) => makeCourse(i)),
  });
  assert.equal(over500.ok, false);

  const duplicateIds = gpa.validateGpaSnapshot({
    version: 1,
    scale: 'standard_4',
    courses: [makeCourse(1), makeCourse(1)],
  });
  assert.equal(duplicateIds.ok, false);

  const badVersion = gpa.validateGpaSnapshot({ version: 2, scale: 'standard_4', courses: [] });
  assert.equal(badVersion.ok, false);

  const badScale = gpa.validateGpaSnapshot({ version: 1, scale: 'gpa_10', courses: [] });
  assert.equal(badScale.ok, false);

  const badTarget = gpa.validateGpaSnapshot({
    version: 1,
    scale: 'standard_4',
    courses: [],
    target: { targetGpa: 4.2, remainingCredits: 10 },
  });
  assert.equal(badTarget.ok, false);
});

void test('isolated storage handles SSR, SecurityError, QuotaExceededError, corrupt JSON non-destructively, and pub/sub unsubscribe', async () => {
  // 1. Missing window/localStorage (SSR/Node) works safely in memory-only mode.
  const memoryStore = gpa.createGpaStore({ storage: null, eventTarget: null, now: () => '2026-01-01T00:00:00Z' });
  const initialRef = memoryStore.getState();
  assert.equal(memoryStore.getState(), initialRef);
  assert.equal(initialRef.persistent, false);
  assert.equal(initialRef.status, 'memory-only');
  const addedInMem = memoryStore.addCourse({
    name: '离散数学',
    credits: 3,
    score: 91,
    status: 'completed',
    grading: 'graded',
  });
  assert.equal(addedInMem.ok, true);
  assert.equal(memoryStore.getState().snapshot.courses.length, 1);

  // 2. Corrupt JSON fallback is non-destructive and blocks accidental overwrite until explicit reset/import.
  const corruptRaw = '{not valid json';
  const corruptBackend = createMemoryStorage({ [gpa.GPA_STORAGE_KEY]: corruptRaw });
  const corruptStore = gpa.createGpaStore({ storage: corruptBackend, eventTarget: null, now: () => '2026-01-01T00:00:00Z' });
  const corruptState = corruptStore.getState();
  assert.equal(corruptState.status, 'corrupted');
  assert.ok(corruptState.notice && corruptState.notice.includes('损坏'));
  assert.equal(corruptState.snapshot.courses.length, 0);
  assert.equal(corruptBackend.data.get(gpa.GPA_STORAGE_KEY), corruptRaw);
  assert.equal(corruptStore.readRawCorrupted(), corruptRaw);

  // Accidental write while corrupted must fail without touching raw storage.
  const blockedAdd = corruptStore.addCourse({
    name: '不应覆盖',
    credits: 2,
    score: 80,
    status: 'completed',
    grading: 'graded',
  });
  assert.equal(blockedAdd.ok, false);
  assert.equal(corruptBackend.data.get(gpa.GPA_STORAGE_KEY), corruptRaw);

  // Explicit reset recovers cleanly.
  const recovered = corruptStore.resetAll('scale_43');
  assert.equal(recovered.ok, true);
  assert.equal(recovered.state.status, 'ready');
  assert.equal(recovered.state.snapshot.scale, 'scale_43');

  // Schema-invalid JSON is also non-destructive.
  const badSchemaRaw = JSON.stringify({ version: 1, scale: 'invalid_scale', courses: [] });
  const badSchemaBackend = createMemoryStorage({ [gpa.GPA_STORAGE_KEY]: badSchemaRaw });
  const badSchemaStore = gpa.createGpaStore({ storage: badSchemaBackend, eventTarget: null });
  assert.equal(badSchemaStore.getState().status, 'corrupted');
  assert.equal(badSchemaBackend.data.get(gpa.GPA_STORAGE_KEY), badSchemaRaw);

  // 3. SecurityError on getItem and setItem degrades safely without throwing.
  const deniedStorage = {
    getItem() {
      const err = new Error('Access denied');
      err.name = 'SecurityError';
      throw err;
    },
    setItem() {
      const err = new Error('Access denied');
      err.name = 'SecurityError';
      throw err;
    },
    removeItem() {},
  };
  const deniedStore = gpa.createGpaStore({ storage: deniedStorage, eventTarget: null });
  assert.equal(deniedStore.getState().status, 'memory-only');
  assert.equal(deniedStore.getState().persistent, false);
  const deniedWrite = deniedStore.setScale('pku_4');
  assert.equal(deniedWrite.ok, true);
  assert.equal(deniedWrite.state.snapshot.scale, 'pku_4');
  assert.equal(deniedWrite.state.persistent, false);

  // 4. QuotaExceededError rejects write and keeps previous committed snapshot intact.
  const quotaStorage = createMemoryStorage();
  let failQuota = false;
  const wrappedQuotaStorage = {
    getItem: key => quotaStorage.getItem(key),
    setItem(key, value) {
      if (failQuota) {
        // Simulate cross-realm DOMException (not necessarily instanceof Error).
        throw { name: 'QuotaExceededError', code: 22 };
      }
      quotaStorage.setItem(key, value);
    },
    removeItem: key => quotaStorage.removeItem(key),
  };
  const quotaStore = gpa.createGpaStore({ storage: wrappedQuotaStorage, eventTarget: null });
  assert.equal(quotaStore.addCourse({
    name: '编译原理',
    credits: 3,
    score: 88,
    status: 'completed',
    grading: 'graded',
  }).ok, true);
  failQuota = true;
  const quotaFailure = quotaStore.addCourse({
    name: '操作系统',
    credits: 4,
    score: 92,
    status: 'completed',
    grading: 'graded',
  });
  assert.equal(quotaFailure.ok, false);
  assert.equal(quotaFailure.state.status, 'write-error');
  assert.equal(quotaStore.getState().snapshot.courses.length, 1);

  // 5. Pub/sub notifications, cross-tab storage sync, and clean unsubscribe on unmount.
  const backend = createMemoryStorage();
  const events = createFakeEventTarget();
  const liveStore = gpa.createGpaStore({
    storage: backend,
    eventTarget: events,
    now: () => '2026-06-01T08:00:00Z',
  });
  let countA = 0;
  let countB = 0;
  const unsubA = liveStore.subscribe(() => { countA += 1; });
  const unsubB = liveStore.subscribe(() => { countB += 1; });
  assert.equal(liveStore.listenerCount(), 2);
  assert.equal(events.count(), 1);

  const c1 = liveStore.addCourse({
    name: '计算机网络',
    term: '2026春',
    credits: 3,
    score: 90,
    status: 'completed',
    grading: 'graded',
  });
  assert.equal(c1.ok, true);
  assert.equal(countA, 1);
  assert.equal(countB, 1);

  // Unrelated storage key does not trigger reload or listener.
  events.dispatchStorage('some-other-key');
  assert.equal(countA, 1);

  // Matching storage key reloads and notifies.
  events.dispatchStorage(gpa.GPA_STORAGE_KEY);
  assert.equal(countA, 2);
  assert.equal(countB, 2);

  // Unsubscribe A (idempotent) -> only B receives subsequent notifications.
  unsubA();
  unsubA();
  assert.equal(liveStore.listenerCount(), 1);
  assert.equal(events.count(), 1);

  const courseId = liveStore.getState().snapshot.courses[0].id;
  assert.equal(liveStore.toggleCourseStatus(courseId).ok, true);
  assert.equal(liveStore.getState().snapshot.courses[0].status, 'planned');
  assert.equal(countA, 2);
  assert.equal(countB, 3);

  // Unsubscribe last subscriber -> detaches window storage event listener completely.
  unsubB();
  assert.equal(liveStore.listenerCount(), 0);
  assert.equal(events.count(), 0);

  // AI summary helper reflects live aggregate state cleanly.
  const summaryText = await gpa.readGpaAiSummary(liveStore);
  assert.match(summaryText, /学分绩点摘要/);
  assert.match(summaryText, /标准 4\.0 分段制/);
  assert.match(summaryText, /1 门模拟课程/);
});

void test('StandaloneModule manifest and application/module-registry contract pass validateRegistry cleanly', async () => {
  const { gpaPlanner } = load('modules/gpa-planner/manifest.tsx');
  assert.equal(gpaPlanner.id, 'gpa-planner');
  assert.equal(gpaPlanner.standalone, true);
  assert.equal(gpaPlanner.contractVersion, 1);
  assert.deepEqual(gpaPlanner.requires, []);
  assert.deepEqual(gpaPlanner.optional, []);
  assert.equal(gpaPlanner.pages.length, 1);
  assert.equal(gpaPlanner.navigation.length, 1);
  assert.equal(gpaPlanner.navigation[0].target, gpaPlanner.pages[0].id);
  assert.equal(gpaPlanner.dashboardCards.length, 1);
  assert.equal(gpaPlanner.context?.title, '引用学分绩点摘要');
  const summary = await gpaPlanner.context.readSummary();
  assert.equal(typeof summary, 'string');
  assert.match(summary, /学分绩点摘要/);

  const registry = load('application/module-registry.ts');
  const { validateRegistry } = load('application/renderer-shell/registry.ts');
  assert.ok(registry.standaloneModules.some(item => item.id === 'gpa-planner'));
  assert.ok(registry.manifests.some(item => item.id === 'gpa-planner'));

  const states = validateRegistry(registry.manifests);
  const gpaState = states.get('gpa-planner');
  assert.ok(gpaState);
  assert.equal(gpaState.available, true);
});

void test('modules/gpa-planner/styles.css uses only defined theme semantic tokens with no hardcoded colors', () => {
  const themesCss = fs.readFileSync(path.join(root, 'lib/theme/themes.css'), 'utf8');
  const gpaCss = fs.readFileSync(path.join(root, 'modules/gpa-planner/styles.css'), 'utf8');
  const definedTokens = new Set([...themesCss.matchAll(/(--(?:color|shadow)-[\w-]+):/g)].map(match => match[1]));

  for (const [, token] of gpaCss.matchAll(/var\((--(?:color|shadow)-[\w-]+)/g)) {
    assert.ok(definedTokens.has(token), `Undefined theme token in styles.css: ${token}`);
  }
  postcss.parse(gpaCss).walkDecls(decl => {
    assert.doesNotMatch(decl.value, /#[\da-f]{3,8}\b|rgba?\(/i, `Hardcoded color in styles.css: ${decl.prop}: ${decl.value}`);
  });
});
