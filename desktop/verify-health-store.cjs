const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const { assertFitnessWrite } = require('../modules/fitness/main.cjs');
const { assertNutritionWrite } = require('../modules/nutrition/main.cjs');
(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'xike-health-store-'));
  if (!path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep) || !path.basename(root).startsWith('xike-health-store-')) throw new Error('Unsafe test cleanup');
  const target = path.join(root, 'qishi-state.json');
  const old = { events: [{ id: 'old-event', title: '历史', date: '2026-09-24', startTime: '09:00', endTime: '10:00', week: 4, day: 4, row: 1 }], meals: [{ id: 'old-meal', calories: 400 }], workouts: [{ id: 'old-workout', exercises: 'legacy', completed: false }], ai: { encryptedKey: 'preserved-not-a-real-key' } };
  await fs.writeFile(target, JSON.stringify(old));
  const handlers = new Map();
  const electron = { app: { getPath: () => root, requestSingleInstanceLock: () => false, quit() {} }, ipcMain: { handle: (name, handler) => handlers.set(name, handler) }, safeStorage: { isEncryptionAvailable: () => false } };
  const stores = [];
  try {
    class TrackedStore extends PersonalOsStore { constructor(...args) { super(...args); stores.push(this); } }
    vm.runInNewContext(await fs.readFile(path.join(__dirname, 'main.cjs'), 'utf8'), { require: (name) => name === 'electron' ? electron : name === './personal-os-store.cjs' ? { PersonalOsStore: TrackedStore } : require(name), __dirname, process, Buffer, structuredClone, setTimeout, clearTimeout, URL, AbortController });
    const before = await handlers.get('qishi:state:load')();
    assert.equal(before.meals[0].calories, 400);
    await handlers.get('qishi:state:save')(null, { health: { version: 1, preferences: {}, recovery: [], advice: [] }, bodyProfile: { weight: '65' } });
    const saved = stores[0].readState();
    assert.equal(saved.meals[0].calories, 400);
    assert.equal(saved.events[0].id, 'old-event');
    assert.equal(saved.workouts[0].exercises, 'legacy');
    assert.equal(saved.ai.encryptedKey, old.ai.encryptedKey);
    assert.deepEqual(JSON.parse(await fs.readFile(`${target}.pre-personal-os.bak`, 'utf8')), old);
    assert.equal((await handlers.get('qishi:state:load')()).bodyProfile.weight, '65');

    const invalidDates = ['0000-01-01', '2026-00-10', '2026-13-01', '2026-01-00', '2026-01-32', '2026-02-29', '2026-02-31', '2026-04-31', '2026-99-99'];
    const validWorkout = { id: 'w-valid', title: '力量训练', date: '2024-02-29', startTime: '18:00', duration: 360, recordKind: 'actual', status: 'completed', actualDuration: 360 };
    const validPlanned = { id: 'w-valid', title: '原计划', date: '2024-02-29', startTime: '17:00', duration: 60 };
    assert.doesNotThrow(() => assertFitnessWrite({
      workouts: [old.workouts[0], { ...validWorkout, plannedSession: validPlanned, fullPlan: { duration: 360, exercises: [] } }],
      health: { version: 1, preferences: {}, recovery: [{ date: '2024-02-29', sleep: 8 }], advice: [{ date: '2024-02-29', text: '保持节奏', source: '本地' }] },
    }, old));
    assert.doesNotThrow(() => assertFitnessWrite({
      workouts: [{ id: 'w-skipped', title: '跳过训练', date: '2026-09-09', startTime: '18:00', duration: 45, status: 'skipped', actualDuration: 0 }],
    }, {}));
    for (const badDate of invalidDates) {
      assert.throws(() => assertFitnessWrite({ workouts: [{ ...validWorkout, date: badDate }] }, {}), /训练日期、时间或时长无效/);
      assert.throws(() => assertFitnessWrite({ workouts: [{ ...validWorkout, plannedSession: { ...validPlanned, date: badDate } }] }, {}), /训练日期、时间或时长无效/);
      assert.throws(() => assertFitnessWrite({ health: { version: 1, advice: [{ date: badDate, text: '建议', source: '本地' }], recovery: [] } }, {}), /训练健康文档无效/);
      assert.throws(() => assertFitnessWrite({ health: { version: 1, advice: [], recovery: [{ date: badDate, sleep: 7 }] } }, {}), /训练健康文档无效/);
      assert.throws(() => assertNutritionWrite({ meals: [{ id: 'm-bad', date: badDate, meal: '午餐', foods: '米饭', calories: 400, protein: 20, carbs: 60, fat: 8 }] }, {}), /请核对餐次、日期和营养数据/);
    }
    for (const badActual of [0, -1, 361, 999999, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(() => assertFitnessWrite({ workouts: [{ ...validWorkout, actualDuration: badActual }] }, {}), /请核对训练实绩/);
    }
    for (const badNonActual of [-1, 361, 999999, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(() => assertFitnessWrite({ workouts: [{ id: 'w-fin', title: '完成训练', date: '2026-09-09', startTime: '18:00', duration: 45, status: 'completed', actualDuration: badNonActual }] }, {}), /请核对训练实绩/);
    }
    for (const badDuration of [0, -10, 30.5, 361, 999999, Number.NaN]) {
      assert.throws(() => assertFitnessWrite({ workouts: [{ ...validWorkout, duration: badDuration }] }, {}), /训练日期、时间或时长无效/);
      assert.throws(() => assertFitnessWrite({ workouts: [{ ...validWorkout, plannedSession: { ...validPlanned, duration: badDuration } }] }, {}), /训练日期、时间或时长无效/);
      assert.throws(() => assertFitnessWrite({ workouts: [{ ...validWorkout, fullPlan: { duration: badDuration, exercises: [] } }] }, {}), /训练日期、时间或时长无效/);
    }
    assert.throws(() => assertFitnessWrite({ workouts: [{ ...validWorkout, plannedSession: { ...validPlanned, plannedSession: validPlanned } }] }, {}), /训练日期、时间或时长无效/);
    assert.throws(() => assertFitnessWrite({ workouts: [{ ...validWorkout, recordKind: 'invalid' }] }, {}), /请核对训练实绩/);
    assert.doesNotThrow(() => assertNutritionWrite({
      meals: [old.meals[0], { id: 'm-leap', date: '2024-02-29', meal: '午餐', foods: '米饭', calories: 400, protein: 20, carbs: 60, fat: 8 }],
    }, old));
  } finally {
    for (const store of stores) store.close();
    await fs.rm(root, { recursive: true, force: true });
  }
  console.log('PASS: legacy data preservation, additive health persistence, profile storage and pre-upgrade backup');
})().catch((error) => { console.error(error); process.exitCode = 1; });
