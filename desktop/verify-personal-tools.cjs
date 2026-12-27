const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const { assertAgendaBasis } = require('../application/workflows/main/agenda-owner.cjs');
const { createPersonalToolsAuthority } = require('./personal-tools-bridge.cjs');

const modules = new Map();
function load(name) {
  if (modules.has(name)) return modules.get(name);
  const file = path.join(__dirname, '../modules/personal-tools', name + '.ts');
  const source = fs.readFileSync(file, 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInThisContext(`(function(exports,require){${code}\n})`, { filename: file })(exports, spec => load(spec.replace('./', '')));
  modules.set(name, exports);
  return exports;
}

async function verifyMainImportBackup(core) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qishi-synthetic-import-backup-'));
  const handlers = new Map();
  const stores = [];
  const mainFrame = { url: 'file:///app/index.html' };
  const sender = {
    mainFrame,
    getURL: () => mainFrame.url,
    once() {},
    isDestroyed: () => false,
    send() {},
  };
  const event = { sender, senderFrame: mainFrame };
  const electron = {
    app: { getPath: () => dir, requestSingleInstanceLock: () => false, quit() {} },
    BrowserWindow: { fromWebContents: webContents => (webContents === sender ? { isDestroyed: () => false } : null) },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    safeStorage: { isEncryptionAvailable: () => false },
    dialog: {},
    net: {},
    Notification: { isSupported: () => false },
    shell: {},
  };
  class TrackedStore extends PersonalOsStore {
    constructor(...args) {
      super(...args);
      stores.push(this);
    }
  }
  const initialMeal = { id: 'seed-meal', date: '2026-09-01', meal: '午餐', foods: '鸡胸肉饭', calories: 550, protein: 35, carbs: 60, fat: 12 };
  const initialWorkout = { id: 'seed-workout', title: '深蹲训练', date: '2026-09-01', startTime: '18:00', duration: 45, exercises: '深蹲', status: 'planned', completed: false };
  const initialGoals = { calories: 2000, protein: 100, carbs: 240, fat: 65 };
  const initialProfile = { age: '22', height: '175', weight: '68', activity: '1.375', sex: 'male', goal: 'maintain', eligible: true };
  const initialHealth = { version: 1, advice: [] };
  const initialTask = { id: 'seed-task', title: '初始任务', note: '', source: 'manual', dueAt: null, status: 'ready' };
  const initialCollection = { id: 'col-1', name: '高数', tone: 'blue', note: '' };
  const initialMilestone = { id: 'ms-1', date: '2026-10-01', title: '原始重要日', note: '', annual: false };
  const initialPicker = [{ id: 'pk-1', title: '午饭', options: ['面馆', '食堂'] }];
  fs.writeFileSync(path.join(dir, 'qishi-state.json'), JSON.stringify({
    courses: [],
    events: [],
    tasks: [initialTask],
    reviews: [],
    meals: [initialMeal],
    nutritionGoals: initialGoals,
    bodyProfile: initialProfile,
    workouts: [initialWorkout],
    health: initialHealth,
    materialCollections: [initialCollection],
    milestones: [initialMilestone],
    picker: initialPicker,
  }));

  try {
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8'), {
      require: name => {
        if (name === 'electron') return electron;
        if (name === './personal-os-store.cjs') return { PersonalOsStore: TrackedStore };
        if (name.endsWith('personal-tools-core.cjs')) return core;
        return require(name);
      },
      __dirname,
      process,
      Buffer,
      structuredClone,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      URL,
      AbortController,
      console,
    });

    const loadState = () => handlers.get('qishi:state:load')();
    const readTools = () => handlers.get('qishi:personal-tools:read')(event);
    const importBackup = (request, legacyPatch) => handlers.get('qishi:personal-tools:import-backup')(event, request, legacyPatch);
    const commitAgenda = request => handlers.get('qishi:agenda:commit')(event, request);

    const makeImportArgs = async (patchOverrides, commandId, extraLegacy) => {
      const state = await loadState();
      const snapshot = await readTools();
      const request = {
        generation: snapshot.generation,
        revisions: snapshot.revisions,
        commandId,
        command: {
          type: 'importTools',
          values: {
            milestones: [{ id: 'ms-imported', date: '2026-11-11', title: '导入重要日', note: '', annual: false }],
            picker: [{ id: 'pk-imported', title: '晚饭', options: ['汤锅', '盖饭'] }],
          },
        },
      };
      const legacyPatch = {
        profileGeneration: state.profileGeneration,
        expectedCalendarRevision: state.calendarRevision,
        baseTasks: state.tasks,
        baseReviews: state.reviews,
        baseWellness: state.baseWellness,
        baseMaterialCollections: state.materialCollections,
        ...patchOverrides,
        ...extraLegacy,
      };
      return { request, legacyPatch };
    };

    await loadState();
    const baseline = stores[0].readState();

    // 1. Invalid nutrition, fitness, calendar, and task payloads must be rejected with INVALID_INPUT and zero SQLite writes.
    const invalidCases = [
      { label: 'negative-goals', patchOverrides: { nutritionGoals: { calories: -500, protein: 90, carbs: 250, fat: 65 } }, pattern: /营养目标无效/ },
      { label: 'null-goals', patchOverrides: { nutritionGoals: null }, pattern: /营养目标无效/ },
      { label: 'invalid-meal', patchOverrides: { meals: [{ id: 'bad-meal', date: '2026-09-01', meal: '夜宵非法', foods: '炸鸡', calories: -100, protein: 0, carbs: 0, fat: 0 }] }, pattern: /请核对餐次、日期和营养数据/ },
      { label: 'invalid-body-profile', patchOverrides: { bodyProfile: { ...initialProfile, eligible: 'yes' } }, pattern: /身体资料格式无效/ },
      { label: 'invalid-workout', patchOverrides: { workouts: [{ id: 'bad-workout', title: '深蹲', date: '2026-09-01', startTime: '99:99', duration: -10 }] }, pattern: /训练日期、时间或时长无效/ },
      { label: 'invalid-actual-workout', patchOverrides: { workouts: [{ id: 'bad-actual', title: '跑步', date: '2026-09-01', startTime: '18:00', duration: 30, recordKind: 'actual', status: 'completed', actualDuration: 0 }] }, pattern: /请核对训练实绩/ },
      { label: 'invalid-health-advice', patchOverrides: { health: { version: 1, advice: 'not-array' } }, pattern: /训练健康文档无效/ },
      { label: 'invalid-health-version', patchOverrides: { health: { version: 2, advice: [] } }, pattern: /训练健康文档无效/ },
      { label: 'invalid-event-interval', patchOverrides: { events: [{ id: 'bad-ev', title: '倒置日程', date: '2090-12-03', startTime: '14:00', endTime: '13:00' }] }, pattern: /结束时间需要晚于开始时间/ },
      { label: 'duplicate-task-id', patchOverrides: { tasks: [initialTask, { ...initialTask, title: '重复任务' }] }, pattern: /任务 ID 无效或重复/ },
      { label: 'changed-courses', patchOverrides: { courses: [{ id: 'c1', name: '新增课程', day: 1, row: 1, span: 1, time: '08:30-10:05', activeWeeks: [1] }] }, pattern: /课程记录保持固定/ },
    ];
    for (const { label, patchOverrides, pattern } of invalidCases) {
      const { request, legacyPatch } = await makeImportArgs(patchOverrides, `bad-${label}`);
      const response = await importBackup(request, legacyPatch);
      assert.equal(response.result.ok, false, `${label} should fail`);
      assert.equal(response.result.error.code, 'INVALID_INPUT', `${label} should return INVALID_INPUT`);
      assert.equal(response.result.error.retryAction, 'edit', `${label} should ask user to edit`);
      assert.match(response.result.error.message, pattern, `${label} message mismatch`);
      assert.deepEqual(stores[0].readState(), baseline, `${label} must leave SQLite untouched`);
    }

    // 2. Concurrent task change (same calendarRevision!) must surface as VERSION_CONFLICT with retryAction='refresh'.
    const staleTaskArgs = await makeImportArgs({ tasks: [{ ...initialTask, title: '导入任务' }] }, 'conflict-task');
    const stateBeforeTaskEdit = await loadState();
    const taskCommit = await commitAgenda({
      id: '11111111-1111-4111-8111-111111111111',
      scope: 'tasks',
      generation: stateBeforeTaskEdit.profileGeneration,
      issuedAt: Date.now(),
      expectedCalendarRevision: stateBeforeTaskEdit.calendarRevision,
      baseTasks: stateBeforeTaskEdit.tasks,
      baseReviews: stateBeforeTaskEdit.reviews,
      baseWellness: stateBeforeTaskEdit.baseWellness,
      patch: { tasks: [{ ...initialTask, title: '其他窗口已改任务' }] },
    });
    assert.equal(taskCommit.ok, true);
    const afterTaskCommit = stores[0].readState();
    assert.equal(afterTaskCommit.calendarRevision, staleTaskArgs.legacyPatch.expectedCalendarRevision);
    const taskConflict = await importBackup(staleTaskArgs.request, staleTaskArgs.legacyPatch);
    assert.equal(taskConflict.result.ok, false);
    assert.equal(taskConflict.result.error.code, 'VERSION_CONFLICT');
    assert.equal(taskConflict.result.error.retryAction, 'refresh');
    assert.match(taskConflict.result.error.message, /VERSION_CONFLICT/);
    assert.deepEqual(stores[0].readState(), afterTaskCommit);

    // 3. Concurrent wellness change must surface as VERSION_CONFLICT with retryAction='refresh'.
    const staleWellnessArgs = await makeImportArgs({ nutritionGoals: { calories: 2200, protein: 110, carbs: 260, fat: 70 } }, 'conflict-wellness');
    const stateBeforeWellnessEdit = await loadState();
    const wellnessCommit = await commitAgenda({
      id: '22222222-2222-4222-8222-222222222222',
      scope: 'nutrition',
      generation: stateBeforeWellnessEdit.profileGeneration,
      issuedAt: Date.now(),
      expectedCalendarRevision: stateBeforeWellnessEdit.calendarRevision,
      baseTasks: stateBeforeWellnessEdit.tasks,
      baseReviews: stateBeforeWellnessEdit.reviews,
      baseWellness: stateBeforeWellnessEdit.baseWellness,
      patch: { nutritionGoals: { calories: 2100, protein: 105, carbs: 250, fat: 65 } },
    });
    assert.equal(wellnessCommit.ok, true);
    const afterWellnessCommit = stores[0].readState();
    const wellnessConflict = await importBackup(staleWellnessArgs.request, staleWellnessArgs.legacyPatch);
    assert.equal(wellnessConflict.result.ok, false);
    assert.equal(wellnessConflict.result.error.code, 'VERSION_CONFLICT');
    assert.equal(wellnessConflict.result.error.retryAction, 'refresh');
    assert.match(wellnessConflict.result.error.message, /VERSION_CONFLICT/);
    assert.deepEqual(stores[0].readState(), afterWellnessCommit);

    // 4. Stale materialCollections basis must surface as VERSION_CONFLICT with retryAction='refresh'.
    const staleCollectionArgs = await makeImportArgs(
      { materialCollections: [{ id: 'col-2', name: '线代', tone: 'green', note: '' }] },
      'conflict-materials',
      { baseMaterialCollections: [] },
    );
    const materialConflict = await importBackup(staleCollectionArgs.request, staleCollectionArgs.legacyPatch);
    assert.equal(materialConflict.result.ok, false);
    assert.equal(materialConflict.result.error.code, 'VERSION_CONFLICT');
    assert.equal(materialConflict.result.error.retryAction, 'refresh');
    assert.match(materialConflict.result.error.message, /资料分类已变化/);
    assert.deepEqual(stores[0].readState(), afterWellnessCommit);

    // 5. Valid backup import with nutrition + fitness + tasks + materialCollections commits atomically.
    const validArgs = await makeImportArgs({
      nutritionGoals: { calories: 2300, protein: 120, carbs: 270, fat: 70 },
      meals: [{ id: 'imported-meal', date: '2026-09-02', meal: '早餐', foods: '燕麦牛奶', calories: 420, protein: 22, carbs: 55, fat: 10 }],
      bodyProfile: { ...initialProfile, weight: '70' },
      workouts: [{ id: 'imported-workout', title: '有氧跑', date: '2026-09-02', startTime: '07:30', duration: 30, exercises: '慢跑', status: 'completed', recordKind: 'actual', actualDuration: 30 }],
      health: { version: 1, advice: [] },
      materialCollections: [initialCollection, { id: 'col-2', name: '概率论', tone: 'amber', note: '' }],
    }, 'valid-full-import');
    const imported = await importBackup(validArgs.request, validArgs.legacyPatch);
    assert.equal(imported.result.ok, true);
    const finalState = stores[0].readState();
    assert.equal(finalState.nutritionGoals.calories, 2300);
    assert.equal(finalState.meals[0].id, 'imported-meal');
    assert.equal(finalState.workouts[0].id, 'imported-workout');
    assert.equal(finalState.milestones[0].id, 'ms-imported');
    assert.equal(finalState.materialCollections.length, 2);
  } finally {
    for (const store of stores) store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function verify() {
  const core = load('service');
  const { createLocalToolsPort } = load('local-port');
  const draft = { date: '2024-02-29', title: ' 新名称 ', note: '', annual: true };
  const first = core.readToolsValues({ picker: ['甲', '乙'] });
  assert.equal(first.picker[0].id, 'lunch');
  assert.deepEqual(first.picker[0].options, ['甲', '乙']);
  assert.equal(core.pickRandomItem(['甲', '乙'], () => .9), '乙');
  assert.throws(() => core.applyToolsCommand(first, { type: 'saveMilestone', draft: { ...draft, date: '2026-02-29' } }, String), /有效日期/);
  assert.throws(() => core.applyToolsCommand(first, { type: 'saveMilestone', draft: { ...draft, title: '   ' } }, String), /名称/);
  assert.throws(() => core.checkedDrawOptions(['甲', '']), /有效选项/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qishi-synthetic-m3-'));
  const store = await new PersonalOsStore(path.join(dir, 'test.sqlite')).open(path.join(dir, 'empty.json'), { courses: [] });
  const changes = [];
  const adapter = createPersonalToolsAuthority(['milestones', 'picker'], () => core);
  const opts = { committed: () => {}, publish: change => changes.push(change) };
  const read = () => adapter.snapshot(store);
  const request = (snapshot, command, commandId) => ({ generation: snapshot.generation, revisions: snapshot.revisions, command, commandId });
  try {
    const firstSnapshot = read();
    const create = request(firstSnapshot, { type: 'saveMilestone', draft }, 'c1');
    const created = adapter.execute(store, create, opts);
    assert.ok(created.ok);
    assert.equal(created.snapshot.values.milestones[0].title, '新名称');
    const id = created.snapshot.values.milestones[0].id;
    assert.deepEqual(adapter.execute(store, create, opts), created);
    assert.equal(changes.length, 1);
    const mismatch = { ...create, command: { type: 'deleteMilestone', id } };
    assert.equal(adapter.execute(store, mismatch, opts).error.code, 'COMMAND_ID_REUSED');
    assert.equal(adapter.execute(store, { ...mismatch, commandId: 'old' }, opts).error.code, 'VERSION_CONFLICT');
    assert.throws(() => adapter.assertLegacy({ milestones: [], tasks: [] }), /整个请求未保存/);
    assert.throws(() => adapter.assertLegacy({ picker: [], meals: [] }), /整个请求未保存/);
    assert.throws(() => adapter.assertLegacy({ profileGeneration: 'previous', tasks: [] }), /档案代次/);
    const rejectedImport = request(read(), { type: 'importTools', values: { milestones: [], picker: [{ id: 'bad', title: 0, options: [] }] } }, 'imp');
    assert.equal(adapter.execute(store, rejectedImport, { ...opts, extraPatch: { tasks: [{ id: 'must-not-save' }] } }).error.code, 'INVALID_INPUT');
    assert.equal(store.readState().tasks.length, 0);
    assert.equal(read().values.milestones[0].id, id);
    const imported = adapter.execute(store, request(read(), {
      type: 'importTools', values: { milestones: [{ ...draft, id }], picker: [{ id: 'imported', title: '抽取', options: ['A', 'B'] }] },
    }, 'good-import'), { ...opts, extraPatch: { tasks: [{ id: 'separate', title: 'Task', status: 'ready' }] } });
    assert.ok(imported.ok);
    assert.deepEqual(changes.at(-1).keys, ['milestones', 'picker']);
    assert.equal(store.readState().tasks[0].id, 'separate');

    // Bridge maps checkExtra conflicts to VERSION_CONFLICT (refresh), savePatch event errors to INVALID_INPUT (edit),
    // and keeps genuine SQLite failures as STORAGE_ERROR (retry).
    const beforeConflictCheck = store.readState();
    const staleBasisCheck = adapter.execute(store, request(read(), {
      type: 'importTools', values: { milestones: [{ ...draft, id }], picker: [{ id: 'imported', title: '抽取', options: ['A', 'B'] }] },
    }, 'bridge-conflict'), {
      ...opts,
      extraPatch: { tasks: [{ id: 'separate', title: 'Updated', status: 'ready' }] },
      checkExtra: () => assertAgendaBasis(store, {
        expectedCalendarRevision: beforeConflictCheck.calendarRevision,
        baseTasks: [{ id: 'separate', title: 'Stale', status: 'ready' }],
      }, ['tasks']),
    });
    assert.equal(staleBasisCheck.ok, false);
    assert.equal(staleBasisCheck.error.code, 'VERSION_CONFLICT');
    assert.equal(staleBasisCheck.error.retryAction, 'refresh');
    assert.match(staleBasisCheck.error.message, /VERSION_CONFLICT/);
    assert.deepEqual(store.readState(), beforeConflictCheck);

    const overlappingEvents = adapter.execute(store, request(read(), {
      type: 'importTools', values: { milestones: [{ ...draft, id }], picker: [{ id: 'imported', title: '抽取', options: ['A', 'B'] }] },
    }, 'bridge-event-collision'), {
      ...opts,
      extraPatch: {
        events: [
          { id: 'ev-1', title: '计划已变化', date: '2090-12-03', startTime: '09:00', endTime: '10:00' },
          { id: 'ev-2', title: '已有安排', date: '2090-12-03', startTime: '09:30', endTime: '10:30' },
        ],
      },
    });
    assert.equal(overlappingEvents.ok, false);
    assert.equal(overlappingEvents.error.code, 'INVALID_INPUT');
    assert.equal(overlappingEvents.error.retryAction, 'edit');
    assert.match(overlappingEvents.error.message, /冲突/);
    assert.deepEqual(store.readState(), beforeConflictCheck);

    store.db.exec("CREATE TRIGGER fail_tools_write BEFORE UPDATE ON documents WHEN NEW.key='milestones' BEGIN SELECT RAISE(ABORT, '已变化'); END");
    try {
      const storageFailure = adapter.execute(store, request(read(), {
        type: 'saveMilestone', draft: { ...draft, title: '触发存储错误' },
      }, 'bridge-sqlite-fail'), opts);
      assert.equal(storageFailure.ok, false);
      assert.equal(storageFailure.error.code, 'STORAGE_ERROR');
      assert.equal(storageFailure.error.retryAction, 'retry');
      assert.equal(storageFailure.error.message, '保存失败，请重读数据后重试');
      assert.deepEqual(store.readState(), beforeConflictCheck);
    } finally {
      store.db.exec('DROP TRIGGER IF EXISTS fail_tools_write');
    }

    const rename = adapter.execute(store, request(read(), { type: 'renamePicker', id: 'imported', title: '新抽取' }, 'p1'), opts);
    assert.equal(rename.snapshot.values.picker[0].title, '新抽取');
    assert.equal(rename.snapshot.revisions.milestones, imported.snapshot.revisions.milestones);
    assert.equal(adapter.execute(store, request(read(), { type: 'deleteMilestone', id }, 'm2'), opts).snapshot.values.milestones.length, 0);
    adapter.freeze();
    assert.throws(() => adapter.assertAdmission(), /正在关闭/);
    const restarted = createPersonalToolsAuthority(['milestones', 'picker'], () => core);
    assert.equal(restarted.execute(store, create, opts).error.code, 'OWNER_CHANGED');
    assert.equal(store.db.prepare("SELECT value FROM metadata WHERE key='schema_version'").get().value, '5');
  } finally { store.close(); }

  await verifyMainImportBackup(core);

  let fail = true;
  const fake = createLocalToolsPort({}, async () => { if (fail) throw new Error('Synthetic write failure'); });
  let notifications = 0;
  const unsubscribe = fake.subscribe(() => notifications++);
  const seed = await fake.read();
  const change = request(seed, { type: 'saveMilestone', draft }, 'fake');
  assert.equal((await fake.execute(change)).error.code, 'STORAGE_ERROR');
  assert.equal((await fake.read()).values.milestones.length, 0);
  fail = false;
  assert.equal((await fake.execute(change)).ok, true);
  assert.equal(notifications, 1);
  assert.equal((await fake.execute(change)).error.code, 'VERSION_CONFLICT');
  unsubscribe();
  const itemId = (await fake.read()).values.milestones[0].id;
  assert.equal((await fake.execute(request(await fake.read(), { type: 'deleteMilestone', id: itemId }, 'fake-delete'))).ok, true);
  assert.equal(notifications, 1);
  console.log('PASS: PersonalTools validation, legacy shape, both write scopes, atomic import, receipts, conflicts, fake storage failure and unsubscribe');
}

void verify().catch(error => { console.error(error); process.exitCode = 1; });
