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
const assertHoliday = (date, name, work) => {
  const result = scope.exports.holidayForDate(date);
  assert.ok(result, `expected holiday entry for ${date}`);
  assert.equal(result.name, name);
  assert.equal(result.work, work);
};
assertHoliday('2026-01-01', '元旦', false);
assertHoliday('2026-05-01', '劳动节', false);
assertHoliday('2026-05-05', '劳动节', false);
assertHoliday('2026-05-09', '调休上班', true);
assertHoliday('2026-02-28', '调休上班', true);
for (const invalidDate of [
  '2026-05-01T12:00:00Z',
  '2026-05-05T12:00:00Z',
  '2026-05-01T00:00:00+08:00',
  '2026-05-09T09:00:00Z',
  '2026-05-01 ',
  ' 2026-05-01',
  '2026-05-01-extra',
  '2026-05-01 extra',
  '2026-05-01\n',
  '2026-5-1',
  '2026-02-29',
  '2026-02-30',
  '2026-04-31',
  '2026-05-00',
  '2026-05-32',
  '2026-00-01',
  '2026-13-01',
  '',
  null,
  undefined,
  20260501,
]) {
  assert.equal(
    scope.exports.holidayForDate(invalidDate),
    null,
    `expected null for ${JSON.stringify(invalidDate)}`,
  );
}
const originalPeriodCount = scope.exports.holidayPeriods.length;
try {
  scope.exports.holidayPeriods.push(
    { name: '跨月二月测试', start: '2026-02-28', end: '2026-03-02' },
    { name: '跨月四月测试', start: '2026-04-30', end: '2026-05-02' },
  );
  assert.equal(scope.exports.holidayForDate('2026-02-29'), null);
  assert.equal(scope.exports.holidayForDate('2026-02-30'), null);
  assert.equal(scope.exports.holidayForDate('2026-04-31'), null);
  assertHoliday('2026-03-01', '跨月二月测试', false);
  assertHoliday('2026-04-30', '跨月四月测试', false);
} finally {
  scope.exports.holidayPeriods.length = originalPeriodCount;
}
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
console.log('PASS: holiday boundaries, compensating workdays, unknown year, task status and completed-home exclusion');
