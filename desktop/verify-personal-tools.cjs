const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { PersonalOsStore } = require('./personal-os-store.cjs');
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

  // Regression tests for validateImport: sanitization, trimming, exact keys, duplicate trimmed IDs.
  const protoMilestone = JSON.parse('{"id":" m1 ","title":" 期末 ","date":"2026-06-15","note":" 复习 ","annual":false,"injectedPayload":"' + 'x'.repeat(256) + '","__proto__":{"polluted":true}}');
  const protoPicker = JSON.parse('{"id":" p1 ","title":" 午饭 ","options":[" 面馆 "," 食堂 "],"extraKey":"hack","__proto__":{"polluted":true}}');
  const rawImportValues = {
    milestones: [protoMilestone],
    picker: [protoPicker, { id: ' p2 ', title: '   ', options: [] }],
  };
  const sanitizedImport = core.applyToolsCommand(first, { type: 'importTools', values: rawImportValues }, String);
  assert.notEqual(sanitizedImport, rawImportValues);
  assert.deepEqual(Object.keys(sanitizedImport), ['milestones', 'picker']);
  assert.deepEqual(sanitizedImport.milestones, [{ id: 'm1', title: '期末', date: '2026-06-15', note: '复习', annual: false }]);
  assert.deepEqual(Object.keys(sanitizedImport.milestones[0]), ['id', 'title', 'date', 'note', 'annual']);
  assert.equal(Object.hasOwn(sanitizedImport.milestones[0], 'injectedPayload'), false);
  assert.equal(Object.hasOwn(sanitizedImport.milestones[0], '__proto__'), false);
  assert.deepEqual(sanitizedImport.picker, [
    { id: 'p1', title: '午饭', options: ['面馆', '食堂'] },
    { id: 'p2', title: '', options: [] },
  ]);
  assert.deepEqual(Object.keys(sanitizedImport.picker[0]), ['id', 'title', 'options']);
  assert.equal(Object.hasOwn(sanitizedImport.picker[0], 'extraKey'), false);
  assert.equal(Object.hasOwn(sanitizedImport.picker[0], '__proto__'), false);
  // Mutating caller input after import must not mutate returned sanitized values.
  rawImportValues.milestones[0].title = '被篡改';
  rawImportValues.picker[0].options.push('被篡改');
  assert.equal(sanitizedImport.milestones[0].title, '期末');
  assert.deepEqual(sanitizedImport.picker[0].options, ['面馆', '食堂']);
  // Subsequent addOption must recognize trimmed imported options as duplicates.
  const importedState = { milestones: sanitizedImport.milestones, picker: sanitizedImport.picker };
  const afterDupAdd = core.applyToolsCommand(importedState, { type: 'addOption', id: 'p1', option: '面馆' }, String);
  assert.deepEqual(afterDupAdd.picker[0].options, ['面馆', '食堂']);
  const afterSpacedDupAdd = core.applyToolsCommand(importedState, { type: 'addOption', id: 'p1', option: ' 面馆 ' }, String);
  assert.deepEqual(afterSpacedDupAdd.picker[0].options, ['面馆', '食堂']);
  // Partial imports must only emit the requested key (ignoring non-enumerable hidden keys).
  const partialInput = { milestones: [{ id: ' m-only ', title: ' 单项 ', date: '2026-07-01', note: ' 备注 ', annual: true, extra: 1 }] };
  Object.defineProperty(partialInput, 'picker', { value: [], enumerable: false });
  const partialSanitized = core.applyToolsCommand(first, { type: 'importTools', values: partialInput }, String);
  assert.deepEqual(Object.keys(partialSanitized), ['milestones']);
  assert.equal(Object.hasOwn(partialSanitized, 'picker'), false);
  assert.deepEqual(partialSanitized.milestones, [{ id: 'm-only', title: '单项', date: '2026-07-01', note: '备注', annual: true }]);
  // Duplicate trimmed IDs, blank/sparse options, and non-object entries must be rejected cleanly.
  assert.throws(() => core.applyToolsCommand(first, {
    type: 'importTools',
    values: { milestones: [{ ...draft, id: 'm1' }, { ...draft, id: ' m1 ' }] },
  }, String), error => error instanceof core.PersonalToolsError && error.code === 'INVALID_INPUT' && /重复/.test(error.message));
  assert.throws(() => core.applyToolsCommand(first, {
    type: 'importTools',
    values: { picker: [{ id: 'p1', title: '甲', options: ['A'] }, { id: ' p1 ', title: '乙', options: ['B'] }] },
  }, String), error => error instanceof core.PersonalToolsError && error.code === 'INVALID_INPUT' && /重复/.test(error.message));
  assert.throws(() => core.applyToolsCommand(first, {
    type: 'importTools',
    values: { picker: [{ id: 'p1', title: '甲', options: ['面馆', '   '] }] },
  }, String), error => error instanceof core.PersonalToolsError && error.code === 'INVALID_INPUT');
  const sparseOptions = ['面馆'];
  sparseOptions.length = 2;
  assert.throws(() => core.applyToolsCommand(first, {
    type: 'importTools',
    values: { picker: [{ id: 'p1', title: '甲', options: sparseOptions }] },
  }, String), error => error instanceof core.PersonalToolsError && error.code === 'INVALID_INPUT');
  assert.throws(() => core.applyToolsCommand(first, {
    type: 'importTools',
    values: { milestones: [null] },
  }, String), error => error instanceof core.PersonalToolsError && error.code === 'INVALID_INPUT');
  assert.throws(() => core.applyToolsCommand(first, {
    type: 'importTools',
    values: { picker: [[]] },
  }, String), error => error instanceof core.PersonalToolsError && error.code === 'INVALID_INPUT');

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
      type: 'importTools', values: { milestones: [{ ...draft, id, note: ' 导入备注 ' }], picker: [{ id: 'imported', title: '抽取', options: ['A', 'B'] }] },
    }, 'good-import'), { ...opts, extraPatch: { tasks: [{ id: 'separate', title: 'Task', status: 'ready' }] } });
    assert.ok(imported.ok);
    assert.deepEqual(changes.at(-1).keys, ['milestones', 'picker']);
    assert.equal(imported.snapshot.values.milestones[0].title, '新名称');
    assert.equal(imported.snapshot.values.milestones[0].note, '导入备注');
    assert.equal(store.readState().tasks[0].id, 'separate');
    const rename = adapter.execute(store, request(read(), { type: 'renamePicker', id: 'imported', title: '新抽取' }, 'p1'), opts);
    assert.equal(rename.snapshot.values.picker[0].title, '新抽取');
    assert.equal(rename.snapshot.revisions.milestones, imported.snapshot.revisions.milestones);
    assert.equal(adapter.execute(store, request(read(), { type: 'deleteMilestone', id }, 'm2'), opts).snapshot.values.milestones.length, 0);

    // SQLite end-to-end: importTools strips unknown fields, trims values, rejects duplicate trimmed IDs, and keeps addOption dedup working.
    const cleanImport = adapter.execute(store, request(read(), {
      type: 'importTools',
      values: {
        milestones: [{ id: ' m-clean ', title: ' 期末考试 ', date: '2026-06-20', note: ' 带准考证 ', annual: false, injectedPayload: 'x'.repeat(500) }],
        picker: [{ id: ' p-clean ', title: ' 午饭 ', options: [' 面馆 ', ' 食堂 '], extraKey: 'hack' }],
      },
    }, 'clean-import'), opts);
    assert.ok(cleanImport.ok);
    assert.deepEqual(cleanImport.snapshot.values.milestones, [{ id: 'm-clean', title: '期末考试', date: '2026-06-20', note: '带准考证', annual: false }]);
    assert.deepEqual(cleanImport.snapshot.values.picker, [{ id: 'p-clean', title: '午饭', options: ['面馆', '食堂'] }]);
    const rawDocs = store.readPersonalToolsDocuments();
    assert.equal(rawDocs.milestones.includes('injectedPayload'), false);
    assert.equal(rawDocs.picker.includes('extraKey'), false);
    const addDup = adapter.execute(store, request(read(), { type: 'addOption', id: 'p-clean', option: '面馆' }, 'add-dup'), opts);
    assert.ok(addDup.ok);
    assert.deepEqual(addDup.snapshot.values.picker[0].options, ['面馆', '食堂']);
    const addNew = adapter.execute(store, request(read(), { type: 'addOption', id: 'p-clean', option: ' 盖饭 ' }, 'add-new'), opts);
    assert.ok(addNew.ok);
    assert.deepEqual(addNew.snapshot.values.picker[0].options, ['面馆', '食堂', '盖饭']);
    const dupMilestoneImport = adapter.execute(store, request(read(), {
      type: 'importTools',
      values: { milestones: [{ ...draft, id: 'm1' }, { ...draft, id: ' m1 ' }] },
    }, 'dup-m-import'), opts);
    assert.equal(dupMilestoneImport.error.code, 'INVALID_INPUT');
    const dupPickerImport = adapter.execute(store, request(read(), {
      type: 'importTools',
      values: { picker: [{ id: 'p1', title: 'A', options: ['x'] }, { id: ' p1 ', title: 'B', options: ['y'] }] },
    }, 'dup-p-import'), opts);
    assert.equal(dupPickerImport.error.code, 'INVALID_INPUT');
    assert.equal(read().values.milestones[0].id, 'm-clean');
    assert.equal(read().values.picker[0].id, 'p-clean');

    adapter.freeze();
    assert.throws(() => adapter.assertAdmission(), /正在关闭/);
    const restarted = createPersonalToolsAuthority(['milestones', 'picker'], () => core);
    assert.equal(restarted.execute(store, create, opts).error.code, 'OWNER_CHANGED');
    assert.equal(store.db.prepare("SELECT value FROM metadata WHERE key='schema_version'").get().value, '5');
  } finally { store.close(); }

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
  const localImport = await fake.execute(request(await fake.read(), {
    type: 'importTools',
    values: {
      milestones: [{ id: ' lm1 ', title: ' 本地重要日 ', date: '2026-09-01', note: ' 备注 ', annual: false, unknownField: 123 }],
      picker: [{ id: ' lp1 ', title: ' 本地抽取 ', options: [' 面馆 '], extra: true }],
    },
  }, 'fake-import'));
  assert.equal(localImport.ok, true);
  assert.deepEqual(localImport.snapshot.values.milestones, [{ id: 'lm1', title: '本地重要日', date: '2026-09-01', note: '备注', annual: false }]);
  assert.deepEqual(localImport.snapshot.values.picker, [{ id: 'lp1', title: '本地抽取', options: ['面馆'] }]);
  assert.equal(notifications, 2);
  unsubscribe();
  const itemId = (await fake.read()).values.milestones[0].id;
  assert.equal((await fake.execute(request(await fake.read(), { type: 'deleteMilestone', id: itemId }, 'fake-delete'))).ok, true);
  assert.equal(notifications, 2);
  console.log('PASS: PersonalTools validation, legacy shape, both write scopes, atomic import, receipts, conflicts, fake storage failure and unsubscribe');
}

void verify().catch(error => { console.error(error); process.exitCode = 1; });
