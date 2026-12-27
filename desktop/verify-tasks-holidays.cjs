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

// EventEditor start-date sync regressions (persisted single-day, midnight rollover, explicit multi-day, brand-new draft).
const domain = require('../modules/calendar/domain.mjs');
const StubInput = function Input() {};
const stubUi = () => function StubUi() {};
const jsx = (type, props) => ({ type, props: props || {} });
const moduleCache = new Map();
function loadCalendarModule(filePath) {
  const resolved = path.resolve(filePath);
  if (moduleCache.has(resolved)) return moduleCache.get(resolved);
  const exportsObj = {};
  moduleCache.set(resolved, exportsObj);
  const scope = {
    exports: exportsObj,
    Date,
    Error,
    Map,
    Set,
    Number,
    String,
    Array,
    Math,
    RegExp,
    Object,
    require(specifier) {
      if (specifier === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: 'Fragment' };
      if (specifier === 'lucide-react') return { Sparkles: stubUi() };
      if (specifier === '@/components/ui/input') return { Input: StubInput };
      if (specifier === '@/components/ui/button') return { Button: stubUi() };
      if (specifier === '@/components/ui/textarea') return { Textarea: stubUi() };
      if (specifier === '@/components/ui/dialog') {
        return { DialogDescription: stubUi(), DialogFooter: stubUi(), DialogHeader: stubUi(), DialogTitle: stubUi() };
      }
      if (!specifier.startsWith('.')) return require(specifier);
      const base = path.resolve(path.dirname(resolved), specifier);
      if (specifier.endsWith('.mjs')) return require(base);
      for (const candidate of [base, `${base}.ts`, `${base}.tsx`]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return loadCalendarModule(candidate);
      }
      return require(base);
    },
  };
  const transpiled = ts.transpileModule(fs.readFileSync(resolved, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInNewContext(transpiled, scope);
  return exportsObj;
}

const calendarIndex = loadCalendarModule(path.join(__dirname, '../modules/calendar/index.ts'));
const { EventEditor } = loadCalendarModule(path.join(__dirname, '../modules/calendar/components/EventEditor.tsx'));

function findLabeledInput(node, labelText) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findLabeledInput(child, labelText);
      if (hit) return hit;
    }
    return null;
  }
  const children = node.props?.children;
  if (node.type === 'label' && Array.isArray(children) && children.includes(labelText)) {
    const input = children.find((child) => child && typeof child === 'object' && child.type === StubInput);
    if (input) return input;
  }
  return findLabeledInput(children, labelText);
}

function editStartDateInEditor(draft, nextDate) {
  let updated = null;
  const tree = EventEditor({
    eventForm: draft,
    setEventForm: (next) => { updated = next; },
    editing: true,
    quickText: '',
    setQuickText() {},
    quickHint: '',
    applyQuickParse() {},
    onSubmit() {},
    onCancel() {},
  });
  const startDateInput = findLabeledInput(tree, '日期');
  assert(startDateInput && startDateInput.props.type === 'date', 'EventEditor must render a start-date input');
  startDateInput.props.onChange({ target: { value: nextDate } });
  assert(updated, 'changing start date must invoke setEventForm');
  return updated;
}

// (a) Persisted single-day event (endDate === date) moved forward AND backward keeps 1-hour single-day duration.
const persistedSingle = domain.normalizedBlock({
  id: 'ev-single', title: '复习', note: '', date: '2026-10-10', startTime: '09:00', endTime: '10:00',
});
assert.equal(persistedSingle.endDate, '2026-10-10');
const singleDraft = {
  title: persistedSingle.title, note: persistedSingle.note, date: persistedSingle.date,
  endDate: persistedSingle.endDate, startTime: persistedSingle.startTime, endTime: persistedSingle.endTime,
};
const singleForward = editStartDateInEditor(singleDraft, '2026-10-12');
assert.equal(singleForward.date, '2026-10-12');
assert.equal(singleForward.endDate, '2026-10-12');
const singleForwardInterval = domain.interval(singleForward);
assert.equal(singleForwardInterval.endDate, '2026-10-12');
assert.equal(singleForwardInterval.end - singleForwardInterval.start, 3600000);
const preparedForward = calendarIndex.prepareEvent(
  { revision: 1, courses: [], events: [persistedSingle], annotations: [] },
  singleForward,
  { id: persistedSingle.id, editing: true, now: new Date('2026-10-01T00:00:00+08:00') },
);
assert.equal(preparedForward.event.date, '2026-10-12');
assert.equal(preparedForward.event.endDate, '2026-10-12');

const singleBackward = editStartDateInEditor(singleDraft, '2026-10-08');
assert.equal(singleBackward.date, '2026-10-08');
assert.equal(singleBackward.endDate, '2026-10-08');
const singleBackwardInterval = domain.interval(singleBackward);
assert.equal(singleBackwardInterval.endDate, '2026-10-08');
assert.equal(singleBackwardInterval.end - singleBackwardInterval.start, 3600000);

const singleChained = editStartDateInEditor(singleForward, '2026-10-09');
assert.equal(singleChained.date, '2026-10-09');
assert.equal(singleChained.endDate, '2026-10-09');
assert.equal(domain.interval(singleChained).end - domain.interval(singleChained).start, 3600000);

const singleCleared = editStartDateInEditor(singleDraft, '');
const singleRetyped = editStartDateInEditor(singleCleared, '2026-10-15');
assert.equal(domain.interval(singleRetyped).endDate, '2026-10-15');
assert.equal(domain.interval(singleRetyped).end - domain.interval(singleRetyped).start, 3600000);

// (b) Midnight-ending 23:00-00:00 event (endDate === nextDay) moved to another date keeps 1-hour duration.
const persistedMidnight = domain.normalizedBlock({
  id: 'ev-midnight', title: '夜读', note: '', date: '2026-10-10', startTime: '23:00', endTime: '00:00',
});
assert.equal(persistedMidnight.endDate, '2026-10-11');
const midnightDraft = {
  title: persistedMidnight.title, note: persistedMidnight.note, date: persistedMidnight.date,
  endDate: persistedMidnight.endDate, startTime: persistedMidnight.startTime, endTime: persistedMidnight.endTime,
};
const midnightForward = editStartDateInEditor(midnightDraft, '2026-10-12');
assert.equal(midnightForward.date, '2026-10-12');
assert.equal(midnightForward.endDate, '2026-10-13');
assert.equal(domain.interval(midnightForward).end - domain.interval(midnightForward).start, 3600000);

const midnightBackward = editStartDateInEditor(midnightDraft, '2026-10-08');
assert.equal(midnightBackward.date, '2026-10-08');
assert.equal(midnightBackward.endDate, '2026-10-09');
assert.equal(domain.interval(midnightBackward).end - domain.interval(midnightBackward).start, 3600000);

const midnightYearEnd = editStartDateInEditor(midnightDraft, '2026-12-31');
assert.equal(midnightYearEnd.date, '2026-12-31');
assert.equal(midnightYearEnd.endDate, '2027-01-01');
assert.equal(domain.interval(midnightYearEnd).end - domain.interval(midnightYearEnd).start, 3600000);

const midnightCleared = editStartDateInEditor(midnightDraft, '');
const midnightRetyped = editStartDateInEditor(midnightCleared, '2026-10-15');
assert.equal(domain.interval(midnightRetyped).endDate, '2026-10-16');
assert.equal(domain.interval(midnightRetyped).end - domain.interval(midnightRetyped).start, 3600000);

// (c) Explicit multi-day event preserves its explicit endDate.
const multiDayDraft = {
  title: '出差', note: '', date: '2026-10-10', endDate: '2026-10-12', startTime: '09:00', endTime: '18:00',
};
const multiDayEarlier = editStartDateInEditor(multiDayDraft, '2026-10-09');
assert.equal(multiDayEarlier.date, '2026-10-09');
assert.equal(multiDayEarlier.endDate, '2026-10-12');
const multiDayLater = editStartDateInEditor(multiDayDraft, '2026-10-11');
assert.equal(multiDayLater.date, '2026-10-11');
assert.equal(multiDayLater.endDate, '2026-10-12');

const multiDayMidnightDraft = {
  title: '跨日值守', note: '', date: '2026-10-10', endDate: '2026-10-12', startTime: '23:00', endTime: '00:00',
};
const multiDayMidnightMoved = editStartDateInEditor(multiDayMidnightDraft, '2026-10-11');
assert.equal(multiDayMidnightMoved.date, '2026-10-11');
assert.equal(multiDayMidnightMoved.endDate, '2026-10-12');

const fullDayMidnightDraft = {
  title: '全天活动', note: '', date: '2026-10-10', endDate: '2026-10-11', startTime: '00:00', endTime: '00:00',
};
const fullDayMidnightMoved = editStartDateInEditor(fullDayMidnightDraft, '2026-10-09');
assert.equal(fullDayMidnightMoved.date, '2026-10-09');
assert.equal(fullDayMidnightMoved.endDate, '2026-10-11');

// (d) Brand-new draft with endDate: undefined keeps clean behavior without mutating input.
const freshDraft = {
  title: '新日程', note: '', date: '2026-10-10', startTime: '09:00', endTime: '10:00',
};
const freshForward = editStartDateInEditor(freshDraft, '2026-10-12');
assert.equal(freshDraft.date, '2026-10-10');
assert.equal(freshDraft.endDate, undefined);
assert.equal(freshForward.date, '2026-10-12');
assert.equal(freshForward.endDate, undefined);
assert.equal(domain.interval(freshForward).endDate, '2026-10-12');
assert.equal(domain.interval(freshForward).end - domain.interval(freshForward).start, 3600000);

const freshBackward = editStartDateInEditor(freshDraft, '2026-10-08');
assert.equal(freshBackward.date, '2026-10-08');
assert.equal(freshBackward.endDate, undefined);
assert.equal(domain.interval(freshBackward).endDate, '2026-10-08');
assert.equal(domain.interval(freshBackward).end - domain.interval(freshBackward).start, 3600000);

const freshMidnight = editStartDateInEditor({
  title: '新夜读', note: '', date: '2026-10-10', startTime: '23:00', endTime: '00:00',
}, '2026-10-12');
assert.equal(freshMidnight.endDate, undefined);
assert.equal(domain.interval(freshMidnight).endDate, '2026-10-13');
assert.equal(domain.interval(freshMidnight).end - domain.interval(freshMidnight).start, 3600000);

// Public export check for updateEventDraftStartDate.
assert.equal(typeof calendarIndex.updateEventDraftStartDate, 'function');
assert.deepEqual(
  { ...calendarIndex.updateEventDraftStartDate(singleDraft, '2026-10-12') },
  { ...singleDraft, date: '2026-10-12', endDate: '2026-10-12' },
);
assert.deepEqual(
  { ...calendarIndex.updateEventDraftStartDate(midnightDraft, '2026-10-12') },
  { ...midnightDraft, date: '2026-10-12', endDate: '2026-10-13' },
);
assert.deepEqual(
  { ...calendarIndex.updateEventDraftStartDate(multiDayDraft, '2026-10-09') },
  { ...multiDayDraft, date: '2026-10-09', endDate: '2026-10-12' },
);
assert.deepEqual(
  { ...calendarIndex.updateEventDraftStartDate(freshDraft, '2026-10-12') },
  { ...freshDraft, date: '2026-10-12' },
);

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

console.log('PASS: holiday boundaries, compensating workdays, unknown year, task status, completed-home exclusion, EventEditor start-date endDate sync, prepareEvent materialCollectionId preservation and multi-month checkConflicts');
