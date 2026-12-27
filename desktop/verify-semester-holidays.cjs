/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const moduleCache = new Map();

function loadTs(filename) {
  const fullPath = path.resolve(filename);
  if (moduleCache.has(fullPath)) return moduleCache.get(fullPath).exports;
  const loadedModule = { exports: {} };
  moduleCache.set(fullPath, loadedModule);
  const source = ts.transpileModule(fs.readFileSync(fullPath, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  vm.runInThisContext(`(function(exports, require, module) {\n${source}\n})`, {
    filename: fullPath,
  })(
    loadedModule.exports,
    (specifier) => {
      if (!specifier.startsWith('.')) return require(specifier);
      const base = path.resolve(path.dirname(fullPath), specifier);
      if (/\.(?:mjs|cjs|json)$/.test(base)) return require(base);
      for (const candidate of [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        path.join(base, 'index.ts'),
      ]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return /\.(?:tsx?)$/.test(candidate)
            ? loadTs(candidate)
            : require(candidate);
        }
      }
      return require(base);
    },
    loadedModule,
  );
  return loadedModule.exports;
}

const calendarIndex = loadTs(path.join(root, 'modules/calendar/index.ts'));
const {
  summarizeSemesterProgress,
  analyzeUpcomingHolidays,
  formatSemesterHolidayMarkdown,
} = calendarIndex;

const syntheticCourses = [
  {
    id: 'syn-course-optics-01',
    name: '合成光学原理',
    day: 5, // 周五 -> Week 4: 2026-09-25 (中秋节), Week 5: 2026-10-02 (国庆节)
    row: 1,
    span: 1,
    time: '08:30–10:05',
    activeWeeks: [1, 2, 3, 4, 5, 6],
    semesterStart: '2026-08-31',
  },
  {
    id: 'syn-course-circuits-02',
    name: '合成电路实验',
    day: 4, // 周四 -> Week 5: 2026-10-01 (国庆节)
    row: 3,
    span: 1,
    time: '14:30–16:05',
    activeWeeks: [4, 5, 6],
    semesterStart: '2026-08-31',
  },
  {
    id: 'syn-course-seminar-03',
    name: '合成研讨课',
    day: 1, // 周一 -> Week 6: 2026-10-05 (国庆节)
    row: 2,
    span: 1,
    time: '10:20–11:55',
    activeWeeks: [5, 6],
    semesterStart: '2026-08-31',
  },
];

const syntheticAnnotations = [
  {
    id: 'ann-holiday-national-01',
    kind: 'holiday',
    title: '国庆部分放假',
    date: '2026-10-01',
    endDate: '2026-10-02',
    courseIds: ['syn-course-optics-01'],
    status: 'active',
  },
  {
    id: 'ann-holiday-revoked-02',
    kind: 'holiday',
    title: '已撤销的中秋标注',
    date: '2026-09-25',
    endDate: '2026-09-27',
    courseIds: [],
    status: 'revoked',
  },
];

function assertNoNaN(record) {
  for (const [key, value] of Object.entries(record)) {
    if (typeof value === 'number') {
      assert.equal(
        Number.isFinite(value),
        true,
        `${key} must be finite, got ${value}`,
      );
    }
  }
}

test('summarizeSemesterProgress handles before, active, completed, invalid dates, and 0-weeks without NaN', () => {
  const before = summarizeSemesterProgress('2026-08-21', 18, '2026-08-31');
  assertNoNaN(before);
  assert.equal(before.phase, 'before');
  assert.equal(before.currentWeek, 0);
  assert.equal(before.daysUntilStart, 10);
  assert.equal(before.elapsedDays, 0);
  assert.equal(before.remainingDays, 126);
  assert.equal(before.remainingWeeks, 18);
  assert.equal(before.semesterEnd, '2027-01-03');
  assert.equal(before.percent, 0);

  const firstDay = summarizeSemesterProgress('2026-08-31', 18, '2026-08-31');
  assertNoNaN(firstDay);
  assert.equal(firstDay.phase, 'active');
  assert.equal(firstDay.currentWeek, 1);
  assert.equal(firstDay.dayOfWeek, 1);
  assert.equal(firstDay.elapsedDays, 1);
  assert.equal(firstDay.remainingDays, 125);
  assert.equal(firstDay.remainingWeeks, 17);
  assert.ok(firstDay.percent >= 0 && firstDay.percent <= 100);

  const midpoint = summarizeSemesterProgress('2026-11-01', 18, '2026-08-31');
  assertNoNaN(midpoint);
  assert.equal(midpoint.phase, 'active');
  assert.equal(midpoint.currentWeek, 9);
  assert.equal(midpoint.dayOfWeek, 7);
  assert.equal(midpoint.elapsedDays, 63);
  assert.equal(midpoint.remainingDays, 63);
  assert.equal(midpoint.remainingWeeks, 9);
  assert.equal(midpoint.percent, 50);

  const lastDay = summarizeSemesterProgress('2027-01-03', 18, '2026-08-31');
  assertNoNaN(lastDay);
  assert.equal(lastDay.phase, 'active');
  assert.equal(lastDay.currentWeek, 18);
  assert.equal(lastDay.remainingDays, 0);
  assert.equal(lastDay.remainingWeeks, 0);
  assert.equal(lastDay.percent, 100);

  const completed = summarizeSemesterProgress('2027-01-10', 18, '2026-08-31');
  assertNoNaN(completed);
  assert.equal(completed.phase, 'completed');
  assert.equal(completed.currentWeek, 18);
  assert.equal(completed.remainingDays, 0);
  assert.equal(completed.remainingWeeks, 0);
  assert.equal(completed.percent, 100);

  for (const invalidCase of [
    summarizeSemesterProgress('2026-09-10', 0, '2026-08-31'),
    summarizeSemesterProgress('2026-09-10', -4, '2026-08-31'),
    summarizeSemesterProgress('2026-09-10', Number.NaN, '2026-08-31'),
    summarizeSemesterProgress(
      '2026-09-10',
      Number.POSITIVE_INFINITY,
      '2026-08-31',
    ),
    summarizeSemesterProgress('2026-09-10', 16.5, '2026-08-31'),
    summarizeSemesterProgress('2026-02-30', 18, '2026-08-31'),
    summarizeSemesterProgress('2026-09-10T12:00:00Z', 18, '2026-08-31'),
    summarizeSemesterProgress('2026-09-10', 18, '2026-04-31'),
    summarizeSemesterProgress('', 18, ''),
  ]) {
    assertNoNaN(invalidCase);
    assert.equal(invalidCase.phase, 'unconfigured');
    assert.equal(invalidCase.percent, 0);
    assert.equal(invalidCase.currentWeek, 0);
    assert.equal(invalidCase.remainingDays, 0);
    assert.equal(invalidCase.remainingWeeks, 0);
  }
});

test('analyzeUpcomingHolidays detects active and upcoming holidays, affected courses, annotation counts, ±7d make-up workdays, and never mutates inputs', () => {
  const coursesBefore = JSON.stringify(syntheticCourses);
  const annotationsBefore = JSON.stringify(syntheticAnnotations);

  // Mid-autumn in progress on 2026-09-26, National Day upcoming in 5 days.
  const holidays = analyzeUpcomingHolidays(
    '2026-09-26',
    syntheticCourses,
    syntheticAnnotations,
    '2026-08-31',
    18,
  );

  assert.equal(
    JSON.stringify(syntheticCourses),
    coursesBefore,
    'courses must never be mutated',
  );
  assert.equal(
    JSON.stringify(syntheticAnnotations),
    annotationsBefore,
    'annotations must never be mutated',
  );

  assert.deepEqual(
    holidays.map((item) => item.name),
    ['中秋节', '国庆节'],
  );

  const midAutumn = holidays[0];
  assert.equal(midAutumn.status, 'active');
  assert.equal(midAutumn.countdownDays, 0);
  assert.equal(midAutumn.durationDays, 3);
  assert.equal(midAutumn.inSemester, true);
  // 2026-09-25 (Week 4 Fri): syn-course-optics-01; revoked annotation must NOT count.
  assert.equal(midAutumn.affectedCourseCount, 1);
  assert.equal(midAutumn.annotatedCourseCount, 0);
  assert.equal(midAutumn.unannotatedCourseCount, 1);
  assert.deepEqual(
    midAutumn.makeupWorkdays.map((item) => item.date),
    ['2026-09-20'],
  );
  assert.equal(midAutumn.makeupWorkdays[0].label, '调休上班');
  assert.equal(midAutumn.makeupWorkdays[0].weekdayLabel, '周日');
  assert.equal(midAutumn.makeupWorkdays[0].relation, 'before');

  const nationalDay = holidays[1];
  assert.equal(nationalDay.status, 'upcoming');
  assert.equal(nationalDay.countdownDays, 5);
  assert.equal(nationalDay.durationDays, 7);
  assert.equal(nationalDay.inSemester, true);
  // Affected: 10-01 circuits, 10-02 optics (annotated), 10-05 seminar -> 3 total, 1 annotated, 2 unannotated.
  assert.equal(nationalDay.affectedCourseCount, 3);
  assert.equal(nationalDay.annotatedCourseCount, 1);
  assert.equal(nationalDay.unannotatedCourseCount, 2);
  assert.deepEqual(
    nationalDay.makeupWorkdays.map((item) => item.date),
    ['2026-10-10'],
  );
  assert.equal(nationalDay.makeupWorkdays[0].weekdayLabel, '周六');
  assert.equal(nationalDay.makeupWorkdays[0].relation, 'after');

  // Spring Festival has both before (-1d: 2026-02-14) and after (+5d: 2026-02-28) make-up workdays.
  const earlyYear = analyzeUpcomingHolidays(
    '2026-02-10',
    [],
    [],
    '2026-08-31',
    18,
  );
  const springFestival = earlyYear.find((item) => item.name === '春节');
  assert.ok(springFestival);
  assert.equal(springFestival.durationDays, 9);
  assert.equal(springFestival.countdownDays, 5);
  assert.equal(springFestival.inSemester, false);
  assert.deepEqual(
    springFestival.makeupWorkdays.map((item) => item.date),
    ['2026-02-14', '2026-02-28'],
  );

  // Unknown year (2027) and invalid todayDate return empty arrays cleanly.
  assert.deepEqual(
    analyzeUpcomingHolidays(
      '2027-01-01',
      syntheticCourses,
      syntheticAnnotations,
    ),
    [],
  );
  assert.deepEqual(
    analyzeUpcomingHolidays(
      '2026-02-30',
      syntheticCourses,
      syntheticAnnotations,
    ),
    [],
  );
  assert.deepEqual(
    analyzeUpcomingHolidays(
      '2026-09-26T08:00:00Z',
      syntheticCourses,
      syntheticAnnotations,
    ),
    [],
  );
});

test('formatSemesterHolidayMarkdown generates ID-free and path-free Markdown summary', () => {
  const progress = summarizeSemesterProgress('2026-09-26', 18, '2026-08-31');
  const holidays = analyzeUpcomingHolidays(
    '2026-09-26',
    syntheticCourses,
    syntheticAnnotations,
    '2026-08-31',
    18,
  );
  const markdown = formatSemesterHolidayMarkdown(progress, holidays);

  assert.match(markdown, /# 学期进度与法定假期影响总览/);
  assert.match(markdown, /第 4 \/ 18 周/);
  assert.match(markdown, /中秋节/);
  assert.match(markdown, /假期进行中/);
  assert.match(markdown, /国庆节/);
  assert.match(markdown, /还有 5 天/);
  assert.match(markdown, /2026-09-20/);
  assert.match(markdown, /2026-10-10/);
  assert.match(markdown, /调休上班/);
  assert.match(markdown, /合成光学原理/);
  assert.match(markdown, /已标注/);
  assert.match(markdown, /未标注/);

  // Strictly ID-free and path-free.
  assert.doesNotMatch(markdown, /syn-course-optics-01/);
  assert.doesNotMatch(markdown, /syn-course-circuits-02/);
  assert.doesNotMatch(markdown, /syn-course-seminar-03/);
  assert.doesNotMatch(markdown, /ann-holiday-national-01/);
  assert.doesNotMatch(markdown, /course:/);
  assert.doesNotMatch(markdown, /https?:\/\//i);
  assert.doesNotMatch(markdown, /(?:[A-Za-z]:\\|\/home\/|\/Users\/)/);
});

test('SemesterHolidayOverview renders accessible SSR markup with progress, holidays, pills, make-up workdays, and clipboard fallback', async () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const { SemesterHolidayOverview, copySemesterHolidayMarkdown } = loadTs(
    path.join(root, 'modules/calendar/components/SemesterHolidayOverview.tsx'),
  );

  // Verify component source does not import .css directly (required for Node SSR tests).
  const tsxSource = fs.readFileSync(
    path.join(root, 'modules/calendar/components/SemesterHolidayOverview.tsx'),
    'utf8',
  );
  assert.doesNotMatch(tsxSource, /import\s+['"][^'"]+\.css['"]/);

  // Verify CSS stylesheet uses only semantic --color-* variables and no hardcoded hex/rgb colors.
  const cssPath = path.join(
    root,
    'modules/calendar/components/semester-holidays.css',
  );
  assert.equal(
    fs.existsSync(cssPath),
    true,
    'semester-holidays.css must exist',
  );
  const cssSource = fs.readFileSync(cssPath, 'utf8');
  assert.match(cssSource, /var\(--color-/);
  assert.doesNotMatch(cssSource, /#[\da-f]{3,8}\b|rgba?\(/i);

  const html = renderToStaticMarkup(
    React.createElement(SemesterHolidayOverview, {
      todayDate: '2026-09-26',
      courses: syntheticCourses,
      annotations: syntheticAnnotations,
      semesterStart: '2026-08-31',
      totalWeeks: 18,
    }),
  );

  assert.match(html, /<progress[^>]*max="100"[^>]*value="21"/);
  assert.match(html, /第 4 \/ 18 周/);
  assert.match(html, /中秋节/);
  assert.match(html, /假期进行中/);
  assert.match(html, /国庆节/);
  assert.match(html, /还有 5 天/);
  assert.match(html, /调休上班/);
  assert.match(html, /2026-09-20/);
  assert.match(html, /2026-10-10/);
  assert.match(html, /复制假期影响摘要 \(Markdown\)/);
  assert.doesNotMatch(html, /syn-course-optics-01/);
  assert.doesNotMatch(html, /ann-holiday-national-01/);

  // Graceful read-only <textarea> fallback rendering and clipboard helper behavior.
  const fallbackHtml = renderToStaticMarkup(
    React.createElement(SemesterHolidayOverview, {
      todayDate: '2026-09-26',
      courses: syntheticCourses,
      annotations: syntheticAnnotations,
      semesterStart: '2026-08-31',
      totalWeeks: 18,
      defaultShowMarkdown: true,
    }),
  );
  assert.match(fallbackHtml, /<textarea[^>]*readonly/i);
  assert.match(fallbackHtml, /# 学期进度与法定假期影响总览/);

  // Unconfigured (0 weeks) & post-2026 empty-holiday SSR rendering remain crash-free and NaN-free.
  const unconfiguredHtml = renderToStaticMarkup(
    React.createElement(SemesterHolidayOverview, {
      todayDate: '2027-02-01',
      courses: [],
      annotations: [],
      semesterStart: '2026-08-31',
      totalWeeks: 0,
    }),
  );
  assert.match(unconfiguredHtml, /尚未配置有效学期参数/);
  assert.match(unconfiguredHtml, /暂无已内置的后续法定假期安排/);
  assert.doesNotMatch(unconfiguredHtml, /NaN/);

  // Every --color-* token used in semester-holidays.css must exist in lib/theme/themes.css.
  const themesCss = fs.readFileSync(
    path.join(root, 'lib/theme/themes.css'),
    'utf8',
  );
  const definedTokens = new Set(
    [...themesCss.matchAll(/(--color-[\w-]+):/g)].map((m) => m[1]),
  );
  for (const [, token] of cssSource.matchAll(/var\((--color-[\w-]+)/g)) {
    assert.equal(
      definedTokens.has(token),
      true,
      `Undefined theme token: ${token}`,
    );
  }

  // CalendarWeek integrates SemesterHolidayOverview with backward-compatible props.
  const { CalendarWeek } = loadTs(
    path.join(root, 'modules/calendar/components/CalendarWeek.tsx'),
  );
  const weekHtml = renderToStaticMarkup(
    React.createElement(CalendarWeek, {
      weekNumber: 4,
      weekDates: ['周一', '周二', '周三', '周四', '周五', '周六', '周日'].map(
        (label, index) => ({
          label,
          date: String(21 + index),
          month: 9,
          active: index === 5,
        }),
      ),
      livePosition: { week: 4, day: 6 },
      visibleCourses: syntheticCourses.map((course) => ({
        ...course,
        location: '模拟教室',
        teacher: '测试教师',
        weeks: '1-6周',
        code: 'SYN101',
        tone: 'blue',
      })),
      visibleCustom: [],
      annotations: syntheticAnnotations,
      onDay: () => {},
      onCreate: () => {},
      openCourse: () => {},
      openCustom: () => {},
    }),
  );
  assert.match(weekHtml, /学期进度与法定假期总览/);
  assert.match(weekHtml, /aria-expanded="false"/);
  assert.match(weekHtml, /假期中：中秋节/);

  assert.equal(
    await copySemesterHolidayMarkdown('# 摘要', undefined),
    'fallback',
  );
  assert.equal(
    await copySemesterHolidayMarkdown('# 摘要', {
      writeText: async () => {
        throw new Error('clipboard denied');
      },
    }),
    'fallback',
  );
  let written = '';
  assert.equal(
    await copySemesterHolidayMarkdown('# 摘要', {
      writeText: async (text) => {
        written = text;
      },
    }),
    'copied',
  );
  assert.equal(written, '# 摘要');
});

test('analyzeUpcomingHolidays supports wildcard annotations, inherited semesterStart, and defensive sanitization', () => {
  const coursesWithoutStart = [
    {
      id: 'syn-inherit-01',
      name: '合成物理实验',
      day: 5, // Week 1 Friday = 2026-05-01 (劳动节) when semesterStart = 2026-04-27
      row: 1,
      span: 1,
      time: '08:30–10:05',
      activeWeeks: [1],
    },
  ];
  const wildcardAnnotation = [
    {
      id: 'ann-wildcard-01',
      date: '2026-05-01',
      endDate: '2026-05-05',
      courseIds: [],
      status: 'active',
    },
  ];
  const snapshotBefore = JSON.stringify(coursesWithoutStart);
  const holidays = analyzeUpcomingHolidays(
    '2026-04-28',
    coursesWithoutStart,
    wildcardAnnotation,
    '2026-04-27',
    16,
  );
  assert.equal(JSON.stringify(coursesWithoutStart), snapshotBefore);
  const laborDay = holidays.find((item) => item.name === '劳动节');
  assert.ok(laborDay);
  assert.equal(laborDay.countdownDays, 3);
  assert.equal(laborDay.durationDays, 5);
  assert.equal(laborDay.inSemester, true);
  assert.equal(laborDay.affectedCourseCount, 1);
  assert.equal(laborDay.annotatedCourseCount, 1);
  assert.equal(laborDay.unannotatedCourseCount, 0);
  assert.deepEqual(
    laborDay.makeupWorkdays.map((item) => item.date),
    ['2026-05-09'],
  );

  // All Markdown phases remain clean, ID-free, and NaN-free.
  for (const [label, progress, list] of [
    ['before', summarizeSemesterProgress('2026-08-20', 18, '2026-08-31'), []],
    [
      'completed',
      summarizeSemesterProgress('2027-02-01', 18, '2026-08-31'),
      [],
    ],
    ['unconfigured', summarizeSemesterProgress('invalid', 0, ''), []],
  ]) {
    const md = formatSemesterHolidayMarkdown(progress, list);
    assert.ok(md.length > 0, `${label} markdown should be non-empty`);
    assert.doesNotMatch(md, /NaN/);
    assert.doesNotMatch(md, /syn-inherit-01|ann-wildcard-01/);
  }
});
