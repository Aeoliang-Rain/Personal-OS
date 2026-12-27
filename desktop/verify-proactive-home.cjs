/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { test } = require('node:test'), ts = require('typescript');
const modules = new Map();
function loadTs(filename) {
  if (modules.has(filename)) return modules.get(filename).exports;
  const loaded = { exports: {} }; modules.set(filename, loaded);
  const output = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInThisContext(`(function(exports,require,module){${output}\n})`, { filename })(loaded.exports, name => {
    if (!name.startsWith('.')) return require(name);
    return loadTs(path.resolve(path.dirname(filename), `${name}.ts`));
  }, loaded); return loaded.exports;
}
const { selectHomeSuggestions } = loadTs(path.join(__dirname, '../lib/agent/proactive/experience/home-preview.ts'));
const now = '2030-01-01T02:00:00.000Z';
const item = (id, type = 'task_risk', status = 'new') => ({ id, type, status, expiresAt: '2030-01-02T02:00:00.000Z' });
const snapshot = suggestions => ({ policy: { enabled: true, scenarios: { task_risk: true, daily_planning: true, goal_review: true } }, suggestions, lastMutationAt: null });

test('home budget keeps risk order, caps two, exposes count and never mutates records', () => {
  const value = snapshot([item('daily', 'daily_planning'), item('risk-b'), item('risk-a')]);
  const before = JSON.stringify(value), selected = selectHomeSuggestions(value, now);
  assert.deepEqual(selected.items.map(record => record.id), ['risk-a', 'risk-b']); assert.equal(selected.total, 3);
  assert.equal(JSON.stringify(value), before);
});
test('disabled global/scenario, snoozed, accepted, ignored, expired and unsupported records stay out of home', () => {
  const value = snapshot([item('risk'), item('daily', 'daily_planning'), item('goal', 'goal_review'),
    ...['snoozed', 'accepted', 'dismissed', 'expired'].map(status => item(status, 'task_risk', status)), { ...item('old'), expiresAt: now }]);
  assert.deepEqual(selectHomeSuggestions(value, now).items.map(record => record.id), ['risk', 'daily']);
  value.policy.scenarios.task_risk = false; assert.deepEqual(selectHomeSuggestions(value, now).items.map(record => record.id), ['daily']);
  value.policy.enabled = false; assert.deepEqual(selectHomeSuggestions(value, now), { items: [], total: 0 });
});
test('empty data and time rollback preserve the ordinary empty home', () => {
  assert.deepEqual(selectHomeSuggestions(snapshot([]), now), { items: [], total: 0 });
  assert.deepEqual(selectHomeSuggestions({ ...snapshot([item('risk')]), lastMutationAt: '2030-01-01T03:00:00.000Z' }, now), { items: [], total: 0 });
});
test('preview has no detector, Planner, Proposal, business write, timer, LLM or Character dependency', () => {
  const source = fs.readFileSync(path.join(__dirname, '../modules/suggestions/SuggestionPreview.tsx'), 'utf8');
  assert.doesNotMatch(source, /checkSuggestions\(|\.refresh\(|runPlanningAgent|sendChat|createPlanProposal|applyPlanProposal|saveState|\.dispatch\(|setInterval\(|setTimeout\(|from ['"][^'"]*(?:planner|character|memory|detector|check-service)/);
});

function createDeferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function makeValidSnapshot({ generation = 'gen-1', revision = 1, items = [] } = {}) {
  const createdAt = '2020-01-01T00:00:00.000Z';
  const expiresAt = '2099-01-01T00:00:00.000Z';
  const suggestions = items.map((entry, idx) => ({
    id: entry.id,
    type: entry.type || 'task_risk',
    topicKey: `task-risk:${entry.id}`,
    episodeKey: `${generation}-${revision}-${idx}`,
    title: entry.title,
    description: entry.description || `${entry.title} 描述`,
    status: entry.status || 'new',
    createdAt,
    updatedAt: createdAt,
    expiresAt,
    snoozedUntil: null,
  }));
  const ledger = suggestions.map(record => ({
    type: record.type,
    topicKey: record.topicKey,
    episodeKey: record.episodeKey,
    suggestionId: record.id,
    status: record.status,
    lastActivityAt: record.updatedAt,
    snoozedUntil: record.snoozedUntil,
    deletedAt: null,
  }));
  return {
    schemaVersion: 1,
    generation,
    revision,
    lastMutationAt: createdAt,
    policy: {
      enabled: true,
      scenarios: { task_risk: true, daily_planning: true, goal_review: false },
      cooldownMinutes: 1440,
    },
    suggestions,
    ledger,
  };
}

function makeUnusedApi() {
  const fail = name => () => Promise.reject(new Error(`unexpected call: ${name}`));
  return {
    getSnapshot: fail('getSnapshot'),
    refresh: fail('refresh'),
    checkSuggestions: fail('checkSuggestions'),
    updatePolicy: fail('updatePolicy'),
    ignore: fail('ignore'),
    snooze: fail('snooze'),
    preparePlanning: fail('preparePlanning'),
  };
}

function loadSuggestionPreview(reactStub, fakeWindow) {
  const cache = new Map();
  const jsxRuntime = {
    jsx: (type, props) => ({ type, props: props || {} }),
    jsxs: (type, props) => ({ type, props: props || {} }),
    Fragment: Symbol.for('react.fragment'),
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
    const fn = vm.runInThisContext(`(function(exports,require,module,window){${output}\n})`, { filename });
    fn(loaded.exports, name => {
      if (name === 'react') return reactStub;
      if (name === 'react/jsx-runtime') return jsxRuntime;
      if (!name.startsWith('.')) return require(name);
      const base = path.resolve(path.dirname(filename), name);
      const candidates = [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')];
      const resolved = candidates.find(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
      if (!resolved) throw new Error(`Cannot resolve ${name} from ${filename}`);
      return loadModule(resolved);
    }, loaded, fakeWindow);
    return loaded.exports;
  }
  return loadModule(path.join(__dirname, '../modules/suggestions/SuggestionPreview.tsx')).SuggestionPreview;
}

function mountSuggestionPreview(initialProps) {
  const listeners = new Map();
  const fakeWindow = {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    listenerCount(type) {
      return listeners.get(type)?.size || 0;
    },
    dispatch(type) {
      for (const fn of Array.from(listeners.get(type) || [])) fn();
    },
  };
  const hooks = [];
  let cursor = 0;
  let props = initialProps;
  let tree = null;
  let mounted = true;
  let dirty = false;
  let rendering = false;
  let renderPhaseUpdate = false;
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

  const SuggestionPreview = loadSuggestionPreview(reactStub, fakeWindow);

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
        tree = SuggestionPreview(props);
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
    window: fakeWindow,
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
      for (let i = 0; i < 12; i++) {
        await Promise.resolve();
        if (dirty && mounted) commit();
      }
    },
  };
}

function collectElements(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) collectElements(child, predicate, out);
    return out;
  }
  if (predicate(node)) out.push(node);
  if (node.props && node.props.children !== undefined) collectElements(node.props.children, predicate, out);
  return out;
}

function textContent(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textContent).join('');
  if (typeof node === 'object' && node.props) return textContent(node.props.children);
  return '';
}

function renderedTitles(tree) {
  return collectElements(tree, el => el.type === 'h4').map(el => textContent(el));
}

function renderedError(tree) {
  const alerts = collectElements(tree, el => el.type === 'p' && el.props?.role === 'alert');
  return alerts.length ? textContent(alerts[0]) : '';
}

function startButtons(tree) {
  return collectElements(tree, el => el.type === 'button' && el.props?.className === 'ai-suggestion-start');
}

test('client swap while preparePlanning is in-flight ignores stale response and never invokes onPrepare', async () => {
  const snapA = makeValidSnapshot({ generation: 'gen-a', revision: 1, items: [{ id: 's-a', title: '旧客户端建议' }] });
  const snapAAfter = makeValidSnapshot({ generation: 'gen-a', revision: 2, items: [{ id: 's-a-2', title: '旧客户端过期结果' }] });
  const snapB = makeValidSnapshot({ generation: 'gen-b', revision: 1, items: [{ id: 's-b', title: '新客户端建议' }] });
  const prepareDeferred = createDeferred();
  let getSnapshotB = 0;

  const apiA = {
    ...makeUnusedApi(),
    getSnapshot: async () => ({ ok: true, snapshot: snapA }),
    preparePlanning: () => prepareDeferred.promise,
  };
  const apiB = {
    ...makeUnusedApi(),
    getSnapshot: async () => { getSnapshotB++; return { ok: true, snapshot: snapB }; },
  };

  const preparedDrafts = [];
  const baseProps = {
    refreshKey: null,
    canStart: true,
    beforePrepare: async () => {},
    onPrepare: draft => { preparedDrafts.push(draft); },
    onOpenCenter: () => {},
  };

  const view = mountSuggestionPreview({ ...baseProps, api: apiA });
  await view.flush();
  assert.deepEqual(renderedTitles(view.tree), ['旧客户端建议']);

  // Trigger prepare() on client A and leave preparePlanning pending.
  startButtons(view.tree)[0].props.onClick();
  await view.flush();
  assert.equal(view.tree.props['aria-busy'], true);

  // Swap to client B while client A's preparePlanning is still in-flight.
  view.rerender({ ...baseProps, api: apiB });
  await view.flush();
  assert.equal(getSnapshotB, 1, 'new client must load its own snapshot immediately');
  assert.deepEqual(renderedTitles(view.tree), ['新客户端建议']);
  assert.equal(view.tree.props['aria-busy'], false);

  // Late resolution from stale client A must be completely ignored.
  prepareDeferred.resolve({
    ok: true,
    snapshot: snapAAfter,
    draft: { prompt: '来自旧客户端的过期规划草稿', taskId: 'task-a' },
  });
  await view.flush();

  assert.deepEqual(preparedDrafts, [], 'stale client prepare must not call onPrepare');
  assert.deepEqual(renderedTitles(view.tree), ['新客户端建议'], 'stale client response must not overwrite snapshot');
  assert.equal(renderedError(view.tree), '');
  view.unmount();
});

test('client swap during beforePrepare or catch fallback never leaks calls, errors, or snapshots', async () => {
  const snapA = makeValidSnapshot({ generation: 'gen-a', revision: 1, items: [{ id: 's-a', title: '旧建议A' }] });
  const snapAFallback = makeValidSnapshot({ generation: 'gen-a', revision: 2, items: [{ id: 's-a-fb', title: '旧回退快照' }] });
  const snapB = makeValidSnapshot({ generation: 'gen-b', revision: 1, items: [{ id: 's-b', title: '新建议B' }] });

  // Case 1: client swaps while beforePrepare() is pending.
  const beforeDeferred = createDeferred();
  let prepareCallsA = 0;
  const apiA1 = {
    ...makeUnusedApi(),
    getSnapshot: async () => ({ ok: true, snapshot: snapA }),
    preparePlanning: async () => { prepareCallsA++; return { ok: true, snapshot: snapA }; },
  };
  const apiB1 = {
    ...makeUnusedApi(),
    getSnapshot: async () => ({ ok: true, snapshot: snapB }),
  };
  const drafts1 = [];
  const props1 = {
    refreshKey: null,
    canStart: true,
    beforePrepare: () => beforeDeferred.promise,
    onPrepare: draft => { drafts1.push(draft); },
    onOpenCenter: () => {},
  };
  const view1 = mountSuggestionPreview({ ...props1, api: apiA1 });
  await view1.flush();
  startButtons(view1.tree)[0].props.onClick();
  await view1.flush();

  view1.rerender({ ...props1, api: apiB1 });
  await view1.flush();
  beforeDeferred.resolve();
  await view1.flush();

  assert.equal(prepareCallsA, 0, 'stale prepare must abort before calling old client.preparePlanning');
  assert.deepEqual(drafts1, []);
  assert.deepEqual(renderedTitles(view1.tree), ['新建议B']);
  view1.unmount();

  // Case 2: client swaps while error-catch fallback getSnapshot() is in-flight.
  const fallbackDeferred = createDeferred();
  let getCallsA = 0;
  const apiA2 = {
    ...makeUnusedApi(),
    getSnapshot: () => {
      getCallsA++;
      return getCallsA === 1 ? Promise.resolve({ ok: true, snapshot: snapA }) : fallbackDeferred.promise;
    },
    preparePlanning: async () => ({ ok: false, error: { code: 'VERSION_CONFLICT', message: '旧客户端冲突' } }),
  };
  const apiB2 = {
    ...makeUnusedApi(),
    getSnapshot: async () => ({ ok: true, snapshot: snapB }),
  };
  const props2 = {
    refreshKey: null,
    canStart: true,
    beforePrepare: async () => {},
    onPrepare: () => {},
    onOpenCenter: () => {},
  };
  const view2 = mountSuggestionPreview({ ...props2, api: apiA2 });
  await view2.flush();
  startButtons(view2.tree)[0].props.onClick();
  await view2.flush();
  assert.equal(renderedError(view2.tree), '旧客户端冲突');
  assert.equal(getCallsA, 2);

  view2.rerender({ ...props2, api: apiB2 });
  await view2.flush();
  assert.deepEqual(renderedTitles(view2.tree), ['新建议B']);
  assert.equal(renderedError(view2.tree), '');

  fallbackDeferred.resolve({ ok: true, snapshot: snapAFallback });
  await view2.flush();
  assert.deepEqual(renderedTitles(view2.tree), ['新建议B'], 'stale fallback snapshot must not overwrite new client');
  assert.equal(renderedError(view2.tree), '');
  view2.unmount();
});

test('client transitioning to null clears stale snapshot and error before any later client loads', async () => {
  const snapA = makeValidSnapshot({ generation: 'gen-a', revision: 1, items: [{ id: 's-a', title: '旧档案建议' }] });
  const snapB = makeValidSnapshot({ generation: 'gen-b', revision: 1, items: [{ id: 's-b', title: '新档案建议' }] });
  const pendingB = createDeferred();

  const apiA = {
    ...makeUnusedApi(),
    getSnapshot: async () => ({ ok: true, snapshot: snapA }),
  };
  const apiB = {
    ...makeUnusedApi(),
    getSnapshot: () => pendingB.promise,
  };
  const baseProps = {
    refreshKey: null,
    canStart: true,
    beforePrepare: async () => {},
    onPrepare: () => {},
    onOpenCenter: () => {},
  };

  // Sub-case 1: stale snapshot cleared on client -> null
  const view1 = mountSuggestionPreview({ ...baseProps, api: apiA });
  await view1.flush();
  assert.deepEqual(renderedTitles(view1.tree), ['旧档案建议']);

  view1.rerender({ ...baseProps, api: undefined });
  await view1.flush();
  assert.equal(view1.tree, null);
  assert.equal(view1.window.listenerCount('focus'), 0);

  view1.rerender({ ...baseProps, api: apiB });
  await view1.flush();
  assert.equal(view1.tree, null, 'stale snapshot from previous client must not flash while new client loads');

  pendingB.resolve({ ok: true, snapshot: snapB });
  await view1.flush();
  assert.deepEqual(renderedTitles(view1.tree), ['新档案建议']);
  view1.unmount();

  // Sub-case 2: stale error cleared on client -> null
  const pendingC = createDeferred();
  const apiFail = {
    ...makeUnusedApi(),
    getSnapshot: async () => { throw new Error('network down'); },
  };
  const apiC = {
    ...makeUnusedApi(),
    getSnapshot: () => pendingC.promise,
  };
  const view2 = mountSuggestionPreview({ ...baseProps, api: apiFail });
  await view2.flush();
  assert.match(renderedError(view2.tree), /建议暂不可用/);

  view2.rerender({ ...baseProps, api: undefined });
  await view2.flush();
  assert.equal(view2.tree, null);

  view2.rerender({ ...baseProps, api: apiC });
  await view2.flush();
  assert.equal(view2.tree, null, 'stale error from previous client must be cleared on client -> null');

  pendingC.resolve({ ok: true, snapshot: snapB });
  await view2.flush();
  assert.deepEqual(renderedTitles(view2.tree), ['新档案建议']);
  assert.equal(renderedError(view2.tree), '');
  view2.unmount();
});

test('refreshKey update arriving while prepare lock is active replays a fresh load after completion', async () => {
  const snapV1 = makeValidSnapshot({ generation: 'gen-1', revision: 1, items: [{ id: 's-1', title: '初始建议' }] });
  const snapV2 = makeValidSnapshot({ generation: 'gen-1', revision: 2, items: [{ id: 's-2', title: '准备返回快照' }] });
  const snapV3 = makeValidSnapshot({ generation: 'gen-1', revision: 3, items: [{ id: 's-3', title: '锁释放后刷新建议' }] });
  const prepareDeferred = createDeferred();
  let getCalls = 0;

  const api = {
    ...makeUnusedApi(),
    getSnapshot: async () => {
      getCalls++;
      return { ok: true, snapshot: getCalls === 1 ? snapV1 : snapV3 };
    },
    preparePlanning: () => prepareDeferred.promise,
  };

  const drafts = [];
  const baseProps = {
    api,
    canStart: true,
    beforePrepare: async () => {},
    onPrepare: draft => { drafts.push(draft); },
    onOpenCenter: () => {},
  };

  const view = mountSuggestionPreview({ ...baseProps, refreshKey: null });
  await view.flush();
  assert.equal(getCalls, 1);
  assert.deepEqual(renderedTitles(view.tree), ['初始建议']);

  // Enter locked prepare().
  startButtons(view.tree)[0].props.onClick();
  await view.flush();
  assert.equal(view.tree.props['aria-busy'], true);

  // Bump refreshKey while prepare() holds the lock.
  view.rerender({ ...baseProps, refreshKey: 'suggestions' });
  await view.flush();
  assert.equal(getCalls, 1, 'refresh must wait until active prepare lock finishes');

  // Complete prepare(); lock releases and pending refresh replays automatically.
  prepareDeferred.resolve({
    ok: true,
    snapshot: snapV2,
    draft: { prompt: '请规划初始建议', taskId: 'task-1' },
  });
  await view.flush();

  assert.deepEqual(drafts, [{ prompt: '请规划初始建议', taskId: 'task-1' }]);
  assert.equal(getCalls, 2, 'pending refreshKey update must replay after lock releases');
  assert.deepEqual(renderedTitles(view.tree), ['锁释放后刷新建议']);
  assert.equal(view.tree.props['aria-busy'], false);
  view.unmount();

  // Also verify pending refresh replays when prepare() aborts early because canStart turned false during beforePrepare().
  const beforeDeferred = createDeferred();
  let getCalls2 = 0;
  let prepareCalls2 = 0;
  const api2 = {
    ...makeUnusedApi(),
    getSnapshot: async () => {
      getCalls2++;
      return { ok: true, snapshot: getCalls2 === 1 ? snapV1 : snapV3 };
    },
    preparePlanning: async () => { prepareCalls2++; return { ok: true, snapshot: snapV2 }; },
  };
  const props2 = {
    api: api2,
    canStart: true,
    beforePrepare: () => beforeDeferred.promise,
    onPrepare: () => {},
    onOpenCenter: () => {},
  };
  const view2 = mountSuggestionPreview({ ...props2, refreshKey: null });
  await view2.flush();
  startButtons(view2.tree)[0].props.onClick();
  await view2.flush();

  view2.rerender({ ...props2, canStart: false, refreshKey: 'modal' });
  await view2.flush();
  assert.equal(getCalls2, 1);

  beforeDeferred.resolve();
  await view2.flush();
  assert.equal(prepareCalls2, 0);
  assert.equal(getCalls2, 2, 'pending refresh must still replay when prepare exits early');
  assert.deepEqual(renderedTitles(view2.tree), ['锁释放后刷新建议']);
  assert.equal(view2.tree.props['aria-busy'], false);
  view2.unmount();
});

test('interleaved client prepares, simultaneous client+refreshKey swap, superseded reads, and unmount stay isolated', async () => {
  const snapA = makeValidSnapshot({ generation: 'gen-a', revision: 1, items: [{ id: 's-a', title: '客户端A建议' }] });
  const snapB = makeValidSnapshot({ generation: 'gen-b', revision: 1, items: [{ id: 's-b', title: '客户端B建议' }] });
  const snapB2 = makeValidSnapshot({ generation: 'gen-b', revision: 2, items: [{ id: 's-b-2', title: '客户端B更新后' }] });
  const snapB3 = makeValidSnapshot({ generation: 'gen-b', revision: 3, items: [{ id: 's-b-3', title: '客户端B最新读取' }] });

  const prepareA = createDeferred();
  const prepareB = createDeferred();
  const readB1 = createDeferred();
  const readB2 = createDeferred();
  let getCallsB = 0;

  const apiA = {
    ...makeUnusedApi(),
    getSnapshot: async () => ({ ok: true, snapshot: snapA }),
    preparePlanning: () => prepareA.promise,
  };
  const apiB = {
    ...makeUnusedApi(),
    getSnapshot: () => {
      getCallsB++;
      if (getCallsB === 1) return readB1.promise;
      return readB2.promise;
    },
    preparePlanning: () => prepareB.promise,
  };

  const drafts = [];
  const baseProps = {
    canStart: true,
    beforePrepare: async () => {},
    onPrepare: draft => { drafts.push(draft); },
    onOpenCenter: () => {},
  };

  const view = mountSuggestionPreview({ ...baseProps, api: apiA, refreshKey: 'r1' });
  await view.flush();
  assert.deepEqual(renderedTitles(view.tree), ['客户端A建议']);

  // Start prepare on client A.
  startButtons(view.tree)[0].props.onClick();
  await view.flush();
  assert.equal(view.tree.props['aria-busy'], true);

  // Swap BOTH client and refreshKey simultaneously while apiB.getSnapshot is pending.
  view.rerender({ ...baseProps, api: apiB, refreshKey: 'r2' });
  assert.equal(view.tree, null, 'direct client swap clears stale UI immediately without flashing old client');
  await view.flush();
  assert.equal(getCallsB, 1, 'simultaneous client and refreshKey swap must not double-fetch');

  // Bump refreshKey before readB1 resolves: readB2 wins and late readB1 is ignored.
  view.rerender({ ...baseProps, api: apiB, refreshKey: 'r3' });
  await view.flush();
  assert.equal(getCallsB, 2);

  readB2.resolve({ ok: true, snapshot: snapB });
  await view.flush();
  assert.deepEqual(renderedTitles(view.tree), ['客户端B建议']);

  readB1.resolve({ ok: true, snapshot: snapB3 });
  await view.flush();
  assert.deepEqual(renderedTitles(view.tree), ['客户端B建议'], 'superseded older getSnapshot must not overwrite newer snapshot');

  // Start client B's own prepare(), then resolve stale client A's prepare() mid-flight.
  startButtons(view.tree)[0].props.onClick();
  await view.flush();
  assert.equal(view.tree.props['aria-busy'], true);

  prepareA.resolve({
    ok: true,
    snapshot: snapA,
    draft: { prompt: '过期A草稿', taskId: 'task-a' },
  });
  await view.flush();
  assert.deepEqual(drafts, []);
  assert.equal(view.tree.props['aria-busy'], true, 'stale client finally must not unlock new client active prepare');

  // Complete client B's prepare().
  prepareB.resolve({
    ok: true,
    snapshot: snapB2,
    draft: { prompt: '有效B草稿', taskId: 'task-b' },
  });
  await view.flush();
  assert.deepEqual(drafts, [{ prompt: '有效B草稿', taskId: 'task-b' }]);
  assert.deepEqual(renderedTitles(view.tree), ['客户端B更新后']);
  assert.equal(view.tree.props['aria-busy'], false);

  // Unmount while a new prepare is in-flight must ignore late resolution and remove listeners.
  const prepareAfterUnmount = createDeferred();
  const apiC = {
    ...makeUnusedApi(),
    getSnapshot: async () => ({ ok: true, snapshot: snapB }),
    preparePlanning: () => prepareAfterUnmount.promise,
  };
  view.rerender({ ...baseProps, api: apiC, refreshKey: 'r4' });
  await view.flush();
  assert.equal(view.window.listenerCount('focus'), 1);

  startButtons(view.tree)[0].props.onClick();
  await view.flush();
  view.unmount();
  assert.equal(view.window.listenerCount('focus'), 0);

  prepareAfterUnmount.resolve({
    ok: true,
    snapshot: snapB2,
    draft: { prompt: '卸载后草稿', taskId: 'task-c' },
  });
  await view.flush();
  assert.equal(drafts.length, 1, 'unmounted component must not invoke onPrepare');
});


