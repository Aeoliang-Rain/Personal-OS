const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const assert = require('node:assert/strict');
const cache = new Map();
function load(name) {
  const file = path.resolve(__dirname, '../lib', name + '.ts');
  if (cache.has(file)) return cache.get(file);
  const scope = { exports: {}, structuredClone, Date, Error, console, require: specifier => {
    if (!specifier.startsWith('.')) return require(specifier);
    const target = path.resolve(path.dirname(file), specifier);
    return specifier.endsWith('.mjs') ? require(target) : load(target);
  } };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, scope);
  cache.set(file, scope.exports); return scope.exports;
}

(async () => {
  const safety = load('schedule-safety'), calendar = load('ai-schedule');
  const { dailySegments, normalizedBlock } = require('../modules/calendar/domain.mjs');
  for (const row of [-100, 0, 7, 100, NaN, Infinity]) assert.match(safety.slotRange(row, NaN), /^\d\d:\d\d–\d\d:\d\d$/);
  assert.equal(safety.slotRange(5, 2), '19:30–21:55');
  assert.equal(safety.nearestSlot('23:10'), 6);
  assert.equal(safety.nearestSlot('08:00'), 1);
  assert.equal(safety.endMinutes(23 * 60, '00:00'), 1440);
  assert.equal(safety.endMinutes(23 * 60, undefined), 1440);
  assert.equal(safety.endMinutes(0, '00:00'), 1440, 'full-day or cross-day middle segment ending at 00:00 must represent 24:00 (1440)');
  assert.equal(safety.endMinutes(0, '00:30'), 30);
  assert.equal(safety.endMinutes(0, '18:00'), 1080);
  const middleDaySegment = dailySegments(
    [{ id: 'trip', title: '外出参会', note: '', date: '2026-09-01', endDate: '2026-09-03', startTime: '09:00', endTime: '18:00', week: 1, day: 2, row: 1, completed: false }],
    '2026-09-02',
    1,
  )[0];
  assert.equal(middleDaySegment.startTime, '00:00');
  assert.equal(middleDaySegment.endTime, '00:00');
  const middleStart = Number(middleDaySegment.startTime.slice(0, 2)) * 60 + Number(middleDaySegment.startTime.slice(3));
  const middleEnd = safety.endMinutes(middleStart, middleDaySegment.endTime);
  const midday = 12 * 60;
  assert.equal(middleEnd, 1440);
  assert.equal(middleStart <= midday && midday < middleEnd, true);
  const fullDaySegment = dailySegments(
    [{ id: 'fullday', title: '全天活动', note: '', date: '2026-09-02', endDate: '2026-09-03', startTime: '00:00', endTime: '00:00', week: 1, day: 3, row: 1, completed: false }],
    '2026-09-02',
    1,
  )[0];
  assert.equal(safety.endMinutes(0, fullDaySegment.endTime), 1440);
  assert.equal(safety.remainingSeconds(1500000, 600000), 900, 'a delayed callback catches up ten minutes in one refresh');
  assert.equal(safety.remainingSeconds(1500000, 2000000), 0);
  const old = { id: 'event', title: '复习', note: '', completed: true, week: 2, day: 2, row: 1, date: '2026-09-08', startTime: '08:30', endTime: '10:05' };
  assert.equal(safety.resetCompletionOnReschedule(old, { ...old, title: 'renamed' }).completed, true);
  assert.equal(safety.resetCompletionOnReschedule(old, { ...old, date: '2026-09-09', day: 3 }).completed, false);
  assert.equal(safety.resetCompletionOnReschedule({ ...old, date: undefined }, old).completed, true);
  const normalizedOld = normalizedBlock(old);
  assert.equal(normalizedOld.endDate, '2026-09-08');
  assert.equal(safety.resetCompletionOnReschedule(normalizedOld, { ...normalizedOld, title: 'renamed', endDate: undefined }).completed, true, 'single-day title edit with omitted endDate must preserve completion');
  assert.equal(safety.resetCompletionOnReschedule(normalizedOld, { ...normalizedOld, note: 'updated', endDate: '' }).completed, true, 'single-day note edit with empty endDate must preserve completion');
  assert.equal(safety.resetCompletionOnReschedule(old, { ...old, title: 'renamed', endDate: '2026-09-08' }).completed, true, 'explicit same-day endDate must preserve completion');
  assert.equal(safety.resetCompletionOnReschedule(normalizedOld, { ...normalizedOld, endDate: '2026-09-09' }).completed, false, 'extending endDate must reset completion');
  assert.equal(safety.resetCompletionOnReschedule(normalizedOld, { ...normalizedOld, startTime: '09:00' }).completed, false);
  assert.equal(safety.resetCompletionOnReschedule(normalizedOld, { ...normalizedOld, endTime: '10:30' }).completed, false);
  const normalizedMidnight = normalizedBlock({ id: 'late', title: '晚自习', note: '', completed: true, date: '2026-09-08', startTime: '23:00', endTime: '00:00', row: 6 });
  assert.equal(normalizedMidnight.endDate, '2026-09-09');
  assert.equal(safety.resetCompletionOnReschedule(normalizedMidnight, { ...normalizedMidnight, title: '晚自习改名', endDate: undefined }).completed, true, 'midnight rollover title edit with omitted endDate must preserve completion');
  assert.equal(safety.resetCompletionOnReschedule(normalizedMidnight, { ...normalizedMidnight, note: '补充', endDate: '' }).completed, true);
  assert.equal(safety.resetCompletionOnReschedule(normalizedMidnight, { ...normalizedMidnight, endDate: '2026-09-10' }).completed, false, 'extending midnight rollover event must reset completion');
  const twoDayMidnight = normalizedBlock({ id: 'late-2d', title: '跨天夜班', note: '', completed: true, date: '2026-09-08', endDate: '2026-09-10', startTime: '23:00', endTime: '00:00', row: 6 });
  assert.equal(safety.resetCompletionOnReschedule(twoDayMidnight, { ...twoDayMidnight, endDate: undefined }).completed, false, 'shortening two-day midnight event by clearing endDate must reset completion');
  const yearEndMidnight = normalizedBlock({ id: 'nye', title: '跨年', note: '', completed: true, date: '2026-12-31', startTime: '23:00', endTime: '00:00', row: 6 });
  assert.equal(yearEndMidnight.endDate, '2027-01-01');
  assert.equal(safety.resetCompletionOnReschedule(yearEndMidnight, { ...yearEndMidnight, title: '跨年复盘', endDate: undefined }).completed, true);
  const multiDayDone = normalizedBlock({ id: 'multi', title: '出差', note: '', completed: true, date: '2026-09-08', endDate: '2026-09-10', startTime: '09:00', endTime: '18:00', row: 1 });
  assert.equal(safety.resetCompletionOnReschedule(multiDayDone, { ...multiDayDone, title: '出差改名' }).completed, true);
  assert.equal(safety.resetCompletionOnReschedule(multiDayDone, { ...multiDayDone, endDate: undefined }).completed, false, 'shortening multi-day event to single-day must reset completion');
  assert.equal(safety.resetCompletionOnReschedule(multiDayDone, { ...multiDayDone, endDate: '2026-09-11' }).completed, false);
  const fullDayDone = normalizedBlock({ id: 'full-done', title: '全天闭关', note: '', completed: true, date: '2026-09-08', endDate: '2026-09-09', startTime: '00:00', endTime: '00:00', row: 1 });
  assert.equal(safety.resetCompletionOnReschedule(fullDayDone, { ...fullDayDone, title: '全天闭关2' }).completed, true);
  assert.equal(safety.resetCompletionOnReschedule(fullDayDone, { ...fullDayDone, endDate: '2026-09-10' }).completed, false);
  for (const zone of ['Asia/Shanghai', 'America/Los_Angeles', 'Europe/Berlin']) {
    const previous = process.env.TZ;
    try {
      process.env.TZ = zone;
      const day = calendar.shanghaiClock(new Date('2026-09-08T16:01:00Z')).date;
      assert.equal(day, '2026-09-09');
      const position = calendar.positionForDate(day);
      assert.equal(position.week, 2); assert.equal(position.day, 3);
      assert.equal(calendar.dateForWeekDay(position.week, position.day), day);
    } finally { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
  }
  const validate = load('backup-validation').validateBackupEntities;
  const good = { schema: 'qishi.schedule', version: 1, events: [old], courses: [], milestones: [], picker: [], meals: [], workouts: [] };
  validate(structuredClone(good));
  for (const events of [[null], [{ ...old, row: 0 }], [{ ...old, title: 3 }], [{ ...old, date: '2026-02-30' }], [old, old]]) {
    assert.throws(() => validate({ ...good, events }), /格式无效/);
  }
  assert.throws(() => validate({ ...good, version: 2 }), /版本/);
  assert.throws(() => validate({ ...good, workouts: [{ id: 'w', title: '训练', date: '2026-09-09', startTime: '18:00', duration: 45, fullPlan: { duration: 45, exercises: [null] } }] }), /格式无效/);
  assert.throws(() => validate({ ...good, meals: [{ id: 'm', date: '2026-09-09', meal: '午餐', calories: 'abc' }] }), /格式无效/);
  assert.throws(() => validate({ ...good, tasks: [null] }), /格式无效/);
  validate({ ...good, picker: ['a', 'b'], workouts: [{ id: 'w', title: '旧训练', date: '2026-09-09', startTime: '18:00', duration: 45, exercises: '卧推', completed: true }] });

  const { persistSnapshot } = load('persistence');
  const writes = new Map();
  await persistSnapshot({ tasks: [], bodyProfile: { weight: '65' }, chatHistory: [] }, undefined, { setItem: (key, value) => writes.set(key, value) });
  assert.equal(writes.get('qishi-study-tasks'), '[]');
  assert.equal(writes.get('qishi-chat-history'), '[]');
  await assert.rejects(persistSnapshot({ events: [] }, async () => { throw new Error('disk full'); }), /disk full/);
  await assert.rejects(persistSnapshot({ events: [] }, undefined, { setItem() { throw new Error('QuotaExceeded'); } }), /QuotaExceeded/);

  // Exercise the real page's manual-edit orchestration with stateful setters.
  const source = fs.readFileSync(path.join(__dirname, '../app/page.tsx'), 'utf8');
  const create = source.slice(source.indexOf('  const createEvent ='), source.indexOf('  const editCustomEvent ='));
  const { prepareEvent } = load('../modules/calendar/events');
  const snapshotOf = (event) => ({ revision: 1, courses: [], annotations: [], events: [event] });
  const fixedNow = new Date('2026-09-01T00:00:00+08:00');
  const renameSingleDay = prepareEvent(snapshotOf(normalizedOld), { title: '复习改名', note: '新备注', date: '2026-09-08', startTime: '08:30', endTime: '10:05' }, { id: 'event', editing: true, now: fixedNow });
  assert.equal(renameSingleDay.event.completed, true, 'prepareEvent title/note edit on normalized single-day event with omitted endDate must keep completed=true');
  const renameSingleDayEmptyEnd = prepareEvent(snapshotOf(normalizedOld), { title: '复习改名2', note: '', date: '2026-09-08', endDate: '', startTime: '08:30', endTime: '10:05' }, { id: 'event', editing: true, now: fixedNow });
  assert.equal(renameSingleDayEmptyEnd.event.completed, true, 'prepareEvent title edit with empty endDate must keep completed=true');
  const extendSingleDay = prepareEvent(snapshotOf(normalizedOld), { title: '复习', note: '', date: '2026-09-08', endDate: '2026-09-09', startTime: '08:30', endTime: '10:05' }, { id: 'event', editing: true, now: fixedNow });
  assert.equal(extendSingleDay.event.completed, false, 'prepareEvent extending endDate must reset completed=false');
  const renameMidnight = prepareEvent(snapshotOf(normalizedMidnight), { title: '晚自习改名', note: '', date: '2026-09-08', startTime: '23:00', endTime: '00:00' }, { id: 'late', editing: true, now: fixedNow });
  assert.equal(renameMidnight.event.completed, true, 'prepareEvent title edit on normalized midnight-rollover event with omitted endDate must keep completed=true');
  const extendMidnight = prepareEvent(snapshotOf(normalizedMidnight), { title: '晚自习', note: '', date: '2026-09-08', endDate: '2026-09-10', startTime: '23:00', endTime: '00:00' }, { id: 'late', editing: true, now: fixedNow });
  assert.equal(extendMidnight.event.completed, false, 'prepareEvent extending midnight-rollover event must reset completed=false');
  const shortenMultiDay = prepareEvent(snapshotOf(multiDayDone), { title: '出差', note: '', date: '2026-09-08', startTime: '09:00', endTime: '18:00' }, { id: 'multi', editing: true, now: fixedNow });
  assert.equal(shortenMultiDay.event.completed, false, 'prepareEvent shortening multi-day event by omitting endDate must reset completed=false');
  const runEdit = async (editing, token, title) => {
    let tasks = [{ id: 'linked', title: '复习', status: 'done', scheduledEventId: 'event' }, { id: 'other', title, status: 'inbox' }];
    let events = [{ ...old, taskId: 'linked', title: '复习', note: '' }];
    const scope = { ...calendar, prepareEvent, calendarRevision: { current: 1 }, courseEntries: [], annotations: [],
      eventForm: { title, note: '', date: '2026-09-09', startTime: '11:00', endTime: '12:00' }, editingEventId: editing,
      aiSchedulingTaskId: token, eventLibrary: '', weekNumber: 2, selectedDay: 3, customEvents: events, studyTasks: tasks,
      createRecordId: () => 'new', localStorage: { setItem() {} },
      async commitEventChanges(updated, linked) { events = updated; if (linked) tasks = linked; },
      setAiSchedulingTaskId() {}, setEditingEventId() {}, setEventForm() {}, setModal() {}, showNotice() {} };
    vm.runInNewContext(ts.transpile(create + '\nglobalThis.create = createEvent;'), scope);
    await scope.create({ preventDefault() {} }); return { tasks, events };
  };
  const edited = await runEdit('event', null, '复习');
  assert.equal(edited.events[0].completed, false);
  assert.equal(edited.tasks[0].status, 'done', 'moving a calendar block must not undo explicit task completion');
  const added = await runEdit(null, null, '同名任务');
  assert.equal(added.events.at(-1).taskId, undefined, 'matching title alone must not link a task');
  assert.equal(added.tasks[1].status, 'inbox');
  assert.equal((await runEdit(null, 'other', '同名任务')).events.at(-1).taskId, 'other');
  assert(!source.includes("entry.taskId === task.id || entry.title.trim() === task.title.trim()"), 'same-title events must not hide unrelated inbox tasks');
  assert(source.includes('导入预览') && source.includes('await window.qishiDesktop.backupData(current)'), 'imports require a preview and a current-data snapshot');
  const healthPanel = fs.readFileSync(path.join(__dirname, '../modules/fitness/health-panel.tsx'), 'utf8');
  assert(healthPanel.includes('readWorkoutDraft') && healthPanel.includes('已恢复上次未保存的训练草稿'), 'workout edits must have a recoverable local draft');
  const drafts = load('workout-draft');
  const stored = new Map();
  const storage = { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value), removeItem: (key) => stored.delete(key) };
  const draft = { id: 'draft', title: '', date: '2026-09-09', startTime: '18:00', duration: 45, exercises: '', completed: false };
  assert.equal(drafts.writeWorkoutDraft(draft, '', storage), true);
  const recovered = drafts.readWorkoutDraft(undefined, [], storage, Date.now());
  assert.equal(recovered.recovered, true); assert.equal(recovered.draft.id, 'draft');
  drafts.clearWorkoutDraft(storage); assert.equal(stored.size, 0);
  console.log('PASS: invalid slots, delayed timer, midnight, timezones, backup rejection, save failures, reschedule/task integration and explicit task links');
})().catch((error) => { console.error(error); process.exitCode = 1; });
