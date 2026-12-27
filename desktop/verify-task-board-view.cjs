const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

const cache = new Map();

function loadTs(filename) {
  if (cache.has(filename)) return cache.get(filename).exports;
  const loaded = { exports: {} };
  cache.set(filename, loaded);
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  vm.runInThisContext(`(function(exports,require,module){${code}\n})`, {
    filename,
  })(
    loaded.exports,
    (name) => {
      if (!name.startsWith('.')) return require(name);
      const target = path.resolve(path.dirname(filename), name);
      if (path.extname(target)) return require(target);
      if (fs.existsSync(`${target}.ts`)) return loadTs(`${target}.ts`);
      return require(target);
    },
    loaded,
  );
  return loaded.exports;
}

const boardView = loadTs(
  path.join(__dirname, '../modules/tasks/board-view.ts'),
);
const {
  TASK_BOARD_GROUPS,
  TASK_BOARD_SORTS,
  UNASSIGNED_COURSE_LABEL,
  formatTasksMarkdown,
  groupTasks,
  sortTasks,
  summarizeTaskBoard,
} = boardView;

const NOW_BEIJING_MIDNIGHT = '2026-10-19T16:00:00.000Z'; // 2026-10-20 00:00:00+08:00
const NOW_BEFORE_MIDNIGHT = '2026-10-19T15:59:59.000Z'; // 2026-10-19 23:59:59+08:00

function makeTask(id, extra = {}) {
  return {
    id,
    title: `任务 ${id}`,
    note: '',
    source: '个人任务',
    status: 'inbox',
    priority: 'normal',
    dueAt: null,
    estimatedMinutes: null,
    createdAt: '2026-10-01T00:00:00.000Z',
    ...extra,
  };
}

void test('sortTasks supports all 4 sort modes without mutating input arrays', () => {
  const tasks = [
    makeTask('t_undated_low', { priority: 'low', dueAt: null }),
    makeTask('t_late_high', {
      priority: 'high',
      dueAt: '2026-10-25T23:59:59+08:00',
    }),
    makeTask('t_overdue', {
      priority: 'normal',
      dueAt: '2026-10-19T23:59:59+08:00',
    }),
    makeTask('t_tie_b', {
      priority: 'high',
      dueAt: '2026-10-21T00:00:00+08:00',
    }),
    makeTask('t_tie_a', {
      priority: 'high',
      dueAt: '2026-10-20T16:00:00.000Z', // exact same instant as t_tie_b
    }),
    makeTask('t_tie_normal', {
      priority: 'normal',
      dueAt: '2026-10-21T00:00:00+08:00',
    }),
    makeTask('t_invalid_high', {
      priority: 'high',
      dueAt: '2026-02-30T12:00:00+08:00',
    }),
    makeTask('t_scheduled_legacy', {
      priority: 'high',
      dueAt: '2026-10-18T12:00:00+08:00',
      scheduledEventId: 'ev_legacy',
    }),
  ];
  const events = [
    { id: 'ev_direct', taskId: 't_overdue' },
    { id: 'ev_legacy' },
    { id: 'ev_other_owner', taskId: 'someone_else' },
  ];
  const snapshot = JSON.stringify({ tasks, events });

  const defaultSorted = sortTasks(tasks, 'default', events, NOW_BEIJING_MIDNIGHT);
  assert.notEqual(defaultSorted, tasks);
  assert.deepEqual(
    defaultSorted.map((item) => item.id),
    tasks.map((item) => item.id),
  );

  const dueSorted = sortTasks(tasks, 'due_asc', events, NOW_BEIJING_MIDNIGHT);
  assert.deepEqual(
    dueSorted.map((item) => item.id),
    [
      't_scheduled_legacy', // 2026-10-18 overdue
      't_overdue', // 2026-10-19 overdue
      't_tie_a', // 2026-10-21 00:00 high, id 't_tie_a' < 't_tie_b'
      't_tie_b', // 2026-10-21 00:00 high
      't_tie_normal', // 2026-10-21 00:00 normal
      't_late_high', // 2026-10-25
      't_invalid_high', // invalid dueAt -> undated bucket, high priority first
      't_undated_low', // null dueAt -> low priority last
    ],
  );

  const prioritySorted = sortTasks(
    tasks,
    'priority_desc',
    events,
    NOW_BEIJING_MIDNIGHT,
  );
  assert.deepEqual(
    prioritySorted.map((item) => item.id),
    [
      't_scheduled_legacy', // high, 10-18
      't_tie_a', // high, 10-21
      't_tie_b', // high, 10-21
      't_late_high', // high, 10-25
      't_invalid_high', // high, invalid dueAt
      't_overdue', // normal, 10-19
      't_tie_normal', // normal, 10-21
      't_undated_low', // low, null
    ],
  );

  const unscheduledSorted = sortTasks(
    tasks,
    'unscheduled_first',
    events,
    NOW_BEIJING_MIDNIGHT,
  );
  assert.deepEqual(
    unscheduledSorted.map((item) => item.id),
    [
      // Unscheduled tasks first, sorted by due_asc
      't_tie_a',
      't_tie_b',
      't_tie_normal',
      't_late_high',
      't_invalid_high',
      't_undated_low',
      // Scheduled tasks (both legacy scheduledEventId and event.taskId) second, sorted by due_asc
      't_scheduled_legacy',
      't_overdue',
    ],
  );

  assert.equal(JSON.stringify({ tasks, events }), snapshot);
});

void test('unscheduled_first ignores stale scheduledEventId and events owned by another task', () => {
  const tasks = [
    makeTask('stale', {
      dueAt: '2026-10-21T12:00:00+08:00',
      scheduledEventId: 'missing_ev',
    }),
    makeTask('rebound', {
      dueAt: '2026-10-22T12:00:00+08:00',
      scheduledEventId: 'ev_owned_elsewhere',
    }),
    makeTask('linked', {
      dueAt: '2026-10-20T12:00:00+08:00',
    }),
  ];
  const events = [
    { id: 'ev_owned_elsewhere', taskId: 'linked' },
  ];

  const sorted = sortTasks(
    tasks,
    'unscheduled_first',
    events,
    NOW_BEIJING_MIDNIGHT,
  );
  assert.deepEqual(
    sorted.map((item) => item.id),
    ['stale', 'rebound', 'linked'],
  );
});

void test('invalid, null, empty, and timezone-free dueAt values never crash and sort/group safely', () => {
  const badDueValues = [
    null,
    undefined,
    '',
    'not-a-date',
    '2026-10-20',
    '2026-10-20T12:00:00',
    '2026-02-30T12:00:00+08:00',
    '2026-10-20T25:00:00Z',
  ];
  const tasks = badDueValues.map((dueAt, index) =>
    makeTask(`bad_${index}`, { dueAt }),
  );
  tasks.push(
    makeTask('valid', { dueAt: '2026-10-21T12:00:00+08:00' }),
  );

  const sorted = sortTasks(tasks, 'due_asc', [], NOW_BEIJING_MIDNIGHT);
  assert.equal(sorted[0].id, 'valid');
  assert.equal(sorted.length, tasks.length);

  const urgencyGroups = groupTasks(tasks, 'urgency', [], NOW_BEIJING_MIDNIGHT);
  assert.deepEqual(
    urgencyGroups.map((group) => [group.label, group.tasks.length]),
    [
      ['72小时内', 1],
      ['未设截止', badDueValues.length],
    ],
  );

  const summary = summarizeTaskBoard(tasks, [], NOW_BEIJING_MIDNIGHT);
  assert.equal(summary.overdue, 0);
  assert.equal(summary.dueWithin72h, 1);

  const md = formatTasksMarkdown(tasks, []);
  assert.doesNotMatch(md, /Invalid Date|NaN/);
  assert.match(md, /截止 2026-10-21 12:00/);
});

void test('groupTasks urgency buckets obey Beijing midnight boundaries and canonical bucket order', () => {
  const tasks = [
    makeTask('done_overdue', {
      status: 'done',
      dueAt: '2026-10-10T23:59:59+08:00',
    }),
    makeTask('cancelled_no_due', {
      status: 'cancelled',
      dueAt: null,
    }),
    makeTask('legacy_completed', {
      status: 'completed',
      dueAt: '2026-10-15T12:00:00+08:00',
    }),
    makeTask('midnight_edge', {
      dueAt: '2026-10-19T23:59:59+08:00', // 2026-10-19T15:59:59Z
    }),
    makeTask('exact_72h', {
      dueAt: '2026-10-23T00:00:00+08:00', // exactly +72h from 2026-10-20 00:00+08
    }),
    makeTask('just_over_72h', {
      dueAt: '2026-10-23T00:00:01+08:00',
    }),
    makeTask('exact_7d', {
      dueAt: '2026-10-27T00:00:00+08:00', // exactly +7d from 2026-10-20 00:00+08
    }),
    makeTask('just_over_7d', {
      dueAt: '2026-10-27T00:00:01+08:00',
    }),
    makeTask('no_deadline', {
      dueAt: null,
    }),
  ];

  // One second before Beijing midnight: 2026-10-19 23:59:59+08:00 -> remaining === 0 (not overdue!)
  const beforeMidnight = groupTasks(tasks, 'urgency', [], NOW_BEFORE_MIDNIGHT);
  const beforeMap = Object.fromEntries(
    beforeMidnight.map((group) => [
      group.label,
      group.tasks.map((item) => item.id),
    ]),
  );
  assert.equal(beforeMap['已逾期'], undefined);
  assert.deepEqual(beforeMap['72小时内'], ['midnight_edge']);
  assert.deepEqual(beforeMap['7天内'], ['exact_72h', 'just_over_72h']);
  assert.deepEqual(beforeMap['更晚'], ['exact_7d', 'just_over_7d']);
  assert.deepEqual(beforeMap['未设截止'], ['no_deadline']);
  assert.deepEqual(beforeMap['已完结'], [
    'done_overdue',
    'cancelled_no_due',
    'legacy_completed',
  ]);

  // Exact Beijing midnight: 2026-10-20 00:00:00+08:00 (still UTC 2026-10-19T16:00:00Z!)
  const atMidnight = groupTasks(tasks, 'urgency', [], NOW_BEIJING_MIDNIGHT);
  assert.deepEqual(
    atMidnight.map((group) => group.label),
    ['已逾期', '72小时内', '7天内', '更晚', '未设截止', '已完结'],
  );
  const atMap = Object.fromEntries(
    atMidnight.map((group) => [
      group.label,
      group.tasks.map((item) => item.id),
    ]),
  );
  assert.deepEqual(atMap['已逾期'], ['midnight_edge']);
  assert.deepEqual(atMap['72小时内'], ['exact_72h']);
  assert.deepEqual(atMap['7天内'], ['just_over_72h', 'exact_7d']);
  assert.deepEqual(atMap['更晚'], ['just_over_7d']);
  assert.deepEqual(atMap['未设截止'], ['no_deadline']);
  assert.deepEqual(atMap['已完结'], [
    'done_overdue',
    'cancelled_no_due',
    'legacy_completed',
  ]);

  // Invalid clock fails safely without dropping any task
  const invalidClockGroups = groupTasks(tasks, 'urgency', [], 'invalid-clock');
  const totalPreserved = invalidClockGroups.reduce(
    (sum, group) => sum + group.tasks.length,
    0,
  );
  assert.equal(totalPreserved, tasks.length);
});

void test('groupTasks course grouping resolves courseKey, knowledgeSource, and always sorts 未关联课程 last', () => {
  const courses = [
    { key: 'linear', name: '线性代数' },
    { key: 'algo', name: '算法设计' },
    { key: 'zcourse', name: '自然语言处理' },
  ];
  const tasks = [
    makeTask('unassigned_1', { source: '个人任务' }),
    makeTask('z_task', { courseKey: 'zcourse' }),
    makeTask('linear_key', { courseKey: 'linear' }),
    makeTask('linear_knowledge', {
      knowledgeSource: { courseName: '线性代数' },
    }),
    makeTask('knowledge_only', {
      courseKey: 'deleted_course',
      knowledgeSource: { courseName: '量子力学' },
    }),
    makeTask('algo_task', { courseKey: 'algo' }),
    makeTask('unassigned_2', { courseKey: 'deleted_course' }),
  ];

  const noneGroups = groupTasks(tasks, 'none', courses, NOW_BEIJING_MIDNIGHT);
  assert.equal(noneGroups.length, 1);
  assert.deepEqual(
    noneGroups[0].tasks.map((item) => item.id),
    tasks.map((item) => item.id),
  );

  const courseGroups = groupTasks(
    tasks,
    'course',
    courses,
    NOW_BEIJING_MIDNIGHT,
  );
  const labels = courseGroups.map((group) => group.label);
  assert.equal(labels[labels.length - 1], UNASSIGNED_COURSE_LABEL);
  assert.ok(labels.includes('线性代数'));
  assert.ok(labels.includes('自然语言处理'));
  assert.ok(labels.includes('量子力学'));
  assert.ok(labels.includes('算法设计'));

  const linearGroup = courseGroups.find((group) => group.label === '线性代数');
  assert.deepEqual(
    linearGroup.tasks.map((item) => item.id),
    ['linear_key', 'linear_knowledge'],
  );

  const unassignedGroup = courseGroups.find(
    (group) => group.label === UNASSIGNED_COURSE_LABEL,
  );
  assert.deepEqual(
    unassignedGroup.tasks.map((item) => item.id),
    ['unassigned_1', 'unassigned_2'],
  );
});

void test('summarizeTaskBoard tracks estimatedTaskCount separately from estimatedMinutesTotal and excludes finished tasks from active workload', () => {
  const tasks = [
    makeTask('a_overdue_est', {
      priority: 'high',
      dueAt: '2026-10-19T23:59:59+08:00',
      estimatedMinutes: 45,
    }),
    makeTask('b_urgent_unestimated', {
      priority: 'high',
      dueAt: '2026-10-21T12:00:00+08:00',
      estimatedMinutes: null,
      scheduledEventId: 'ev_b',
    }),
    makeTask('c_later_est', {
      priority: 'normal',
      dueAt: '2026-10-30T12:00:00+08:00',
      estimatedMinutes: 90,
    }),
    makeTask('d_invalid_est', {
      priority: 'low',
      dueAt: null,
      estimatedMinutes: 0,
    }),
    makeTask('e_negative_est', {
      priority: 'low',
      dueAt: null,
      estimatedMinutes: -30,
    }),
    makeTask('f_done_ignored', {
      status: 'done',
      priority: 'high',
      dueAt: '2026-10-10T12:00:00+08:00',
      estimatedMinutes: 120,
    }),
    makeTask('g_cancelled_ignored', {
      status: 'cancelled',
      priority: 'high',
      dueAt: '2026-10-11T12:00:00+08:00',
      estimatedMinutes: 60,
    }),
  ];
  const events = [
    { id: 'ev_b' },
    { id: 'ev_c', taskId: 'c_later_est' },
  ];

  const summary = summarizeTaskBoard(tasks, events, NOW_BEIJING_MIDNIGHT);
  assert.deepEqual(summary, {
    total: 7,
    overdue: 1,
    dueWithin72h: 1,
    unscheduled: 3, // a_overdue_est, d_invalid_est, e_negative_est
    highPriority: 2, // a_overdue_est, b_urgent_unestimated (done/cancelled excluded)
    estimatedMinutesTotal: 135, // 45 + 90
    estimatedTaskCount: 2, // only 2 tasks had valid positive estimatedMinutes
  });

  // Empty list
  assert.deepEqual(summarizeTaskBoard([], [], NOW_BEIJING_MIDNIGHT), {
    total: 0,
    overdue: 0,
    dueWithin72h: 0,
    unscheduled: 0,
    highPriority: 0,
    estimatedMinutesTotal: 0,
    estimatedTaskCount: 0,
  });

  // Invalid clock fails closed for time buckets without throwing
  const invalidNowSummary = summarizeTaskBoard(tasks, events, new Date('invalid'));
  assert.equal(invalidNowSummary.overdue, 0);
  assert.equal(invalidNowSummary.dueWithin72h, 0);
  assert.equal(invalidNowSummary.estimatedMinutesTotal, 135);
  assert.equal(invalidNowSummary.estimatedTaskCount, 2);
});

void test('formatTasksMarkdown escapes newlines and brackets, formats Beijing deadlines, and handles empty list cleanly', () => {
  const emptyMarkdown = formatTasksMarkdown([], []);
  assert.match(emptyMarkdown, /^# 任务清单/);
  assert.doesNotMatch(emptyMarkdown, /- \[[ x]\]/);

  const courses = [{ key: 'c1', name: '物理 [A班]\n实验' }];
  const tasks = [
    makeTask('m1', {
      title: '[第3章] 作业\r\n- [x] 伪造条目 [link](https://example.com) \\slash',
      courseKey: 'c1',
      priority: 'high',
      status: 'in_progress',
      dueAt: '2026-10-19T16:05:00.000Z', // Beijing 2026-10-20 00:05
      estimatedMinutes: 60,
    }),
    makeTask('m2', {
      title: '完成跨年总结',
      status: 'done',
      dueAt: '2026-12-31T16:30:00Z', // Beijing 2027-01-01 00:30
    }),
    makeTask('m3', {
      title: '普通待办任务',
      project: '毕业设计 [一期]\n草稿',
      priority: 'low',
      dueAt: 'invalid-date',
    }),
  ];

  const markdown = formatTasksMarkdown(tasks, courses);
  const lines = markdown.split('\n');
  assert.equal(lines[0], '# 任务清单');
  assert.equal(lines[1], '');
  // Exactly 3 checklist lines — embedded newlines in title/course/project must NOT create extra lines!
  assert.equal(lines.length, 5);
  assert.ok(lines[2].startsWith('- [ ] '));
  assert.ok(lines[3].startsWith('- [x] '));
  assert.ok(lines[4].startsWith('- [ ] '));

  // Verify brackets and backslashes are escaped after the checkbox prefix
  const line2Body = lines[2].slice('- [ ] '.length);
  assert.ok(line2Body.includes('\\[第3章\\] 作业 - \\[x\\] 伪造条目 \\[link\\](https://example.com) \\\\slash'));
  assert.ok(line2Body.includes('物理 \\[A班\\] 实验'));
  assert.ok(line2Body.includes('进行中'));
  assert.ok(line2Body.includes('高优先级'));
  assert.ok(line2Body.includes('截止 2026-10-20 00:05'));
  assert.ok(line2Body.includes('预计 60 分钟'));
  // No unescaped square brackets in any checklist line body
  for (const line of lines.slice(2)) {
    const body = line.slice('- [ ] '.length);
    assert.equal(/(?<!\\)[[\]]/.test(body), false, `Unescaped bracket in: ${line}`);
  }

  assert.ok(lines[3].includes('截止 2027-01-01 00:30'));
  assert.ok(lines[4].includes('项目：毕业设计 \\[一期\\] 草稿'));
  assert.ok(lines[4].includes('低优先级'));
  assert.doesNotMatch(lines[4], /截止|Invalid Date|NaN/);
});

void test('public exports and TaskBoard UI wiring preserve edit drafts and fallback preview', () => {
  assert.equal(TASK_BOARD_SORTS.length, 4);
  assert.equal(TASK_BOARD_GROUPS.length, 3);

  const indexSource = fs.readFileSync(
    path.join(__dirname, '../modules/tasks/index.ts'),
    'utf8',
  );
  for (const symbol of [
    'sortTasks',
    'groupTasks',
    'summarizeTaskBoard',
    'formatTasksMarkdown',
  ]) {
    assert.ok(
      indexSource.includes(symbol),
      `modules/tasks/index.ts must export ${symbol}`,
    );
  }

  const boardSource = fs.readFileSync(
    path.join(__dirname, '../modules/tasks/components/TaskBoard.tsx'),
    'utf8',
  );
  assert.ok(boardSource.includes('复制 Markdown 清单'));
  assert.ok(boardSource.includes('readOnly'));
  assert.ok(boardSource.includes('TASK_BOARD_SORTS'));
  assert.ok(boardSource.includes('TASK_BOARD_GROUPS'));
  assert.ok(boardSource.includes('summarizeTaskBoard'));
  assert.ok(boardSource.includes('formatTasksMarkdown'));
  // Ensure copyMarkdownChecklist never closes the form or clears dirty draft state
  const copyFnMatch = boardSource.match(
    /async function copyMarkdownChecklist\(\)[\s\S]*?\n {2}\}/,
  );
  assert.ok(copyFnMatch, 'copyMarkdownChecklist function should exist');
  assert.doesNotMatch(copyFnMatch[0], /closeForm|setFormOpen|setEditing|onDirty/);
});
