/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..');
const moduleCache = new Map();

function resolveLocalFile(baseDir, specifier) {
  const clean = specifier.startsWith('@/')
    ? path.join(ROOT, specifier.slice(2))
    : path.resolve(baseDir, specifier);
  const candidates = [
    clean,
    `${clean}.ts`,
    `${clean}.tsx`,
    `${clean}.mjs`,
    `${clean}.cjs`,
    path.join(clean, 'index.ts'),
    path.join(clean, 'index.tsx'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  throw new Error(`Cannot resolve module '${specifier}' from '${baseDir}'`);
}

function loadTs(filename) {
  const fullPath = path.resolve(filename);
  if (moduleCache.has(fullPath)) return moduleCache.get(fullPath).exports;
  if (fullPath.endsWith('.mjs') || fullPath.endsWith('.cjs')) {
    return require(fullPath);
  }
  const loadedModule = { exports: {} };
  moduleCache.set(fullPath, loadedModule);
  const source = ts.transpileModule(fs.readFileSync(fullPath, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const localRequire = (specifier) => {
    if (specifier.endsWith('.css')) {
      throw new Error(`Unexpected CSS import in Node-loaded file ${fullPath}: ${specifier}`);
    }
    if (specifier.startsWith('.') || specifier.startsWith('@/')) {
      return loadTs(resolveLocalFile(path.dirname(fullPath), specifier));
    }
    return require(specifier);
  };
  vm.runInThisContext(`(function(exports, require, module) {\n${source}\n})`, {
    filename: fullPath,
  })(loadedModule.exports, localRequire, loadedModule);
  return loadedModule.exports;
}

function assertAllNumbersFinite(value, trail = 'root') {
  if (typeof value === 'number') {
    assert.ok(Number.isFinite(value), `Expected finite number at ${trail}, got ${String(value)}`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertAllNumbersFinite(item, `${trail}[${index}]`));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value)) {
      assertAllNumbersFinite(nested, `${trail}.${key}`);
    }
  }
}

function makeWorkout(overrides = {}) {
  return {
    id: overrides.id || 'w-1',
    title: overrides.title || '常规训练',
    date: overrides.date || '2026-09-10',
    startTime: overrides.startTime || '18:00',
    duration: overrides.duration ?? 45,
    actualDuration: overrides.actualDuration,
    exercises: overrides.exercises || '深蹲',
    completed: overrides.completed ?? true,
    status: overrides.status ?? 'completed',
    workoutType: overrides.workoutType,
    intensity: overrides.intensity,
    fatigue: overrides.fatigue,
    soreness: overrides.soreness,
    notes: overrides.notes,
    scheduleEventId: overrides.scheduleEventId,
    exerciseEntries: overrides.exerciseEntries,
  };
}

function makeHealth(overrides = {}) {
  const { defaultHealth } = loadTs(path.join(ROOT, 'modules/fitness/health.ts'));
  return {
    ...structuredClone(defaultHealth),
    ...overrides,
    preferences: {
      ...structuredClone(defaultHealth.preferences),
      ...overrides.preferences,
    },
    recovery: overrides.recovery ? structuredClone(overrides.recovery) : [],
  };
}

test('empty workouts, zero prior week, and invalid frequency guard against NaN/Infinity', () => {
  const { summarizeTrainingWeek } = loadTs(path.join(ROOT, 'modules/fitness/index.ts'));
  const health = makeHealth({ preferences: { weeklyFrequency: 3 }, recovery: [] });
  const empty = summarizeTrainingWeek([], health, '2026-09-13');

  assertAllNumbersFinite(empty);
  assert.equal(empty.todayDate, '2026-09-13');
  assert.equal(empty.current7d.startDate, '2026-09-07');
  assert.equal(empty.current7d.endDate, '2026-09-13');
  assert.equal(empty.current7d.sessionCount, 0);
  assert.equal(empty.current7d.totalMinutes, 0);
  assert.equal(empty.current7d.activeDays, 0);
  assert.equal(empty.prior7d.startDate, '2026-08-31');
  assert.equal(empty.prior7d.endDate, '2026-09-06');
  assert.equal(empty.prior7d.sessionCount, 0);
  assert.equal(empty.prior7d.totalMinutes, 0);
  assert.equal(empty.load.minutesDelta, 0);
  assert.equal(empty.load.ratio, null);
  assert.equal(empty.load.trend, 'no_data');
  assert.deepEqual(empty.intensity, { low: 0, moderate: 0, high: 0 });
  assert.deepEqual(empty.workoutTypes, []);
  assert.deepEqual(empty.consecutiveSameType, []);
  assert.equal(empty.hasConsecutiveSameType, false);
  assert.equal(empty.recovery.hasRecords, false);
  assert.equal(empty.recovery.recordedDays, 0);
  assert.equal(empty.recovery.missingDays, 7);
  assert.equal(empty.recovery.sleep.average, null);
  assert.equal(empty.recovery.fatigue.average, null);
  assert.equal(empty.recovery.soreness.average, null);
  assert.match(empty.recovery.note, /暂无近期恢复记录/);

  // Zero prior week with non-zero current week must return null ratio (never Infinity)
  const baselineOnly = summarizeTrainingWeek(
    [makeWorkout({ id: 'w-base', date: '2026-09-12', actualDuration: 60, workoutType: '有氧', intensity: 'low' })],
    health,
    '2026-09-13',
  );
  assertAllNumbersFinite(baselineOnly);
  assert.equal(baselineOnly.current7d.totalMinutes, 60);
  assert.equal(baselineOnly.prior7d.totalMinutes, 0);
  assert.equal(baselineOnly.load.minutesDelta, 60);
  assert.equal(baselineOnly.load.ratio, null);
  assert.equal(baselineOnly.load.trend, 'baseline_missing');

  // Guard invalid/zero/NaN/Infinity weeklyFrequency cleanly
  for (const badFreq of [0, -2, Number.NaN, Number.POSITIVE_INFINITY, undefined]) {
    const guarded = summarizeTrainingWeek(
      [makeWorkout({ id: 'w-freq', date: '2026-09-10', actualDuration: 40 })],
      makeHealth({ preferences: { weeklyFrequency: badFreq } }),
      '2026-09-13',
    );
    assertAllNumbersFinite(guarded);
    assert.equal(guarded.isoWeek.targetFrequency, null);
    assert.equal(guarded.isoWeek.completionPercent, null);
    assert.equal(guarded.isoWeek.remainingSessions, null);
    assert.equal(guarded.isoWeek.cappedPercent, 0);
    assert.equal(guarded.isoWeek.status, 'unset');
  }

  // Non-actual workouts, malformed dates, future dates, zero/negative actualDuration, and duplicate IDs
  const noisy = [
    makeWorkout({ id: 'planned-1', date: '2026-09-12', status: 'planned', completed: false, duration: 60 }),
    makeWorkout({ id: 'skipped-1', date: '2026-09-12', status: 'skipped', completed: false, duration: 45, actualDuration: 0 }),
    makeWorkout({ id: 'future-1', date: '2026-09-14', status: 'completed', actualDuration: 50 }),
    makeWorkout({ id: 'bad-date', date: '2026-02-30', status: 'completed', actualDuration: 50 }),
    makeWorkout({ id: 'dup-1', date: '2026-09-10', status: 'completed', actualDuration: 25, workoutType: '上肢' }),
    makeWorkout({ id: 'dup-1', date: '2026-09-10', status: 'completed', actualDuration: 35, workoutType: '上肢' }),
    makeWorkout({ id: 'zero-actual', date: '2026-09-11', status: 'partial', duration: 45, actualDuration: 0, workoutType: '拉伸' }),
    makeWorkout({ id: 'neg-actual', date: '2026-09-12', status: 'completed', duration: 45, actualDuration: -10, workoutType: '有氧' }),
  ];
  const snapshotBefore = JSON.stringify(noisy);
  const cleaned = summarizeTrainingWeek(noisy, health, '2026-09-13');
  assertAllNumbersFinite(cleaned);
  assert.equal(JSON.stringify(noisy), snapshotBefore, 'input workouts must not be mutated');
  assert.equal(cleaned.current7d.sessionCount, 3);
  assert.equal(cleaned.current7d.totalMinutes, 35);

  const nullHealth = summarizeTrainingWeek([], null, '2026-02-30');
  assertAllNumbersFinite(nullHealth);
  assert.match(nullHealth.todayDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(nullHealth.recovery.hasRecords, false);
  assert.equal(nullHealth.isoWeek.targetFrequency, null);
});

test('acute-vs-prior 7-day load ratio, partial actualDuration, and strict 7d window boundaries', () => {
  const { summarizeTrainingWeek } = loadTs(path.join(ROOT, 'modules/fitness/training-balance.ts'));
  const health = makeHealth();
  const workouts = [
    // Outside prior 7d (today - 14d): must be excluded
    makeWorkout({ id: 'old', date: '2026-08-30', actualDuration: 90, workoutType: '有氧' }),
    // Prior 7d: [2026-08-31, 2026-09-06] -> 60 + 60 = 120 min, 2 sessions
    makeWorkout({ id: 'p1', date: '2026-08-31', actualDuration: 60, workoutType: '上肢' }),
    makeWorkout({ id: 'p2', date: '2026-09-06', duration: 60, actualDuration: undefined, workoutType: '下肢' }),
    // Current 7d: [2026-09-07, 2026-09-13] -> 60 + 30 + 90 = 180 min, 3 sessions across 2 active days
    makeWorkout({ id: 'c1', date: '2026-09-07', startTime: '08:00', actualDuration: 60, workoutType: '上肢', intensity: 'moderate' }),
    makeWorkout({ id: 'c2', date: '2026-09-07', startTime: '19:00', status: 'partial', completed: false, duration: 45, actualDuration: 30, workoutType: '有氧', intensity: 'low' }),
    makeWorkout({ id: 'c3', date: '2026-09-12', startTime: '18:00', actualDuration: 90, workoutType: '下肢', intensity: 'high' }),
  ];

  const elevated = summarizeTrainingWeek(workouts, health, '2026-09-13');
  assertAllNumbersFinite(elevated);
  assert.equal(elevated.prior7d.sessionCount, 2);
  assert.equal(elevated.prior7d.totalMinutes, 120);
  assert.equal(elevated.prior7d.activeDays, 2);
  assert.equal(elevated.current7d.sessionCount, 3);
  assert.equal(elevated.current7d.totalMinutes, 180);
  assert.equal(elevated.current7d.activeDays, 2);
  assert.equal(elevated.load.minutesDelta, 60);
  assert.equal(elevated.load.sessionCountDelta, 1);
  assert.equal(elevated.load.ratio, 1.5);
  assert.equal(elevated.load.trend, 'elevated');

  // Steady load (ratio = 0.9)
  const steady = summarizeTrainingWeek(
    [
      makeWorkout({ id: 'sp1', date: '2026-09-02', actualDuration: 100 }),
      makeWorkout({ id: 'sc1', date: '2026-09-10', actualDuration: 90 }),
    ],
    health,
    '2026-09-13',
  );
  assert.equal(steady.load.ratio, 0.9);
  assert.equal(steady.load.trend, 'steady');

  // Lighter load (ratio = 0.5)
  const lighter = summarizeTrainingWeek(
    [
      makeWorkout({ id: 'lp1', date: '2026-09-02', actualDuration: 100 }),
      makeWorkout({ id: 'lc1', date: '2026-09-10', actualDuration: 50 }),
    ],
    health,
    '2026-09-13',
  );
  assert.equal(lighter.load.ratio, 0.5);
  assert.equal(lighter.load.trend, 'lighter');

  // Paused load (current 0 vs prior > 0 -> ratio = 0)
  const paused = summarizeTrainingWeek(
    [makeWorkout({ id: 'pp1', date: '2026-09-02', actualDuration: 80 })],
    health,
    '2026-09-13',
  );
  assert.equal(paused.load.ratio, 0);
  assert.equal(paused.load.minutesDelta, -80);
  assert.equal(paused.load.trend, 'paused');
});

test('intensity distribution, workout-type balance, and consecutive same-type flags', () => {
  const { summarizeTrainingWeek } = loadTs(path.join(ROOT, 'modules/fitness/training-balance.ts'));
  const health = makeHealth();

  // Adjacent consecutive same-type ('上肢' on 09-08 & 09-09) + back-to-back non-adjacent ('下肢' on 09-10 & 09-13 with skipped in between)
  const consecutive = summarizeTrainingWeek(
    [
      makeWorkout({ id: 'a1', date: '2026-09-08', startTime: '18:00', actualDuration: 45, workoutType: '上肢', intensity: 'high' }),
      makeWorkout({ id: 'a2', date: '2026-09-09', startTime: '18:00', actualDuration: 45, workoutType: ' 上肢 ', intensity: undefined }),
      makeWorkout({ id: 'a3', date: '2026-09-10', startTime: '18:00', actualDuration: 40, workoutType: '下肢', intensity: 'moderate' }),
      makeWorkout({ id: 'skip-mid', date: '2026-09-11', status: 'skipped', completed: false, workoutType: '有氧', intensity: 'low' }),
      makeWorkout({ id: 'a4', date: '2026-09-13', startTime: '10:00', actualDuration: 50, workoutType: '下肢', intensity: 'low' }),
    ],
    health,
    '2026-09-13',
  );

  assert.deepEqual(consecutive.intensity, { low: 1, moderate: 2, high: 1 });
  assert.equal(consecutive.workoutTypes.length, 2);
  assert.equal(consecutive.workoutTypes[0].sessionCount, 2);
  assert.equal(consecutive.workoutTypes[1].sessionCount, 2);
  assert.equal(consecutive.hasConsecutiveSameType, true);
  assert.equal(consecutive.consecutiveSameType.length, 2);
  const upperAlert = consecutive.consecutiveSameType.find((item) => item.workoutType === '上肢');
  const lowerAlert = consecutive.consecutiveSameType.find((item) => item.workoutType === '下肢');
  assert.ok(upperAlert);
  assert.equal(upperAlert.count, 2);
  assert.deepEqual(upperAlert.dates, ['2026-09-08', '2026-09-09']);
  assert.equal(upperAlert.hasAdjacentDays, true);
  assert.ok(lowerAlert);
  assert.equal(lowerAlert.count, 2);
  assert.deepEqual(lowerAlert.dates, ['2026-09-10', '2026-09-13']);
  assert.equal(lowerAlert.hasAdjacentDays, false);

  // Alternating types must NOT trigger consecutive same-type flag
  const balanced = summarizeTrainingWeek(
    [
      makeWorkout({ id: 'b1', date: '2026-09-08', actualDuration: 45, workoutType: '上肢', intensity: 'moderate' }),
      makeWorkout({ id: 'b2', date: '2026-09-09', actualDuration: 40, workoutType: '下肢', intensity: 'high' }),
      makeWorkout({ id: 'b3', date: '2026-09-10', actualDuration: 30, workoutType: '有氧', intensity: 'low' }),
      makeWorkout({ id: 'b4', date: '2026-09-11', actualDuration: 45, workoutType: '上肢', intensity: 'moderate' }),
    ],
    health,
    '2026-09-13',
  );
  assert.equal(balanced.hasConsecutiveSameType, false);
  assert.deepEqual(balanced.consecutiveSameType, []);

  // Unclassified sessions must not produce false same-type alerts
  const unclassified = summarizeTrainingWeek(
    [
      makeWorkout({ id: 'u1', date: '2026-09-08', actualDuration: 30, workoutType: '' }),
      makeWorkout({ id: 'u2', date: '2026-09-09', actualDuration: 30, workoutType: undefined }),
    ],
    health,
    '2026-09-13',
  );
  assert.equal(unclassified.hasConsecutiveSameType, false);
  assert.equal(unclassified.workoutTypes[0].type, '未分类');
});

test('recovery averages over recorded days only and preserves strict missing-data neutrality', () => {
  const { summarizeTrainingWeek } = loadTs(path.join(ROOT, 'modules/fitness/training-balance.ts'));

  // Even when workouts carry fatigue, missing health.recovery stays strictly neutral
  const missing = summarizeTrainingWeek(
    [makeWorkout({ id: 'wf', date: '2026-09-12', actualDuration: 45, fatigue: 5, soreness: 5 })],
    makeHealth({ recovery: [] }),
    '2026-09-13',
  );
  assert.equal(missing.recovery.hasRecords, false);
  assert.equal(missing.recovery.recordedDays, 0);
  assert.equal(missing.recovery.missingDays, 7);
  assert.equal(missing.recovery.sleep.average, null);
  assert.equal(missing.recovery.fatigue.average, null);
  assert.equal(missing.recovery.soreness.average, null);
  assert.match(missing.recovery.note, /暂无近期恢复记录/);
  assert.doesNotMatch(missing.recovery.note, /诊断|疾病|过劳症|高风险/);

  // Recorded days only averaging: ignores out-of-window, empty entries, invalid bounds; deduplicates same date
  const partial = summarizeTrainingWeek(
    [],
    makeHealth({
      recovery: [
        { date: '2026-09-06', sleep: 3, fatigue: 5, soreness: 5 }, // out of 7d window
        { date: '2026-09-08', sleep: 6, fatigue: 4 }, // overwritten by later entry on same date
        { date: '2026-09-08', sleep: 7, fatigue: 2 },
        { date: '2026-09-10', sleep: 8, fatigue: 4, soreness: 3 },
        { date: '2026-09-11' }, // no metrics recorded
        { date: '2026-09-12', sleep: 30, fatigue: 9, soreness: 0 }, // out-of-range invalid values ignored
      ],
    }),
    '2026-09-13',
  );

  assertAllNumbersFinite(partial);
  assert.equal(partial.recovery.hasRecords, true);
  assert.equal(partial.recovery.recordedDays, 2);
  assert.equal(partial.recovery.missingDays, 5);
  assert.deepEqual(partial.recovery.sleep, { average: 7.5, recordedDays: 2 });
  assert.deepEqual(partial.recovery.fatigue, { average: 3, recordedDays: 2 });
  assert.deepEqual(partial.recovery.soreness, { average: 3, recordedDays: 1 });
  assert.match(partial.recovery.note, /已记录的 2 天/);
  assert.match(partial.recovery.note, /不构成医疗建议|非医疗建议/);
});

test('ISO-week (Monday-Sunday) frequency pacing across week, month, year, and leap-year boundaries', () => {
  const { summarizeTrainingWeek } = loadTs(path.join(ROOT, 'modules/fitness/training-balance.ts'));

  // Monday 2026-09-07: Sunday 2026-09-06 is in rolling 7d, NOT in current ISO week
  const monday = summarizeTrainingWeek(
    [makeWorkout({ id: 'sun-prev', date: '2026-09-06', actualDuration: 45 })],
    makeHealth({ preferences: { weeklyFrequency: 3 } }),
    '2026-09-07',
  );
  assert.equal(monday.current7d.sessionCount, 1);
  assert.equal(monday.isoWeek.weekStart, '2026-09-07');
  assert.equal(monday.isoWeek.weekEnd, '2026-09-13');
  assert.equal(monday.isoWeek.dayOfWeek, 1);
  assert.equal(monday.isoWeek.sessionCount, 0);
  assert.equal(monday.isoWeek.remainingSessions, 3);
  assert.equal(monday.isoWeek.completionPercent, 0);
  assert.equal(monday.isoWeek.status, 'on_track');

  // Sunday 2026-09-13: Mon + Sun both belong to ISO week 2026-09-07..2026-09-13
  const sundayBehind = summarizeTrainingWeek(
    [
      makeWorkout({ id: 'mon', date: '2026-09-07', actualDuration: 45 }),
      makeWorkout({ id: 'sun', date: '2026-09-13', actualDuration: 45 }),
    ],
    makeHealth({ preferences: { weeklyFrequency: 3 } }),
    '2026-09-13',
  );
  assert.equal(sundayBehind.isoWeek.weekStart, '2026-09-07');
  assert.equal(sundayBehind.isoWeek.weekEnd, '2026-09-13');
  assert.equal(sundayBehind.isoWeek.dayOfWeek, 7);
  assert.equal(sundayBehind.isoWeek.sessionCount, 2);
  assert.equal(sundayBehind.isoWeek.remainingSessions, 1);
  assert.equal(sundayBehind.isoWeek.completionPercent, 67);
  assert.equal(sundayBehind.isoWeek.status, 'behind');

  const sundayMet = summarizeTrainingWeek(
    [
      makeWorkout({ id: 'mon', date: '2026-09-07', actualDuration: 45 }),
      makeWorkout({ id: 'wed', date: '2026-09-09', actualDuration: 45 }),
      makeWorkout({ id: 'sun', date: '2026-09-13', actualDuration: 45 }),
    ],
    makeHealth({ preferences: { weeklyFrequency: 2 } }),
    '2026-09-13',
  );
  assert.equal(sundayMet.isoWeek.sessionCount, 3);
  assert.equal(sundayMet.isoWeek.remainingSessions, 0);
  assert.equal(sundayMet.isoWeek.completionPercent, 150);
  assert.equal(sundayMet.isoWeek.cappedPercent, 100);
  assert.equal(sundayMet.isoWeek.status, 'met');

  // Cross-year ISO week: Thursday 2026-01-01 belongs to Mon 2025-12-29 .. Sun 2026-01-04
  const crossYear = summarizeTrainingWeek(
    [
      makeWorkout({ id: 'prev-sun', date: '2025-12-28', actualDuration: 40 }),
      makeWorkout({ id: 'mon-ny', date: '2025-12-29', actualDuration: 40 }),
      makeWorkout({ id: 'thu-ny', date: '2026-01-01', actualDuration: 40 }),
    ],
    makeHealth({ preferences: { weeklyFrequency: 3 } }),
    '2026-01-01',
  );
  assert.equal(crossYear.isoWeek.weekStart, '2025-12-29');
  assert.equal(crossYear.isoWeek.weekEnd, '2026-01-04');
  assert.equal(crossYear.isoWeek.sessionCount, 2);
  assert.equal(crossYear.current7d.sessionCount, 3);

  // Leap year ISO week: Friday 2024-03-01 belongs to Mon 2024-02-26 .. Sun 2024-03-03
  const leapYear = summarizeTrainingWeek(
    [makeWorkout({ id: 'leap', date: '2024-02-29', actualDuration: 50 })],
    makeHealth({ preferences: { weeklyFrequency: 3 } }),
    '2024-03-01',
  );
  assert.equal(leapYear.isoWeek.weekStart, '2024-02-26');
  assert.equal(leapYear.isoWeek.weekEnd, '2024-03-03');
  assert.equal(leapYear.isoWeek.sessionCount, 1);
});

test('formatTrainingWeekMarkdown produces clean, ID-free, path-free, NaN-free Markdown', () => {
  const { summarizeTrainingWeek, formatTrainingWeekMarkdown } = loadTs(
    path.join(ROOT, 'modules/fitness/index.ts'),
  );
  const summary = summarizeTrainingWeek(
    [
      makeWorkout({
        id: 'workout-secret-id-999',
        scheduleEventId: 'event-private-888',
        title: 'PRIVATE_SENSITIVE_TITLE',
        notes: 'See /Users/alice/private/plan.pdf and C:\\secret\\log.txt',
        date: '2026-09-08',
        actualDuration: 45,
        workoutType: '上肢',
        intensity: 'high',
      }),
      makeWorkout({
        id: 'workout-secret-id-1000',
        date: '2026-09-09',
        actualDuration: 45,
        workoutType: '上肢',
        intensity: 'moderate',
      }),
      makeWorkout({
        id: 'workout-prior-777',
        date: '2026-09-02',
        actualDuration: 60,
        workoutType: '下肢',
        intensity: 'moderate',
      }),
    ],
    makeHealth({
      preferences: { weeklyFrequency: 3 },
      recovery: [
        { date: '2026-09-08', sleep: 7.5, fatigue: 2, soreness: 3 },
        { date: '2026-09-09', sleep: 8.0, fatigue: 3 },
      ],
    }),
    '2026-09-13',
  );

  const md = formatTrainingWeekMarkdown(summary);
  assert.match(md, /^# 周度训练均衡与恢复概览/);
  assert.match(md, /90 分钟/);
  assert.match(md, /60 分钟/);
  assert.match(md, /1\.50×/);
  assert.match(md, /上肢/);
  assert.match(md, /连续 2 次/);
  assert.match(md, /7\.8 小时|7\.75 小时/);
  assert.match(md, /不构成医疗建议|非医疗建议/);
  for (const forbidden of [
    'workout-secret-id-999',
    'workout-secret-id-1000',
    'event-private-888',
    'PRIVATE_SENSITIVE_TITLE',
    '/Users/alice',
    'C:\\secret',
    'NaN',
    'Infinity',
    'undefined',
    'null',
  ]) {
    assert.ok(!md.includes(forbidden), `Markdown must not leak "${forbidden}"`);
  }

  // Empty summary markdown also contains zero NaN/null and neutral missing-recovery wording
  const emptyMd = formatTrainingWeekMarkdown(
    summarizeTrainingWeek([], makeHealth({ preferences: { weeklyFrequency: 0 }, recovery: [] }), '2026-09-13'),
  );
  assert.match(emptyMd, /暂无近期恢复记录/);
  for (const forbidden of ['NaN', 'Infinity', 'undefined', 'null']) {
    assert.ok(!emptyMd.includes(forbidden), `Empty Markdown must not contain "${forbidden}"`);
  }
});

test('purity checks: zero DOM/CSS/Node imports in training-balance.ts, zero CSS in health-panel.tsx, semantic tokens in styles.css', () => {
  const balanceSource = fs.readFileSync(path.join(ROOT, 'modules/fitness/training-balance.ts'), 'utf8');
  assert.doesNotMatch(balanceSource, /\b(window|document|localStorage|sessionStorage|navigator)\b/);
  assert.doesNotMatch(balanceSource, /from\s+['"]node:/);
  assert.doesNotMatch(balanceSource, /\.css['"]/);

  const panelSource = fs.readFileSync(path.join(ROOT, 'modules/fitness/health-panel.tsx'), 'utf8');
  assert.doesNotMatch(panelSource, /import\s+[^;]*\.css['"]/);

  const cssSource = fs.readFileSync(path.join(ROOT, 'modules/fitness/styles.css'), 'utf8');
  assert.doesNotMatch(cssSource, /#[0-9a-fA-F]{3,8}\b|rgba?\s*\(/, 'styles.css must use semantic var(--color-*) tokens only');
});

test('SSR rendering of HealthPanel overview tab renders weekly balance overview and empty/neutral fallback', () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const { HealthPanel } = loadTs(path.join(ROOT, 'modules/fitness/health-panel.tsx'));
  const now = new Date('2026-09-13T10:00:00+08:00');
  const base = { calories: 2000, protein: 110, carbs: 240, fat: 65 };
  const profile = { age: '22', goal: 'maintain', activity: '1.2', eligible: true };
  const noop = async () => {};

  const populatedHtml = renderToStaticMarkup(
    React.createElement(HealthPanel, {
      input: {
        now,
        blocks: [],
        meals: [],
        base,
        profile,
        workouts: [
          makeWorkout({ id: 's1', date: '2026-09-02', actualDuration: 60, workoutType: '下肢', intensity: 'moderate' }),
          makeWorkout({ id: 's2', date: '2026-09-08', actualDuration: 45, workoutType: '上肢', intensity: 'high' }),
          makeWorkout({ id: 's3', date: '2026-09-09', actualDuration: 45, workoutType: '上肢', intensity: 'moderate' }),
        ],
        health: makeHealth({
          preferences: { weeklyFrequency: 3 },
          recovery: [
            { date: '2026-09-08', sleep: 7.5, fatigue: 2, soreness: 2 },
            { date: '2026-09-09', sleep: 7.5, fatigue: 3 },
          ],
        }),
      },
      onSave: async () => true,
      onRecordSave: noop,
      onRecordDelete: noop,
      onHealth: noop,
      onMeal: () => {},
    }),
  );

  assert.match(populatedHtml, /本周训练均衡与恢复概览/);
  assert.match(populatedHtml, /1\.50×/);
  assert.match(populatedHtml, /<progress\b/);
  assert.match(populatedHtml, /上肢/);
  assert.match(populatedHtml, /连续 2 次/);
  assert.match(populatedHtml, /7\.5/);
  assert.match(populatedHtml, /复制本周训练报告 \(Markdown\)/);
  assert.match(populatedHtml, /<textarea[^>]*readonly/i);
  assert.doesNotMatch(populatedHtml, /\bNaN\b|\bInfinity\b/);

  const emptyHtml = renderToStaticMarkup(
    React.createElement(HealthPanel, {
      input: {
        now,
        blocks: [],
        meals: [],
        base,
        profile,
        workouts: [],
        health: makeHealth({ preferences: { weeklyFrequency: 0 }, recovery: [] }),
      },
      onSave: async () => true,
      onRecordSave: noop,
      onRecordDelete: noop,
      onHealth: noop,
      onMeal: () => {},
    }),
  );

  assert.match(emptyHtml, /本周训练均衡与恢复概览/);
  assert.match(emptyHtml, /暂无近期恢复记录/);
  assert.match(emptyHtml, /<progress\b/);
  assert.match(emptyHtml, /复制本周训练报告 \(Markdown\)/);
  assert.match(emptyHtml, /<textarea[^>]*readonly/i);
  assert.doesNotMatch(emptyHtml, /\bNaN\b|\bInfinity\b/);

  // Opening a planned workout starts in the training tab and must NOT leak the overview balance panel
  const planned = makeWorkout({ id: 'plan-1', date: '2026-09-13', status: 'planned', completed: false });
  const trainingTabHtml = renderToStaticMarkup(
    React.createElement(HealthPanel, {
      input: {
        now,
        blocks: [],
        meals: [],
        base,
        profile,
        workouts: [planned],
        health: makeHealth(),
      },
      initialWorkoutId: 'plan-1',
      onSave: async () => true,
      onRecordSave: noop,
      onRecordDelete: noop,
      onHealth: noop,
      onMeal: () => {},
    }),
  );
  assert.doesNotMatch(trainingTabHtml, /本周训练均衡与恢复概览/);
});
