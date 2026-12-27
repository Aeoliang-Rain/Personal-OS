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

const loadedModules = new Map();
function loadTs(filename) {
  if (loadedModules.has(filename)) return loadedModules.get(filename).exports;
  const mod = { exports: {} };
  loadedModules.set(filename, mod);
  const transpiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInThisContext(`(function(exports, require, module) {\n${transpiled}\n})`, { filename })(mod.exports, (name) => {
    if (!name.startsWith('.')) return require(name);
    const resolved = path.resolve(path.dirname(filename), name);
    return path.extname(resolved) ? require(resolved) : loadTs(`${resolved}.ts`);
  }, mod);
  return mod.exports;
}
function deepFreeze(value) {
  if (value && typeof value === 'object') {
    for (const entry of Object.values(value)) deepFreeze(entry);
    Object.freeze(value);
  }
  return value;
}

const { checkConflicts } = loadTs(path.join(__dirname, '../modules/calendar/availability.ts'));
const { queryCalendar } = loadTs(path.join(__dirname, '../modules/calendar/read.ts'));

const overlapEvent = { id: 'ev-overlap', title: '项目评审', date: '2026-08-15', endDate: '2026-08-15', startTime: '14:00', endTime: '16:00', day: 6, week: -2, row: 3, note: '' };
const existingInternship = { id: 'intern-1', title: '暑期实习', date: '2026-07-01', endDate: '2026-10-15', startTime: '09:00', endTime: '18:00', day: 3, week: -8, row: 1, note: '' };
const conflictSnapshot = deepFreeze({
  revision: 11,
  courses: [
    { id: 'c1', name: '高等数学', day: 1, row: 1, span: 1, time: '08:30–10:05', activeWeeks: [1, 2, 10], semesterStart: '2026-08-31', location: '', teacher: '', weeks: '1-2,10', code: 'MATH101', tone: 'blue' },
    { id: 'c2', name: '早课', day: 3, row: 1, span: 1, time: '07:00–08:30', activeWeeks: [1], semesterStart: '2026-06-29', location: '', teacher: '', weeks: '1', code: 'EARLY', tone: 'green' },
    { id: 'c3', name: '晚课', day: 4, row: 5, span: 1, time: '19:30–21:05', activeWeeks: [1], semesterStart: '2026-10-12', location: '', teacher: '', weeks: '1', code: 'LATE', tone: 'orange' },
  ],
  annotations: [
    { id: 'h1', kind: 'holiday', title: '开学调休', date: '2026-08-31', endDate: '2026-08-31', courseIds: ['c1'], note: '', source: 'user_confirmed', status: 'active', createdAt: '2026-07-01T00:00:00.000Z', updatedAt: '2026-07-01T00:00:00.000Z', courseRefs: [] },
    { id: 'h2', kind: 'holiday', title: '已撤销请假', date: '2026-09-07', endDate: '2026-09-07', courseIds: ['c1'], note: '', source: 'user_confirmed', status: 'revoked', createdAt: '2026-07-01T00:00:00.000Z', updatedAt: '2026-07-01T00:00:00.000Z', courseRefs: [] },
  ],
  events: [
    existingInternship,
    overlapEvent,
    { id: 'ev-done', title: '已完成事项', date: '2026-08-20', endDate: '2026-08-20', startTime: '10:00', endTime: '11:00', completed: true, day: 4, week: -1, row: 2, note: '' },
    { id: 'ev-before', title: '前置边界', date: '2026-07-01', endDate: '2026-07-01', startTime: '08:00', endTime: '09:00', day: 3, week: -8, row: 1, note: '' },
    { id: 'ev-after', title: '后置边界', date: '2026-10-15', endDate: '2026-10-15', startTime: '18:00', endTime: '19:00', day: 4, week: 7, row: 5, note: '' },
    { id: 'ev-outside', title: '范围外事项', date: '2026-10-20', endDate: '2026-10-20', startTime: '10:00', endTime: '11:00', day: 2, week: 8, row: 2, note: '' },
  ],
});

const expectedCourseConflict = {
  id: 'course:c1:2',
  courseId: 'c1',
  title: '高等数学',
  date: '2026-09-07',
  startTime: '08:30',
  endTime: '10:05',
  fixed: true,
  absent: false,
};

// Multi-month 106-day span (2026-07-01..2026-10-15) editing existing id excludes self while reporting overlapping course & event.
const editedLongResult = checkConflicts(conflictSnapshot, {
  id: 'intern-1',
  title: '暑期实习',
  date: '2026-07-01',
  endDate: '2026-10-15',
  startTime: '09:00',
  endTime: '18:00',
});
assert.equal(editedLongResult.revision, 11);
assert.deepEqual(editedLongResult.conflicts, [expectedCourseConflict, overlapEvent]);

// New candidate with distinct id reports course first, then overlapping events in snapshot order (including intern-1).
const newLongResult = checkConflicts(conflictSnapshot, {
  id: 'intern-2',
  title: '另一项长期实习',
  date: '2026-07-01',
  endDate: '2026-10-15',
  startTime: '09:00',
  endTime: '18:00',
});
assert.deepEqual(newLongResult.conflicts.map((item) => item.id), ['course:c1:2', 'intern-1', 'ev-overlap']);

// Self-exclusion when only the candidate itself exists in the snapshot produces no conflicts.
const selfOnlySnapshot = deepFreeze({ revision: 11, courses: [], annotations: [], events: [existingInternship] });
assert.deepEqual(checkConflicts(selfOnlySnapshot, { ...existingInternship }), { revision: 11, conflicts: [] });

// Non-overlapping 120-day event (2026-03-01..2026-06-28) succeeds cleanly with empty conflicts.
assert.deepEqual(checkConflicts(conflictSnapshot, {
  id: 'spring-project',
  title: '春季课题',
  date: '2026-03-01',
  endDate: '2026-06-28',
  startTime: '09:00',
  endTime: '18:00',
}), { revision: 11, conflicts: [] });

// Parity for <= 91-day events (course item shape with absent: false, course-before-event order, midnight rollover).
const shortResult = checkConflicts(conflictSnapshot, {
  id: 'short-1',
  title: '九月复盘',
  date: '2026-08-31',
  endDate: '2026-09-09',
  startTime: '08:00',
  endTime: '18:00',
});
assert.equal(shortResult.revision, 11);
assert.deepEqual(shortResult.conflicts, [expectedCourseConflict, existingInternship]);

const overnightSnapshot = deepFreeze({
  revision: 12,
  courses: [],
  annotations: [],
  events: [{ id: 'ev-night', title: '深夜发布', date: '2026-08-15', endDate: '2026-08-16', startTime: '23:30', endTime: '01:00', day: 6, week: -2, row: 6, note: '' }],
});
assert.deepEqual(
  checkConflicts(overnightSnapshot, { id: 'late-1', title: '值守', date: '2026-08-15', startTime: '23:00', endTime: '00:00' }).conflicts.map((item) => item.id),
  ['ev-night'],
);

// Exact 91-day boundary (2026-07-01..2026-09-29) matches queryCalendar conflict shape and order identically.
const ninetyOneDayCandidate = { id: 'span-91', title: '91天边界', date: '2026-07-01', endDate: '2026-09-29', startTime: '09:00', endTime: '18:00' };
const ninetyOneView = queryCalendar(conflictSnapshot, { startDate: '2026-07-01', endDate: '2026-09-29' });
const ninetyOneResult = checkConflicts(conflictSnapshot, ninetyOneDayCandidate);
assert.equal(ninetyOneResult.revision, ninetyOneView.revision);
assert.deepEqual(ninetyOneResult.conflicts, [expectedCourseConflict, existingInternship, overlapEvent]);
assert.deepEqual(
  ninetyOneResult.conflicts,
  [...ninetyOneView.courses.filter((course) => !course.absent), ...ninetyOneView.events.filter((item) => !item.completed)]
    .filter((item) => item.id !== ninetyOneDayCandidate.id && require('./calendar-domain.mjs').overlap(ninetyOneDayCandidate, item)),
);

// Invalid dates, times, and reversed ranges are still rejected (including on empty snapshots).
const emptySnapshot = deepFreeze({ revision: 0, courses: [], annotations: [], events: [] });
assert.throws(() => checkConflicts(emptySnapshot, { id: 'bad-0', title: '空快照无效日期', date: '2026-02-30', endDate: '2026-03-01', startTime: '09:00', endTime: '10:00' }), /请补充有效的开始和结束日期、时间/);
assert.throws(() => checkConflicts(conflictSnapshot, { id: 'bad-1', title: '无效日期', date: '2026-02-30', endDate: '2026-03-01', startTime: '09:00', endTime: '10:00' }), /请补充有效的开始和结束日期、时间/);
assert.throws(() => checkConflicts(conflictSnapshot, { id: 'bad-2', title: '无效结束日期', date: '2026-07-01', endDate: '2026-04-31', startTime: '09:00', endTime: '10:00' }), /请补充有效的开始和结束日期、时间/);
assert.throws(() => checkConflicts(conflictSnapshot, { id: 'bad-3', title: '倒置日期', date: '2026-10-15', endDate: '2026-07-01', startTime: '09:00', endTime: '18:00' }), /时间无效：结束时间需要晚于开始时间/);
assert.throws(() => checkConflicts(conflictSnapshot, { id: 'bad-4', title: '零时长', date: '2026-09-01', startTime: '10:00', endTime: '10:00' }), /时间无效：结束时间需要晚于开始时间/);
assert.throws(() => checkConflicts(conflictSnapshot, { id: 'bad-5', title: '无效时间', date: '2026-09-01', startTime: '25:00', endTime: '26:00' }), /请补充有效的开始和结束日期、时间/);

// queryCalendar continues to enforce the 91-day UI range cap.
assert.throws(() => queryCalendar(conflictSnapshot, { startDate: '2026-07-01', endDate: '2026-10-15' }), /请选择不超过 91 天的有效日期范围/);
assert.equal(ninetyOneView.revision, 11);

console.log('PASS: holiday boundaries, compensating workdays, unknown year, task status, completed-home exclusion and multi-month checkConflicts');
