const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const assert = require('node:assert/strict');
const scope = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../modules/calendar/china-holidays.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, scope);
assert.equal(scope.exports.holidayForDate('2026-09-25').name, '中秋节');
assert.equal(scope.exports.holidayForDate('2026-09-20').work, true);
assert.equal(scope.exports.holidayForDate('2026-10-07').name, '国庆节');
assert.equal(scope.exports.holidayForDate('2026-10-08'), null);
assert.equal(scope.exports.holidayForDate('2027-10-01'), null);
const source = fs.readFileSync(path.join(__dirname, '../app/page.tsx'), 'utf8');
const statusLine = source.split('\n').find((line) => line.includes('const taskStatus ='));
const safety = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../modules/calendar/schedule-safety.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, safety);
const taskScope = { ...safety.exports, interval: (item) => require('./calendar-domain.mjs').interval({ date: '2026-09-28', startTime: '08:00', ...item }), now: new Date('2026-09-28T10:00:00+08:00'), nowMinutes: 600, timeMinutes: (text) => { const [h, m] = text.split(':').map(Number); return h * 60 + m; }, customStart: (item) => item.startTime || '08:00', customTime: () => '08:00–09:00' };
vm.runInNewContext(ts.transpile(statusLine.replace('const taskStatus', 'globalThis.taskStatus')), taskScope);
assert.equal(taskScope.taskStatus({ completed: true, endTime: '09:00' }), '已完成');
assert.equal(taskScope.taskStatus({ endTime: '09:00' }), '未按时完成');
assert.equal(taskScope.taskStatus({ endTime: '10:00' }), '未按时完成');
assert.equal(taskScope.taskStatus({ endTime: '10:01' }), '待完成');
assert.equal(taskScope.taskStatus({ startTime: '23:00', endTime: '00:00' }), '待完成');
assert(source.includes("item.day === selectedDay && !item.completed"));
assert(source.includes('dailySegments(customEvents.filter((item) => !item.completed), todayIso, 1)'));
assert.equal(taskScope.taskStatus({ date: '2026-09-27', endDate: '2026-09-29', startTime: '06:00', endTime: '08:00' }), '待完成');
const eventsScope = {
  exports: {},
  Date,
  Error,
  require: (specifier) => {
    if (specifier === './domain.mjs') return require('../modules/calendar/domain.mjs');
    if (specifier === './schedule-safety') return safety.exports;
    throw new Error(`Unexpected import: ${specifier}`);
  },
};
vm.runInNewContext(
  ts.transpileModule(
    fs.readFileSync(path.join(__dirname, '../modules/calendar/events.ts'), 'utf8'),
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
  ).outputText,
  eventsScope,
);
const { prepareEvent } = eventsScope.exports;
const existingEvent = {
  id: 'evt-physics-1',
  title: '力学复习',
  note: '原备注',
  date: '2026-10-05',
  startTime: '09:00',
  endTime: '10:00',
  week: 6,
  day: 1,
  row: 1,
  materialCollectionId: 'mat-physics',
};
const eventSnapshot = { revision: 1, courses: [], events: [existingEvent], annotations: [] };
const eventDraft = {
  title: '力学复习（已改名）',
  note: '更新备注',
  date: '2026-10-05',
  startTime: '09:00',
  endTime: '10:00',
};
const testNow = new Date('2026-10-01T08:00:00+08:00');
const preserved = prepareEvent(eventSnapshot, eventDraft, { id: existingEvent.id, editing: true, now: testNow });
assert.equal(preserved.event.materialCollectionId, 'mat-physics');
assert.equal(preserved.events[0].materialCollectionId, 'mat-physics');
const preservedHeadless = prepareEvent(eventSnapshot, eventDraft, { id: existingEvent.id, now: testNow });
assert.equal(preservedHeadless.event.materialCollectionId, 'mat-physics');
const cleared = prepareEvent(eventSnapshot, eventDraft, {
  id: existingEvent.id,
  editing: true,
  materialCollectionId: '',
  now: testNow,
});
assert.equal(cleared.event.materialCollectionId, undefined);
assert.equal(cleared.events[0].materialCollectionId, undefined);
const updated = prepareEvent(eventSnapshot, eventDraft, {
  id: existingEvent.id,
  editing: true,
  materialCollectionId: 'mat-chem',
  now: testNow,
});
assert.equal(updated.event.materialCollectionId, 'mat-chem');
assert.equal(updated.events[0].materialCollectionId, 'mat-chem');
const created = prepareEvent(
  eventSnapshot,
  { title: '新日程', note: '', date: '2026-10-05', startTime: '11:00', endTime: '12:00' },
  { id: 'evt-new-1', now: testNow },
);
assert.equal(created.event.materialCollectionId, undefined);
console.log('PASS: holiday boundaries, compensating workdays, unknown year, task status, completed-home exclusion and prepareEvent materialCollectionId preservation');
