const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const modulesDir = path.resolve(__dirname, '../modules/personal-tools');
const loadedModules = new Map();

function loadTs(filePath) {
  const resolved = path.resolve(filePath);
  if (loadedModules.has(resolved)) return loadedModules.get(resolved);
  const source = fs.readFileSync(resolved, 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  const localRequire = (specifier) => {
    if (specifier.startsWith('.')) {
      const target = path.resolve(path.dirname(resolved), specifier);
      if (specifier.endsWith('.mjs')) return require(target);
      if (fs.existsSync(target + '.ts')) return loadTs(target + '.ts');
      return require(target);
    }
    return require(specifier);
  };
  vm.runInThisContext(`(function(exports, require) {${transpiled}\n})`, { filename: resolved })(exports, localRequire);
  loadedModules.set(resolved, exports);
  return exports;
}

const shuffle = loadTs(path.join(modulesDir, 'picker-shuffle.ts'));
const insights = loadTs(path.join(modulesDir, 'milestone-insights.ts'));
const importantDates = loadTs(path.join(modulesDir, 'important-dates.ts'));

function createSeededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

test('shuffleOptions is deterministic with seeded random and never mutates input', () => {
  const input = Object.freeze(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']);
  const first = shuffle.shuffleOptions(input, createSeededRandom(42));
  const second = shuffle.shuffleOptions(input, createSeededRandom(42));
  const different = shuffle.shuffleOptions(input, createSeededRandom(99));

  assert.notEqual(first, input);
  assert.deepEqual(first, second);
  assert.notDeepEqual(first, different);
  const sortLex = (left, right) => left.localeCompare(right);
  assert.deepEqual([...first].sort(sortLex), [...input].sort(sortLex));
  assert.deepEqual(input, ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']);

  const empty = Object.freeze([]);
  const emptyOut = shuffle.shuffleOptions(empty, createSeededRandom(1));
  assert.notEqual(emptyOut, empty);
  assert.deepEqual(emptyOut, []);

  const single = Object.freeze(['only']);
  const singleOut = shuffle.shuffleOptions(single, createSeededRandom(1));
  assert.notEqual(singleOut, single);
  assert.deepEqual(singleOut, ['only']);

  // Out-of-range random outputs are clamped safely instead of reading undefined indices.
  for (const extreme of [() => 0, () => 0.9999999, () => 1, () => -0.5, () => Number.NaN]) {
    const out = shuffle.shuffleOptions(input, extreme);
    assert.equal(out.length, input.length);
    assert.deepEqual([...out].sort(sortLex), [...input].sort(sortLex));
  }
});

test('drawMultiple draws distinct options in order and enforces integer boundaries', () => {
  const input = Object.freeze(['甲', '乙', '丙', '丁', '戊', '己']);
  const first = shuffle.drawMultiple(input, 3, createSeededRandom(7));
  const second = shuffle.drawMultiple(input, 3, createSeededRandom(7));

  assert.deepEqual(first, second);
  assert.equal(first.length, 3);
  assert.equal(new Set(first).size, 3);
  for (const item of first) assert.ok(input.includes(item));

  const full = shuffle.drawMultiple(input, input.length, createSeededRandom(13));
  assert.deepEqual(full, shuffle.shuffleOptions(input, createSeededRandom(13)));
  assert.deepEqual(shuffle.drawMultiple(['唯一项'], 1, createSeededRandom(1)), ['唯一项']);

  for (const invalidCount of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, input.length + 1]) {
    assert.throws(() => shuffle.drawMultiple(input, invalidCount, createSeededRandom(7)), RangeError);
  }
  assert.throws(() => shuffle.drawMultiple([], 1, createSeededRandom(7)), RangeError);
});

test('splitIntoGroups distributes evenly with size difference at most 1 and validates bounds', () => {
  const ten = Object.freeze(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
  const groupsA = shuffle.splitIntoGroups(ten, 3, createSeededRandom(2026));
  const groupsB = shuffle.splitIntoGroups(ten, 3, createSeededRandom(2026));

  assert.deepEqual(groupsA, groupsB);
  assert.deepEqual(groupsA.map(group => group.length), [4, 3, 3]);
  assert.deepEqual(groupsA.flat().sort((a, b) => Number(a) - Number(b)), [...ten]);

  const fiveIntoThree = shuffle.splitIntoGroups(['A', 'B', 'C', 'D', 'E'], 3, createSeededRandom(5));
  assert.deepEqual(fiveIntoThree.map(group => group.length), [2, 2, 1]);

  const sixIntoThree = shuffle.splitIntoGroups(['A', 'B', 'C', 'D', 'E', 'F'], 3, createSeededRandom(5));
  assert.deepEqual(sixIntoThree.map(group => group.length), [2, 2, 2]);

  const twoIntoTwo = shuffle.splitIntoGroups(['A', 'B'], 2, createSeededRandom(5));
  assert.deepEqual(twoIntoTwo.map(group => group.length), [1, 1]);

  for (const invalidGroups of [0, 1, -2, 2.5, Number.NaN, Number.POSITIVE_INFINITY, ten.length + 1]) {
    assert.throws(() => shuffle.splitIntoGroups(ten, invalidGroups, createSeededRandom(1)), RangeError);
  }
  assert.throws(() => shuffle.splitIntoGroups(['only'], 2, createSeededRandom(1)), RangeError);
  assert.throws(() => shuffle.splitIntoGroups([], 2, createSeededRandom(1)), RangeError);
});

test('formatShuffleResult formats order, multi-draw, and groups cleanly', () => {
  assert.equal(
    shuffle.formatShuffleResult('order', '演讲顺序', ['甲', '乙', '丙']),
    '演讲顺序 · 顺序抽签\n1. 甲\n2. 乙\n3. 丙',
  );
  assert.equal(
    shuffle.formatShuffleResult('multi', '值日抽签', ['乙', '丁']),
    '值日抽签 · 多选抽取（2 项）\n1. 乙\n2. 丁',
  );
  assert.equal(
    shuffle.formatShuffleResult('groups', '实验分组', [['A', 'B', 'C'], ['D', 'E']]),
    '实验分组 · 随机分组（2 组）\n第 1 组：A、B、C\n第 2 组：D、E',
  );
  assert.equal(
    shuffle.formatShuffleResult('order', '   ', ['A']),
    '随机抽取 · 顺序抽签\n1. A',
  );
  assert.equal(shuffle.formatShuffleResult('groups', '空分组', []), '空分组 · 随机分组');
});

test('milestoneInsight handles past dates and exact 100-day boundaries using UTC math', () => {
  // 128 days elapsed: 2026-07-23 -> 2026-11-28; 200th day is 2027-02-08 (72 days later).
  const past = insights.milestoneInsight({ date: '2026-07-23', annual: false }, '2026-11-28');
  assert.deepEqual(past, {
    isToday: false,
    elapsedDays: 128,
    daysUntil: null,
    nextHundredDay: { milestone: 200, daysUntil: 72, targetDate: '2027-02-08' },
    nextAnniversaryNumber: null,
    nextAnniversaryDate: null,
  });
  assert.deepEqual(insights.formatMilestoneInsightChips(past), ['已过 128 天 · 距第 200 天还有 72 天']);

  // Exact 100-day boundary: elapsedDays === 100 advances strictly to 200.
  const day99 = insights.milestoneInsight({ date: '2026-01-01', annual: false }, '2026-04-10');
  assert.deepEqual(day99.nextHundredDay, { milestone: 100, daysUntil: 1, targetDate: '2026-04-11' });

  const day100 = insights.milestoneInsight({ date: '2026-01-01', annual: false }, '2026-04-11');
  assert.equal(day100.elapsedDays, 100);
  assert.deepEqual(day100.nextHundredDay, { milestone: 200, daysUntil: 100, targetDate: '2026-07-20' });

  const day101 = insights.milestoneInsight({ date: '2026-01-01', annual: false }, '2026-04-12');
  assert.equal(day101.elapsedDays, 101);
  assert.deepEqual(day101.nextHundredDay, { milestone: 200, daysUntil: 99, targetDate: '2026-07-20' });

  // Leap-year UTC shift: 2024-01-01 + 100 days = 2024-04-10, + 200 days = 2024-07-19.
  const leap100 = insights.milestoneInsight({ date: '2024-01-01', annual: false }, '2024-04-10');
  assert.equal(leap100.elapsedDays, 100);
  assert.deepEqual(leap100.nextHundredDay, { milestone: 200, daysUntil: 100, targetDate: '2024-07-19' });
});

test('milestoneInsight handles today without negative zero and never fabricates negative elapsedDays for future dates', () => {
  const todayOnce = insights.milestoneInsight({ date: '2026-01-01', annual: false }, '2026-01-01');
  assert.equal(Object.is(todayOnce.elapsedDays, 0), true);
  assert.deepEqual(todayOnce, {
    isToday: true,
    elapsedDays: 0,
    daysUntil: 0,
    nextHundredDay: { milestone: 100, daysUntil: 100, targetDate: '2026-04-11' },
    nextAnniversaryNumber: null,
    nextAnniversaryDate: null,
  });
  assert.deepEqual(insights.formatMilestoneInsightChips(todayOnce), ['就在今天 · 距第 100 天还有 100 天']);

  const todayAnnual = insights.milestoneInsight({ date: '2024-02-29', repeat: 'annual' }, '2024-02-29');
  assert.equal(todayAnnual.isToday, true);
  assert.equal(todayAnnual.elapsedDays, 0);
  assert.equal(todayAnnual.nextAnniversaryNumber, 1);
  assert.equal(todayAnnual.nextAnniversaryDate, '2025-02-28');
  assert.deepEqual(insights.formatMilestoneInsightChips(todayAnnual), [
    '就在今天 · 距第 100 天还有 100 天',
    '下次将满 1 周年',
  ]);

  const futureOnce = insights.milestoneInsight({ date: '2027-01-10', annual: false }, '2026-11-28');
  assert.deepEqual(futureOnce, {
    isToday: false,
    elapsedDays: null,
    daysUntil: 43,
    nextHundredDay: null,
    nextAnniversaryNumber: null,
    nextAnniversaryDate: null,
  });
  assert.deepEqual(insights.formatMilestoneInsightChips(futureOnce), []);

  const futureAnnual = insights.milestoneInsight({ date: '2027-05-01', annual: true }, '2026-11-28');
  assert.equal(futureAnnual.elapsedDays, null);
  assert.equal(futureAnnual.nextHundredDay, null);
  assert.equal(futureAnnual.daysUntil, 154);
  assert.equal(futureAnnual.nextAnniversaryNumber, null);
  assert.equal(futureAnnual.nextAnniversaryDate, null);
});

test('milestoneInsight returns null for invalid date strings', () => {
  for (const badDate of ['', 'invalid', '2026-02-29', '2026-04-31', '2026-13-01', '2026-1-1', '2026-01-01T00:00:00Z']) {
    assert.equal(insights.milestoneInsight({ date: badDate, annual: false }, '2026-11-28'), null);
    assert.equal(insights.milestoneInsight({ date: '2026-01-01', annual: false }, badDate), null);
  }
  assert.equal(insights.milestoneInsight(null, '2026-11-28'), null);
  assert.equal(insights.milestoneInsight(undefined, '2026-11-28'), null);
});

test('milestoneInsight handles annual anniversaries and Feb 29 leap/non-leap consistently with important-dates.ts', () => {
  const regular = insights.milestoneInsight({ date: '2024-03-15', annual: true }, '2026-11-28');
  assert.equal(regular.nextAnniversaryNumber, 3);
  assert.equal(regular.nextAnniversaryDate, '2027-03-15');
  assert.equal(regular.nextAnniversaryDate, importantDates.occurrence({ id: 'r', title: 'r', date: '2024-03-15', annual: true }, '2026-11-28'));
  assert.ok(insights.formatMilestoneInsightChips(regular).includes('下次将满 3 周年'));

  const onAnniversary = insights.milestoneInsight({ date: '2023-06-01', repeat: 'annual' }, '2026-06-01');
  assert.equal(onAnniversary.isToday, false);
  assert.equal(onAnniversary.daysUntil, 0);
  assert.equal(onAnniversary.nextAnniversaryNumber, 3);
  assert.equal(onAnniversary.nextAnniversaryDate, '2026-06-01');
  assert.ok(insights.formatMilestoneInsightChips(onAnniversary).includes('今天满 3 周年'));

  const sameYearPast = insights.milestoneInsight({ date: '2026-01-15', annual: true }, '2026-06-01');
  assert.equal(sameYearPast.nextAnniversaryNumber, 1);
  assert.equal(sameYearPast.nextAnniversaryDate, '2027-01-15');

  const feb29Item = { id: 'leap', title: '闰日纪念', date: '2024-02-29', annual: true };
  const cases = [
    { today: '2025-02-27', expectedNumber: 1, expectedDate: '2025-02-28', expectedDaysUntil: 1 },
    { today: '2025-02-28', expectedNumber: 1, expectedDate: '2025-02-28', expectedDaysUntil: 0 },
    { today: '2025-03-01', expectedNumber: 2, expectedDate: '2026-02-28', expectedDaysUntil: 364 },
    { today: '2027-03-01', expectedNumber: 4, expectedDate: '2028-02-29', expectedDaysUntil: 365 },
    { today: '2028-02-28', expectedNumber: 4, expectedDate: '2028-02-29', expectedDaysUntil: 1 },
    { today: '2028-02-29', expectedNumber: 4, expectedDate: '2028-02-29', expectedDaysUntil: 0 },
    { today: '2028-03-01', expectedNumber: 5, expectedDate: '2029-02-28', expectedDaysUntil: 364 },
  ];
  for (const scenario of cases) {
    const result = insights.milestoneInsight(feb29Item, scenario.today);
    assert.equal(result.nextAnniversaryNumber, scenario.expectedNumber, `anniversary number on ${scenario.today}`);
    assert.equal(result.nextAnniversaryDate, scenario.expectedDate, `anniversary date on ${scenario.today}`);
    assert.equal(result.daysUntil, scenario.expectedDaysUntil, `daysUntil on ${scenario.today}`);
    assert.equal(
      result.nextAnniversaryDate,
      importantDates.occurrence(feb29Item, scenario.today),
      `matches occurrence() on ${scenario.today}`,
    );
  }
});
