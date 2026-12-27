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
console.log('PASS: holiday boundaries, compensating workdays, unknown year, task status, completed-home exclusion, EventEditor start-date endDate sync and prepareEvent materialCollectionId preservation');
