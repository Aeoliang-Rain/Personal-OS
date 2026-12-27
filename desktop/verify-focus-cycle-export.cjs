const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const { PersonalOsStore } = require('./personal-os-store.cjs');

const moduleCache = new Map();
function loadTs(filename) {
  if (moduleCache.has(filename)) return moduleCache.get(filename).exports;
  const loaded = { exports: {} };
  moduleCache.set(filename, loaded);
  const output = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInThisContext(`(function(exports,require,module){${output}\n})`, { filename })(
    loaded.exports,
    (specifier) => {
      if (!specifier.startsWith('.')) return require(specifier);
      const resolved = path.resolve(path.dirname(filename), specifier);
      return path.extname(resolved) ? require(resolved) : loadTs(`${resolved}.ts`);
    },
    loaded,
  );
  return loaded.exports;
}

const focusReview = loadTs(path.resolve(__dirname, '../modules/focus-review/index.ts'));

test('4-round Pomodoro cycle queues short breaks for rounds 1-3 and long break on round 4 without auto-starting', () => {
  let state = focusReview.createPomodoroCycle();
  assert.deepEqual(state.policy, { shortBreakMinutes: 5, longBreakMinutes: 15, longBreakInterval: 4 });
  assert.equal(state.phase, 'focus');
  assert.equal(state.completedRounds, 0);
  assert.equal(state.pendingBreak, null);
  assert.equal(focusReview.describeCycleBanner(state), null);

  for (let round = 1; round <= 3; round += 1) {
    const afterFocus = focusReview.completeFocusRound(state);
    // Input state must remain untouched (pure transition).
    assert.equal(state.completedRounds, round - 1);
    assert.equal(afterFocus.completedRounds, round);
    assert.equal(afterFocus.phase, 'focus', 'completing focus must NOT auto-start break phase');
    assert.equal(afterFocus.pendingBreak, 'short_break');

    const pendingBanner = focusReview.describeCycleBanner(afterFocus);
    assert.equal(pendingBanner.kind, 'pending_break');
    assert.equal(pendingBanner.text, `第 ${round} 轮专注完成 · 建议短休 5 分钟`);

    const onBreak = focusReview.startBreak(afterFocus);
    assert.equal(onBreak.phase, 'short_break');
    assert.equal(onBreak.pendingBreak, null);
    assert.equal(focusReview.shouldRecordActivity(onBreak.phase), false);
    assert.equal(focusReview.breakDurationMinutes(onBreak.phase, onBreak.policy), 5);
    assert.throws(() => focusReview.completeFocusRound(onBreak), /不在专注阶段/);

    const activeBanner = focusReview.describeCycleBanner(onBreak);
    assert.equal(activeBanner.kind, 'active_break');
    assert.match(activeBanner.text, /短休中（5 分钟）/);

    state = focusReview.completeBreak(onBreak);
    assert.equal(state.phase, 'focus');
    assert.equal(state.completedRounds, round);
    assert.equal(state.pendingBreak, null);
    assert.equal(focusReview.shouldRecordActivity(state.phase), true);
  }

  // Round 4 queues long_break (15 minutes) without auto-starting.
  const afterRound4 = focusReview.completeFocusRound(state);
  assert.equal(afterRound4.completedRounds, 4);
  assert.equal(afterRound4.phase, 'focus');
  assert.equal(afterRound4.pendingBreak, 'long_break');
  assert.equal(focusReview.describeCycleBanner(afterRound4).text, '第 4 轮专注完成 · 建议长休 15 分钟');

  const onLongBreak = focusReview.startBreak(afterRound4);
  assert.equal(onLongBreak.phase, 'long_break');
  assert.equal(onLongBreak.pendingBreak, null);
  assert.equal(focusReview.shouldRecordActivity(onLongBreak.phase), false);
  assert.equal(focusReview.breakDurationMinutes(onLongBreak.phase, onLongBreak.policy), 15);

  const afterLongBreak = focusReview.completeBreak(onLongBreak);
  assert.equal(afterLongBreak.phase, 'focus');
  assert.equal(afterLongBreak.completedRounds, 4);
  assert.equal(afterLongBreak.pendingBreak, null);

  // Round 5 wraps back to short_break; round 8 queues long_break again.
  let wrapped = focusReview.completeFocusRound(afterLongBreak);
  assert.equal(wrapped.completedRounds, 5);
  assert.equal(wrapped.pendingBreak, 'short_break');
  for (const expected of ['short_break', 'short_break', 'long_break']) {
    wrapped = focusReview.completeFocusRound(focusReview.skipBreak(wrapped));
    assert.equal(wrapped.pendingBreak, expected);
  }
  assert.equal(wrapped.completedRounds, 8);
});

test('skipBreak and returnToFocus clear queued or active breaks while preserving completedRounds', () => {
  const afterRound1 = focusReview.completeFocusRound(focusReview.createPomodoroCycle({ longBreakInterval: 2 }));
  assert.equal(afterRound1.pendingBreak, 'short_break');

  const skippedPending = focusReview.skipBreak(afterRound1);
  assert.equal(skippedPending.phase, 'focus');
  assert.equal(skippedPending.pendingBreak, null);
  assert.equal(skippedPending.completedRounds, 1);

  const afterRound2 = focusReview.completeFocusRound(skippedPending);
  assert.equal(afterRound2.completedRounds, 2);
  assert.equal(afterRound2.pendingBreak, 'long_break');

  const inLongBreak = focusReview.startBreak(afterRound2);
  assert.equal(inLongBreak.phase, 'long_break');

  const returned = focusReview.returnToFocus(inLongBreak);
  assert.equal(returned.phase, 'focus');
  assert.equal(returned.pendingBreak, null);
  assert.equal(returned.completedRounds, 2);

  const skippedActive = focusReview.skipBreak(inLongBreak);
  assert.equal(skippedActive.phase, 'focus');
  assert.equal(skippedActive.pendingBreak, null);
  assert.equal(skippedActive.completedRounds, 2);
});

test('policy validation enforces strict bounds and rejects NaN, non-integers, and out-of-range configs', () => {
  assert.deepEqual(
    focusReview.validatePomodoroCyclePolicy({ shortBreakMinutes: 1, longBreakMinutes: 5, longBreakInterval: 2 }),
    { shortBreakMinutes: 1, longBreakMinutes: 5, longBreakInterval: 2 },
  );
  assert.deepEqual(
    focusReview.validatePomodoroCyclePolicy({ shortBreakMinutes: 30, longBreakMinutes: 60, longBreakInterval: 8 }),
    { shortBreakMinutes: 30, longBreakMinutes: 60, longBreakInterval: 8 },
  );

  const invalidConfigs = [
    null,
    [],
    'invalid',
    42,
    { shortBreakMinutes: 0 },
    { shortBreakMinutes: -1 },
    { shortBreakMinutes: 31 },
    { shortBreakMinutes: 5.5 },
    { shortBreakMinutes: Number.NaN },
    { shortBreakMinutes: Number.POSITIVE_INFINITY },
    { shortBreakMinutes: '5' },
    { shortBreakMinutes: null },
    { longBreakMinutes: 4 },
    { longBreakMinutes: 0 },
    { longBreakMinutes: 61 },
    { longBreakMinutes: 15.2 },
    { longBreakMinutes: Number.NaN },
    { longBreakMinutes: Number.NEGATIVE_INFINITY },
    { longBreakInterval: 1 },
    { longBreakInterval: 0 },
    { longBreakInterval: 9 },
    { longBreakInterval: 3.5 },
    { longBreakInterval: Number.NaN },
    { longBreakInterval: Number.POSITIVE_INFINITY },
  ];

  for (const config of invalidConfigs) {
    assert.throws(() => focusReview.validatePomodoroCyclePolicy(config), RangeError, `expected reject for ${JSON.stringify(config)}`);
    assert.throws(() => focusReview.createPomodoroCycle(config), RangeError);
  }

  // updateCyclePolicy recomputes queued break when longBreakInterval changes.
  let state = focusReview.createPomodoroCycle();
  state = focusReview.completeFocusRound(state);
  state = focusReview.completeFocusRound(focusReview.skipBreak(state));
  assert.equal(state.completedRounds, 2);
  assert.equal(state.pendingBreak, 'short_break');
  const updated = focusReview.updateCyclePolicy(state, { longBreakInterval: 2, longBreakMinutes: 20 });
  assert.equal(updated.pendingBreak, 'long_break');
  assert.equal(updated.policy.longBreakMinutes, 20);
  assert.throws(() => focusReview.updateCyclePolicy(state, { longBreakInterval: 99 }), RangeError);
});

test('accounting invariant: spy asserts ZERO recordActivity calls during break phases and cancels active focus before switching', async () => {
  let nowMs = 1_000;
  let sessionSeq = 0;
  let failCancel = false;
  const activityCalls = [];
  const notifyCalls = [];
  const notices = [];

  const desktopSpy = {
    async recordActivity(command) {
      activityCalls.push({ ...command });
      if (command.type === 'cancel' && failCancel) {
        throw new Error('simulated cancel failure');
      }
      if (command.type === 'start') {
        sessionSeq += 1;
        return { id: `session-${sessionSeq}`, status: 'running' };
      }
      return { id: command.sessionId ?? `session-${sessionSeq}`, status: command.type };
    },
    async notify(title, body) {
      notifyCalls.push({ title, body });
      return { ok: true };
    },
  };

  const controller = focusReview.createPomodoroTimerController({
    desktop: desktopSpy,
    focused: { id: 'block-1', taskId: 'task-1' },
    showNotice: (message) => notices.push(message),
    clock: () => nowMs,
    initialFocusMinutes: 25,
    policy: { shortBreakMinutes: 5, longBreakMinutes: 15, longBreakInterval: 4 },
  });

  // 1. Focus round: start -> pause -> resume -> finish.
  assert.equal(await controller.toggle(), true);
  nowMs += 10 * 60 * 1000;
  controller.tick();
  assert.equal(controller.getSnapshot().pomodoroSeconds, 15 * 60);
  assert.equal(await controller.toggle(), true); // pause
  nowMs += 5 * 60 * 1000;
  assert.equal(await controller.toggle(), true); // resume
  nowMs += 15 * 60 * 1000;
  controller.tick(); // completes focus round 1

  const afterRound1 = controller.getSnapshot();
  assert.equal(afterRound1.completedRounds, 1);
  assert.equal(afterRound1.phase, 'focus');
  assert.equal(afterRound1.pendingBreak, 'short_break');
  assert.equal(afterRound1.pomodoroRunning, false, 'break must NEVER auto-start');
  assert.deepEqual(
    activityCalls.map((call) => call.type),
    ['start', 'pause', 'resume', 'finish'],
  );

  // Idle waiting after round completion must not auto-start or call recordActivity.
  const callsAfterFocus = activityCalls.length;
  nowMs += 10 * 60 * 1000;
  controller.tick();
  assert.equal(controller.getSnapshot().pomodoroRunning, false);
  assert.equal(controller.getSnapshot().pendingBreak, 'short_break');
  assert.equal(activityCalls.length, callsAfterFocus);

  // 2. Break phase lifecycle: start -> tick -> pause -> resume -> reset -> run -> complete -> skip -> returnToFocus.
  assert.equal(await controller.startBreak(), true);
  assert.equal(controller.getSnapshot().phase, 'short_break');
  assert.equal(controller.getSnapshot().pomodoroRunning, true);
  assert.equal(controller.getSnapshot().pomodoroSeconds, 5 * 60);

  nowMs += 2 * 60 * 1000;
  controller.tick();
  assert.equal(controller.getSnapshot().pomodoroSeconds, 3 * 60);

  assert.equal(await controller.toggle(), true); // pause break
  assert.equal(controller.getSnapshot().pomodoroRunning, false);
  nowMs += 60 * 1000;
  assert.equal(await controller.toggle(), true); // resume break
  assert.equal(controller.getSnapshot().pomodoroRunning, true);

  assert.equal(await controller.resetCurrentPhase(), true); // reset break locally
  assert.equal(controller.getSnapshot().pomodoroRunning, false);
  assert.equal(controller.getSnapshot().pomodoroSeconds, 5 * 60);

  assert.equal(await controller.toggle(), true); // start full short break
  nowMs += 5 * 60 * 1000;
  controller.tick(); // finish short break
  assert.equal(controller.getSnapshot().phase, 'focus');
  assert.equal(controller.getSnapshot().pomodoroRunning, false);
  assert.equal(controller.getSnapshot().pomodoroSeconds, 25 * 60);

  // Explicit long_break start + skipBreak + returnToFocus.
  assert.equal(await controller.startBreak('long_break'), true);
  assert.equal(controller.getSnapshot().phase, 'long_break');
  assert.equal(controller.getSnapshot().pomodoroSeconds, 15 * 60);
  nowMs += 60 * 1000;
  controller.tick();
  assert.equal(controller.skipBreak(), true);
  assert.equal(controller.getSnapshot().phase, 'focus');
  assert.equal(await controller.startBreak('short_break'), true);
  assert.equal(controller.returnToFocus(), true);
  assert.equal(controller.getSnapshot().phase, 'focus');

  // CRITICAL INVARIANT: ZERO recordActivity calls throughout ALL break operations.
  assert.equal(
    activityCalls.length,
    callsAfterFocus,
    `expected zero recordActivity calls during breaks, got: ${JSON.stringify(activityCalls.slice(callsAfterFocus))}`,
  );

  // 3. Switching out of an ACTIVE focus session into break/reset must cancel DB session first;
  //    if cancel fails, transition MUST abort cleanly.
  assert.equal(await controller.toggle(), true); // start session-2
  assert.equal(controller.getSnapshot().hasActiveFocusSession, true);
  assert.equal(controller.getSnapshot().pomodoroRunning, true);
  assert.equal(activityCalls.at(-1).type, 'start');

  failCancel = true;
  assert.equal(await controller.startBreak('short_break'), false);
  assert.equal(activityCalls.at(-1).type, 'cancel');
  assert.equal(activityCalls.at(-1).sessionId, 'session-2');
  assert.equal(controller.getSnapshot().phase, 'focus', 'failed cancel must abort transition to break');
  assert.equal(controller.getSnapshot().pomodoroRunning, true);
  assert.equal(controller.getSnapshot().hasActiveFocusSession, true);

  // Also test abort on reset while paused with an active focus session.
  assert.equal(await controller.toggle(), true); // pause session-2
  assert.equal(controller.getSnapshot().pomodoroRunning, false);
  assert.equal(await controller.chooseFocusMinutes(45), false);
  assert.equal(controller.getSnapshot().pomodoroMinutes, 25, 'failed cancel must abort focus duration change');
  assert.equal(controller.getSnapshot().hasActiveFocusSession, true);
  assert.equal(await controller.resetCycle(), false);
  assert.equal(controller.getSnapshot().completedRounds, 1, 'failed cancel must abort resetCycle');
  assert.equal(controller.getSnapshot().hasActiveFocusSession, true);

  // Once cancel succeeds, transition to break proceeds and break still makes ZERO recordActivity calls.
  failCancel = false;
  assert.equal(await controller.startBreak('short_break'), true);
  assert.equal(activityCalls.at(-1).type, 'cancel');
  assert.equal(activityCalls.at(-1).sessionId, 'session-2');
  assert.equal(controller.getSnapshot().phase, 'short_break');
  assert.equal(controller.getSnapshot().hasActiveFocusSession, false);
  assert.equal(controller.getSnapshot().pomodoroRunning, true);

  const countAfterCancel = activityCalls.length;
  nowMs += 5 * 60 * 1000;
  controller.tick();
  assert.equal(controller.getSnapshot().phase, 'focus');
  assert.equal(activityCalls.length, countAfterCancel, 'completing break after cancelled focus must not call recordActivity');
  assert.ok(notifyCalls.length >= 2);
  assert.ok(notices.length >= 2);
});

test('SQLite integration: break minutes and cancelled focus sessions never pollute activity_sessions or daily_reviews', async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'xike-focus-cycle-'));
  const oldPath = path.join(root, 'legacy.json');
  const dbPath = path.join(root, 'personal-os.sqlite');
  let store;
  try {
    await fsp.writeFile(
      oldPath,
      JSON.stringify({
        tasks: [{ id: 'task-1', title: '精读论文', status: 'scheduled', scheduledEventId: 'event-1' }],
        events: [
          {
            id: 'event-1',
            title: '精读论文',
            taskId: 'task-1',
            date: '2026-09-24',
            week: 4,
            day: 4,
            row: 1,
            startTime: '10:00',
            endTime: '11:00',
            completed: true,
          },
        ],
        courses: [],
      }),
    );
    store = await new PersonalOsStore(dbPath).open(oldPath, {});
    store.captureDailyPlan('2026-09-24', new Date('2026-09-24T00:30:00Z'));

    let wallMs = Date.parse('2026-09-24T02:00:00Z');
    const controller = focusReview.createPomodoroTimerController({
      desktop: {
        recordActivity: async (command) => store.recordSession(command, new Date(wallMs)),
        notify: async () => ({ ok: true }),
      },
      focused: { id: 'event-1', taskId: 'task-1' },
      showNotice: () => {},
      clock: () => wallMs,
      initialFocusMinutes: 25,
    });

    // Complete 1 focus round (25 min = 1500s).
    assert.equal(await controller.toggle(), true);
    wallMs += 25 * 60 * 1000;
    controller.tick();
    await new Promise((resolve) => setTimeout(resolve, 10));

    // Complete 5 min short break + 15 min long break.
    assert.equal(await controller.startBreak(), true);
    wallMs += 5 * 60 * 1000;
    controller.tick();
    assert.equal(await controller.startBreak('long_break'), true);
    wallMs += 15 * 60 * 1000;
    controller.tick();

    // Start 2nd focus round for 10 min, then switch to short break (cancels DB focus session).
    assert.equal(await controller.toggle(), true);
    wallMs += 10 * 60 * 1000;
    assert.equal(await controller.startBreak('short_break'), true);
    wallMs += 5 * 60 * 1000;
    controller.tick();

    const sessions = store.listModels().activitySessions;
    assert.equal(sessions.length, 2);
    assert.equal(sessions.filter((item) => item.status === 'completed').length, 1);
    assert.equal(sessions.filter((item) => item.status === 'cancelled').length, 1);

    const facts = store.factsForDay('2026-09-24');
    assert.equal(facts.focusSeconds, 1500, 'only completed focus round counts; breaks and cancelled focus must not pollute facts');

    const review = store.reviewDay('2026-09-24', '完成第一轮精读论文，休息未计入专注时长。');
    const markdown = focusReview.formatReviewMarkdown(review);
    assert.match(markdown, /# 每日复盘 · 2026-09-24/);
    assert.match(markdown, /复盘版本：第 1 版/);
    assert.match(markdown, /首次计划快照（snapshot）/);
    assert.match(markdown, /实际专注时长：25 分钟/);
    assert.match(markdown, /完成第一轮精读论文，休息未计入专注时长。/);
  } finally {
    store?.close();
    assert(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep), 'Unsafe cleanup');
    await fsp.rm(root, { recursive: true, force: true });
  }
});

test('formatReviewMarkdown discloses planSource, block/task/focus counts, missingExecutionData caveat, and narrative', () => {
  const snapshotReview = {
    id: 'r-snap',
    date: '2026-09-24',
    version: 2,
    createdAt: '2026-09-24T13:30:00.000Z',
    facts: {
      date: '2026-09-24',
      scheduledBlocks: 4,
      completedBlocks: 3,
      addedBlocks: 1,
      planSource: 'snapshot',
      capturedAt: '2026-09-24T00:05:00.000Z',
      confirmedTasks: 2,
      focusSeconds: 5400,
      missingExecutionData: 0,
    },
    narrative: '今天按快照完成了主要课程复习。',
  };

  const snapMd = focusReview.formatReviewMarkdown(snapshotReview);
  assert.match(snapMd, /# 每日复盘 · 2026-09-24/);
  assert.match(snapMd, /复盘版本：第 2 版/);
  assert.match(snapMd, /首次计划快照（snapshot）（快照时间：2026-09-24T00:05:00.000Z）/);
  assert.match(snapMd, /计划时间块：4 项/);
  assert.match(snapMd, /标记完成时间块：3 项/);
  assert.match(snapMd, /快照后新增时间块：1 项/);
  assert.match(snapMd, /已确认完成任务：2 项/);
  assert.match(snapMd, /实际专注时长：90 分钟/);
  assert.match(snapMd, /缺少执行记录：0 项/);
  assert.doesNotMatch(snapMd, /> 注意：有 .* 项已标记完成的日程缺少执行记录/);
  assert.match(snapMd, /今天按快照完成了主要课程复习。/);

  const reconstructedReview = {
    date: '2026-09-25',
    version: 1,
    facts: {
      scheduledBlocks: 3,
      completedBlocks: 2,
      addedBlocks: 0,
      planSource: 'reconstructed',
      capturedAt: null,
      confirmedTasks: 1,
      focusSeconds: 1500,
      missingExecutionData: 2,
    },
    narrative: '   ',
  };

  const reconMd = focusReview.formatReviewMarkdown(reconstructedReview);
  assert.match(reconMd, /# 每日复盘 · 2026-09-25/);
  assert.match(reconMd, /复盘版本：第 1 版/);
  assert.match(reconMd, /当前日程重建（reconstructed）—— 缺少当天首次计划快照/);
  assert.match(reconMd, /实际专注时长：25 分钟/);
  assert.match(reconMd, /缺少执行记录：2 项/);
  assert.match(reconMd, /> 注意：有 2 项已标记完成的日程缺少执行记录，不能据此推断实际投入时长。/);
  assert.match(reconMd, /仅保存事实统计，暂无文字复盘。/);

  assert.throws(() => focusReview.formatReviewMarkdown(null), TypeError);
  assert.throws(() => focusReview.formatReviewMarkdown({ date: '', version: 1, facts: null, narrative: '' }), TypeError);
});

test('formatReviewsDigestMarkdown handles deduplication by highest version, chronological order, period totals, and empty list', () => {
  // Empty list.
  const emptyMd = focusReview.formatReviewsDigestMarkdown([]);
  assert.match(emptyMd, /# 多日复盘汇总/);
  assert.match(emptyMd, /暂无可导出的每日复盘记录/);
  assert.doesNotMatch(emptyMd, /NaN|undefined/);

  const reviews = [
    {
      id: 'd26-v1',
      date: '2026-09-26',
      version: 1,
      createdAt: '2026-09-26T14:00:00Z',
      facts: {
        scheduledBlocks: 2,
        completedBlocks: 2,
        addedBlocks: 1,
        planSource: 'reconstructed',
        capturedAt: null,
        confirmedTasks: 1,
        focusSeconds: 1800,
        missingExecutionData: 1,
      },
      narrative: '周六补充练习。',
    },
    {
      id: 'd24-v1',
      date: '2026-09-24',
      version: 1,
      createdAt: '2026-09-24T10:00:00Z',
      facts: {
        scheduledBlocks: 3,
        completedBlocks: 1,
        addedBlocks: 0,
        planSource: 'snapshot',
        capturedAt: '2026-09-24T00:00:00Z',
        confirmedTasks: 0,
        focusSeconds: 600,
        missingExecutionData: 0,
      },
      narrative: '周四旧版本，不应出现在去重汇总中。',
    },
    {
      id: 'd24-v3',
      date: '2026-09-24',
      version: 3,
      createdAt: '2026-09-24T15:00:00Z',
      facts: {
        scheduledBlocks: 3,
        completedBlocks: 3,
        addedBlocks: 2,
        planSource: 'snapshot',
        capturedAt: '2026-09-24T00:00:00Z',
        confirmedTasks: 2,
        focusSeconds: 3600,
        missingExecutionData: 0,
      },
      narrative: '周四最终版，全部完成。',
    },
    {
      id: 'd24-v2',
      date: '2026-09-24',
      version: 2,
      createdAt: '2026-09-24T12:00:00Z',
      facts: {
        scheduledBlocks: 3,
        completedBlocks: 2,
        addedBlocks: 1,
        planSource: 'snapshot',
        capturedAt: '2026-09-24T00:00:00Z',
        confirmedTasks: 1,
        focusSeconds: 1800,
        missingExecutionData: 0,
      },
      narrative: '周四中间版本。',
    },
    {
      id: 'd25-v1',
      date: '2026-09-25',
      version: 1,
      createdAt: '2026-09-25T14:00:00Z',
      facts: {
        scheduledBlocks: 4,
        completedBlocks: 2,
        addedBlocks: 0,
        planSource: 'snapshot',
        capturedAt: '2026-09-25T00:00:00Z',
        confirmedTasks: 1,
        focusSeconds: 2700,
        missingExecutionData: 2,
      },
      narrative: '周五完成两项核心任务。',
    },
  ];
  const inputOrderBefore = reviews.map((item) => item.id);

  // Default latestPerDayOnly: true.
  const latestDigest = focusReview.formatReviewsDigestMarkdown(reviews);
  assert.deepEqual(reviews.map((item) => item.id), inputOrderBefore, 'input array must not be mutated');
  assert.match(latestDigest, /# 多日复盘汇总（2026-09-24 至 2026-09-26）/);
  assert.match(latestDigest, /共 3 天，3 条记录；每日仅保留最新版本/);
  assert.match(latestDigest, /首次计划快照（snapshot）2 天，当前日程重建（reconstructed）1 天/);
  // Totals: scheduled 3+4+2=9, completed 3+2+2=7, added 2+0+1=3, tasks 2+1+1=4, focus 3600+2700+1800=8100s=135m, missing 0+2+1=3.
  assert.match(latestDigest, /计划时间块合计：9 项/);
  assert.match(latestDigest, /标记完成时间块合计：7 项/);
  assert.match(latestDigest, /快照后新增时间块合计：3 项/);
  assert.match(latestDigest, /已确认完成任务合计：4 项/);
  assert.match(latestDigest, /实际专注时长合计：135 分钟/);
  assert.match(latestDigest, /缺少执行记录合计：3 项/);
  assert.match(latestDigest, /> 注意：汇总周期内共有 3 项已标记完成的日程缺少执行记录/);
  assert.match(latestDigest, /周四最终版，全部完成。/);
  assert.doesNotMatch(latestDigest, /周四旧版本/);
  assert.doesNotMatch(latestDigest, /周四中间版本/);

  // Chronological order check.
  const idx24 = latestDigest.indexOf('## 2026-09-24 · 第 3 版');
  const idx25 = latestDigest.indexOf('## 2026-09-25 · 第 1 版');
  const idx26 = latestDigest.indexOf('## 2026-09-26 · 第 1 版');
  assert.ok(idx24 > 0 && idx25 > idx24 && idx26 > idx25, 'digest sections must be sorted chronologically');

  // latestPerDayOnly: false preserves all versions in chronological (date, version) order without double-counting totals.
  const allVersionsDigest = focusReview.formatReviewsDigestMarkdown(reviews, { latestPerDayOnly: false });
  assert.match(allVersionsDigest, /共 3 天，5 条记录；保留全部历史版本/);
  assert.match(allVersionsDigest, /实际专注时长合计：135 分钟/);
  const v1Idx = allVersionsDigest.indexOf('## 2026-09-24 · 第 1 版');
  const v2Idx = allVersionsDigest.indexOf('## 2026-09-24 · 第 2 版');
  const v3Idx = allVersionsDigest.indexOf('## 2026-09-24 · 第 3 版');
  const d25Idx = allVersionsDigest.indexOf('## 2026-09-25 · 第 1 版');
  assert.ok(v1Idx > 0 && v2Idx > v1Idx && v3Idx > v2Idx && d25Idx > v3Idx);
  assert.match(allVersionsDigest, /周四旧版本/);
  assert.match(allVersionsDigest, /周四中间版本/);
  assert.match(allVersionsDigest, /周四最终版/);
});

test('module boundary guard: pure focus-review helpers do not import legacy lib/personal-os-model.ts or Node built-ins', () => {
  const exportSource = fs.readFileSync(path.resolve(__dirname, '../modules/focus-review/review-export.ts'), 'utf8');
  const cycleSource = fs.readFileSync(path.resolve(__dirname, '../modules/focus-review/pomodoro-cycle.ts'), 'utf8');
  assert.doesNotMatch(exportSource, /personal-os-model/);
  assert.doesNotMatch(exportSource, /\bfrom\s+['"](?:@\/|(?:\.\.\/)+lib\/|node:)/);
  assert.doesNotMatch(cycleSource, /\bfrom\s+['"](?:@\/|(?:\.\.\/)+lib\/|node:)/);
});
