const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

function loadTsModule(entryPath) {
  const cache = new Map();
  function resolveFile(fromFile, specifier) {
    const base = path.resolve(path.dirname(fromFile), specifier);
    for (const candidate of [
      base,
      `${base}.ts`,
      `${base}.tsx`,
      path.join(base, 'index.ts'),
      path.join(base, 'index.tsx'),
    ]) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    }
    throw new Error(`Cannot resolve ${specifier} from ${fromFile}`);
  }
  function loadFile(file) {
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
    const exports = {};
    cache.set(file, exports);
    const fn = vm.runInThisContext(`(function(exports,require){${transpiled}\n})`, {
      filename: file,
    });
    fn(exports, specifier => {
      if (specifier.endsWith('.css')) return {};
      if (specifier.startsWith('.')) {
        return loadFile(resolveFile(file, specifier));
      }
      return require(specifier);
    });
    return exports;
  }
  return loadFile(entryPath);
}

const examSprintApi = loadTsModule(path.join(root, 'modules/exam-sprint/index.ts'));

test('buildChapterCheckpoints generates spaced dates for 30d window and compresses tight windows without landing on/after examDate', () => {
  const { buildChapterCheckpoints } = examSprintApi;

  // 30-day window (no compression needed)
  assert.deepEqual(buildChapterCheckpoints('2026-05-01', '2026-05-31', 'easy'), [
    '2026-05-03',
    '2026-05-07',
    '2026-05-15',
  ]);
  assert.deepEqual(buildChapterCheckpoints('2026-05-01', '2026-05-31', 'medium'), [
    '2026-05-02',
    '2026-05-04',
    '2026-05-08',
    '2026-05-15',
  ]);
  assert.deepEqual(buildChapterCheckpoints('2026-05-01', '2026-05-31', 'hard'), [
    '2026-05-02',
    '2026-05-03',
    '2026-05-05',
    '2026-05-08',
    '2026-05-13',
  ]);

  // 14-day window: medium maxInterval=14 must compress into [startDate, examDate - 1]
  const medium14 = buildChapterCheckpoints('2026-05-01', '2026-05-15', 'medium');
  assert.equal(medium14.length, 4);
  assert.equal(medium14.at(-1), '2026-05-14');
  assert.ok(medium14.every(d => d >= '2026-05-01' && d < '2026-05-15'));

  // 5-day window (proportional compression + deduplication)
  for (const difficulty of ['easy', 'medium', 'hard']) {
    const dates = buildChapterCheckpoints('2026-05-01', '2026-05-06', difficulty);
    assert.ok(dates.length >= 1, `${difficulty} should have at least 1 checkpoint`);
    assert.equal(new Set(dates).size, dates.length, 'must deduplicate same-day dates');
    assert.deepEqual(
      [...dates].sort((a, b) => a.localeCompare(b)),
      dates,
      'must stay strictly sorted',
    );
    assert.ok(
      dates.every(d => d >= '2026-05-01' && d <= '2026-05-05'),
      `${difficulty} dates must lie strictly within [startDate, examDate - 1]`,
    );
    assert.equal(dates.at(-1), '2026-05-05', 'final compressed review lands on examDate - 1');
  }
  assert.deepEqual(buildChapterCheckpoints('2026-05-01', '2026-05-06', 'hard'), [
    '2026-05-01',
    '2026-05-02',
    '2026-05-03',
    '2026-05-05',
  ]);

  // 1-day window (exam tomorrow): single eve review on startDate, never on examDate
  for (const difficulty of ['easy', 'medium', 'hard']) {
    assert.deepEqual(buildChapterCheckpoints('2026-05-05', '2026-05-06', difficulty), ['2026-05-05']);
  }

  // Exam day (0 remaining) and past exam (< 0 remaining): return [] cleanly, never throw
  assert.deepEqual(buildChapterCheckpoints('2026-05-06', '2026-05-06', 'hard'), []);
  assert.deepEqual(buildChapterCheckpoints('2026-05-10', '2026-05-06', 'medium'), []);

  // Invalid inputs return [] cleanly
  assert.deepEqual(buildChapterCheckpoints('2026-02-29', '2026-03-20', 'easy'), []);
  assert.deepEqual(buildChapterCheckpoints('2026-05-01', 'bad-date', 'medium'), []);
  assert.deepEqual(buildChapterCheckpoints('2026-05-01', '2026-05-20', 'extreme'), []);
});

test('date math handles leap years, non-leap February, month boundaries, year rollover, and Beijing clock', () => {
  const { buildChapterCheckpoints, isValidIsoDate, addDaysIso, diffDaysIso, getBeijingTodayIso } =
    examSprintApi;

  assert.equal(isValidIsoDate('2024-02-29'), true);
  assert.equal(isValidIsoDate('2026-02-29'), false);
  assert.equal(isValidIsoDate('2026-04-31'), false);
  assert.equal(isValidIsoDate('2026-13-01'), false);

  // Leap year Feb 27, 2024 includes Feb 29
  assert.deepEqual(buildChapterCheckpoints('2024-02-27', '2024-03-25', 'hard'), [
    '2024-02-28',
    '2024-02-29',
    '2024-03-02',
    '2024-03-05',
    '2024-03-10',
  ]);

  // Non-leap year Feb 27, 2026 skips Feb 29 directly to Mar 1
  assert.deepEqual(buildChapterCheckpoints('2026-02-27', '2026-03-25', 'hard'), [
    '2026-02-28',
    '2026-03-01',
    '2026-03-03',
    '2026-03-06',
    '2026-03-11',
  ]);

  // Year rollover Dec 30 -> Jan
  assert.deepEqual(buildChapterCheckpoints('2026-12-30', '2027-01-25', 'medium'), [
    '2026-12-31',
    '2027-01-02',
    '2027-01-06',
    '2027-01-13',
  ]);

  assert.equal(addDaysIso('2024-02-28', 1), '2024-02-29');
  assert.equal(addDaysIso('2026-02-28', 1), '2026-03-01');
  assert.equal(diffDaysIso('2024-02-28', '2024-03-01'), 2);
  assert.equal(diffDaysIso('2026-02-28', '2026-03-01'), 1);

  // Beijing UTC+8 rollover
  assert.equal(getBeijingTodayIso(new Date('2026-05-10T16:30:00.000Z')), '2026-05-11');
  assert.equal(getBeijingTodayIso(new Date('2026-05-10T15:59:59.000Z')), '2026-05-10');
});

test('dailyReviewQueue classifies active overdue/dueToday/upcoming items, keeps exam-day active, and isolates pastExams', () => {
  const { dailyReviewQueue } = examSprintApi;

  const exams = [
    {
      id: 'active-1',
      title: '高等数学',
      subject: '数学',
      examDate: '2026-05-20',
      createdAt: '2026-05-01',
      chapters: [
        {
          id: 'ch-1',
          title: '中值定理',
          difficulty: 'hard',
          startDate: '2026-05-01',
          checkpoints: ['2026-05-05', '2026-05-08', '2026-05-10', '2026-05-14'],
          completedStage: 1, // 2026-05-05 done; 05-08 overdue (isNext), 05-10 today, 05-14 upcoming
          history: [{ completedStage: 0, checkpointDate: '2026-05-05', completedAt: '2026-05-05' }],
        },
        {
          id: 'ch-2',
          title: '定积分',
          difficulty: 'easy',
          startDate: '2026-05-08',
          checkpoints: ['2026-05-10', '2026-05-14'],
          completedStage: 0, // 05-10 today (isNext), 05-14 upcoming
          history: [],
        },
      ],
    },
    {
      id: 'exam-day',
      title: '大学英语',
      subject: '外语',
      examDate: '2026-05-10',
      createdAt: '2026-05-01',
      chapters: [
        {
          id: 'en-1',
          title: '阅读精练',
          difficulty: 'medium',
          startDate: '2026-05-01',
          checkpoints: ['2026-05-09'],
          completedStage: 0,
          history: [],
        },
      ],
    },
    {
      id: 'past-1',
      title: '线性代数（已结束）',
      subject: '数学',
      examDate: '2026-05-09',
      createdAt: '2026-04-20',
      chapters: [
        {
          id: 'la-1',
          title: '特征值',
          difficulty: 'hard',
          startDate: '2026-04-20',
          checkpoints: ['2026-04-25', '2026-05-08'],
          completedStage: 0,
          history: [],
        },
      ],
    },
  ];

  const queue = dailyReviewQueue(exams, '2026-05-10');
  assert.equal(queue.todayIso, '2026-05-10');
  assert.deepEqual(
    queue.pastExams.map(e => e.id),
    ['past-1'],
  );

  // Overdue: ch-1 (05-08, active-1) and en-1 (05-09, exam-day); past-1 must NOT appear
  assert.deepEqual(
    queue.overdue.map(item => `${item.examId}:${item.chapterId}:${item.checkpointDate}:${item.isNext}`),
    ['active-1:ch-1:2026-05-08:true', 'exam-day:en-1:2026-05-09:true'],
  );
  assert.equal(queue.overdue[1].daysUntilExam, 0);

  // Due today: ch-1 (stage 2, isNext=false because stage 1 overdue) and ch-2 (stage 0, isNext=true)
  assert.equal(queue.dueToday.length, 2);
  const dueByChapter = new Map(queue.dueToday.map(item => [item.chapterId, item]));
  assert.equal(dueByChapter.get('ch-1').isNext, false);
  assert.equal(dueByChapter.get('ch-2').isNext, true);

  // Upcoming: ch-1 and ch-2 on 2026-05-14
  assert.equal(queue.upcoming.length, 2);
  assert.ok(queue.upcoming.every(item => item.checkpointDate === '2026-05-14'));
});

test('advanceChapterReview and undoChapterReview are pure, maintain history snapshots, and handle bounds', () => {
  const { advanceChapterReview, undoChapterReview } = examSprintApi;

  const ch0 = {
    id: 'c1',
    title: '图论算法',
    difficulty: 'hard',
    startDate: '2026-05-01',
    checkpoints: ['2026-05-02', '2026-05-03'],
    completedStage: 0,
    history: [],
  };

  // Undo at stage 0 is idempotent
  assert.equal(undoChapterReview(ch0), ch0);

  const ch1 = advanceChapterReview(ch0, '2026-05-02');
  assert.equal(ch0.completedStage, 0, 'must not mutate input chapter');
  assert.equal(ch0.history.length, 0);
  assert.equal(ch1.completedStage, 1);
  assert.deepEqual(ch1.history, [
    { completedStage: 0, checkpointDate: '2026-05-02', completedAt: '2026-05-02' },
  ]);

  const ch2 = advanceChapterReview(ch1, '2026-05-03');
  assert.equal(ch2.completedStage, 2);
  assert.equal(ch2.history.length, 2);

  // Advance beyond max stage is idempotent
  assert.equal(advanceChapterReview(ch2, '2026-05-04'), ch2);

  // 1-click Undo restores previous stage and history exactly
  const undone1 = undoChapterReview(ch2);
  assert.deepEqual(undone1, ch1);
  const undone0 = undoChapterReview(undone1);
  assert.deepEqual(undone0, ch0);
  assert.equal(undoChapterReview(undone0), undone0);

  // Undo without history still decrements safely
  const legacyChapter = { ...ch0, completedStage: 2, history: [] };
  const legacyUndone = undoChapterReview(legacyChapter);
  assert.equal(legacyUndone.completedStage, 1);
  assert.deepEqual(legacyUndone.history, []);
});

test('examReadiness uses difficulty weights (1/2/3) and suggestDailyPace avoids NaN/Infinity on edge cases', () => {
  const { examReadiness, suggestDailyPace } = examSprintApi;

  // 0 chapters edge case
  const emptyExam = {
    id: 'e0',
    title: '空考试',
    subject: '',
    examDate: '2026-05-20',
    createdAt: '2026-05-01',
    chapters: [],
  };
  assert.equal(examReadiness(emptyExam), 0);
  const emptyPace = suggestDailyPace(emptyExam, '2026-05-10');
  assert.equal(emptyPace.remainingCheckpoints, 0);
  assert.equal(emptyPace.checkpointsPerDay, 0);
  assert.equal(emptyPace.status, 'completed');
  assert.ok(Number.isFinite(emptyPace.checkpointsPerDay));

  // Difficulty weighting: easy(1) 100% + hard(3) 0% = 25%; easy(1) 0% + hard(3) 100% = 75%
  const easyDoneHardZero = {
    ...emptyExam,
    chapters: [
      {
        id: 'a',
        title: '基础章',
        difficulty: 'easy',
        startDate: '2026-05-01',
        checkpoints: ['2026-05-03', '2026-05-07'],
        completedStage: 2,
        history: [],
      },
      {
        id: 'b',
        title: '难点章',
        difficulty: 'hard',
        startDate: '2026-05-01',
        checkpoints: ['2026-05-02', '2026-05-04', '2026-05-08', '2026-05-12'],
        completedStage: 0,
        history: [],
      },
    ],
  };
  assert.equal(examReadiness(easyDoneHardZero), 25);

  const hardDoneEasyZero = {
    ...emptyExam,
    chapters: [
      { ...easyDoneHardZero.chapters[0], completedStage: 0 },
      { ...easyDoneHardZero.chapters[1], completedStage: 4 },
    ],
  };
  assert.equal(examReadiness(hardDoneEasyZero), 75);

  // Chapter with 0 checkpoints never produces NaN
  const zeroCheckpointExam = {
    ...emptyExam,
    chapters: [
      {
        id: 'z1',
        title: '当日新增章节',
        difficulty: 'medium',
        startDate: '2026-05-20',
        checkpoints: [],
        completedStage: 0,
        history: [],
      },
    ],
  };
  assert.equal(examReadiness(zeroCheckpointExam), 0);

  // Pace calculation: 4 remaining checkpoints across 2 days => 2 / day (on-track)
  const pace2 = suggestDailyPace(easyDoneHardZero, '2026-05-18');
  assert.equal(pace2.remainingCheckpoints, 4);
  assert.equal(pace2.remainingDays, 2);
  assert.equal(pace2.checkpointsPerDay, 2);
  assert.equal(pace2.status, 'on-track');

  // Intense pace: 4 remaining in 1 day => 4 / day (intense)
  const paceIntense = suggestDailyPace(easyDoneHardZero, '2026-05-19');
  assert.equal(paceIntense.checkpointsPerDay, 4);
  assert.equal(paceIntense.status, 'intense');

  // Remaining days = 0 (exam day): finite number, never Infinity or NaN
  const paceExamDay = suggestDailyPace(easyDoneHardZero, '2026-05-20');
  assert.equal(paceExamDay.remainingDays, 0);
  assert.equal(paceExamDay.status, 'exam-day');
  assert.equal(paceExamDay.checkpointsPerDay, 4);
  assert.ok(Number.isFinite(paceExamDay.checkpointsPerDay));

  // Past exam (remaining days < 0): finite 0, status = past
  const pacePast = suggestDailyPace(easyDoneHardZero, '2026-05-25');
  assert.equal(pacePast.remainingDays, 0);
  assert.equal(pacePast.checkpointsPerDay, 0);
  assert.equal(pacePast.status, 'past');
});

test('storage enforces key isolation, non-destructive corrupt-JSON recovery, SecurityError/QuotaExceededError safety, limits, and pub/sub unsubscribe', () => {
  const {
    EXAM_SPRINT_STORAGE_KEY,
    MAX_EXAMS,
    MAX_CHAPTERS_PER_EXAM,
    createExamSprintStore,
    exportExamSprintJson,
    parseExamSprintImport,
  } = examSprintApi;

  assert.equal(EXAM_SPRINT_STORAGE_KEY, 'qishi-standalone-exam-sprint-v1');

  // 1. Corrupt JSON non-destructive fallback
  const corruptRaw = '{corrupt-exam-sprint-json';
  const corruptStorage = createMemoryStorage({ [EXAM_SPRINT_STORAGE_KEY]: corruptRaw });
  const corruptStore = createExamSprintStore({
    storage: corruptStorage,
    getTodayIso: () => '2026-05-10',
  });
  const corruptSnap = corruptStore.getSnapshot();
  assert.equal(corruptSnap.status, 'corrupt');
  assert.equal(corruptSnap.exams.length, 0);
  assert.equal(corruptSnap.hasCorruptRawBackup, true);
  assert.ok(corruptSnap.error && corruptSnap.error.length > 0);
  assert.equal(
    corruptStorage.getItem(EXAM_SPRINT_STORAGE_KEY),
    corruptRaw,
    'must NEVER overwrite corrupt JSON automatically',
  );
  assert.equal(corruptStore.readRawStorage(), corruptRaw);

  // Normal write refuses to clobber corrupt raw storage
  const blockedAdd = corruptStore.addExam({ title: '测试考试', examDate: '2026-05-25' });
  assert.equal(blockedAdd.ok, false);
  assert.equal(corruptStorage.getItem(EXAM_SPRINT_STORAGE_KEY), corruptRaw);

  // Explicit resetAll clears storage and restores ready status
  const resetRes = corruptStore.resetAll();
  assert.equal(resetRes.ok, true);
  assert.equal(corruptStore.getSnapshot().status, 'ready');
  assert.equal(corruptStorage.getItem(EXAM_SPRINT_STORAGE_KEY), null);

  // 2. SecurityError safety
  const securityStorage = {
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
    removeItem() {
      const err = new Error('Access denied');
      err.name = 'SecurityError';
      throw err;
    },
  };
  const secStore = createExamSprintStore({
    storage: securityStorage,
    getTodayIso: () => '2026-05-10',
  });
  assert.equal(secStore.getSnapshot().status, 'storage-unavailable');
  assert.equal(secStore.addExam({ title: '物理', examDate: '2026-05-20' }).ok, false);

  // 3. QuotaExceededError safety preserves last persisted state
  const quotaMem = createMemoryStorage();
  let failQuota = false;
  const quotaStorage = {
    getItem: key => quotaMem.getItem(key),
    removeItem: key => quotaMem.removeItem(key),
    setItem(key, value) {
      if (failQuota) {
        const err = new Error('Storage quota exceeded');
        err.name = 'QuotaExceededError';
        throw err;
      }
      quotaMem.setItem(key, value);
    },
  };
  const quotaStore = createExamSprintStore({
    storage: quotaStorage,
    getTodayIso: () => '2026-05-10',
  });
  assert.equal(quotaStore.addExam({ title: '已保存考试', examDate: '2026-05-25' }).ok, true);
  failQuota = true;
  const quotaFail = quotaStore.addExam({ title: '超配额考试', examDate: '2026-05-28' });
  assert.equal(quotaFail.ok, false);
  assert.equal(quotaStore.getSnapshot().status, 'quota-exceeded');
  assert.equal(quotaStore.getSnapshot().exams.length, 1, 'must keep previous persisted exam intact');

  // 4. SSR-safe (storage: null) + pub/sub subscribe & unsubscribe cleanup
  const memStore = createExamSprintStore({ storage: null, getTodayIso: () => '2026-05-10' });
  let callsA = 0;
  let callsB = 0;
  const unsubA = memStore.subscribe(() => {
    callsA += 1;
  });
  const unsubB = memStore.subscribe(() => {
    callsB += 1;
  });
  assert.equal(memStore.getSubscriberCount(), 2);

  const created = memStore.addExam({ title: '操作系统', subject: '计算机', examDate: '2026-05-20' });
  assert.equal(created.ok, true);
  assert.equal(callsA, 1);
  assert.equal(callsB, 1);

  unsubA();
  assert.equal(memStore.getSubscriberCount(), 1);
  const examId = memStore.getSnapshot().exams[0].id;
  const chAdded = memStore.addChapter(examId, {
    title: '进程调度',
    difficulty: 'medium',
    startDate: '2026-05-10',
  });
  assert.equal(chAdded.ok, true);
  assert.equal(callsA, 1, 'unsubscribed listener A must not fire');
  assert.equal(callsB, 2);

  // Advance & Undo via store
  const chapId = memStore.getSnapshot().exams[0].chapters[0].id;
  assert.equal(memStore.advanceChapter(examId, chapId, '2026-05-11').ok, true);
  assert.equal(memStore.getSnapshot().exams[0].chapters[0].completedStage, 1);
  assert.equal(memStore.undoChapter(examId, chapId).ok, true);
  assert.equal(memStore.getSnapshot().exams[0].chapters[0].completedStage, 0);

  unsubB();
  unsubB(); // idempotent unsubscribe
  assert.equal(memStore.getSubscriberCount(), 0);
  memStore.deleteChapter(examId, chapId);
  assert.equal(callsB, 4, 'unsubscribed listener B must not fire after cleanup');

  // 5. Validation limits (max 50 exams, max 100 chapters/exam, valid dates & difficulties)
  const limitStore = createExamSprintStore({ storage: null, getTodayIso: () => '2026-05-10' });
  assert.equal(limitStore.addExam({ title: '坏日期', examDate: '2026-02-29' }).ok, false);
  for (let i = 0; i < MAX_EXAMS; i += 1) {
    assert.equal(
      limitStore.addExam({ title: `考试 ${i + 1}`, examDate: '2026-06-15' }).ok,
      true,
    );
  }
  const overExamLimit = limitStore.addExam({ title: '第 51 场考试', examDate: '2026-06-15' });
  assert.equal(overExamLimit.ok, false);
  assert.match(overExamLimit.error, /50/);

  const firstExamId = limitStore.getSnapshot().exams[0].id;
  assert.equal(
    limitStore.addChapter(firstExamId, {
      title: '非法难度',
      difficulty: 'impossible',
      startDate: '2026-05-10',
    }).ok,
    false,
  );
  for (let j = 0; j < MAX_CHAPTERS_PER_EXAM; j += 1) {
    assert.equal(
      limitStore.addChapter(firstExamId, {
        title: `第 ${j + 1} 章`,
        difficulty: 'easy',
        startDate: '2026-05-10',
      }).ok,
      true,
    );
  }
  const overChapterLimit = limitStore.addChapter(firstExamId, {
    title: '第 101 章',
    difficulty: 'easy',
    startDate: '2026-05-10',
  });
  assert.equal(overChapterLimit.ok, false);
  assert.match(overChapterLimit.error, /100/);

  // 6. Export / Import preview validation & round-trip
  const exported = exportExamSprintJson(limitStore.getSnapshot().exams.slice(0, 1), '2026-05-10');
  const preview = parseExamSprintImport(exported);
  assert.equal(preview.ok, true);
  assert.equal(preview.examCount, 1);
  assert.equal(preview.chapterCount, MAX_CHAPTERS_PER_EXAM);

  // Import rejects checkpoint landing on or after examDate
  const badCheckpointImport = parseExamSprintImport(
    JSON.stringify({
      version: 1,
      exams: [
        {
          id: 'bad-1',
          title: '非法节点',
          subject: '',
          examDate: '2026-05-10',
          createdAt: '2026-05-01',
          chapters: [
            {
              id: 'c-bad',
              title: '第一章',
              difficulty: 'easy',
              startDate: '2026-05-01',
              checkpoints: ['2026-05-10'],
              completedStage: 0,
              history: [],
            },
          ],
        },
      ],
    }),
  );
  assert.equal(badCheckpointImport.ok, false);
  assert.match(badCheckpointImport.error, /严格早于考试日期/);

  // Schema-invalid JSON triggers non-destructive corrupt status and can recover via applyImport
  const schemaBadRaw = JSON.stringify({ version: 99, exams: [] });
  const schemaBadStorage = createMemoryStorage({ [EXAM_SPRINT_STORAGE_KEY]: schemaBadRaw });
  const schemaBadStore = createExamSprintStore({
    storage: schemaBadStorage,
    getTodayIso: () => '2026-05-10',
  });
  assert.equal(schemaBadStore.getSnapshot().status, 'corrupt');
  assert.equal(schemaBadStore.getSnapshot().hasCorruptRawBackup, true);
  assert.equal(schemaBadStorage.getItem(EXAM_SPRINT_STORAGE_KEY), schemaBadRaw);
  assert.equal(schemaBadStore.applyImport(preview.exams).ok, true);
  assert.equal(schemaBadStore.getSnapshot().status, 'ready');
  assert.equal(schemaBadStore.getSnapshot().hasCorruptRawBackup, false);
  assert.equal(schemaBadStore.getSnapshot().exams.length, 1);
});

test('StandaloneModule manifest, registry contract, lazy UI components, and AI context summary all work cleanly', async () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const { examSprint } = loadTsModule(path.join(root, 'modules/exam-sprint/manifest.tsx'));
  const { standaloneModules, manifests } = loadTsModule(
    path.join(root, 'application/module-registry.ts'),
  );
  const { validateRegistry } = loadTsModule(
    path.join(root, 'application/renderer-shell/registry.ts'),
  );

  assert.equal(examSprint.id, 'exam-sprint');
  assert.equal(examSprint.standalone, true);
  assert.equal(examSprint.contractVersion, 1);
  assert.deepEqual(examSprint.requires, []);
  assert.deepEqual(examSprint.optional, []);
  assert.equal(examSprint.pages.length, 1);
  assert.equal(examSprint.navigation.length, 1);
  assert.equal(examSprint.navigation[0].target, examSprint.pages[0].id);
  assert.equal(examSprint.dashboardCards.length, 1);
  assert.equal(examSprint.context.title, '引用考前复习摘要');
  assert.equal(typeof examSprint.context.readSummary, 'function');

  assert.ok(
    standaloneModules.some(mod => mod.id === 'exam-sprint'),
    'examSprint must be registered in standaloneModules',
  );
  const states = validateRegistry(manifests);
  assert.equal(states.get('exam-sprint')?.available, true);

  // Lazy page and card components load and SSR-render cleanly with zero browser globals
  const pageMod = await examSprint.pages[0].load();
  const cardMod = await examSprint.dashboardCards[0].load();
  assert.equal(typeof pageMod.default, 'function');
  assert.equal(typeof cardMod.default, 'function');
  const pageHtml = renderToStaticMarkup(React.createElement(pageMod.default));
  const cardHtml = renderToStaticMarkup(React.createElement(cardMod.default));
  assert.match(pageHtml, /考前冲刺/);
  assert.match(pageHtml, /今日复习队列/);
  assert.match(cardHtml, /考前冲刺/);

  // Empty summary works cleanly
  const emptySummary = await examSprint.context.readSummary();
  assert.match(emptySummary, /考前复习摘要/);

  // Non-empty formatted summary highlights overdue & today review chapters
  const richSummary = examSprintApi.formatExamSprintSummary(
    [
      {
        id: 'e1',
        title: '高等数学期末',
        subject: '数学',
        examDate: '2026-05-15',
        createdAt: '2026-05-01',
        chapters: [
          {
            id: 'c1',
            title: '微分中值定理',
            difficulty: 'hard',
            startDate: '2026-05-01',
            checkpoints: ['2026-05-08', '2026-05-10', '2026-05-14'],
            completedStage: 0,
            history: [],
          },
        ],
      },
    ],
    '2026-05-10',
  );
  assert.match(richSummary, /已逾期（1 项）/);
  assert.match(richSummary, /今日待复习（1 项）/);
  assert.match(richSummary, /高等数学期末｜微分中值定理/);
  assert.match(richSummary, /准备度 0%/);
});
