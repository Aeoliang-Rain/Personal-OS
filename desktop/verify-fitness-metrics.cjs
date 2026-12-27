const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { load } = require('../tooling/module-dev/load-test-module.cjs');

const fitness = load(path.resolve(__dirname, '../modules/fitness/index.ts'));
const metrics = load(
  path.resolve(__dirname, '../modules/fitness/workout-metrics.ts'),
);
const restTimer = load(
  path.resolve(__dirname, '../modules/fitness/rest-timer.ts'),
);
const plain = (value) => structuredClone(value);

function makeWorkout(overrides) {
  return {
    id: 'w-1',
    title: '力量训练',
    date: '2026-09-08',
    startTime: '18:00',
    duration: 45,
    actualDuration: 45,
    exercises: '卧推',
    completed: true,
    status: 'completed',
    exerciseEntries: [],
    ...overrides,
  };
}

function makeEntry(name, sets, extra = {}) {
  return {
    ...fitness.exercise(name),
    sets,
    ...extra,
  };
}

test('exerciseVolume and sessionVolume handle weighted, bodyweight, partial RPE, and invalid values', () => {
  assert.deepEqual(plain(metrics.exerciseVolume([])), {
    setCount: 0,
    totalReps: 0,
    tonnageKg: 0,
    avgRpe: null,
  });
  assert.deepEqual(plain(metrics.exerciseVolume(null)), {
    setCount: 0,
    totalReps: 0,
    tonnageKg: 0,
    avgRpe: null,
  });

  // Standard weighted sets with RPE
  assert.deepEqual(
    plain(
      metrics.exerciseVolume([
        { reps: 8, weight: 60, rpe: 8 },
        { reps: 8, weight: 60, rpe: 8 },
        { reps: 7, weight: 60, rpe: 9 },
      ]),
    ),
    {
      setCount: 3,
      totalReps: 23,
      tonnageKg: 1380,
      avgRpe: 8.3,
    },
  );

  // Bodyweight sets (weight = 0) with no RPE -> avgRpe must be null, never 0
  assert.deepEqual(
    plain(
      metrics.exerciseVolume([
        { reps: 15, weight: 0 },
        { reps: 12, weight: 0 },
      ]),
    ),
    {
      setCount: 2,
      totalReps: 27,
      tonnageKg: 0,
      avgRpe: null,
    },
  );

  // Partial RPE: only recorded valid RPEs are averaged (missing RPE is NEVER treated as 0)
  assert.deepEqual(
    plain(
      metrics.exerciseVolume([
        { reps: 10, weight: 50, rpe: 8 },
        { reps: 10, weight: 50 },
        { reps: 10, weight: 50 },
        { reps: 10, weight: 50 },
      ]),
    ),
    {
      setCount: 4,
      totalReps: 40,
      tonnageKg: 2000,
      avgRpe: 8,
    },
  );

  // Invalid / negative / non-finite values are ignored cleanly without NaN leakage
  assert.deepEqual(
    plain(
      metrics.exerciseVolume([
        { reps: 10, weight: 60, rpe: 8.5 },
        { reps: 0, weight: 60, rpe: 7 },
        { reps: -5, weight: 60, rpe: 9 },
        { reps: 8, weight: -20, rpe: 9 },
        { reps: Number.NaN, weight: 60, rpe: 8 },
        { reps: 8, weight: Number.POSITIVE_INFINITY, rpe: 8 },
        { reps: 5, weight: 2.3, rpe: 0 },
        { reps: 5, weight: 2.3, rpe: 11 },
        { reps: 5, weight: 2.3, rpe: Number.NaN },
      ]),
    ),
    {
      setCount: 4,
      totalReps: 25,
      tonnageKg: 634.5,
      avgRpe: 8.5,
    },
  );

  // Session volume averages RPE across all valid RPE-bearing sets (weighted by set count, not per-exercise average)
  const session = metrics.sessionVolume([
    makeEntry('卧推', [
      { reps: 8, weight: 60, rpe: 8 },
      { reps: 8, weight: 60, rpe: 8 },
      { reps: 8, weight: 60, rpe: 8 },
    ]),
    makeEntry('引体向上', [
      { reps: 10, weight: 0 },
      { reps: 8, weight: 0 },
    ]),
    makeEntry('深蹲', [{ reps: 5, weight: 100, rpe: 10 }]),
  ]);
  assert.deepEqual(plain(session), {
    setCount: 6,
    totalReps: 47,
    tonnageKg: 1940,
    avgRpe: 8.5,
  });

  // Session with zero RPEs anywhere -> avgRpe === null
  assert.equal(
    metrics.sessionVolume([makeEntry('俯卧撑', [{ reps: 20, weight: 0 }])]).avgRpe,
    null,
  );
});

test('estimateOneRepMax enforces Epley formula and exact validity boundaries', () => {
  assert.equal(metrics.estimateOneRepMax(100, 1), 100);
  assert.equal(metrics.estimateOneRepMax(82.55, 1), 82.6);
  assert.equal(metrics.estimateOneRepMax(60, 2), 64);
  assert.equal(metrics.estimateOneRepMax(60, 5), 70);
  assert.equal(metrics.estimateOneRepMax(100, 5), 116.7);
  assert.equal(metrics.estimateOneRepMax(100, 12), 140);

  // Boundary rejections -> null
  assert.equal(metrics.estimateOneRepMax(100, 0), null);
  assert.equal(metrics.estimateOneRepMax(100, -1), null);
  assert.equal(metrics.estimateOneRepMax(100, 13), null);
  assert.equal(metrics.estimateOneRepMax(100, 5.5), null);
  assert.equal(metrics.estimateOneRepMax(0, 8), null);
  assert.equal(metrics.estimateOneRepMax(-60, 8), null);
  assert.equal(metrics.estimateOneRepMax(Number.NaN, 5), null);
  assert.equal(metrics.estimateOneRepMax(Number.POSITIVE_INFINITY, 5), null);
  assert.equal(metrics.estimateOneRepMax(60, Number.NaN), null);
  assert.equal(metrics.estimateOneRepMax(60, Number.POSITIVE_INFINITY), null);
});

test('exercisePersonalBests scans only actual workouts, excludes planned/skipped/excludeId, and normalizes keys', () => {
  const wOld = makeWorkout({
    id: 'w-old',
    date: '2026-09-01',
    status: 'completed',
    exerciseEntries: [
      makeEntry(' 卧 推 ', [
        { reps: 10, weight: 60, rpe: 8 }, // vol 600, e1rm 80
      ]),
      makeEntry('Bench Press', [
        { reps: 8, weight: 50 }, // vol 400, e1rm 63.3
      ]),
      makeEntry('俯卧撑', [{ reps: 20, weight: 0 }]),
    ],
  });
  const wPartial = makeWorkout({
    id: 'w-partial',
    date: '2026-09-05',
    status: 'partial',
    completed: false,
    exerciseEntries: [
      makeEntry('卧推', [
        { reps: 5, weight: 65, rpe: 9 }, // higher maxWeight 65, vol 325, e1rm 75.8
      ]),
      makeEntry('bench   press', [
        { reps: 6, weight: 60 }, // vol 360, e1rm 72
      ]),
      makeEntry('constructor', [{ reps: 5, weight: 40 }]),
    ],
  });
  const wPlanned = makeWorkout({
    id: 'w-planned',
    date: '2026-09-09',
    status: 'planned',
    completed: false,
    exerciseEntries: [
      makeEntry('卧推', [{ reps: 10, weight: 120 }]),
    ],
  });
  const wSkipped = makeWorkout({
    id: 'w-skipped',
    date: '2026-09-07',
    status: 'skipped',
    completed: false,
    exerciseEntries: [
      makeEntry('卧推', [{ reps: 10, weight: 130 }]),
    ],
  });
  const wCurrent = makeWorkout({
    id: 'w-current',
    date: '2026-09-08',
    status: 'completed',
    exerciseEntries: [
      makeEntry('卧推', [{ reps: 10, weight: 100 }]),
    ],
  });

  const workouts = [wCurrent, wSkipped, wPlanned, wPartial, wOld];
  const pbs = plain(metrics.exercisePersonalBests(workouts, 'w-current'));
  const pbsReversed = plain(
    metrics.exercisePersonalBests([...workouts].reverse(), 'w-current'),
  );

  assert.deepEqual(pbs, pbsReversed, 'PB calculation must be input-order independent');
  assert.deepEqual(pbs['卧推'], {
    maxWeight: 65,
    maxSetVolume: 600,
    bestE1rm: 80,
    achievedDate: '2026-09-05',
  });
  assert.deepEqual(pbs.benchpress, {
    maxWeight: 60,
    maxSetVolume: 400,
    bestE1rm: 72,
    achievedDate: '2026-09-05',
  });
  assert.deepEqual(pbs['俯卧撑'], {
    maxWeight: 0,
    maxSetVolume: 0,
    bestE1rm: null,
    achievedDate: '2026-09-01',
  });
  assert.deepEqual(pbs.constructor, {
    maxWeight: 40,
    maxSetVolume: 200,
    bestE1rm: 46.7,
    achievedDate: '2026-09-05',
  });

  // Without excludeId, w-current is included
  const withCurrent = metrics.exercisePersonalBests(workouts);
  assert.equal(withCurrent['卧推'].maxWeight, 100);
  assert.equal(withCurrent['卧推'].achievedDate, '2026-09-08');
});

test('compareWithPersonalBest detects new PR flags accurately without false positives', () => {
  const pb = {
    maxWeight: 60,
    maxSetVolume: 600,
    bestE1rm: 80,
    achievedDate: '2026-09-01',
  };

  // No historical PB -> never claims a new PR over nonexistent history
  const firstTime = metrics.compareWithPersonalBest(
    makeEntry('深蹲', [{ reps: 8, weight: 80 }]),
    undefined,
  );
  assert.equal(firstTime.currentMaxWeight, 80);
  assert.equal(firstTime.currentMaxSetVolume, 640);
  assert.equal(firstTime.currentBestE1rm, 101.3);
  assert.equal(firstTime.isNewMaxWeight, false);
  assert.equal(firstTime.isNewBestE1rm, false);
  assert.equal(firstTime.isNewMaxSetVolume, false);
  assert.equal(firstTime.hasAnyNewPr, false);

  // Exact tie -> not a new PR
  const tied = metrics.compareWithPersonalBest(
    makeEntry('卧推', [{ reps: 10, weight: 60 }]),
    pb,
  );
  assert.equal(tied.isNewMaxWeight, false);
  assert.equal(tied.isNewBestE1rm, false);
  assert.equal(tied.isNewMaxSetVolume, false);
  assert.equal(tied.hasAnyNewPr, false);

  // New max weight only (65kg x 5 -> e1RM 75.8 < 80, setVol 325 < 600)
  const heavyLowRep = metrics.compareWithPersonalBest(
    makeEntry('卧推', [{ reps: 5, weight: 65 }]),
    pb,
  );
  assert.equal(heavyLowRep.isNewMaxWeight, true);
  assert.equal(heavyLowRep.isNewBestE1rm, false);
  assert.equal(heavyLowRep.isNewMaxSetVolume, false);
  assert.equal(heavyLowRep.hasAnyNewPr, true);

  // New best e1RM and maxSetVolume at same weight (60kg x 11 -> e1RM 82, setVol 660)
  const repPr = metrics.compareWithPersonalBest(
    makeEntry('卧推', [{ reps: 11, weight: 60 }]),
    pb,
  );
  assert.equal(repPr.isNewMaxWeight, false);
  assert.equal(repPr.isNewBestE1rm, true);
  assert.equal(repPr.isNewMaxSetVolume, true);
  assert.equal(repPr.hasAnyNewPr, true);

  // High-rep set (>12 reps -> e1RM null) can still set maxSetVolume PR
  const highRepVol = metrics.compareWithPersonalBest(
    makeEntry('卧推', [{ reps: 15, weight: 50 }]),
    pb,
  );
  assert.equal(highRepVol.currentBestE1rm, null);
  assert.equal(highRepVol.isNewMaxWeight, false);
  assert.equal(highRepVol.isNewBestE1rm, false);
  assert.equal(highRepVol.isNewMaxSetVolume, true);
  assert.equal(highRepVol.hasAnyNewPr, true);

  // Prior PB without e1RM (e.g. high-rep history 60kg x 15) must not falsely trigger isNewBestE1rm on lighter set
  const highRepPb = {
    maxWeight: 60,
    maxSetVolume: 900,
    bestE1rm: null,
    achievedDate: '2026-09-01',
  };
  const lighterSet = metrics.compareWithPersonalBest(
    makeEntry('卧推', [{ reps: 10, weight: 40 }]),
    highRepPb,
  );
  assert.equal(lighterSet.currentBestE1rm, 53.3);
  assert.equal(lighterSet.isNewBestE1rm, false);
  assert.equal(lighterSet.hasAnyNewPr, false);

  // Triple PR
  const triplePr = metrics.compareWithPersonalBest(
    makeEntry('卧推', [{ reps: 10, weight: 70 }]),
    pb,
  );
  assert.equal(triplePr.isNewMaxWeight, true);
  assert.equal(triplePr.isNewBestE1rm, true);
  assert.equal(triplePr.isNewMaxSetVolume, true);
  assert.equal(triplePr.hasAnyNewPr, true);
});

test('rest timer state machine handles monotonic start, tick, pause, resume, adjust clamping, skip, and completion', () => {
  // Default and clamping on initialization
  const defaultTimer = restTimer.createRestTimer();
  assert.deepEqual(plain(defaultTimer.snapshot()), {
    status: 'idle',
    remainingSeconds: 0,
    totalSeconds: 90,
  });

  const clampedHigh = restTimer.createRestTimer(999);
  assert.equal(clampedHigh.snapshot().totalSeconds, 600);
  const clampedLow = restTimer.createRestTimer(-30);
  assert.equal(clampedLow.snapshot().totalSeconds, 0);
  const defaultFromNaN = restTimer.createRestTimer(Number.NaN);
  assert.equal(defaultFromNaN.snapshot().totalSeconds, 90);

  // Idle adjust clamps within [0, 600]
  assert.deepEqual(plain(defaultTimer.adjust(15, 0)), {
    status: 'idle',
    remainingSeconds: 0,
    totalSeconds: 105,
  });
  assert.deepEqual(plain(defaultTimer.adjust(-200, 0)), {
    status: 'idle',
    remainingSeconds: 0,
    totalSeconds: 0,
  });

  // Start -> tick -> pause -> idle clock gap -> resume -> adjust -> completion
  const timer = restTimer.createRestTimer(90);
  assert.deepEqual(plain(timer.start(90, 10_000)), {
    status: 'running',
    remainingSeconds: 90,
    totalSeconds: 90,
  });

  // Backwards clock tick never overflows or produces negative elapsed
  assert.deepEqual(plain(timer.tick(5_000)), {
    status: 'running',
    remainingSeconds: 90,
    totalSeconds: 90,
  });

  // Advance 25.2s -> 64.8s left -> ceil => 65s
  assert.deepEqual(plain(timer.tick(35_200)), {
    status: 'running',
    remainingSeconds: 65,
    totalSeconds: 90,
  });

  // Pause at +30s (60s remaining)
  assert.deepEqual(plain(timer.pause(40_000)), {
    status: 'paused',
    remainingSeconds: 60,
    totalSeconds: 90,
  });

  // Time passing while paused must NOT decrement countdown
  assert.deepEqual(plain(timer.tick(500_000)), {
    status: 'paused',
    remainingSeconds: 60,
    totalSeconds: 90,
  });

  // Adjust +15s while paused -> 75s remaining
  assert.deepEqual(plain(timer.adjust(15, 500_000)), {
    status: 'paused',
    remainingSeconds: 75,
    totalSeconds: 90,
  });

  // Resume at t = 500_000
  assert.deepEqual(plain(timer.resume(500_000)), {
    status: 'running',
    remainingSeconds: 75,
    totalSeconds: 90,
  });

  // Advance 5s -> 70s remaining; adjust +15s -> 85s remaining
  assert.deepEqual(plain(timer.adjust(15, 505_000)), {
    status: 'running',
    remainingSeconds: 85,
    totalSeconds: 90,
  });

  // Adjust +15s again -> 100s remaining (raises totalSeconds to 100)
  assert.deepEqual(plain(timer.adjust(15, 505_000)), {
    status: 'running',
    remainingSeconds: 100,
    totalSeconds: 100,
  });

  // Adjust +1000s clamps strictly at 600s
  assert.deepEqual(plain(timer.adjust(1000, 505_000)), {
    status: 'running',
    remainingSeconds: 600,
    totalSeconds: 600,
  });

  // Advance 599.5s -> 0.5s left -> still running at 1s
  assert.deepEqual(plain(timer.tick(1_104_500)), {
    status: 'running',
    remainingSeconds: 1,
    totalSeconds: 600,
  });

  // Advance to exact expiry -> transitions to done with 0s
  assert.deepEqual(plain(timer.tick(1_105_000)), {
    status: 'done',
    remainingSeconds: 0,
    totalSeconds: 600,
  });

  // Ticks or adjustments after done remain done until restarted or skipped
  assert.deepEqual(plain(timer.tick(1_200_000)), {
    status: 'done',
    remainingSeconds: 0,
    totalSeconds: 600,
  });
  assert.deepEqual(plain(timer.adjust(15, 1_200_000)), {
    status: 'done',
    remainingSeconds: 0,
    totalSeconds: 600,
  });

  // Negative adjust clamping to 0 completes immediately
  assert.deepEqual(plain(timer.start(10, 2_000_000)), {
    status: 'running',
    remainingSeconds: 10,
    totalSeconds: 10,
  });
  assert.deepEqual(plain(timer.adjust(-15, 2_001_000)), {
    status: 'done',
    remainingSeconds: 0,
    totalSeconds: 10,
  });

  // Skip from running / paused returns cleanly to idle with 0 remaining
  assert.deepEqual(plain(timer.start(60, 3_000_000)), {
    status: 'running',
    remainingSeconds: 60,
    totalSeconds: 60,
  });
  assert.deepEqual(plain(timer.skip()), {
    status: 'idle',
    remainingSeconds: 0,
    totalSeconds: 60,
  });
  assert.deepEqual(plain(timer.tick(3_500_000)), {
    status: 'idle',
    remainingSeconds: 0,
    totalSeconds: 60,
  });

  // Starting with 0 seconds immediately finishes
  assert.deepEqual(plain(timer.start(0, 4_000_000)), {
    status: 'done',
    remainingSeconds: 0,
    totalSeconds: 0,
  });
  // Starting with undefined falls back to configured default (90s), not 0s
  assert.deepEqual(plain(timer.start(undefined, 4_001_000)), {
    status: 'running',
    remainingSeconds: 90,
    totalSeconds: 90,
  });

  // Pure functional reducer API does not mutate prior states
  const s0 = restTimer.startRestTimer(45, 1_000);
  const s1 = restTimer.pauseRestTimer(s0, 11_000);
  const s2 = restTimer.resumeRestTimer(s1, 50_000);
  assert.equal(s0.status, 'running');
  assert.equal(s1.status, 'paused');
  assert.equal(s2.status, 'running');
  assert.deepEqual(plain(restTimer.tickRestTimer(s2, 60_000)), {
    status: 'running',
    remainingSeconds: 25,
    totalSeconds: 45,
  });
  assert.deepEqual(plain(restTimer.tickRestTimer(restTimer.skipRestTimer(s2), 60_000)), {
    status: 'idle',
    remainingSeconds: 0,
    totalSeconds: 45,
  });

  // Formatting helper
  assert.equal(restTimer.formatRestSeconds(0), '00:00');
  assert.equal(restTimer.formatRestSeconds(5), '00:05');
  assert.equal(restTimer.formatRestSeconds(90), '01:30');
  assert.equal(restTimer.formatRestSeconds(600), '10:00');
});

test('fitness public index re-exports metrics and rest timer, and rest timer UI remains strictly ephemeral', () => {
  for (const name of [
    'E1RM_DISCLAIMER',
    'exerciseVolume',
    'sessionVolume',
    'estimateOneRepMax',
    'exercisePersonalBests',
    'compareWithPersonalBest',
    'createRestTimer',
    'createRestTimerState',
    'startRestTimer',
    'pauseRestTimer',
    'resumeRestTimer',
    'adjustRestTimer',
    'skipRestTimer',
    'tickRestTimer',
    'clampRestSeconds',
    'formatRestSeconds',
  ]) {
    assert.ok(
      name in fitness,
      `modules/fitness/index.ts should re-export ${name}`,
    );
  }
  assert.equal(fitness.E1RM_DISCLAIMER, '估测参考值，非实测极限');

  const timerDomainSrc = fs.readFileSync(
    path.resolve(__dirname, '../modules/fitness/rest-timer.ts'),
    'utf8',
  );
  const timerBarSrc = fs.readFileSync(
    path.resolve(__dirname, '../modules/fitness/rest-timer-bar.tsx'),
    'utf8',
  );
  const metricsSrc = fs.readFileSync(
    path.resolve(__dirname, '../modules/fitness/workout-metrics.ts'),
    'utf8',
  );
  const healthPanelSrc = fs.readFileSync(
    path.resolve(__dirname, '../modules/fitness/health-panel.tsx'),
    'utf8',
  );

  for (const [label, src] of [
    ['rest-timer.ts', timerDomainSrc],
    ['rest-timer-bar.tsx', timerBarSrc],
    ['workout-metrics.ts', metricsSrc],
  ]) {
    assert.ok(
      !src.includes('personal-os-model'),
      `${label} must not import lib/personal-os-model.ts`,
    );
    assert.ok(
      !src.includes('onSave') && !src.includes('onRecordSave'),
      `${label} must not trigger workout persistence`,
    );
    assert.ok(
      !src.includes('localStorage') && !src.includes('sqlite'),
      `${label} must remain purely ephemeral / pure domain`,
    );
  }

  assert.ok(
    timerBarSrc.includes('clearInterval'),
    'rest-timer-bar.tsx must clear its interval on cleanup',
  );
  assert.ok(
    healthPanelSrc.includes('E1RM_DISCLAIMER') &&
      healthPanelSrc.includes('RestTimerBar') &&
      healthPanelSrc.includes('setRestSession(null)'),
    'health-panel.tsx must render e1RM disclosure, RestTimerBar, and clear timer on tab/workout transitions',
  );
});
