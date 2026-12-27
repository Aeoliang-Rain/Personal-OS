const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { dailySegments, dateForPosition } = require('./calendar-domain.mjs');

const analytics = load(path.resolve(__dirname, '../modules/calendar/week-analytics.ts'));
const calendarIndex = load(path.resolve(__dirname, '../modules/calendar/index.ts'));
const analyzeWeekWorkload = (input, options) => structuredClone(analytics.analyzeWeekWorkload(input, options));
const { isRestCalendarEvent } = analytics;

const WEEK_1 = 1; // 2026-08-31 (Mon) .. 2026-09-06 (Sun)
const MON = dateForPosition(WEEK_1, 1); // 2026-08-31
const TUE = dateForPosition(WEEK_1, 2); // 2026-09-01
const WED = dateForPosition(WEEK_1, 3); // 2026-09-02
const THU = dateForPosition(WEEK_1, 4); // 2026-09-03
const FRI = dateForPosition(WEEK_1, 5); // 2026-09-04
const SAT = dateForPosition(WEEK_1, 6); // 2026-09-05
const SUN = dateForPosition(WEEK_1, 7); // 2026-09-06

void test('public calendar index exports analyzeWeekWorkload and empty week defaults cleanly', () => {
  assert.equal(typeof calendarIndex.analyzeWeekWorkload, 'function');
  const report = structuredClone(calendarIndex.analyzeWeekWorkload({ weekNumber: WEEK_1 }));
  assert.equal(report.weekNumber, WEEK_1);
  assert.equal(report.startDate, MON);
  assert.equal(report.endDate, SUN);
  assert.equal(report.days.length, 7);
  assert.deepEqual(
    report.days.map((day) => day.date),
    [MON, TUE, WED, THU, FRI, SAT, SUN],
  );
  assert.equal(report.effectiveCourseMinutes, 0);
  assert.equal(report.holidayExemptCourseCount, 0);
  assert.equal(report.activeEventMinutes, 0);
  assert.equal(report.restEventMinutes, 0);
  assert.equal(report.completedEventMinutes, 0);
  assert.equal(report.totalBusyMinutes, 0);
  assert.deepEqual(report.conflicts, []);
  assert.deepEqual(report.overloadDays, []);
  assert.equal(report.deepWorkSlots.length, 7);
  assert.equal(report.totalDeepWorkMinutes, 7 * 14 * 60);
  assert.deepEqual(report.options, {
    minDeepWorkMinutes: 90,
    dayStart: '08:00',
    dayEnd: '22:00',
    onlyRemaining: false,
  });
});

void test('weekly totals separate effective courses, holiday-exempt courses, active, rest, and completed events', () => {
  const courses = [
    { id: 'c-mon', name: '高等数学', day: 1, row: 1, span: 1, time: '08:30–10:05', activeWeeks: [1, 2] }, // 95m effective
    { id: 'c-tue-exempt-all', name: '线性代数', day: 2, row: 1, span: 1, time: '08:30–10:05', activeWeeks: [1] }, // 95m exempt by all-course holiday
    { id: 'c-wed-exempt-one', name: '大学物理', day: 3, row: 2, span: 1, time: '10:20–11:55', activeWeeks: [1] }, // 95m exempt by courseIds holiday
    { id: 'c-wed-kept', name: '离散数学', day: 3, row: 3, span: 1, time: '14:30–16:05', activeWeeks: [1] }, // 95m effective (not in courseIds)
    { id: 'c-thu-revoked', name: '数据结构', day: 4, row: 1, span: 1, time: '08:30–10:05', activeWeeks: [1] }, // 95m effective (revoked holiday)
    { id: 'c-other-week', name: '第二周课程', day: 5, row: 1, span: 1, time: '08:30–10:05', activeWeeks: [2] }, // excluded (week 2)
  ];
  const annotations = [
    { id: 'h-all', date: TUE, endDate: TUE, courseIds: [], status: 'active', title: '模拟全天假' },
    { id: 'h-one', date: WED, endDate: WED, courseIds: ['c-wed-exempt-one'], status: 'active', title: '单课调休' },
    { id: 'h-revoked', date: THU, endDate: THU, courseIds: [], status: 'revoked', title: '已撤销假期' },
  ];
  const events = [
    { id: 'e-active', title: '算法实验', date: MON, startTime: '14:00', endTime: '16:00' }, // 120m active
    { id: 'e-rest-explicit', title: '午后散步', date: MON, startTime: '12:30', endTime: '13:30', isRest: true }, // 60m rest
    { id: 'e-rest-done', title: '午休', date: TUE, startTime: '13:00', endTime: '13:45', isRest: true, completed: true }, // 45m rest even when auto-completed
    { id: 'e-rest-override-false', title: '休息', date: THU, startTime: '14:00', endTime: '15:00', isRest: false }, // 60m active (explicit override)
    { id: 'e-completed', title: '已完成复盘', date: FRI, startTime: '10:00', endTime: '11:30', completed: true }, // 90m completed
  ];

  assert.equal(isRestCalendarEvent({ title: '午休' }), true);
  assert.equal(isRestCalendarEvent({ title: '午休', isRest: false }), false);
  assert.equal(isRestCalendarEvent({ title: '自习', isRest: true }), true);
  assert.equal(isRestCalendarEvent({ title: '自习' }), false);

  const report = analyzeWeekWorkload({ weekNumber: WEEK_1, courses, events, annotations });
  assert.equal(report.effectiveCourseCount, 3);
  assert.equal(report.effectiveCourseMinutes, 285);
  assert.equal(report.holidayExemptCourseCount, 2);
  assert.equal(report.holidayExemptCourseMinutes, 190);
  assert.equal(report.activeEventMinutes, 180);
  assert.equal(report.restEventMinutes, 105);
  assert.equal(report.completedEventMinutes, 90);
  assert.equal(report.totalBusyMinutes, 285 + 180);
  assert.equal(report.days[1].holidayExemptCourseCount, 1);
  assert.equal(report.days[1].effectiveCourseMinutes, 0);
  assert.equal(report.days[2].holidayExemptCourseCount, 1);
  assert.equal(report.days[2].effectiveCourseMinutes, 95);
  assert.equal(report.days[3].holidayExemptCourseCount, 0);
  assert.equal(report.days[3].effectiveCourseMinutes, 95);
});

void test('cross-day boundary clipping, 00:00 midnight endings, and pre-segmented dailySegments idempotency', () => {
  const events = [
    // Starts prior Sunday 22:00, ends Monday 03:00 -> only Mon 00:00-03:00 (180m) inside week 1
    { id: 'cross-before', title: '跨周返程', date: '2026-08-30', endDate: MON, startTime: '22:00', endTime: '03:00' },
    // Multi-day inside week: Tue 20:00 -> Thu 10:00 (Tue 240m + Wed 1440m + Thu 600m = 2280m)
    { id: 'multi-inner', title: '外地竞赛', date: TUE, endDate: THU, startTime: '20:00', endTime: '10:00', kind: 'travel' },
    // Midnight ending on Fri without explicit endDate: Fri 22:00 -> Sat 00:00 (120m on Fri only)
    { id: 'midnight-fri', title: '深夜冲刺', date: FRI, startTime: '22:00', endTime: '00:00' },
    // Starts Sunday 21:00, ends next Monday 09:00 -> only Sun 21:00-00:00 (180m) inside week 1
    { id: 'cross-after', title: '跨周夜车', date: SUN, endDate: '2026-09-07', startTime: '21:00', endTime: '09:00' },
    // Strictly outside week boundaries (ends exactly Mon 00:00, or starts next Mon 00:00)
    { id: 'outside-prev', title: '上周深夜', date: '2026-08-30', startTime: '22:00', endTime: '00:00' },
    { id: 'outside-next', title: '下周早间', date: '2026-09-07', startTime: '08:00', endTime: '10:00' },
  ];

  const rawReport = analyzeWeekWorkload({ weekNumber: WEEK_1, events });
  assert.deepEqual(
    rawReport.days.map((day) => day.activeEventMinutes),
    [180, 240, 1440, 600, 120, 0, 180],
  );
  assert.equal(rawReport.activeEventMinutes, 180 + 240 + 1440 + 600 + 120 + 180);
  assert.equal(rawReport.totalBusyMinutes, rawReport.activeEventMinutes);

  // CalendarWeek passes dailySegments(events, monday, 7): verify identical analysis result
  const segmented = dailySegments(events, MON, 7);
  const segmentedReport = analyzeWeekWorkload({ weekNumber: WEEK_1, events: segmented });
  assert.deepEqual(segmentedReport, rawReport);
});

void test('pairwise conflict detection covers courses and incomplete non-rest events while excluding exempt, rest, completed, and adjacent items', () => {
  const courses = [
    { id: 'c-mon-1', name: '操作系统', day: 1, row: 1, span: 1, time: '08:30–10:05', activeWeeks: [1] },
    { id: 'c-mon-2', name: '选修冲突课', day: 1, row: 1, span: 1, time: '09:30–11:00', activeWeeks: [1] },
    { id: 'c-tue-exempt', name: '假期课程', day: 2, row: 1, span: 1, time: '08:30–10:05', activeWeeks: [1] },
    { id: 'c-wed-1', name: '计算机网络', day: 3, row: 1, span: 1, time: '08:30–10:05', activeWeeks: [1] },
  ];
  const annotations = [
    { id: 'hol-tue', date: TUE, endDate: TUE, courseIds: ['c-tue-exempt'], status: 'active', title: '模拟放假' },
  ];
  const events = [
    // Overlaps c-mon-1 (09:00-10:05 = 65m) and c-mon-2 (09:30-10:30 = 60m)
    { id: 'e-mon-ov', title: '组会讨论', date: MON, startTime: '09:00', endTime: '10:30' },
    // Adjacent right after e-mon-ov (10:30-11:30): overlaps c-mon-2 (10:30-11:00 = 30m), NOT e-mon-ov
    { id: 'e-mon-adj', title: '实验答疑', date: MON, startTime: '10:30', endTime: '11:30' },
    // Overlaps holiday-exempt course on Tue -> MUST NOT conflict
    { id: 'e-tue-ok', title: '假期自习', date: TUE, startTime: '09:00', endTime: '10:00' },
    // Rest event overlapping c-mon-1 -> MUST NOT conflict
    { id: 'e-mon-rest', title: '短休', date: MON, startTime: '08:45', endTime: '09:15', isRest: true },
    // Completed event overlapping c-mon-1 -> MUST NOT conflict
    { id: 'e-mon-done', title: '旧计划', date: MON, startTime: '08:30', endTime: '10:00', completed: true },
    // Cross-day event overlapping Wed course (08:30-09:30 = 60m)
    { id: 'e-cross-wed', title: '跨夜行程', date: TUE, endDate: WED, startTime: '22:00', endTime: '09:30' },
    // Two midnight-ending events on Fri overlapping 23:00-00:00 (60m)
    { id: 'e-fri-a', title: '深夜整理', date: FRI, startTime: '22:00', endTime: '00:00' },
    { id: 'e-fri-b', title: '版本复核', date: FRI, startTime: '23:00', endTime: '00:00' },
  ];

  const report = analyzeWeekWorkload({ weekNumber: WEEK_1, courses, events, annotations });
  const simplified = report.conflicts.map(({ date, leftTitle, rightTitle, startTime, endTime, overlapMinutes }) => ({
    date,
    leftTitle,
    rightTitle,
    startTime,
    endTime,
    overlapMinutes,
  }));

  assert.deepEqual(simplified, [
    { date: MON, leftTitle: '操作系统', rightTitle: '组会讨论', startTime: '09:00', endTime: '10:05', overlapMinutes: 65 },
    { date: MON, leftTitle: '操作系统', rightTitle: '选修冲突课', startTime: '09:30', endTime: '10:05', overlapMinutes: 35 },
    { date: MON, leftTitle: '组会讨论', rightTitle: '选修冲突课', startTime: '09:30', endTime: '10:30', overlapMinutes: 60 },
    { date: MON, leftTitle: '选修冲突课', rightTitle: '实验答疑', startTime: '10:30', endTime: '11:00', overlapMinutes: 30 },
    { date: WED, leftTitle: '跨夜行程', rightTitle: '计算机网络', startTime: '08:30', endTime: '09:30', overlapMinutes: 60 },
    { date: FRI, leftTitle: '深夜整理', rightTitle: '版本复核', startTime: '23:00', endTime: '00:00', overlapMinutes: 60 },
  ]);
  assert.equal(report.days[0].conflictCount, 4);
  assert.equal(report.days[1].conflictCount, 0);
  assert.equal(report.days[2].conflictCount, 1);
  assert.equal(report.days[4].conflictCount, 1);
});

void test('deep-work free slot discovery respects thresholds, holiday exemptions, incomplete rest blocks, midnight window, and onlyRemaining clock', () => {
  const courses = [
    // Mon 09:29-11:00 -> morning gap 08:00-09:29 is 89m (< 90m, excluded!)
    { id: 'c-mon', name: '编译原理', day: 1, row: 1, span: 1, time: '09:29–11:00', activeWeeks: [1] },
    // Tue 08:30-10:05 exempted by holiday -> unlocks full 08:00-22:00 window
    { id: 'c-tue', name: '假期免课', day: 2, row: 1, span: 1, time: '08:30–10:05', activeWeeks: [1] },
  ];
  const annotations = [
    { id: 'h-tue', date: TUE, endDate: TUE, courseIds: ['c-tue'], status: 'active' },
  ];
  const events = [
    // Mon 12:30-13:30 incomplete rest -> blocks 12:30-13:30, creating exact 90m gap 11:00-12:30 (included!)
    { id: 'e-mon-rest', title: '午休', date: MON, startTime: '12:30', endTime: '13:30', isRest: true },
    // Mon 15:00-17:00 completed -> does NOT block afternoon free window (13:30-22:00 stays uninterrupted)
    { id: 'e-mon-done', title: '已结束事项', date: MON, startTime: '15:00', endTime: '17:00', completed: true },
    // Wed 14:00-15:00 active, plus 16:30-22:00 active -> leaves 15:00-16:30 (90m)
    { id: 'e-wed-1', title: '实验一', date: WED, startTime: '14:00', endTime: '15:00' },
    { id: 'e-wed-2', title: '实验二', date: WED, startTime: '16:30', endTime: '22:00' },
  ];

  const fullWeek = analyzeWeekWorkload({ weekNumber: WEEK_1, courses, events, annotations });
  const monSlots = fullWeek.days[0].deepWorkSlots.map((slot) => `${slot.startTime}-${slot.endTime}(${slot.durationMinutes})`);
  assert.deepEqual(monSlots, ['11:00-12:30(90)', '13:30-22:00(510)']);
  assert.deepEqual(
    fullWeek.days[1].deepWorkSlots.map((slot) => `${slot.startTime}-${slot.endTime}(${slot.durationMinutes})`),
    ['08:00-22:00(840)'],
  );

  // Midnight dayEnd = '00:00'
  const lateWindow = analyzeWeekWorkload(
    { weekNumber: WEEK_1, events: [{ id: 'e-fri', title: '晚间研讨', date: FRI, startTime: '18:00', endTime: '21:00' }] },
    { dayStart: '18:00', dayEnd: '00:00', minDeepWorkMinutes: 120 },
  );
  const friLate = lateWindow.days[4].deepWorkSlots;
  assert.equal(friLate.length, 1);
  assert.equal(friLate[0].date, FRI);
  assert.equal(friLate[0].endDate, SAT);
  assert.equal(friLate[0].startTime, '21:00');
  assert.equal(friLate[0].endTime, '00:00');
  assert.equal(friLate[0].durationMinutes, 180);

  // onlyRemaining with exact Beijing clock on Wed 14:30:00 -> Mon/Tue excluded, Wed starts after ongoing 14:00-15:00 block -> 15:00-16:30 (90m)
  const remainingExact = analyzeWeekWorkload(
    { weekNumber: WEEK_1, courses, events, annotations },
    { onlyRemaining: true, now: new Date(`${WED}T14:30:00+08:00`) },
  );
  assert.equal(remainingExact.days[0].deepWorkSlots.length, 0);
  assert.equal(remainingExact.days[1].deepWorkSlots.length, 0);
  assert.deepEqual(
    remainingExact.days[2].deepWorkSlots.map((slot) => `${slot.startTime}-${slot.endTime}(${slot.durationMinutes})`),
    ['15:00-16:30(90)'],
  );
  assert.equal(remainingExact.days[3].deepWorkSlots.length, 1);

  // Mid-minute synthetic clock Wed 15:00:10 -> ceils to 15:01, leaving 15:01-16:30 = 89m (< 90m, excluded!)
  const remainingMidMinute = analyzeWeekWorkload(
    { weekNumber: WEEK_1, courses, events, annotations },
    { onlyRemaining: true, now: new Date(`${WED}T15:00:10+08:00`) },
  );
  assert.equal(remainingMidMinute.days[2].deepWorkSlots.length, 0);

  // Past week relative to synthetic clock -> 0 remaining deep-work slots, weekly totals preserved
  const pastWeek = analyzeWeekWorkload(
    { weekNumber: WEEK_1, courses, events, annotations },
    { onlyRemaining: true, now: `${SUN}T22:00:00+08:00` },
  );
  assert.equal(pastWeek.deepWorkSlots.length, 0);
  assert.equal(pastWeek.effectiveCourseMinutes, 91);
});

void test('overload day flagging enforces >= 480m daily total, >= 240m continuous stretch with < 15m break, and merged overlap accounting', () => {
  const events = [
    // Mon: 479m total with >= 15m breaks -> NOT overloaded
    { id: 'm1', title: '段1', date: MON, startTime: '08:00', endTime: '10:00' }, // 120m
    { id: 'm2', title: '段2', date: MON, startTime: '10:15', endTime: '12:15' }, // 120m (15m break)
    { id: 'm3', title: '段3', date: MON, startTime: '13:30', endTime: '15:30' }, // 120m
    { id: 'm4', title: '段4', date: MON, startTime: '16:00', endTime: '17:59' }, // 119m => 479m total

    // Tue: 480m total with >= 15m breaks -> overloaded ('daily_total' ONLY)
    { id: 't1', title: '段1', date: TUE, startTime: '08:00', endTime: '10:00' }, // 120m
    { id: 't2', title: '段2', date: TUE, startTime: '10:15', endTime: '12:15' }, // 120m
    { id: 't3', title: '段3', date: TUE, startTime: '13:30', endTime: '15:30' }, // 120m
    { id: 't4', title: '段4', date: TUE, startTime: '16:00', endTime: '18:00' }, // 120m => 480m total

    // Wed: two 120m blocks separated by 14m break (< 15m) -> 240m continuous stretch -> overloaded ('continuous_stretch')
    { id: 'w1', title: '连轴1', date: WED, startTime: '08:00', endTime: '10:00' },
    { id: 'w2', title: '连轴2', date: WED, startTime: '10:14', endTime: '12:14' },

    // Thu: two 120m blocks separated by exactly 15m break -> NOT overloaded (breaks stretch!)
    { id: 'th1', title: '分块1', date: THU, startTime: '08:00', endTime: '10:00' },
    { id: 'th2', title: '分块2', date: THU, startTime: '10:15', endTime: '12:15' },

    // Fri: 270m single stretch + 210m afternoon => 480m total AND 270m continuous -> BOTH reasons
    { id: 'f1', title: '长程冲刺', date: FRI, startTime: '08:00', endTime: '12:30' },
    { id: 'f2', title: '下午开发', date: FRI, startTime: '14:00', endTime: '17:30' },

    // Sat: 4 overlapping 2h events at 09:00-11:00 -> merged wall-clock busy is 120m (NOT 480m overloaded!)
    { id: 's1', title: '重叠1', date: SAT, startTime: '09:00', endTime: '11:00' },
    { id: 's2', title: '重叠2', date: SAT, startTime: '09:00', endTime: '11:00' },
    { id: 's3', title: '重叠3', date: SAT, startTime: '09:00', endTime: '11:00' },
    { id: 's4', title: '重叠4', date: SAT, startTime: '09:00', endTime: '11:00' },

    // Sun: 239m single stretch + 300m rest + 300m completed -> NOT overloaded
    { id: 'su1', title: '周日学习', date: SUN, startTime: '08:00', endTime: '11:59' },
    { id: 'su2', title: '周日大休', date: SUN, startTime: '12:00', endTime: '17:00', isRest: true },
    { id: 'su3', title: '已完成', date: SUN, startTime: '17:00', endTime: '22:00', completed: true },
  ];

  const report = analyzeWeekWorkload({ weekNumber: WEEK_1, events });
  assert.equal(report.days[0].totalBusyMinutes, 479);
  assert.equal(report.days[0].overloaded, false);

  assert.equal(report.days[1].totalBusyMinutes, 480);
  assert.equal(report.days[1].longestContinuousMinutes, 120);
  assert.equal(report.days[1].overloaded, true);
  assert.deepEqual(report.days[1].overloadReasons, ['daily_total']);

  assert.equal(report.days[2].totalBusyMinutes, 240);
  assert.equal(report.days[2].longestContinuousMinutes, 240);
  assert.equal(report.days[2].overloaded, true);
  assert.deepEqual(report.days[2].overloadReasons, ['continuous_stretch']);
  assert.deepEqual(report.days[2].longestContinuousStretch, {
    startTime: '08:00',
    endTime: '12:14',
    busyMinutes: 240,
    spanMinutes: 254,
  });

  assert.equal(report.days[3].totalBusyMinutes, 240);
  assert.equal(report.days[3].longestContinuousMinutes, 120);
  assert.equal(report.days[3].overloaded, false);

  assert.equal(report.days[4].totalBusyMinutes, 480);
  assert.equal(report.days[4].longestContinuousMinutes, 270);
  assert.equal(report.days[4].overloaded, true);
  assert.deepEqual(report.days[4].overloadReasons, ['daily_total', 'continuous_stretch']);

  assert.equal(report.days[5].totalBusyMinutes, 120);
  assert.equal(report.days[5].overloaded, false);
  assert.equal(report.days[5].conflictCount, 6);

  assert.equal(report.days[6].totalBusyMinutes, 239);
  assert.equal(report.days[6].overloaded, false);

  assert.deepEqual(
    report.overloadDays.map((day) => day.date),
    [TUE, WED, FRI],
  );
});

void test('invalid options and malformed inputs are strictly rejected', () => {
  const validInput = { weekNumber: WEEK_1 };

  // minDeepWorkMinutes boundaries: 30 and 480 are valid
  assert.equal(analyzeWeekWorkload(validInput, { minDeepWorkMinutes: 30 }).options.minDeepWorkMinutes, 30);
  assert.equal(analyzeWeekWorkload(validInput, { minDeepWorkMinutes: 480 }).options.minDeepWorkMinutes, 480);

  for (const invalidMinutes of [29, 481, 0, -30, 90.5, Number.NaN, Number.POSITIVE_INFINITY, '90', null]) {
    assert.throws(() => analyzeWeekWorkload(validInput, { minDeepWorkMinutes: invalidMinutes }));
  }

  for (const invalidWindow of [
    { dayStart: '24:00', dayEnd: '22:00' },
    { dayStart: '8:00', dayEnd: '22:00' },
    { dayStart: '08:00', dayEnd: '25:00' },
    { dayStart: '18:00', dayEnd: '08:00' },
    { dayStart: '12:00', dayEnd: '12:00' },
    { dayStart: 'invalid', dayEnd: '22:00' },
    { dayStart: null, dayEnd: '22:00' },
    { dayStart: '08:00', dayEnd: null },
  ]) {
    assert.throws(() => analyzeWeekWorkload(validInput, invalidWindow));
  }

  for (const invalidNow of [new Date('invalid'), Number.NaN, Number.POSITIVE_INFINITY, '', 'not-a-date', null, {}]) {
    assert.throws(() => analyzeWeekWorkload(validInput, { onlyRemaining: true, now: invalidNow }));
    assert.throws(() => analyzeWeekWorkload(validInput, { now: invalidNow }));
  }

  assert.throws(() => analyzeWeekWorkload(validInput, { onlyRemaining: 'true' }));
  assert.throws(() => analyzeWeekWorkload(validInput, { onlyRemaining: null }));
  assert.throws(() => analyzeWeekWorkload(validInput, null));
  assert.throws(() => analyzeWeekWorkload(null));
  assert.throws(() => analyzeWeekWorkload({ weekNumber: 1.5 }));
  assert.throws(() => analyzeWeekWorkload({ weekNumber: Number.NaN }));
  assert.throws(() => analyzeWeekWorkload({ weekNumber: 1, courses: 'bad' }));
  assert.throws(() => analyzeWeekWorkload({ weekNumber: 1, events: 'bad' }));
  assert.throws(() => analyzeWeekWorkload({ weekNumber: 1, annotations: 'bad' }));
});

void test('WeekWorkloadSummary and CalendarWeek remain strictly read-only and delegate creation to onCreate', () => {
  const summarySource = fs.readFileSync(
    path.resolve(__dirname, '../modules/calendar/components/WeekWorkloadSummary.tsx'),
    'utf8',
  );
  const weekSource = fs.readFileSync(
    path.resolve(__dirname, '../modules/calendar/components/CalendarWeek.tsx'),
    'utf8',
  );
  assert.match(weekSource, /import\s+\{\s*WeekWorkloadSummary\s*\}\s+from\s+'\.\/WeekWorkloadSummary'/);
  assert.match(weekSource, /<WeekWorkloadSummary\b/);
  assert.match(summarySource, /onClick=\{\(\)\s*=>\s*onCreate\(slot\.day,\s*slot\.startTime,\s*slot\.endTime\)\}/);
  assert.doesNotMatch(summarySource, /qishiDesktop|saveState|prepareEvent|localStorage|fetch\(/);
});
