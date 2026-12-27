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

function createTsLoader(overrides = {}) {
  const cache = new Map();
  function load(filename) {
    const absolute = path.resolve(filename);
    if (cache.has(absolute)) return cache.get(absolute).exports;
    const loaded = { exports: {} };
    cache.set(absolute, loaded);
    const code = ts.transpileModule(fs.readFileSync(absolute, 'utf8'), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText;
    vm.runInThisContext(`(function(exports,require,module){${code}\n})`, {
      filename: absolute,
    })(
      loaded.exports,
      (name) => {
        if (Object.hasOwn(overrides, name)) return overrides[name];
        if (!name.startsWith('.')) return require(name);
        const resolved = path.resolve(path.dirname(absolute), name);
        if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
          return /\.(?:ts|tsx)$/.test(resolved)
            ? load(resolved)
            : require(resolved);
        }
        for (const ext of ['.ts', '.tsx', '.mjs', '.cjs', '.js']) {
          const candidate = `${resolved}${ext}`;
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            return /\.(?:ts|tsx)$/.test(candidate)
              ? load(candidate)
              : require(candidate);
          }
        }
        throw new Error(`Cannot resolve module ${name} from ${absolute}`);
      },
      loaded,
    );
    return loaded.exports;
  }
  return load;
}

const loadTs = createTsLoader();
const now = '2030-01-01T10:00:00+08:00';
const after = (hours) =>
  new Date(Date.parse(now) + hours * 3600000).toISOString();
const courses = [
  { key: 'semi', name: '半导体物理' },
  { key: 'circuit', name: '电路分析' },
  { key: 'math', name: '高等数学' },
];

function makeTask(extra = {}) {
  return {
    id: 'hw-default',
    title: '半导体物理作业',
    status: 'inbox',
    source: '课程作业',
    courseKey: 'semi',
    note: '',
    priority: 'normal',
    estimatedMinutes: null,
    createdAt: now,
    dueAt: after(24),
    ...extra,
  };
}

function findElements(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) findElements(child, predicate, out);
    return out;
  }
  if (predicate(node)) out.push(node);
  const children = node.props?.children;
  if (children !== undefined) findElements(children, predicate, out);
  return out;
}

function elementText(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(elementText).join('');
  if (typeof node === 'object' && node.props?.children !== undefined) {
    return elementText(node.props.children);
  }
  return '';
}

function mountInteractiveCard(initialProps) {
  const states = [];
  const refs = [];
  const cleanups = [];
  let stateCursor = 0;
  let refCursor = 0;
  let idCounter = 0;
  let props = initialProps;
  let tree = null;

  const reactMock = {
    ...React,
    useId: () => `radar-test-${++idCounter}`,
    useRef: (initial) => {
      const index = refCursor++;
      if (!(index in refs)) refs[index] = { current: initial };
      return refs[index];
    },
    useState: (initial) => {
      const index = stateCursor++;
      if (!(index in states)) {
        states[index] = typeof initial === 'function' ? initial() : initial;
      }
      const setState = (next) => {
        states[index] = typeof next === 'function' ? next(states[index]) : next;
      };
      return [states[index], setState];
    },
    useEffect: (fn) => {
      const cleanup = fn();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    },
  };

  const loadWithMock = createTsLoader({ react: reactMock });
  const { HomeworkDeadlinesCard } = loadWithMock(
    path.join(root, 'modules/tasks/components/homework-deadlines-card.tsx'),
  );

  function render(nextProps) {
    if (nextProps) props = nextProps;
    stateCursor = 0;
    refCursor = 0;
    idCounter = 0;
    tree = HomeworkDeadlinesCard(props);
    return tree;
  }

  function unmount() {
    while (cleanups.length) {
      const fn = cleanups.pop();
      fn();
    }
  }

  render();
  return {
    getTree: () => tree,
    render,
    unmount,
    findButton: (matcher) => {
      const buttons = findElements(tree, (el) => el.type === 'button');
      return buttons.find((btn) => {
        const text = elementText(btn).trim();
        const aria = btn.props?.['aria-label'] || '';
        return typeof matcher === 'string'
          ? text === matcher || aria === matcher
          : matcher.test(text) || matcher.test(aria);
      });
    },
    findTextareas: () => findElements(tree, (el) => el.type === 'textarea'),
  };
}

void test('bottleneck day clustering uses Beijing calendar date across UTC midnight, bridges 72h/7d, and handles malformed dueAt safely', () => {
  const tasksApi = loadTs(path.join(root, 'modules/tasks/index.ts'));
  assert.equal(typeof tasksApi.analyzeHomeworkBottlenecks, 'function');

  // UTC boundary crossover:
  // 2030-01-01T16:30:00Z -> Beijing 2030-01-02 00:30
  // 2030-01-02T15:59:59Z -> Beijing 2030-01-02 23:59
  // Same Beijing day (2030-01-02) despite different UTC dates -> MUST cluster as bottleneck day!
  // Meanwhile 2030-01-01T15:59:59Z -> Beijing 2030-01-01 23:59 (different Beijing day from 16:30Z -> NOT same cluster!)
  // Also bridge 72h boundary on Beijing 2030-01-04: 71h (urgent) + 82h (recent) -> MUST cluster on 2030-01-04!
  const records = [
    makeTask({
      id: 'overdue-1',
      title: '逾期作业A',
      dueAt: after(-20),
      estimatedMinutes: 40,
    }),
    makeTask({
      id: 'overdue-2',
      title: '逾期作业B',
      dueAt: after(-10),
      estimatedMinutes: 20,
    }),
    makeTask({
      id: 'bj-day1',
      title: '1日深夜作业',
      dueAt: '2030-01-01T15:59:59.000Z',
      estimatedMinutes: 30,
    }),
    makeTask({
      id: 'bj-day2-a',
      title: '2日凌晨作业',
      dueAt: '2030-01-01T16:30:00.000Z',
      estimatedMinutes: 45,
    }),
    makeTask({
      id: 'bj-day2-b',
      title: '2日夜间作业',
      dueAt: '2030-01-02T15:59:59.000Z',
      estimatedMinutes: 60,
    }),
    makeTask({
      id: 'bj-day4-u',
      title: '4日上午作业',
      dueAt: '2030-01-04T09:00:00+08:00',
      estimatedMinutes: 50,
    }),
    makeTask({
      id: 'bj-day4-r',
      title: '4日晚间作业',
      dueAt: '2030-01-04T20:00:00+08:00',
      estimatedMinutes: 70,
    }),
  ];

  const summary = tasksApi.homeworkDeadlines(records, now, courses);
  assert.equal(summary.overdue.length, 2);
  assert.equal(summary.urgent.length, 4);
  assert.equal(summary.recent.length, 1);

  // Inject malformed dueAt item into synthetic summary copy to verify fail-safe clustering without NaN/crash
  const malformedItem = {
    ...summary.recent[0],
    id: 'malformed-due',
    title: '异常时间作业',
    dueAt: '2030-02-30T25:99:00+08:00',
    deadlineMs: Number.NaN,
    task: makeTask({
      id: 'malformed-due',
      title: '异常时间作业',
      dueAt: 'not-a-date',
      estimatedMinutes: 25,
    }),
  };
  const syntheticSummary = {
    overdue: [...summary.overdue],
    urgent: [...summary.urgent],
    recent: [...summary.recent, malformedItem],
    total: summary.total + 1,
  };
  const snapshotBefore = JSON.stringify(syntheticSummary);

  const radar = tasksApi.analyzeHomeworkBottlenecks(syntheticSummary);
  assert.equal(
    JSON.stringify(syntheticSummary),
    snapshotBefore,
    'must not mutate input summary',
  );
  assert.equal(radar.malformedDueAtCount, 1);
  assert.deepEqual(
    radar.upcomingDays.map((day) => [day.date, day.count, day.isBottleneck]),
    [
      ['2030-01-01', 1, false],
      ['2030-01-02', 2, true],
      ['2030-01-04', 2, true],
    ],
  );
  assert.deepEqual(
    radar.bottleneckDays.map((day) => day.date),
    ['2030-01-02', '2030-01-04'],
  );
  assert.equal(radar.bottleneckDays[0].knownEstimatedMinutes, 105);
  assert.equal(radar.bottleneckDays[1].knownEstimatedMinutes, 120);
  assert.ok(
    radar.upcomingDays.every((day) => /^\d{4}-\d{2}-\d{2}$/.test(day.date)),
  );

  // Opposite UTC-same / Beijing-different case: 15:59:59Z and 16:00:00Z on same UTC date must NOT bottleneck
  const splitSummary = tasksApi.homeworkDeadlines(
    [
      makeTask({
        id: 'u1',
        title: '临界前作业',
        dueAt: '2030-01-01T15:59:59.000Z',
      }),
      makeTask({
        id: 'u2',
        title: '临界后作业',
        dueAt: '2030-01-01T16:00:00.000Z',
      }),
    ],
    now,
    courses,
  );
  const splitRadar = tasksApi.analyzeHomeworkBottlenecks(splitSummary);
  assert.equal(splitRadar.bottleneckDays.length, 0);
  assert.deepEqual(
    splitRadar.upcomingDays.map((day) => day.date),
    ['2030-01-01', '2030-01-02'],
  );
});

void test('unscheduled counts and known estimated minutes prioritize remainingMinutes ?? estimatedMinutes with zero NaN across buckets', () => {
  const { homeworkDeadlines, analyzeHomeworkBottlenecks } = loadTs(
    path.join(root, 'modules/tasks/index.ts'),
  );
  const records = [
    // Overdue bucket
    makeTask({
      id: 'o-rem',
      title: '逾期剩余估时作业',
      dueAt: after(-5),
      remainingMinutes: 35,
      estimatedMinutes: 60,
    }),
    makeTask({
      id: 'o-sched-legacy',
      title: '逾期旧排期作业',
      dueAt: after(-4),
      scheduledEventId: 'ev-old',
      estimatedMinutes: 90,
    }),
    makeTask({
      id: 'o-nan',
      title: '逾期异常估时作业',
      dueAt: after(-3),
      remainingMinutes: Number.NaN,
      estimatedMinutes: Number.POSITIVE_INFINITY,
    }),
    // Urgent (72h) bucket
    makeTask({
      id: 'u-zero-fallback',
      title: '零剩余回退估时作业',
      dueAt: after(12),
      remainingMinutes: 0,
      estimatedMinutes: 45,
    }),
    makeTask({
      id: 'u-sched-set',
      title: '现代关联排期作业',
      dueAt: after(18),
      estimatedMinutes: 80,
    }),
    makeTask({
      id: 'u-neg',
      title: '负估时作业',
      dueAt: after(24),
      remainingMinutes: -10,
      estimatedMinutes: 0,
    }),
    makeTask({
      id: 'u-str',
      title: '字符串估时作业',
      dueAt: after(30),
      estimatedMinutes: '90',
    }),
    // Recent (3-7d) bucket
    makeTask({
      id: 'r-est',
      title: '近期正常估时作业',
      dueAt: after(100),
      estimatedMinutes: 75,
    }),
    makeTask({
      id: 'r-sched-status',
      title: '近期状态已排期作业',
      dueAt: after(110),
      status: 'scheduled',
      estimatedMinutes: 50,
    }),
    makeTask({
      id: 'r-null',
      title: '近期无估时作业',
      dueAt: after(120),
      estimatedMinutes: null,
    }),
  ];

  const summary = homeworkDeadlines(records, now, courses);
  const radar = analyzeHomeworkBottlenecks(summary, {
    scheduledTaskIds: new Set(['u-sched-set']),
  });

  assert.equal(radar.totalCount, 10);
  assert.equal(radar.scheduledCount, 3);
  assert.equal(radar.unscheduledCount, 7);
  assert.equal(radar.unscheduledWithEstimateCount, 3);
  assert.equal(radar.unscheduledWithoutEstimateCount, 4);
  assert.equal(radar.unscheduledKnownMinutes, 35 + 45 + 75);
  assert.ok(Number.isFinite(radar.unscheduledKnownMinutes));

  assert.deepEqual(radar.buckets.overdue, {
    totalCount: 3,
    scheduledCount: 1,
    unscheduledCount: 2,
    unscheduledKnownMinutes: 35,
    unscheduledWithEstimateCount: 1,
    unscheduledWithoutEstimateCount: 1,
  });
  assert.deepEqual(radar.buckets.urgent, {
    totalCount: 4,
    scheduledCount: 1,
    unscheduledCount: 3,
    unscheduledKnownMinutes: 45,
    unscheduledWithEstimateCount: 1,
    unscheduledWithoutEstimateCount: 2,
  });
  assert.deepEqual(radar.buckets.recent, {
    totalCount: 3,
    scheduledCount: 1,
    unscheduledCount: 2,
    unscheduledKnownMinutes: 75,
    unscheduledWithEstimateCount: 1,
    unscheduledWithoutEstimateCount: 1,
  });

  // When scheduledTaskIds is omitted, legacy scheduledEventId and status === 'scheduled' still work gracefully
  const fallbackRadar = analyzeHomeworkBottlenecks(summary);
  assert.equal(fallbackRadar.scheduledCount, 2);
  assert.equal(fallbackRadar.unscheduledCount, 8);
  assert.equal(fallbackRadar.unscheduledKnownMinutes, 35 + 45 + 80 + 75);
});

void test('highest-risk unscheduled assignment prioritizes overdue -> soonest deadline -> highest priority and skips scheduled work', () => {
  const { homeworkDeadlines, analyzeHomeworkBottlenecks } = loadTs(
    path.join(root, 'modules/tasks/index.ts'),
  );

  // 1. Overdue low-priority unscheduled beats urgent high-priority; scheduled overdue is skipped
  const s1 = homeworkDeadlines(
    [
      makeTask({
        id: 'overdue-scheduled',
        title: '已排期逾期作业',
        dueAt: after(-48),
        priority: 'high',
        scheduledEventId: 'ev-1',
      }),
      makeTask({
        id: 'overdue-low',
        title: '逾期低优先作业',
        dueAt: after(-2),
        priority: 'low',
      }),
      makeTask({
        id: 'urgent-high',
        title: '即将到期高优先作业',
        dueAt: after(1),
        priority: 'high',
      }),
    ],
    now,
    courses,
  );
  const r1 = analyzeHomeworkBottlenecks(s1);
  assert.equal(r1.highestRiskUnscheduled?.item.id, 'overdue-low');

  // 2. Same deadline breaks tie by priority: high > normal > low
  const sameDue = after(12);
  const s2 = homeworkDeadlines(
    [
      makeTask({
        id: 'a-low',
        title: '同截止低优先作业',
        dueAt: sameDue,
        priority: 'low',
      }),
      makeTask({
        id: 'b-normal',
        title: '同截止普通优先作业',
        dueAt: sameDue,
        priority: 'normal',
      }),
      makeTask({
        id: 'c-high',
        title: '同截止高优先作业',
        dueAt: sameDue,
        priority: 'high',
      }),
    ],
    now,
    courses,
  );
  const r2 = analyzeHomeworkBottlenecks(s2);
  assert.equal(r2.highestRiskUnscheduled?.item.id, 'c-high');
  assert.equal(r2.highestRiskUnscheduled?.priority, 'high');

  // 3. Earlier deadline beats higher priority when neither is overdue
  const s3 = homeworkDeadlines(
    [
      makeTask({
        id: 'sooner-low',
        title: '更早截止低优先作业',
        dueAt: after(6),
        priority: 'low',
      }),
      makeTask({
        id: 'later-high',
        title: '较晚截止高优先作业',
        dueAt: after(24),
        priority: 'high',
      }),
    ],
    now,
    courses,
  );
  const r3 = analyzeHomeworkBottlenecks(s3);
  assert.equal(r3.highestRiskUnscheduled?.item.id, 'sooner-low');

  // 4. All scheduled -> highestRiskUnscheduled is null
  const r3AllScheduled = analyzeHomeworkBottlenecks(s3, {
    scheduledTaskIds: new Set(['sooner-low', 'later-high']),
  });
  assert.equal(r3AllScheduled.highestRiskUnscheduled, null);
  assert.equal(r3AllScheduled.unscheduledCount, 0);

  // 5. Empty summary -> zero counts, null highestRiskUnscheduled
  const emptyRadar = analyzeHomeworkBottlenecks(
    homeworkDeadlines([], now, courses),
  );
  assert.equal(emptyRadar.totalCount, 0);
  assert.equal(emptyRadar.unscheduledCount, 0);
  assert.equal(emptyRadar.unscheduledKnownMinutes, 0);
  assert.deepEqual(emptyRadar.bottleneckDays, []);
  assert.equal(emptyRadar.highestRiskUnscheduled, null);
});

void test('formatHomeworkRadarMarkdown generates clean, ID-free, path-free, NaN-free Markdown', () => {
  const {
    homeworkDeadlines,
    analyzeHomeworkBottlenecks,
    formatHomeworkRadarMarkdown,
  } = loadTs(path.join(root, 'modules/tasks/index.ts'));
  assert.equal(typeof formatHomeworkRadarMarkdown, 'function');

  const secretHash = 'a'.repeat(64);
  const secretFingerprint = 'b'.repeat(64);
  const records = [
    makeTask({
      id: 'task-secret-id-999',
      title: '半导体物理第三章作业',
      courseKey: 'course-key-secret-777',
      source: '课程作业',
      note: '参考 /Users/alice/private/hw3.pdf 和 C:\\Users\\alice\\notes.docx',
      dueAt: '2030-01-02T10:00:00+08:00',
      priority: 'high',
      estimatedMinutes: 90,
      knowledgeSource: {
        kind: 'knowledge_assignment',
        fileHash: secretHash,
        documentId: `document_${secretHash}`,
        sectionId: 'section_12345678-1234-1234-1234-1234567890ab',
        citationId: 'citation-secret-555',
        parserVersion: 'v2',
        sectionFingerprint: secretFingerprint,
        pageStart: 1,
        pageEnd: 2,
        filename: 'secret-hw3-source.pdf',
        courseId: 'course-id-secret-444',
        courseName: '半导体物理',
      },
    }),
    makeTask({
      id: 'task-secret-id-888',
      title: '电路分析实验作业',
      courseKey: 'circuit',
      scheduledEventId: 'event-secret-id-666',
      dueAt: '2030-01-02T22:00:00+08:00',
      estimatedMinutes: Number.NaN,
    }),
  ];

  const summary = homeworkDeadlines(records, now, courses);
  const radar = analyzeHomeworkBottlenecks(summary);
  const md = formatHomeworkRadarMarkdown(radar);

  assert.match(md, /## 7日作业负荷雷达/);
  assert.match(md, /2030-01-02/);
  assert.match(md, /半导体物理第三章作业/);
  assert.match(md, /电路分析实验作业/);
  assert.match(md, /1 小时 30 分钟/);
  assert.match(md, /拥堵日/);
  assert.match(md, /优先建议安排/);

  for (const forbidden of [
    'task-secret-id-999',
    'task-secret-id-888',
    'course-key-secret-777',
    'event-secret-id-666',
    'citation-secret-555',
    'course-id-secret-444',
    'secret-hw3-source.pdf',
    '/Users/alice',
    'C:\\Users\\alice',
    secretHash,
    secretFingerprint,
    'section_12345678',
    'NaN',
    'undefined',
    'null',
  ]) {
    assert.equal(
      md.includes(forbidden),
      false,
      `Markdown must not leak ${forbidden}`,
    );
  }

  const emptyMd = formatHomeworkRadarMarkdown(
    analyzeHomeworkBottlenecks(homeworkDeadlines([], now, courses)),
  );
  assert.match(emptyMd, /## 7日作业负荷雷达/);
  assert.match(emptyMd, /暂无逾期或未来 7 天内到期的作业/);
});

void test('module purity: no DOM/CSS/Node/legacy imports in homework-risk.ts, no CSS import in card TSX, and semantic CSS tokens only', () => {
  const riskSource = fs.readFileSync(
    path.join(root, 'modules/tasks/homework-risk.ts'),
    'utf8',
  );
  assert.doesNotMatch(riskSource, /personal-os-model/);
  assert.doesNotMatch(riskSource, /from\s+['"]node:/);
  assert.doesNotMatch(riskSource, /\.css['"]/);
  assert.doesNotMatch(riskSource, /\b(window|document|localStorage)\b/);

  const cardSource = fs.readFileSync(
    path.join(root, 'modules/tasks/components/homework-deadlines-card.tsx'),
    'utf8',
  );
  assert.doesNotMatch(
    cardSource,
    /\.css['"]/,
    'TSX component loaded by Node tests must never import .css directly',
  );

  const rendererSource = fs.readFileSync(
    path.join(root, 'modules/tasks/renderer.ts'),
    'utf8',
  );
  assert.match(
    rendererSource,
    /import\s+['"]\.\/components\/homework-deadlines-card\.css['"]/,
  );

  const themesCss = fs.readFileSync(
    path.join(root, 'lib/theme/themes.css'),
    'utf8',
  );
  const definedTokens = new Set(
    [...themesCss.matchAll(/(--color-[\w-]+):/g)].map((m) => m[1]),
  );
  const cardCssPath = path.join(
    root,
    'modules/tasks/components/homework-deadlines-card.css',
  );
  const cardCss = fs.readFileSync(cardCssPath, 'utf8');
  for (const [, token] of cardCss.matchAll(/var\((--color-[\w-]+)/g)) {
    assert.ok(
      definedTokens.has(token),
      `Undefined semantic token ${token} in homework-deadlines-card.css`,
    );
  }
  postcss.parse(cardCss).walkDecls((decl) => {
    assert.doesNotMatch(
      decl.value,
      /#[\da-f]{3,8}\b|rgba?\(/i,
      `Hardcoded color forbidden in homework-deadlines-card.css: ${decl.prop}: ${decl.value}`,
    );
  });
});

void test('HomeworkDeadlinesCard SSR rendering, backward compatibility, 1-click schedule, collapse, and Markdown clipboard fallback', async () => {
  const { homeworkDeadlines } = loadTs(
    path.join(root, 'modules/tasks/index.ts'),
  );
  const { HomeworkDeadlinesCard } = loadTs(
    path.join(root, 'modules/tasks/components/homework-deadlines-card.tsx'),
  );

  const records = [
    makeTask({
      id: 'hw-over',
      title: '逾期推导作业',
      dueAt: after(-6),
      priority: 'normal',
      estimatedMinutes: 45,
    }),
    makeTask({
      id: 'hw-c1',
      title: '同日扎堆作业一',
      dueAt: '2030-01-03T10:00:00+08:00',
      estimatedMinutes: 60,
    }),
    makeTask({
      id: 'hw-c2',
      title: '同日扎堆作业二',
      dueAt: '2030-01-03T22:00:00+08:00',
      estimatedMinutes: 30,
    }),
  ];
  const summary = homeworkDeadlines(records, now, courses);

  // 1. Backward-compatible SSR with exact legacy props (no scheduledTaskIds)
  const legacyHtml = renderToStaticMarkup(
    React.createElement(HomeworkDeadlinesCard, {
      summary,
      onOpen: () => {},
      onComplete: async () => {},
      onSchedule: () => {},
      onManage: () => {},
    }),
  );
  assert.match(legacyHtml, /aria-label="作业与截止提醒"/);
  assert.match(legacyHtml, /拥堵日/);
  assert.match(legacyHtml, /2030-01-03/);
  assert.match(legacyHtml, /未排期 3 项/);
  assert.match(legacyHtml, /2 小时 15 分钟/);
  assert.match(legacyHtml, /立即安排/);
  assert.match(legacyHtml, /复制7日作业雷达 \(Markdown\)/);
  // Preserve exact data-homework-task-id count (must NOT duplicate in radar strip!)
  assert.equal((legacyHtml.match(/data-homework-task-id="/g) || []).length, 3);

  // 2. SSR with optional scheduledTaskIds shifts highest-risk target & load
  const scheduledHtml = renderToStaticMarkup(
    React.createElement(HomeworkDeadlinesCard, {
      summary,
      scheduledTaskIds: new Set(['hw-over']),
      onOpen: () => {},
      onComplete: async () => {},
      onSchedule: () => {},
      onManage: () => {},
    }),
  );
  assert.match(scheduledHtml, /未排期 2 项/);
  assert.match(scheduledHtml, /1 小时 30 分钟/);
  assert.match(scheduledHtml, /aria-label="立即安排：同日扎堆作业一"/);

  // 3. SSR without onSchedule renders cleanly and hides 立即安排 button
  const readOnlyHtml = renderToStaticMarkup(
    React.createElement(HomeworkDeadlinesCard, {
      summary,
      onOpen: () => {},
      onComplete: async () => {},
      onManage: () => {},
    }),
  );
  assert.doesNotMatch(readOnlyHtml, /立即安排/);
  assert.match(readOnlyHtml, /复制7日作业雷达 \(Markdown\)/);

  // 4. Empty state preserves original empty text and omits radar
  const emptyHtml = renderToStaticMarkup(
    React.createElement(HomeworkDeadlinesCard, {
      summary: homeworkDeadlines([], now, courses),
      onOpen: () => {},
      onComplete: async () => {},
      onSchedule: () => {},
      onManage: () => {},
    }),
  );
  assert.match(
    emptyHtml,
    /暂无逾期或未来 7 天内到期的作业，按自己的节奏继续。/,
  );
  assert.doesNotMatch(emptyHtml, /复制7日作业雷达/);

  // 5. Interactive test: 1-click 立即安排, collapse/expand, clipboard success, clipboard reject & absent -> <textarea readOnly> fallback
  const scheduledCalls = [];
  const card = mountInteractiveCard({
    summary,
    onOpen: () => {},
    onComplete: async () => {},
    onSchedule: (task) => scheduledCalls.push(task.id),
    onManage: () => {},
  });

  const scheduleBtn = card.findButton(/立即安排/);
  assert.ok(scheduleBtn, 'expected 立即安排 button');
  scheduleBtn.props.onClick();
  assert.deepEqual(scheduledCalls, ['hw-over']);

  // Collapse & expand radar
  const toggleBtn = card.findButton(/收起雷达/);
  assert.ok(toggleBtn);
  assert.equal(toggleBtn.props['aria-expanded'], true);
  toggleBtn.props.onClick();
  card.render();
  const reopenBtn = card.findButton(/展开雷达/);
  assert.ok(reopenBtn);
  assert.equal(reopenBtn.props['aria-expanded'], false);
  assert.equal(card.findButton(/立即安排/), undefined);
  reopenBtn.props.onClick();
  card.render();
  assert.ok(card.findButton(/立即安排/));

  // Clipboard success
  const originalNavigator = Object.getOwnPropertyDescriptor(
    globalThis,
    'navigator',
  );
  try {
    let copiedText = '';
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          writeText: async (text) => {
            copiedText = text;
          },
        },
      },
    });
    const copyBtn = card.findButton(/复制7日作业雷达/);
    assert.ok(copyBtn);
    await copyBtn.props.onClick();
    card.render();
    assert.match(copiedText, /## 7日作业负荷雷达/);
    assert.equal(copiedText.includes('hw-over'), false);
    assert.ok(card.findButton(/已复制 Markdown/));
    assert.equal(card.findTextareas().length, 0);

    // Clipboard rejection -> readOnly <textarea> fallback
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          writeText: async () => {
            throw new Error('clipboard denied');
          },
        },
      },
    });
    await card.findButton(/已复制 Markdown|复制7日作业雷达/).props.onClick();
    card.render();
    const fallbacksAfterReject = card.findTextareas();
    assert.equal(fallbacksAfterReject.length, 1);
    assert.equal(fallbacksAfterReject[0].props.readOnly, true);
    assert.match(fallbacksAfterReject[0].props.value, /## 7日作业负荷雷达/);
    assert.equal(
      fallbacksAfterReject[0].props.value.includes('hw-over'),
      false,
    );

    // Close fallback, then test absent clipboard API -> readOnly <textarea> fallback
    card.findButton('收起').props.onClick();
    card.render();
    assert.equal(card.findTextareas().length, 0);

    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {},
    });
    await card.findButton(/复制7日作业雷达/).props.onClick();
    card.render();
    const fallbacksAfterAbsent = card.findTextareas();
    assert.equal(fallbacksAfterAbsent.length, 1);
    assert.equal(fallbacksAfterAbsent[0].props.readOnly, true);
    assert.match(fallbacksAfterAbsent[0].props.value, /2030-01-03/);
  } finally {
    card.unmount();
    if (originalNavigator) {
      Object.defineProperty(globalThis, 'navigator', originalNavigator);
    } else {
      delete globalThis.navigator;
    }
  }
});
