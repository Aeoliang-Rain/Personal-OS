/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const modules = new Map();
function loadTs(filename) {
  if (modules.has(filename)) return modules.get(filename).exports;
  const loaded = { exports: {} }; modules.set(filename, loaded);
  const output = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInThisContext(`(function(exports,require,module){${output}\n})`, { filename })(loaded.exports, name => {
    if (!name.startsWith('.')) return require(name);
    const resolved = path.resolve(path.dirname(filename), name);
    return path.extname(resolved) ? require(resolved) : loadTs(`${resolved}.ts`);
  }, loaded);
  return loaded.exports;
}
const core = process.env.MEMORY_RUNTIME_PATH ? require(path.resolve(process.env.MEMORY_RUNTIME_PATH)) : loadTs(path.join(__dirname, '../lib/memory/index.ts'));
const { readMemoryContext } = loadTs(path.join(__dirname, '../lib/memory/context/index.ts'));
const { createMemoryClient } = loadTs(path.join(__dirname, '../lib/memory/memory-client.ts'));
const task = { category: 'task_preference', key: 'preferred_focus_minutes', value: 45, source: 'user_confirmed' };
const interaction = { category: 'interaction_preference', key: 'response_detail', value: 'standard', source: 'user_confirmed' };
const now = new Date().toISOString();
const options = snapshot => ({ userConfirmed: true, expectedVersion: { generation: snapshot.generation, revision: snapshot.revision } });
async function fixture(t, packaged = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qishi-memory-ui-'));
  const stores = [], handlers = new Map(), runtimePaths = [];
  class TrackedStore extends PersonalOsStore { constructor(...args) { super(...args); stores.push(this); } }
  const electron = { app: { isPackaged: packaged, getPath: () => root, requestSingleInstanceLock: () => false, quit() {} },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) }, safeStorage: { isEncryptionAvailable: () => false } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8'), {
    require: name => {
      if (name === 'electron') return electron;
      if (name === './personal-os-store.cjs') return { PersonalOsStore: TrackedStore };
      if (name.endsWith('memory-core.cjs')) { runtimePaths.push(name); return core; }
      return require(name);
    }, __dirname, process, Buffer, URL, AbortController, structuredClone, setTimeout, clearTimeout,
  });
  t.after(() => {
    stores.forEach(store => store.close());
    const resolved = path.resolve(root);
    assert.equal(path.dirname(resolved), path.resolve(os.tmpdir())); assert.ok(path.basename(resolved).startsWith('qishi-memory-ui-'));
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  const call = (name, ...args) => handlers.get(`qishi:${name}`)(null, ...args);
  let bridge;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'preload.cjs'), 'utf8'), {
    require: name => name === 'electron' ? { contextBridge: { exposeInMainWorld: (_name, value) => { bridge = value; } },
      ipcRenderer: { invoke: (name, ...args) => handlers.get(name)(null, ...args) }, webUtils: {} } : require(name),
  });
  await call('state:load');
  return { call, bridge, client: createMemoryClient(bridge.memory), store: stores[0], runtimePaths };
}

test('settings IPC returns empty disabled Memory without automatic saving or general-state exposure', async t => {
  const { client, store, call } = await fixture(t);
  const snapshot = await client.getSnapshot(); assert.equal(snapshot.enabled, false); assert.deepEqual(snapshot.memories, []);
  assert.equal(store.db.prepare('SELECT value FROM documents WHERE key=?').get(core.MEMORY_DOCUMENT_KEY), undefined);
  assert.equal('preferenceMemory' in await call('state:load'), false);
});
test('actual preload delegates confirmed create/edit/delete to the Core and preserves switches', async t => {
  const { client } = await fixture(t);
  let data = await client.getSnapshot(); data = await client.createMemory(task, options(data));
  const record = data.memories[0]; assert.equal(data.enabled, false); assert.equal(record.source, 'user_confirmed');
  data = await client.updateMemory(record.id, { source: 'user_confirmed', value: 60 }, options(data));
  assert.equal(data.memories[0].value, 60); assert.equal(data.memories[0].createdAt, record.createdAt);
  data = await client.deleteMemory(record.id, options(data)); assert.deepEqual(data.memories, []);
});
test('global and item disable affect Context reads while records stay visible to management', async t => {
  const { client } = await fixture(t);
  let data = await client.getSnapshot(); data = await client.createMemory(task, options(data));
  data = await client.setMemoryEnabled(true, options(data));
  assert.equal(readMemoryContext(data, { intent: 'schedule_planning', now }).preferences.length, 1);
  data = await client.disableMemory(data.memories[0].id, options(data));
  assert.equal(data.memories.length, 1); assert.equal(data.memories[0].enabled, false);
  assert.deepEqual(readMemoryContext(data, { intent: 'schedule_planning', now }).preferences, []);
  data = await client.updateMemory(data.memories[0].id, { source: 'user_confirmed', enabled: true }, options(data));
  data = await client.setMemoryEnabled(false, options(data)); assert.equal(data.memories[0].enabled, true);
  assert.deepEqual(readMemoryContext(data, { intent: 'schedule_planning', now }).preferences, []);
});
test('IPC rejects unconfirmed mutations and invalid data without changing saved state', async t => {
  const { client, bridge } = await fixture(t); const before = await client.getSnapshot();
  const refused = await bridge.memory.createMemory(task, { ...options(before), userConfirmed: false });
  assert.equal(refused.ok, false); assert.equal(refused.error.code, 'CONFIRMATION_REQUIRED');
  await assert.rejects(client.createMemory({ ...task, source: 'inferred' }, options(before)), error => error.code === 'INVALID_INPUT');
  await assert.rejects(client.createMemory({ ...task, value: 0 }, options(before)), error => error.code === 'INVALID_INPUT');
  assert.deepEqual(await client.getSnapshot(), before);
});
test('reviewed stale versions cannot be silently updated by the UI client or IPC', async t => {
  const { client } = await fixture(t);
  const initial = await client.getSnapshot(), created = await client.createMemory(task, options(initial));
  await assert.rejects(client.createMemory(interaction, options(initial)), error => error.code === 'VERSION_CONFLICT');
  const latest = await client.updateMemory(created.memories[0].id, { source: 'user_confirmed', value: 90 }, options(created));
  await assert.rejects(client.deleteMemory(created.memories[0].id, options(created)), error => error.code === 'VERSION_CONFLICT');
  assert.deepEqual(await client.getSnapshot(), latest);
});
test('concurrent IPC mutations serialize and one stale confirmation is rejected', async t => {
  const { bridge, client } = await fixture(t), initial = await client.getSnapshot();
  const results = await Promise.all([bridge.memory.createMemory(task, options(initial)), bridge.memory.createMemory(interaction, options(initial))]);
  assert.equal(results.filter(result => result.ok).length, 1);
  assert.equal(results.find(result => !result.ok).error.code, 'VERSION_CONFLICT');
  assert.equal((await client.getSnapshot()).memories.length, 1);
});
test('actual SQL failure returns a typed failure and preserves the last saved value', async t => {
  const { client, store } = await fixture(t), initial = await client.getSnapshot();
  const created = await client.createMemory(task, options(initial));
  const prepare = store.db.prepare;
  store.db.prepare = function (sql) { if (sql.startsWith('INSERT INTO documents')) throw new Error('injected disk failure'); return prepare.call(this, sql); };
  try { await assert.rejects(client.updateMemory(created.memories[0].id, { source: 'user_confirmed', value: 120 }, options(created)), error => error.code === 'STORAGE_ERROR'); }
  finally { store.db.prepare = prepare; }
  assert.deepEqual(await client.getSnapshot(), created);
});
test('Memory IPC does not change business records, Proposal state or Calendar revision', async t => {
  const { client, store, call } = await fixture(t);
  await call('state:save', { courses: [], chatHistory: [{ role: 'user', text: '不转为记忆' }], tasks: [{ id: 't1', title: '任务', status: 'inbox' }] });
  const before = store.readState(), models = store.listModels(), proposals = store.listProposals();
  let data = await client.getSnapshot(); data = await client.createMemory(task, options(data));
  data = await client.setMemoryEnabled(true, options(data)); data = await client.disableMemory(data.memories[0].id, options(data));
  await client.deleteMemory(data.memories[0].id, options(data));
  const after = store.readState(); delete after[core.MEMORY_DOCUMENT_KEY];
  assert.deepEqual(after, before); assert.deepEqual(store.listModels(), models); assert.deepEqual(store.listProposals(), proposals);
  assert.equal('preferenceMemory' in await call('state:load'), false);
});
test('preload exposes only the six management operations, with no SQL or restore capability', async t => {
  const { bridge } = await fixture(t);
  assert.deepEqual(Object.keys(bridge.memory).sort(), ['createMemory', 'deleteMemory', 'disableMemory', 'getSnapshot', 'setMemoryEnabled', 'updateMemory']);
});
test('packaged and development runtime paths use the build artifact without a compiler dependency', async t => {
  for (const packaged of [false, true]) {
    const { client, runtimePaths } = await fixture(t, packaged); await client.getSnapshot();
    assert.equal(runtimePaths.length, 1);
    assert.equal(runtimePaths[0], path.join(__dirname, '..', 'desktop-dist', 'memory-core.cjs'));
  }
});

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeMemorySnapshot({ generation = 'gen-1', revision = 1, enabled = false, minutes = 45, recordId = 'mem-task-1' } = {}) {
  const tsIso = '2026-01-01T00:00:00.000Z';
  const memories = minutes === null ? [] : [{
    id: recordId,
    category: 'task_preference',
    key: 'preferred_focus_minutes',
    value: minutes,
    source: 'user_confirmed',
    enabled: true,
    createdAt: tsIso,
    updatedAt: tsIso,
  }];
  return {
    schemaVersion: 1,
    generation,
    revision,
    enabled,
    memories,
  };
}

function makeUnusedMemoryApi(overrides = {}) {
  const fail = name => () => Promise.reject(new Error(`unexpected api call: ${name}`));
  return {
    getSnapshot: fail('getSnapshot'),
    createMemory: fail('createMemory'),
    updateMemory: fail('updateMemory'),
    deleteMemory: fail('deleteMemory'),
    disableMemory: fail('disableMemory'),
    setMemoryEnabled: fail('setMemoryEnabled'),
    ...overrides,
  };
}

function loadMemorySettings(reactStub) {
  const cache = new Map();
  const jsxRuntime = {
    jsx: (type, props) => ({ type, props: props || {} }),
    jsxs: (type, props) => ({ type, props: props || {} }),
    Fragment: Symbol.for('react.fragment'),
  };
  const uiStubs = {
    '@/components/ui/button': { Button: 'button' },
    '@/components/ui/input': { Input: 'input' },
    '@/components/ui/switch': { Switch: 'switch' },
  };
  function loadModule(filename) {
    if (cache.has(filename)) return cache.get(filename).exports;
    const loaded = { exports: {} };
    cache.set(filename, loaded);
    const source = fs.readFileSync(filename, 'utf8');
    const output = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText;
    const runner = vm.runInThisContext(`(function(exports,require,module){${output}\n})`, { filename });
    runner(loaded.exports, name => {
      if (name === 'react') return reactStub;
      if (name === 'react/jsx-runtime') return jsxRuntime;
      if (Object.hasOwn(uiStubs, name)) return uiStubs[name];
      if (!name.startsWith('.')) return require(name);
      const base = path.resolve(path.dirname(filename), name);
      const candidates = [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')];
      const resolved = candidates.find(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
      if (!resolved) throw new Error(`Cannot resolve ${name} from ${filename}`);
      return loadModule(resolved);
    }, loaded);
    return loaded.exports;
  }
  return loadModule(path.join(__dirname, '../modules/preferences/MemorySettings.tsx')).MemorySettings;
}

function mountMemorySettings(initialProps) {
  const hooks = [];
  let cursor = 0;
  let props = initialProps;
  let tree = null;
  let mounted = true;
  let dirty = false;
  let rendering = false;
  let renderPhaseUpdate = false;
  let postUnmountWrites = 0;
  const pendingEffects = [];
  const depsChanged = (prev, next) =>
    !prev || !next || prev.length !== next.length || prev.some((value, idx) => !Object.is(value, next[idx]));

  function schedule() {
    if (!mounted || dirty) return;
    dirty = true;
    queueMicrotask(() => {
      if (!mounted || !dirty) return;
      commit();
    });
  }

  const reactStub = {
    useState(initial) {
      const idx = cursor++;
      if (!(idx in hooks)) hooks[idx] = { kind: 'state', value: typeof initial === 'function' ? initial() : initial };
      const slot = hooks[idx];
      const setState = next => {
        if (!mounted) {
          postUnmountWrites += 1;
          return;
        }
        const value = typeof next === 'function' ? next(slot.value) : next;
        if (!Object.is(slot.value, value)) {
          slot.value = value;
          if (rendering) renderPhaseUpdate = true;
          else schedule();
        }
      };
      return [slot.value, setState];
    },
    useRef(initial) {
      const idx = cursor++;
      if (!(idx in hooks)) hooks[idx] = { kind: 'ref', current: initial };
      return hooks[idx];
    },
    useMemo(factory, deps) {
      const idx = cursor++;
      if (!(idx in hooks) || depsChanged(hooks[idx].deps, deps)) {
        hooks[idx] = { kind: 'memo', value: factory(), deps };
      }
      return hooks[idx].value;
    },
    useEffect(create, deps) {
      const idx = cursor++;
      const prev = hooks[idx];
      if (!prev) hooks[idx] = { kind: 'effect', deps: undefined, cleanup: undefined };
      if (!prev || depsChanged(prev.deps, deps)) {
        pendingEffects.push({ idx, create, deps });
      }
    },
  };

  const MemorySettings = loadMemorySettings(reactStub);

  function commit() {
    dirty = false;
    let passes = 0;
    do {
      if (++passes > 25) throw new Error('Too many re-renders');
      renderPhaseUpdate = false;
      cursor = 0;
      pendingEffects.length = 0;
      rendering = true;
      try {
        tree = MemorySettings(props);
      } finally {
        rendering = false;
      }
    } while (renderPhaseUpdate);
    const queued = pendingEffects.splice(0);
    for (const entry of queued) {
      hooks[entry.idx].deps = entry.deps;
      if (typeof hooks[entry.idx].cleanup === 'function') {
        hooks[entry.idx].cleanup();
        hooks[entry.idx].cleanup = undefined;
      }
    }
    for (const entry of queued) {
      const cleanup = entry.create();
      hooks[entry.idx].cleanup = typeof cleanup === 'function' ? cleanup : undefined;
    }
  }

  commit();

  return {
    get tree() { return tree; },
    get postUnmountWrites() { return postUnmountWrites; },
    rerender(nextProps) {
      props = nextProps;
      commit();
    },
    unmount() {
      if (!mounted) return;
      mounted = false;
      for (const slot of hooks) {
        if (slot && slot.kind === 'effect' && typeof slot.cleanup === 'function') {
          slot.cleanup();
          slot.cleanup = undefined;
        }
      }
    },
    async flush() {
      for (let i = 0; i < 8; i += 1) {
        await Promise.resolve();
      }
      if (mounted && dirty) commit();
    },
  };
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object' && node.props) return textOf(node.props.children);
  return '';
}

function findNodes(node, predicate, results = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return results;
  if (Array.isArray(node)) {
    for (const item of node) findNodes(item, predicate, results);
    return results;
  }
  if (typeof node === 'object' && 'type' in node) {
    if (predicate(node)) results.push(node);
    if (node.props && 'children' in node.props) findNodes(node.props.children, predicate, results);
  }
  return results;
}

function findButton(tree, label) {
  return findNodes(tree, node => node.type === 'button' && textOf(node) === label)[0] || null;
}

function findAlert(tree) {
  return findNodes(tree, node => node.props && node.props.role === 'alert')[0] || null;
}

function findNotice(tree) {
  return findNodes(tree, node => node.type === 'output')[0] || null;
}

test('MemorySettings ignores slow initial getSnapshot resolution and rejection after manual reload', async () => {
  // (a1) Slow initial load resolves AFTER manual reload succeeds
  const initial1 = createDeferred();
  const manual1 = createDeferred();
  let calls1 = 0;
  const api1 = makeUnusedMemoryApi({
    getSnapshot: () => (++calls1 === 1 ? initial1.promise : manual1.promise),
  });
  const view1 = mountMemorySettings({ api: api1 });
  assert.equal(calls1, 1);
  assert.equal(view1.tree.props['aria-busy'], false);
  const reloadBtn1 = findButton(view1.tree, '重新载入');
  assert.ok(reloadBtn1);
  assert.equal(reloadBtn1.props.disabled, false);

  reloadBtn1.props.onClick();
  await view1.flush();
  assert.equal(calls1, 2);
  assert.equal(view1.tree.props['aria-busy'], true);
  assert.equal(findButton(view1.tree, '重新载入').props.disabled, true);

  manual1.resolve({ ok: true, snapshot: makeMemorySnapshot({ revision: 2, enabled: true, minutes: 60 }) });
  await view1.flush();
  assert.match(textOf(view1.tree), /60 分钟/);
  assert.equal(textOf(findNotice(view1.tree)), '偏好列表已重新载入。');
  assert.equal(findAlert(view1.tree), null);
  assert.equal(view1.tree.props['aria-busy'], false);

  initial1.resolve({ ok: true, snapshot: makeMemorySnapshot({ revision: 1, enabled: false, minutes: 30 }) });
  await view1.flush();
  assert.match(textOf(view1.tree), /60 分钟/, 'stale initial getSnapshot must not overwrite newer reloaded snapshot');
  assert.doesNotMatch(textOf(view1.tree), /30 分钟/);
  assert.equal(findNodes(view1.tree, node => node.type === 'switch')[0].props.checked, true);
  assert.equal(findAlert(view1.tree), null);
  view1.unmount();

  // (a2) Slow initial load rejects AFTER manual reload succeeds
  const initial2 = createDeferred();
  const manual2 = createDeferred();
  let calls2 = 0;
  const api2 = makeUnusedMemoryApi({
    getSnapshot: () => (++calls2 === 1 ? initial2.promise : manual2.promise),
  });
  const view2 = mountMemorySettings({ api: api2 });
  findButton(view2.tree, '重新载入').props.onClick();
  await view2.flush();
  manual2.resolve({ ok: true, snapshot: makeMemorySnapshot({ revision: 3, enabled: true, minutes: 90 }) });
  await view2.flush();
  assert.match(textOf(view2.tree), /90 分钟/);

  initial2.resolve({ ok: false, error: { code: 'STORAGE_ERROR', message: '旧初始载入超时' } });
  await view2.flush();
  assert.equal(findAlert(view2.tree), null, 'stale initial load failure must not flash a phantom error');
  assert.match(textOf(view2.tree), /90 分钟/);
  assert.equal(textOf(findNotice(view2.tree)), '偏好列表已重新载入。');
  view2.unmount();

  // (a3) Slow initial load resolves while manual reload is still in flight, then manual reload fails
  const initial3 = createDeferred();
  const manual3 = createDeferred();
  let calls3 = 0;
  const api3 = makeUnusedMemoryApi({
    getSnapshot: () => (++calls3 === 1 ? initial3.promise : manual3.promise),
  });
  const view3 = mountMemorySettings({ api: api3 });
  findButton(view3.tree, '重新载入').props.onClick();
  await view3.flush();
  initial3.resolve({ ok: true, snapshot: makeMemorySnapshot({ revision: 1, enabled: false, minutes: 25 }) });
  await view3.flush();
  assert.doesNotMatch(textOf(view3.tree), /25 分钟/, 'superseded initial load must not render while manual reload is in flight');
  assert.equal(view3.tree.props['aria-busy'], true);

  manual3.resolve({ ok: false, error: { code: 'STORAGE_ERROR', message: '手动载入失败' } });
  await view3.flush();
  assert.equal(textOf(findAlert(view3.tree)), '手动载入失败');
  assert.equal(view3.tree.props['aria-busy'], false);
  view3.unmount();

  // (a4) Manual reload fails first, then slow initial load resolves later
  const initial4 = createDeferred();
  const manual4 = createDeferred();
  let calls4 = 0;
  const api4 = makeUnusedMemoryApi({
    getSnapshot: () => (++calls4 === 1 ? initial4.promise : manual4.promise),
  });
  const view4 = mountMemorySettings({ api: api4 });
  findButton(view4.tree, '重新载入').props.onClick();
  await view4.flush();
  manual4.resolve({ ok: false, error: { code: 'STORAGE_ERROR', message: '最新手动载入失败' } });
  await view4.flush();
  assert.equal(textOf(findAlert(view4.tree)), '最新手动载入失败');

  initial4.resolve({ ok: true, snapshot: makeMemorySnapshot({ revision: 1, enabled: false, minutes: 20 }) });
  await view4.flush();
  assert.equal(textOf(findAlert(view4.tree)), '最新手动载入失败', 'stale initial load must not clear newer reload error');
  assert.doesNotMatch(textOf(view4.tree), /20 分钟/);
  view4.unmount();

  // (a5) Slow initial load rejects while manual reload is still in flight, then manual reload succeeds
  const initial5 = createDeferred();
  const manual5 = createDeferred();
  let calls5 = 0;
  const api5 = makeUnusedMemoryApi({
    getSnapshot: () => (++calls5 === 1 ? initial5.promise : manual5.promise),
  });
  const view5 = mountMemorySettings({ api: api5 });
  findButton(view5.tree, '重新载入').props.onClick();
  await view5.flush();
  initial5.reject(new Error('旧初始读取中断'));
  await view5.flush();
  assert.equal(findAlert(view5.tree), null, 'superseded initial rejection must not flash error during active manual reload');
  assert.equal(view5.tree.props['aria-busy'], true);
  manual5.resolve({ ok: true, snapshot: makeMemorySnapshot({ revision: 4, enabled: true, minutes: 70 }) });
  await view5.flush();
  assert.match(textOf(view5.tree), /70 分钟/);
  assert.equal(findAlert(view5.tree), null);
  assert.equal(view5.tree.props['aria-busy'], false);
  view5.unmount();
});

test('MemorySettings isolates api prop swaps during in-flight run and initial load without leaking state or clearing newer busy', async () => {
  // (b1) apiA has an in-flight run() mutation when api swaps to apiB and apiB starts its own run()
  const runA = createDeferred();
  const apiA = makeUnusedMemoryApi({
    getSnapshot: () => Promise.resolve({ ok: true, snapshot: makeMemorySnapshot({ generation: 'gen-a', revision: 1, enabled: false, minutes: 45 }) }),
    setMemoryEnabled: () => runA.promise,
  });
  const initialB = createDeferred();
  const reloadB = createDeferred();
  let bCalls = 0;
  const apiB = makeUnusedMemoryApi({
    getSnapshot: () => (++bCalls === 1 ? initialB.promise : reloadB.promise),
  });

  const view = mountMemorySettings({ api: apiA });
  await view.flush();
  assert.match(textOf(view.tree), /45 分钟/);

  // Open global confirmation and start in-flight mutation via run()
  findNodes(view.tree, node => node.type === 'switch')[0].props.onCheckedChange(true);
  await view.flush();
  findButton(view.tree, '确认开启').props.onClick();
  await view.flush();
  assert.equal(view.tree.props['aria-busy'], true);

  // Swap apiA -> apiB mid-request
  view.rerender({ api: apiB });
  assert.equal(bCalls, 1);
  assert.doesNotMatch(textOf(view.tree), /45 分钟/, 'swapping api must immediately clear previous client snapshot');
  assert.equal(findNodes(view.tree, node => node.type === 'fieldset').length, 0, 'swapping api must clear stale confirmation');
  assert.equal(view.tree.props['aria-busy'], false, 'swapping api must reset stale busy state');

  // Start a new run() on apiB; old apiA lock must not block apiB
  findButton(view.tree, '重新载入').props.onClick();
  await view.flush();
  assert.equal(bCalls, 2, 'new client run() must not be blocked by superseded client lock');
  assert.equal(view.tree.props['aria-busy'], true);
  assert.equal(findButton(view.tree, '重新载入').props.disabled, true);

  // Settle old apiA run() with success while apiB run() is still busy
  runA.resolve({ ok: true, snapshot: makeMemorySnapshot({ generation: 'gen-a', revision: 2, enabled: true, minutes: 120 }) });
  await view.flush();
  assert.doesNotMatch(textOf(view.tree), /120 分钟/, 'stale apiA run() must not write snapshot into apiB');
  assert.equal(findNotice(view.tree), null, 'stale apiA run() must not write notice into apiB');
  assert.equal(view.tree.props['aria-busy'], true, 'stale apiA run() finally must not clear newer apiB busy state');
  assert.equal(findButton(view.tree, '重新载入').props.disabled, true);

  // Complete apiB manual reload, then settle superseded initialB
  reloadB.resolve({ ok: true, snapshot: makeMemorySnapshot({ generation: 'gen-b', revision: 1, enabled: true, minutes: 75 }) });
  await view.flush();
  assert.match(textOf(view.tree), /75 分钟/);
  assert.equal(textOf(findNotice(view.tree)), '偏好列表已重新载入。');
  assert.equal(view.tree.props['aria-busy'], false);

  initialB.resolve({ ok: true, snapshot: makeMemorySnapshot({ generation: 'gen-b', revision: 1, enabled: false, minutes: 15 }) });
  await view.flush();
  assert.match(textOf(view.tree), /75 分钟/);
  assert.doesNotMatch(textOf(view.tree), /15 分钟/);
  view.unmount();

  // (b2) Stale apiC run() rejection and stale initial load rejection after swap to apiD
  const runC = createDeferred();
  const apiC = makeUnusedMemoryApi({
    getSnapshot: () => Promise.resolve({ ok: true, snapshot: makeMemorySnapshot({ generation: 'gen-c', revision: 1, minutes: 40 }) }),
    setMemoryEnabled: () => runC.promise,
  });
  const initialD = createDeferred();
  const reloadD = createDeferred();
  let dCalls = 0;
  const apiD = makeUnusedMemoryApi({
    getSnapshot: () => (++dCalls === 1 ? initialD.promise : reloadD.promise),
  });
  const view2 = mountMemorySettings({ api: apiC });
  await view2.flush();
  findNodes(view2.tree, node => node.type === 'switch')[0].props.onCheckedChange(true);
  await view2.flush();
  findButton(view2.tree, '确认开启').props.onClick();
  await view2.flush();

  view2.rerender({ api: apiD });
  findButton(view2.tree, '重新载入').props.onClick();
  await view2.flush();
  assert.equal(view2.tree.props['aria-busy'], true);

  runC.reject(new Error('旧客户端写入失败'));
  await view2.flush();
  assert.equal(findAlert(view2.tree), null, 'stale apiC run() rejection must not set error on apiD');
  assert.equal(view2.tree.props['aria-busy'], true, 'stale apiC run() rejection must not clear apiD busy state');

  reloadD.resolve({ ok: true, snapshot: makeMemorySnapshot({ generation: 'gen-d', revision: 1, minutes: 55 }) });
  await view2.flush();
  assert.match(textOf(view2.tree), /55 分钟/);
  assert.equal(view2.tree.props['aria-busy'], false);
  initialD.reject(new Error('旧初始请求失败'));
  await view2.flush();
  assert.equal(findAlert(view2.tree), null);
  view2.unmount();

  // (b3) apiE initial load pending when swapped to apiF
  const initialE = createDeferred();
  const apiE = makeUnusedMemoryApi({ getSnapshot: () => initialE.promise });
  const apiF = makeUnusedMemoryApi({
    getSnapshot: () => Promise.resolve({ ok: true, snapshot: makeMemorySnapshot({ generation: 'gen-f', revision: 1, minutes: 50 }) }),
  });
  const view3 = mountMemorySettings({ api: apiE });
  view3.rerender({ api: apiF });
  await view3.flush();
  assert.match(textOf(view3.tree), /50 分钟/);
  initialE.reject(new Error('过期初始读取错误'));
  await view3.flush();
  assert.equal(findAlert(view3.tree), null);
  assert.match(textOf(view3.tree), /50 分钟/);
  view3.unmount();

  // (b4) Round-trip apiG -> apiH -> apiG (same reference) keeps earlier apiG run() isolated
  const runG1 = createDeferred();
  let gReads = 0;
  const apiG = makeUnusedMemoryApi({
    getSnapshot: () => Promise.resolve({
      ok: true,
      snapshot: makeMemorySnapshot({ generation: 'gen-g', revision: ++gReads, minutes: gReads === 1 ? 30 : 85 }),
    }),
    setMemoryEnabled: () => runG1.promise,
  });
  const apiH = makeUnusedMemoryApi({
    getSnapshot: () => Promise.resolve({ ok: true, snapshot: makeMemorySnapshot({ generation: 'gen-h', revision: 1, minutes: 65 }) }),
  });
  const view4 = mountMemorySettings({ api: apiG });
  await view4.flush();
  findNodes(view4.tree, node => node.type === 'switch')[0].props.onCheckedChange(true);
  await view4.flush();
  findButton(view4.tree, '确认开启').props.onClick();
  await view4.flush();
  view4.rerender({ api: apiH });
  view4.rerender({ api: apiG });
  await view4.flush();
  assert.match(textOf(view4.tree), /85 分钟/);
  runG1.resolve({ ok: true, snapshot: makeMemorySnapshot({ generation: 'gen-g', revision: 1, enabled: true, minutes: 10 }) });
  await view4.flush();
  assert.match(textOf(view4.tree), /85 分钟/, 'earlier generation run() for same api reference must not overwrite newer session');
  assert.doesNotMatch(textOf(view4.tree), /10 分钟/);
  view4.unmount();
});

test('MemorySettings ignores in-flight initial load and run settlements after unmount', async () => {
  // Unmount during pending initial load (resolve)
  const pendingInit1 = createDeferred();
  const view1 = mountMemorySettings({ api: makeUnusedMemoryApi({ getSnapshot: () => pendingInit1.promise }) });
  view1.unmount();
  pendingInit1.resolve({ ok: true, snapshot: makeMemorySnapshot({ revision: 1, minutes: 45 }) });
  await view1.flush();
  assert.equal(view1.postUnmountWrites, 0, 'resolved initial load after unmount must not trigger state writes');

  // Unmount during pending initial load (reject)
  const pendingInit2 = createDeferred();
  const view2 = mountMemorySettings({ api: makeUnusedMemoryApi({ getSnapshot: () => pendingInit2.promise }) });
  view2.unmount();
  pendingInit2.reject(new Error('卸载后初始读取失败'));
  await view2.flush();
  assert.equal(view2.postUnmountWrites, 0, 'rejected initial load after unmount must not trigger state writes');

  // Unmount during pending run() (resolve)
  const pendingRun1 = createDeferred();
  const view3 = mountMemorySettings({
    api: makeUnusedMemoryApi({
      getSnapshot: () => Promise.resolve({ ok: true, snapshot: makeMemorySnapshot({ revision: 1, minutes: 45 }) }),
      setMemoryEnabled: () => pendingRun1.promise,
    }),
  });
  await view3.flush();
  findNodes(view3.tree, node => node.type === 'switch')[0].props.onCheckedChange(true);
  await view3.flush();
  findButton(view3.tree, '确认开启').props.onClick();
  await view3.flush();
  assert.equal(view3.tree.props['aria-busy'], true);
  view3.unmount();
  pendingRun1.resolve({ ok: true, snapshot: makeMemorySnapshot({ revision: 2, enabled: true, minutes: 45 }) });
  await view3.flush();
  assert.equal(view3.postUnmountWrites, 0, 'resolved run() after unmount must not trigger state writes');

  // Unmount during pending run() (reject)
  const pendingRun2 = createDeferred();
  const view4 = mountMemorySettings({
    api: makeUnusedMemoryApi({
      getSnapshot: () => Promise.resolve({ ok: true, snapshot: makeMemorySnapshot({ revision: 1, minutes: 45 }) }),
      setMemoryEnabled: () => pendingRun2.promise,
    }),
  });
  await view4.flush();
  findNodes(view4.tree, node => node.type === 'switch')[0].props.onCheckedChange(true);
  await view4.flush();
  findButton(view4.tree, '确认开启').props.onClick();
  await view4.flush();
  view4.unmount();
  pendingRun2.reject(new Error('卸载后写入失败'));
  await view4.flush();
  assert.equal(view4.postUnmountWrites, 0, 'rejected run() after unmount must not trigger state writes');
});

test('MemorySettings clears stale snapshot, draft, error, notice, and busy state when api becomes undefined', async () => {
  // Loaded snapshot + notice + open editor + validation error -> api: undefined
  const apiA = makeUnusedMemoryApi({
    getSnapshot: () => Promise.resolve({ ok: true, snapshot: makeMemorySnapshot({ generation: 'gen-a', revision: 1, enabled: true, minutes: 45 }) }),
  });
  const view = mountMemorySettings({ api: apiA });
  await view.flush();
  findButton(view.tree, '重新载入').props.onClick();
  await view.flush();
  assert.equal(textOf(findNotice(view.tree)), '偏好列表已重新载入。');

  // Open editor and trigger client validation error
  findButton(view.tree, '编辑').props.onClick();
  await view.flush();
  const minutesInput = findNodes(view.tree, node => node.type === 'input' && node.props.id === 'memory-minutes')[0];
  assert.ok(minutesInput);
  minutesInput.props.onChange({ target: { value: '0' } });
  await view.flush();
  const editorForm = findNodes(view.tree, node => node.type === 'form' && node.props['aria-label'] === '偏好编辑')[0];
  editorForm.props.onSubmit({ preventDefault() {} });
  await view.flush();
  assert.ok(findAlert(view.tree), 'expected validation error before switching api to undefined');

  // Transition api -> undefined
  view.rerender({ api: undefined });
  assert.match(textOf(view.tree), /请在支持偏好管理的桌面应用中使用/);
  assert.doesNotMatch(textOf(view.tree), /45 分钟/, 'stale snapshot must be cleared when api becomes undefined');
  assert.equal(findNodes(view.tree, node => node.type === 'form').length, 0, 'stale editor must be cleared');
  assert.equal(findAlert(view.tree), null, 'stale error must be cleared');
  assert.equal(findNotice(view.tree), null, 'stale notice must be cleared');
  assert.equal(view.tree.props['aria-busy'], false);
  assert.equal(findButton(view.tree, '重新载入').props.disabled, true);

  // Recover from undefined -> apiB
  const apiB = makeUnusedMemoryApi({
    getSnapshot: () => Promise.resolve({ ok: true, snapshot: makeMemorySnapshot({ generation: 'gen-b', revision: 1, enabled: false, minutes: 80 }) }),
  });
  view.rerender({ api: apiB });
  await view.flush();
  assert.match(textOf(view.tree), /80 分钟/);
  assert.equal(findButton(view.tree, '重新载入').props.disabled, false);

  // In-flight run() -> api: undefined -> old run() resolves must stay cleared
  const pendingSave = createDeferred();
  const apiC = makeUnusedMemoryApi({
    getSnapshot: () => Promise.resolve({ ok: true, snapshot: makeMemorySnapshot({ generation: 'gen-c', revision: 1, enabled: false, minutes: 35 }) }),
    setMemoryEnabled: () => pendingSave.promise,
  });
  view.rerender({ api: apiC });
  await view.flush();
  findNodes(view.tree, node => node.type === 'switch')[0].props.onCheckedChange(true);
  await view.flush();
  findButton(view.tree, '确认开启').props.onClick();
  await view.flush();
  assert.equal(view.tree.props['aria-busy'], true);

  view.rerender({ api: undefined });
  assert.equal(view.tree.props['aria-busy'], false);
  assert.doesNotMatch(textOf(view.tree), /35 分钟/);
  assert.equal(findNodes(view.tree, node => node.type === 'fieldset').length, 0);

  pendingSave.resolve({ ok: true, snapshot: makeMemorySnapshot({ generation: 'gen-c', revision: 2, enabled: true, minutes: 35 }) });
  await view.flush();
  assert.doesNotMatch(textOf(view.tree), /35 分钟/, 'in-flight run() resolving after api -> undefined must be ignored');
  assert.equal(findNotice(view.tree), null);
  assert.equal(findAlert(view.tree), null);
  assert.equal(view.tree.props['aria-busy'], false);

  // In-flight run() -> api: undefined -> old run() rejects must stay cleared
  const pendingReject = createDeferred();
  const apiD = makeUnusedMemoryApi({
    getSnapshot: () => Promise.resolve({ ok: true, snapshot: makeMemorySnapshot({ generation: 'gen-d', revision: 1, enabled: false, minutes: 25 }) }),
    setMemoryEnabled: () => pendingReject.promise,
  });
  view.rerender({ api: apiD });
  await view.flush();
  findNodes(view.tree, node => node.type === 'switch')[0].props.onCheckedChange(true);
  await view.flush();
  findButton(view.tree, '确认开启').props.onClick();
  await view.flush();
  assert.equal(view.tree.props['aria-busy'], true);

  view.rerender({ api: undefined });
  pendingReject.reject(new Error('断开后的旧写入失败'));
  await view.flush();
  assert.equal(findAlert(view.tree), null, 'in-flight run() rejecting after api -> undefined must not flash error');
  assert.equal(view.tree.props['aria-busy'], false);
  view.unmount();
});

test('MemorySettings clears markdownFallback on api swap and ignores stale async copyMarkdown settlements', async () => {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const setNavigator = value => Object.defineProperty(globalThis, 'navigator', { configurable: true, value });
  try {
    // 1. Opened markdownFallback on apiA must not leak into apiB after api swap
    setNavigator({});
    const apiA = makeUnusedMemoryApi({
      getSnapshot: () => Promise.resolve({ ok: true, snapshot: makeMemorySnapshot({ generation: 'gen-md-a', revision: 1, enabled: true, minutes: 45 }) }),
    });
    const apiB = makeUnusedMemoryApi({
      getSnapshot: () => Promise.resolve({ ok: true, snapshot: makeMemorySnapshot({ generation: 'gen-md-b', revision: 1, enabled: true, minutes: 75 }) }),
    });
    const view = mountMemorySettings({ api: apiA });
    await view.flush();
    findButton(view.tree, '复制偏好摘要 (Markdown)').props.onClick();
    await view.flush();
    assert.equal(findNodes(view.tree, node => node.type === 'textarea').length, 1);

    view.rerender({ api: apiB });
    await view.flush();
    assert.match(textOf(view.tree), /75 分钟/);
    assert.equal(findNodes(view.tree, node => node.type === 'textarea').length, 0, 'stale markdownFallback from apiA must not appear on apiB');

    // 2. Pending clipboard.writeText rejecting after api swap must not write fallback/notice to apiC
    const pendingCopyReject = createDeferred();
    setNavigator({ clipboard: { writeText: () => pendingCopyReject.promise } });
    findButton(view.tree, '复制偏好摘要 (Markdown)').props.onClick();
    await view.flush();

    const apiC = makeUnusedMemoryApi({
      getSnapshot: () => Promise.resolve({ ok: true, snapshot: makeMemorySnapshot({ generation: 'gen-md-c', revision: 1, enabled: true, minutes: 85 }) }),
    });
    view.rerender({ api: apiC });
    await view.flush();
    assert.match(textOf(view.tree), /85 分钟/);

    pendingCopyReject.reject(new Error('旧客户端剪贴板失败'));
    await view.flush();
    assert.equal(findNodes(view.tree, node => node.type === 'textarea').length, 0, 'stale copyMarkdown rejection must not open fallback on apiC');
    assert.equal(findNotice(view.tree), null, 'stale copyMarkdown rejection must not set notice on apiC');

    // 3. Pending clipboard.writeText settling after unmount must not trigger state writes
    const pendingCopyUnmount = createDeferred();
    setNavigator({ clipboard: { writeText: () => pendingCopyUnmount.promise } });
    findButton(view.tree, '复制偏好摘要 (Markdown)').props.onClick();
    await view.flush();
    view.unmount();
    pendingCopyUnmount.resolve();
    await view.flush();
    assert.equal(view.postUnmountWrites, 0, 'copyMarkdown resolving after unmount must not write state');
  } finally {
    if (originalNavigator) {
      Object.defineProperty(globalThis, 'navigator', originalNavigator);
    } else {
      delete globalThis.navigator;
    }
  }
});
