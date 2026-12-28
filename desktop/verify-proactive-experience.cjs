/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), vm = require('node:vm');
const { test } = require('node:test'), ts = require('typescript');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const modules = new Map();
function loadTs(filename) {
  if (modules.has(filename)) return modules.get(filename).exports;
  const loaded = { exports: {} }; modules.set(filename, loaded);
  const output = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInThisContext(`(function(exports,require,module){${output}\n})`, { filename })(loaded.exports, name => {
    if (!name.startsWith('.')) return require(name); const file = path.resolve(path.dirname(filename), name);
    return path.extname(file) ? require(file) : loadTs(`${file}.ts`);
  }, loaded); return loaded.exports;
}
const runtime = loadTs(path.join(__dirname, 'proactive-runtime.ts'));
const { selectSuggestions, displaySuggestionStatus } = loadTs(path.join(__dirname, '../lib/agent/proactive/experience/experience-presentation.ts'));
const { generateTaskRiskSuggestions } = loadTs(path.join(__dirname, '../lib/agent/proactive/task-risk/index.ts'));
const { generateDailyPlanningSuggestion } = loadTs(path.join(__dirname, '../lib/agent/proactive/daily-planning/index.ts'));
const checked = service => { const snapshot = service.getSnapshot(); return { userConfirmed: true, expectedVersion: { generation: snapshot.generation, revision: snapshot.revision } }; };
const task = deadline => ({ id: 't1', title: '复习半导体物理', status: 'inbox', dueAt: deadline, source: 'manual', estimatedMinutes: 30, remainingMinutes: 30, note: 'PRIVATE_NOTE' });
async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qishi-proactive-experience-'));
  const store = new PersonalOsStore(path.join(root, 'test.sqlite')); await store.open(path.join(root, 'absent.json'), { courses: [] });
  let clock = new Date().toISOString(), reads = 0, pending = false;
  const service = runtime.createSuggestionService(runtime.createSqliteSuggestionStore(store.db), { now: () => clock });
  const read = runtime.createProactiveFactReader(store.db);
  const experience = runtime.createProactiveExperience(service, (item, now) => { reads++; return read(item, now); }, () => pending, () => clock);
  t.after(() => { store.close(); assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir())); assert.ok(path.basename(root).startsWith('qishi-proactive-experience-')); fs.rmSync(root, { recursive: true, force: true }); });
  const enable = () => service.updatePolicy({ enabled: true, scenarios: { task_risk: true, daily_planning: true } }, checked(service));
  const seed = () => {
    const deadline = new Date(Date.parse(clock) + 12 * 3600000).toISOString(); store.savePatch({ tasks: [task(deadline)] }); enable();
    const identity = { type: 'task_risk', taskId: 't1' }, context = read(identity, clock).tasks;
    const generated = generateTaskRiskSuggestions(context, service, clock); assert.equal(generated.created.length, 1);
    return generated.created[0];
  };
  return { store, service, experience, read, enable, seed, clock: () => clock, setClock: value => { clock = value; }, reads: () => reads, pending: value => { pending = value; } };
}
test('empty management remains disabled and does not initialize storage or read business data', async t => {
  const f = await fixture(t); const snapshot = f.experience.getSnapshot(); assert.equal(snapshot.policy.enabled, false); assert.deepEqual(snapshot.suggestions, []); assert.equal(f.reads(), 0);
  assert.equal(f.store.db.prepare('SELECT value FROM documents WHERE key=?').get(runtime.SUGGESTION_DOCUMENT_KEY), undefined);
});
test('created suggestion is visible with type, description, time and mapped status', async t => {
  const f = await fixture(t), item = f.seed(); assert.deepEqual(selectSuggestions(f.service.getSnapshot(), false, f.clock()), [item]);
  assert.equal(displaySuggestionStatus(item, f.clock()), 'new'); assert.equal(item.type, 'task_risk'); assert.ok(item.title && item.description && item.createdAt);
});
test('ignore hides active item, keeps history and durable dedupe', async t => {
  const f = await fixture(t), item = f.seed(); f.experience.ignore(item.id, checked(f.service));
  assert.equal(selectSuggestions(f.service.getSnapshot(), false, f.clock()).length, 0); assert.equal(selectSuggestions(f.service.getSnapshot(), true, f.clock())[0].status, 'dismissed');
  const output = generateTaskRiskSuggestions(f.read(item, f.clock()).tasks, f.service, f.clock()); assert.equal(output.created.length, 0);
});
test('snooze persists intent, waits for existing cooldown, refresh restores same ID only', async t => {
  const f = await fixture(t), item = f.seed(); f.service.updatePolicy({ cooldownMinutes: 60 }, checked(f.service));
  f.experience.snooze(item.id, new Date(Date.parse(f.clock()) + 30 * 60000).toISOString(), checked(f.service));
  assert.equal(f.service.getSuggestion(item.id).status, 'snoozed'); assert.equal(selectSuggestions(f.service.getSnapshot(), false, f.clock()).length, 0);
  f.setClock(new Date(Date.parse(f.clock()) + 31 * 60000).toISOString()); f.experience.refresh(checked(f.service)); assert.equal(f.service.getSuggestion(item.id).status, 'snoozed');
  f.setClock(new Date(Date.parse(f.clock()) + 30 * 60000).toISOString()); f.experience.refresh(checked(f.service)); assert.equal(f.service.getSuggestion(item.id).status, 'new'); assert.equal(f.service.listSuggestions().length, 1);
});
test('global and scenario disable hide suggestions and deny facts/handoff', async t => {
  for (const patch of [{ enabled: false }, { scenarios: { task_risk: false } }]) {
    const f = await fixture(t), item = f.seed(); f.experience.updatePolicy(patch, checked(f.service)); const reads = f.reads();
    assert.equal(selectSuggestions(f.service.getSnapshot(), false, f.clock()).length, 0);
    assert.throws(() => f.experience.preparePlanning(item.id, checked(f.service)), error => error.code === 'POLICY_DISABLED'); assert.equal(f.reads(), reads);
  }
});
test('a deferred suggestion whose Task is completed expires during explicit refresh', async t => {
  const f = await fixture(t), item = f.seed(); f.service.updatePolicy({ cooldownMinutes: 0 }, checked(f.service));
  f.experience.snooze(item.id, new Date(Date.parse(f.clock()) + 60000).toISOString(), checked(f.service));
  f.store.savePatch({ tasks: [{ ...task(item.deadline), status: 'done' }] }); f.setClock(new Date(Date.parse(f.clock()) + 120000).toISOString());
  f.experience.refresh(checked(f.service)); assert.equal(f.service.getSuggestion(item.id).status, 'expired'); assert.equal(f.service.listSuggestions().length, 1);
});
test('Policy changing during the fresh read cannot accept or hand off the old suggestion', async t => {
  const f = await fixture(t), item = f.seed();
  const raced = runtime.createProactiveExperience(f.service, (record, clock) => {
    const facts = f.read(record, clock); f.service.updatePolicy({ enabled: false }, checked(f.service)); return facts;
  }, () => false, f.clock);
  assert.throws(() => raced.preparePlanning(item.id, checked(f.service)), error => error.code === 'VERSION_CONFLICT');
  assert.equal(f.service.getSuggestion(item.id).status, 'new'); assert.equal(f.service.getPolicy().enabled, false);
});
test('start re-reads narrow facts and prepares current title with reliable ID, without a plan', async t => {
  const f = await fixture(t), item = f.seed(); f.store.savePatch({ tasks: [{ ...task(item.deadline), title: '更新后的目标' }] });
  const result = f.experience.preparePlanning(item.id, checked(f.service)); assert.equal(f.reads(), 1); assert.equal(result.draft.taskId, 't1'); assert.match(result.draft.prompt, /更新后的目标/);
  assert.equal(result.snapshot.suggestions[0].status, 'accepted'); assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM plan_proposals').get().n, 0);
  assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM calendar_blocks').get().n, 0);
});
test('deleted, completed, linked and changed-deadline tasks cannot enter planning', async t => {
  for (const change of ['deleted', 'completed', 'linked', 'deadline']) {
    const f = await fixture(t), item = f.seed();
    if (change === 'deleted') f.store.savePatch({ tasks: [] });
    if (change === 'completed') f.store.savePatch({ tasks: [{ ...task(item.deadline), status: 'done' }] });
    if (change === 'deadline') f.store.savePatch({ tasks: [task(new Date(Date.parse(item.deadline) + 60000).toISOString())] });
    if (change === 'linked') f.store.savePatch({ events: [{ id: 'e1', taskId: 't1', title: '安排', date: '2030-01-01', startTime: '10:00', endTime: '10:30' }] });
    assert.throws(() => f.experience.preparePlanning(item.id, checked(f.service)), error => error.code === 'INVALID_TRANSITION'); assert.equal(f.service.getSuggestion(item.id).status, 'expired');
  }
});
test('pending proposal and stale confirmations stop before a business read', async t => {
  const f = await fixture(t), item = f.seed(), prior = checked(f.service); f.pending(true);
  assert.throws(() => f.experience.preparePlanning(item.id, prior), error => error.code === 'INVALID_TRANSITION'); assert.equal(f.reads(), 0);
  f.pending(false); f.experience.updatePolicy({ scenarios: { daily_planning: false } }, checked(f.service));
  assert.throws(() => f.experience.preparePlanning(item.id, prior), error => error.code === 'VERSION_CONFLICT'); assert.equal(f.reads(), 0);
});
test('UI policy cannot expand Goal Review or override cooldown; unconfirmed writes fail', async t => {
  const f = await fixture(t); for (const patch of [{ scenarios: { goal_review: true } }, { cooldownMinutes: 0 }]) assert.throws(() => f.experience.updatePolicy(patch, checked(f.service)), error => error.code === 'INVALID_INPUT');
  assert.throws(() => f.experience.updatePolicy({ enabled: true }, { ...checked(f.service), userConfirmed: false }), error => error.code === 'CONFIRMATION_REQUIRED'); assert.equal(f.reads(), 0);
});
test('Daily handoff rechecks current-day facts, passes no invented Task identity', async t => {
  const f = await fixture(t); f.enable(); f.store.savePatch({ tasks: [task(null)] });
  const context = f.read({ type: 'daily_planning' }, f.clock()); const { created } = generateDailyPlanningSuggestion(context, f.service, f.clock()); assert.ok(created);
  const result = f.experience.preparePlanning(created.id, checked(f.service)); assert.equal(result.draft.taskId, null); assert.match(result.draft.prompt, /今天/); assert.equal(f.reads(), 1);
});
test('Calendar-only invitation includes course and travel facts without reading private fields', async t => {
  const f = await fixture(t); f.enable(); const date = new Date(Date.parse(f.clock()) + 8 * 3600000).toISOString().slice(0, 10);
  f.store.savePatch({ events: [{ id: 'travel', title: 'PRIVATE_EVENT', note: 'PRIVATE_NOTE', kind: 'travel', date, startTime: '09:00', endTime: '10:00' }] });
  const facts = f.read({ type: 'daily_planning' }, f.clock()); assert.equal(facts.calendar.events[0].title, ''); assert.doesNotMatch(JSON.stringify(facts), /PRIVATE/);
  assert.ok(generateDailyPlanningSuggestion(facts, f.service, f.clock()).created);
});
test('time expiry is visible immediately and explicit refresh persists expired without reviving', async t => {
  const f = await fixture(t), item = f.seed(); f.setClock(item.expiresAt); assert.equal(displaySuggestionStatus(item, f.clock()), 'expired');
  f.experience.refresh(checked(f.service)); assert.equal(f.service.getSuggestion(item.id).status, 'expired'); assert.equal(f.reads(), 0);
});
test('read failure or accepted-write failure cannot claim handoff success', async t => {
  const f = await fixture(t), item = f.seed(); const failing = runtime.createProactiveExperience(f.service, () => { throw new Error('READ_FAILED'); }, () => false, f.clock);
  assert.throws(() => failing.preparePlanning(item.id, checked(f.service)), /READ_FAILED/); assert.equal(f.service.getSuggestion(item.id).status, 'new');
  f.store.db.exec("CREATE TRIGGER reject_suggestion BEFORE UPDATE ON documents WHEN NEW.key='proactiveSuggestions' BEGIN SELECT RAISE(FAIL,'test'); END;");
  assert.throws(() => f.experience.preparePlanning(item.id, checked(f.service))); assert.equal(f.service.getSuggestion(item.id).status, 'new');
});
test('experience manages only its document; no Chat, Memory, business revisions or schema changes', async t => {
  const f = await fixture(t), item = f.seed(); const readRows = () => f.store.db.prepare('SELECT name,sql FROM sqlite_master WHERE type=\'table\' ORDER BY name').all().map(({ name, sql }) => ({ name, sql, rows: name === 'documents' ? f.store.db.prepare('SELECT * FROM documents WHERE key<>?').all(runtime.SUGGESTION_DOCUMENT_KEY) : f.store.db.prepare(`SELECT * FROM "${name}"`).all() }));
  const before = readRows(); f.experience.preparePlanning(item.id, checked(f.service)); assert.deepEqual(readRows(), before);
});
test('production experience contains no detector generation, timers, Planner or UI imports', () => {
  const file = fs.readFileSync(path.join(__dirname, '../modules/suggestions/experience/experience-service.ts'), 'utf8');
  assert.doesNotMatch(file, /generateTaskRiskSuggestions|generateDailyPlanningSuggestion|runPlanningAgent|setTimeout\(|setInterval\(|from ['"][^'"]*(?:planner|memory|character|components)/);
});

const suggestionCenterSource = fs.readFileSync(path.join(__dirname, '../modules/suggestions/SuggestionCenter.tsx'), 'utf8');
const suggestionCenterCode = ts.transpileModule(suggestionCenterSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

function mountSuggestionCenter(initialProps) {
  const hooks = [];
  const pendingEffects = [];
  let cursor = 0;
  let currentProps = initialProps;
  let tree = null;
  let mounted = true;
  let renderQueued = false;
  let postUnmountStateUpdates = 0;

  const sameDeps = (a, b) => Boolean(a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index])));
  function scheduleRender() {
    if (!mounted) { postUnmountStateUpdates++; return; }
    if (renderQueued) return;
    renderQueued = true;
    queueMicrotask(() => {
      renderQueued = false;
      if (mounted) render();
    });
  }

  const react = {
    useMemo(factory, deps) {
      const index = cursor++;
      const slot = hooks[index];
      if (!slot || !sameDeps(slot.deps, deps)) hooks[index] = { value: factory(), deps };
      return hooks[index].value;
    },
    useState(initial) {
      const index = cursor++;
      if (!(index in hooks)) hooks[index] = { value: typeof initial === 'function' ? initial() : initial };
      const slot = hooks[index];
      return [slot.value, next => {
        if (!mounted) { postUnmountStateUpdates++; return; }
        const value = typeof next === 'function' ? next(slot.value) : next;
        if (!Object.is(value, slot.value)) {
          slot.value = value;
          scheduleRender();
        }
      }];
    },
    useRef(initial) {
      const index = cursor++;
      if (!(index in hooks)) hooks[index] = { current: initial };
      return hooks[index];
    },
    useEffect(effect, deps) {
      const index = cursor++;
      const prev = hooks[index];
      if (!prev || !deps || !sameDeps(prev.deps, deps)) {
        pendingEffects.push({ index, effect, deps, prevCleanup: prev?.cleanup });
      }
    },
  };

  const centerDir = path.join(__dirname, '../modules/suggestions');
  const loaded = { exports: {} };
  vm.runInThisContext(`(function(exports,require,module){${suggestionCenterCode}\n})`, {
    filename: path.join(centerDir, 'SuggestionCenter.tsx'),
  })(loaded.exports, name => {
    if (name === 'react') return react;
    if (name === 'react/jsx-runtime') return { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: 'Fragment' };
    if (name === '@/components/ui/button') return { Button: 'Button' };
    if (name === './ProactiveSettings') return { ProactiveSettings: 'ProactiveSettings' };
    if (name === './SuggestionInsights') return { SuggestionInsights: 'SuggestionInsights' };
    if (name.startsWith('.')) {
      const file = path.resolve(centerDir, name);
      return path.extname(file) ? require(file) : loadTs(`${file}.ts`);
    }
    return require(name);
  }, loaded);

  const { SuggestionCenter } = loaded.exports;
  function render() {
    cursor = 0;
    pendingEffects.length = 0;
    tree = SuggestionCenter(currentProps);
    for (const entry of pendingEffects.splice(0)) {
      entry.prevCleanup?.();
      const cleanup = entry.effect();
      hooks[entry.index] = { deps: entry.deps, cleanup };
    }
  }
  render();

  return {
    tree: () => tree,
    rerender(nextProps) { currentProps = nextProps; render(); },
    async flush() {
      for (let i = 0; i < 12; i++) await new Promise(resolve => setImmediate(resolve));
    },
    unmount() {
      mounted = false;
      for (const slot of hooks) slot?.cleanup?.();
    },
    postUnmountStateUpdates: () => postUnmountStateUpdates,
  };
}

function walkTree(node, match, result = []) {
  if (!node || typeof node !== 'object') return result;
  if (Array.isArray(node)) { for (const child of node) walkTree(child, match, result); return result; }
  if (match(node)) result.push(node);
  if (node.props && 'children' in node.props) walkTree(node.props.children, match, result);
  return result;
}
function textOf(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return node.props && 'children' in node.props ? textOf(node.props.children) : '';
}
const findArticles = root => walkTree(root, node => node.type === 'article');
const findButton = (root, label) => walkTree(root, node => (node.type === 'Button' || node.type === 'button') && textOf(node) === label)[0];
const findAlert = root => { const node = walkTree(root, item => item.props?.role === 'alert')[0]; return node ? textOf(node) : ''; };
const findNotice = root => { const node = walkTree(root, item => item.type === 'output')[0]; return node ? textOf(node) : ''; };
const findSnoozeForm = root => walkTree(root, node => node.type === 'form' && node.props?.['aria-label'] === '稍后处理设置')[0] ?? null;
const findSettings = root => walkTree(root, node => node.type === 'ProactiveSettings')[0] ?? null;

function wrapExperienceAsDesktopApi(experience, checkSuggestions) {
  const wrap = fn => async (...args) => {
    try {
      const value = await fn(...args);
      return { ok: true, snapshot: value?.snapshot ?? value, ...(value?.draft ? { draft: value.draft } : {}), ...(value?.check ? { check: value.check } : {}) };
    } catch (error) {
      return { ok: false, error: { code: error.code || 'STORAGE_ERROR', message: error.message } };
    }
  };
  return {
    getSnapshot: wrap(() => experience.getSnapshot()),
    refresh: wrap(options => experience.refresh(options)),
    checkSuggestions: wrap(options => checkSuggestions ? checkSuggestions(options) : { snapshot: experience.getSnapshot() }),
    updatePolicy: wrap((patch, options) => experience.updatePolicy(patch, options)),
    ignore: wrap((id, options) => experience.ignore(id, options)),
    snooze: wrap((id, until, options) => experience.snooze(id, until, options)),
    preparePlanning: wrap((id, options) => experience.preparePlanning(id, options)),
  };
}

function syntheticSnapshot({ revision = 5, enabled = true, s1Status = 'new', s2Status = 'new' } = {}) {
  const createdAt = '2026-01-01T00:00:00.000Z';
  const updatedAt = '2026-01-01T01:00:00.000Z';
  const snoozedUntil = '2029-12-31T00:00:00.000Z';
  const expiresAt = '2030-01-04T00:00:00.000Z';
  const s1Snooze = s1Status === 'snoozed' ? snoozedUntil : null;
  const s2Snooze = s2Status === 'snoozed' ? snoozedUntil : null;
  const s1 = {
    id: 's1', type: 'task_risk', topicKey: 'task:t1', episodeKey: 'due:2030-01-04',
    title: '建议 S1', description: '任务 1 即将截止', status: s1Status,
    createdAt, updatedAt, expiresAt, snoozedUntil: s1Snooze,
  };
  const s2 = {
    id: 's2', type: 'task_risk', topicKey: 'task:t2', episodeKey: 'due:2030-01-05',
    title: '建议 S2', description: '任务 2 即将截止', status: s2Status,
    createdAt, updatedAt, expiresAt, snoozedUntil: s2Snooze,
  };
  return {
    schemaVersion: 1, generation: 'gen-1', revision, lastMutationAt: updatedAt,
    policy: { enabled, scenarios: { task_risk: true, daily_planning: true, goal_review: false }, cooldownMinutes: 1440 },
    suggestions: [s1, s2],
    ledger: [
      { type: s1.type, topicKey: s1.topicKey, episodeKey: s1.episodeKey, suggestionId: s1.id, status: s1.status, lastActivityAt: updatedAt, snoozedUntil: s1Snooze, deletedAt: null },
      { type: s2.type, topicKey: s2.topicKey, episodeKey: s2.episodeKey, suggestionId: s2.id, status: s2.status, lastActivityAt: updatedAt, snoozedUntil: s2Snooze, deletedAt: null },
    ],
  };
}

test('SuggestionCenter resyncs revision 5 -> 6 after preparePlanning INVALID_TRANSITION so immediate S2 action succeeds', async () => {
  let current = syntheticSnapshot({ revision: 5, s1Status: 'new', s2Status: 'new' });
  const ignoreCalls = [];
  const api = {
    getSnapshot: async () => ({ ok: true, snapshot: current }),
    refresh: async () => ({ ok: true, snapshot: current }),
    checkSuggestions: async () => ({ ok: true, snapshot: current }),
    updatePolicy: async () => ({ ok: true, snapshot: current }),
    snooze: async () => ({ ok: true, snapshot: current }),
    preparePlanning: async (id, options) => {
      assert.equal(id, 's1');
      assert.equal(options.expectedVersion.revision, 5);
      // Backend marks S1 expired and bumps revision 5 -> 6 before rethrowing INVALID_TRANSITION.
      current = syntheticSnapshot({ revision: 6, s1Status: 'expired', s2Status: 'new' });
      return { ok: false, error: { code: 'INVALID_TRANSITION', message: '任务已完成、已安排或截止已变化；此建议已不适用。' } };
    },
    ignore: async (id, options) => {
      ignoreCalls.push({ id, revision: options.expectedVersion.revision });
      if (options.expectedVersion.revision !== current.revision) {
        return { ok: false, error: { code: 'VERSION_CONFLICT', message: '建议或授权已变化，请重新载入后核对。' } };
      }
      current = syntheticSnapshot({ revision: current.revision + 1, s1Status: 'expired', s2Status: 'dismissed' });
      return { ok: true, snapshot: current };
    },
  };

  const view = mountSuggestionCenter({ api, onPrepare: () => {} });
  await view.flush();
  assert.deepEqual(findArticles(view.tree()).map(node => node.props['aria-label']), ['建议 S1', '建议 S2']);

  findButton(findArticles(view.tree())[0], '开始处理').props.onClick();
  await view.flush();

  assert.equal(findAlert(view.tree()), '任务已完成、已安排或截止已变化；此建议已不适用。');
  assert.deepEqual(findArticles(view.tree()).map(node => node.props['aria-label']), ['建议 S2']);

  findButton(findArticles(view.tree())[0], '忽略').props.onClick();
  await view.flush();

  assert.deepEqual(ignoreCalls, [{ id: 's2', revision: 6 }]);
  assert.equal(findAlert(view.tree()), '');
  assert.equal(findNotice(view.tree()), '已忽略，本周期不会重新生成。');
  assert.deepEqual(findArticles(view.tree()), []);
  view.unmount();
});

test('SuggestionCenter recovers from real SQLite preparePlanning INVALID_TRANSITION and immediately starts S2', async t => {
  const f = await fixture(t);
  const deadline1 = new Date(Date.parse(f.clock()) + 12 * 3600000).toISOString();
  const deadline2 = new Date(Date.parse(f.clock()) + 18 * 3600000).toISOString();
  const t1 = { ...task(deadline1), id: 't1', title: '任务一' };
  const t2 = { ...task(deadline2), id: 't2', title: '任务二' };
  f.store.savePatch({ tasks: [t1, t2] });
  f.enable();
  const created1 = generateTaskRiskSuggestions(f.read({ type: 'task_risk', taskId: 't1' }, f.clock()).tasks, f.service, f.clock());
  const created2 = generateTaskRiskSuggestions(f.read({ type: 'task_risk', taskId: 't2' }, f.clock()).tasks, f.service, f.clock());
  assert.equal(created1.created.length, 1);
  assert.equal(created2.created.length, 1);
  const revBefore = f.service.getSnapshot().revision;

  const drafts = [];
  const view = mountSuggestionCenter({ api: wrapExperienceAsDesktopApi(f.experience), onPrepare: draft => drafts.push(draft) });
  await view.flush();
  assert.equal(findArticles(view.tree()).length, 2);

  // Task 1 completes externally before clicking "开始处理" on S1.
  f.store.savePatch({ tasks: [{ ...t1, status: 'done' }, t2] });
  const s1Article = findArticles(view.tree()).find(node => textOf(node).includes('任务一'));
  findButton(s1Article, '开始处理').props.onClick();
  await view.flush();

  assert.equal(f.service.getSnapshot().revision, revBefore + 1);
  assert.equal(findAlert(view.tree()), '任务已完成、已安排或截止已变化；此建议已不适用。');
  assert.equal(findArticles(view.tree()).length, 1);

  // Immediately start S2 without manually clicking "重新载入".
  findButton(findArticles(view.tree())[0], '开始处理').props.onClick();
  await view.flush();

  assert.equal(findAlert(view.tree()), '');
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].taskId, 't2');
  assert.equal(f.service.getSnapshot().revision, revBefore + 2);
  view.unmount();
});

test('SuggestionCenter preserves original error when best-effort resync getSnapshot fails and holds lock while resyncing', async () => {
  let current = syntheticSnapshot({ revision: 5, s1Status: 'new', s2Status: 'new' });
  let snapshotCall = 0;
  let resolveDeferredSnapshot;
  let ignoreCalls = 0;

  const apiFailRefresh = {
    getSnapshot: async () => {
      snapshotCall++;
      if (snapshotCall === 1) return { ok: true, snapshot: current };
      return { ok: false, error: { code: 'STORAGE_ERROR', message: 'SNAPSHOT_READ_FAILED' } };
    },
    refresh: async () => ({ ok: true, snapshot: current }),
    checkSuggestions: async () => ({ ok: true, snapshot: current }),
    updatePolicy: async () => ({ ok: true, snapshot: current }),
    ignore: async () => ({ ok: true, snapshot: current }),
    snooze: async () => ({ ok: true, snapshot: current }),
    preparePlanning: async () => ({ ok: false, error: { code: 'INVALID_TRANSITION', message: '原始失败原因' } }),
  };

  const failedView = mountSuggestionCenter({ api: apiFailRefresh, onPrepare: () => {} });
  await failedView.flush();
  findButton(findArticles(failedView.tree())[0], '开始处理').props.onClick();
  await failedView.flush();
  assert.equal(findAlert(failedView.tree()), '原始失败原因');
  assert.equal(failedView.tree().props['aria-busy'], false);
  failedView.unmount();

  let lockSnapshotCalls = 0;
  const apiDeferredRefresh = {
    getSnapshot: () => {
      lockSnapshotCalls++;
      if (lockSnapshotCalls === 1) return Promise.resolve({ ok: true, snapshot: current });
      return new Promise(resolve => { resolveDeferredSnapshot = resolve; });
    },
    refresh: async () => ({ ok: true, snapshot: current }),
    checkSuggestions: async () => ({ ok: true, snapshot: current }),
    updatePolicy: async () => ({ ok: true, snapshot: current }),
    snooze: async () => ({ ok: true, snapshot: current }),
    preparePlanning: async () => {
      current = syntheticSnapshot({ revision: 6, s1Status: 'expired', s2Status: 'new' });
      return { ok: false, error: { code: 'INVALID_TRANSITION', message: '已失效' } };
    },
    ignore: async (_id, options) => {
      ignoreCalls++;
      assert.equal(options.expectedVersion.revision, 6);
      current = syntheticSnapshot({ revision: 7, s1Status: 'expired', s2Status: 'dismissed' });
      return { ok: true, snapshot: current };
    },
  };

  const lockedView = mountSuggestionCenter({ api: apiDeferredRefresh, onPrepare: () => {} });
  await lockedView.flush();
  const s2IgnoreBefore = findButton(findArticles(lockedView.tree())[1], '忽略').props.onClick;
  findButton(findArticles(lockedView.tree())[0], '开始处理').props.onClick();
  await lockedView.flush();

  assert.equal(lockSnapshotCalls, 2);
  assert.equal(lockedView.tree().props['aria-busy'], true);
  // Attempting an action while catch-block resync is in flight must be blocked by lock.current.
  s2IgnoreBefore();
  await lockedView.flush();
  assert.equal(ignoreCalls, 0);

  resolveDeferredSnapshot({ ok: true, snapshot: current });
  await lockedView.flush();
  assert.equal(lockedView.tree().props['aria-busy'], false);
  findButton(findArticles(lockedView.tree())[0], '忽略').props.onClick();
  await lockedView.flush();
  assert.equal(ignoreCalls, 1);
  lockedView.unmount();
});

test('SuggestionCenter clears stale snooze target on resync while preserving still-new snooze target', async () => {
  let current = syntheticSnapshot({ revision: 5, s1Status: 'new', s2Status: 'new' });
  const snoozeRevisions = [];
  const api = {
    getSnapshot: async () => ({ ok: true, snapshot: current }),
    refresh: async () => ({ ok: true, snapshot: current }),
    checkSuggestions: async () => ({ ok: true, snapshot: current }),
    updatePolicy: async () => ({ ok: true, snapshot: current }),
    ignore: async () => ({ ok: true, snapshot: current }),
    snooze: async (id, _until, options) => {
      snoozeRevisions.push({ id, revision: options.expectedVersion.revision });
      current = syntheticSnapshot({ revision: current.revision + 1, s1Status: 'expired', s2Status: 'snoozed' });
      return { ok: true, snapshot: current };
    },
    preparePlanning: async () => {
      current = syntheticSnapshot({ revision: current.revision + 1, s1Status: 'expired', s2Status: 'new' });
      return { ok: false, error: { code: 'INVALID_TRANSITION', message: '任务已完成' } };
    },
  };

  // Case A: snooze form open for S1 -> S1 expires during preparePlanning -> snooze form closes.
  const viewA = mountSuggestionCenter({ api, onPrepare: () => {} });
  await viewA.flush();
  findButton(findArticles(viewA.tree())[0], '稍后提醒').props.onClick();
  await viewA.flush();
  assert.ok(findSnoozeForm(viewA.tree()));
  findButton(findArticles(viewA.tree())[0], '开始处理').props.onClick();
  await viewA.flush();
  assert.equal(findSnoozeForm(viewA.tree()), null);
  viewA.unmount();

  // Case B: snooze form open for S2 -> S1 expires during preparePlanning -> snooze form stays open for S2 and submits with revision 6.
  current = syntheticSnapshot({ revision: 5, s1Status: 'new', s2Status: 'new' });
  const viewB = mountSuggestionCenter({ api, onPrepare: () => {} });
  await viewB.flush();
  findButton(findArticles(viewB.tree())[1], '稍后提醒').props.onClick();
  await viewB.flush();
  assert.ok(findSnoozeForm(viewB.tree()));
  findButton(findArticles(viewB.tree())[0], '开始处理').props.onClick();
  await viewB.flush();
  const form = findSnoozeForm(viewB.tree());
  assert.ok(form);
  form.props.onSubmit({ preventDefault() {} });
  await viewB.flush();
  assert.deepEqual(snoozeRevisions, [{ id: 's2', revision: 6 }]);
  assert.equal(findAlert(viewB.tree()), '');
  assert.equal(findNotice(viewB.tree()), '稍后意愿已保存；不会发送系统通知。');
  assert.equal(findSnoozeForm(viewB.tree()), null);
  viewB.unmount();
});

test('SuggestionCenter skips state updates when unmounted during failed run or catch resync', async () => {
  const current = syntheticSnapshot({ revision: 5 });
  let snapshotCall = 0;
  let resolveDeferred;
  const api = {
    getSnapshot: () => {
      snapshotCall++;
      if (snapshotCall === 1) return Promise.resolve({ ok: true, snapshot: current });
      return new Promise(resolve => { resolveDeferred = resolve; });
    },
    refresh: async () => ({ ok: true, snapshot: current }),
    checkSuggestions: async () => ({ ok: true, snapshot: current }),
    updatePolicy: async () => ({ ok: true, snapshot: current }),
    ignore: async () => ({ ok: true, snapshot: current }),
    snooze: async () => ({ ok: true, snapshot: current }),
    preparePlanning: async () => ({ ok: false, error: { code: 'INVALID_TRANSITION', message: '已失效' } }),
  };

  const view = mountSuggestionCenter({ api, onPrepare: () => {} });
  await view.flush();
  findButton(findArticles(view.tree())[0], '开始处理').props.onClick();
  await view.flush();
  assert.equal(snapshotCall, 2);
  view.unmount();
  resolveDeferred({ ok: true, snapshot: syntheticSnapshot({ revision: 6, s1Status: 'expired' }) });
  await view.flush();
  assert.equal(view.postUnmountStateUpdates(), 0);
});

test('SuggestionCenter resets paused after successful updatePolicy and preserves pause warning when disable fails', async () => {
  let current = syntheticSnapshot({ revision: 5, enabled: true });
  let mode = 'succeed';
  const policyRevisions = [];
  const api = {
    getSnapshot: async () => ({ ok: true, snapshot: current }),
    refresh: async () => ({ ok: true, snapshot: current }),
    checkSuggestions: async () => ({ ok: true, snapshot: current }),
    ignore: async () => ({ ok: true, snapshot: current }),
    snooze: async () => ({ ok: true, snapshot: current }),
    preparePlanning: async () => ({ ok: true, snapshot: current }),
    updatePolicy: async (patch, options) => {
      policyRevisions.push({ patch, revision: options.expectedVersion.revision });
      if (mode === 'conflict-still-enabled') {
        current = syntheticSnapshot({ revision: 6, enabled: true });
        return { ok: false, error: { code: 'VERSION_CONFLICT', message: '建议或授权已变化，请重新载入后核对。' } };
      }
      if (mode === 'conflict-already-disabled') {
        current = syntheticSnapshot({ revision: current.revision + 1, enabled: false });
        return { ok: false, error: { code: 'VERSION_CONFLICT', message: '建议或授权已变化，请重新载入后核对。' } };
      }
      if (mode === 'fail-enable') {
        return { ok: false, error: { code: 'CLOCK_ROLLBACK', message: '请核对系统时间后重新载入。' } };
      }
      current = syntheticSnapshot({ revision: current.revision + 1, enabled: patch.enabled ?? current.policy.enabled });
      return { ok: true, snapshot: current };
    },
  };

  const view = mountSuggestionCenter({ api, settingsOnly: true });
  await view.flush();

  // Failed disable keeps pause warning and resyncs revision 5 -> 6 so immediate retry succeeds.
  mode = 'conflict-still-enabled';
  findSettings(view.tree()).props.onChange({ enabled: false });
  await view.flush();
  assert.match(findAlert(view.tree()), /建议或授权已变化，请重新载入后核对。/);
  assert.match(findAlert(view.tree()), /本次已停止显示建议；关闭设置尚未确认保存，请重试。/);

  mode = 'succeed';
  findSettings(view.tree()).props.onChange({ enabled: false });
  await view.flush();
  assert.equal(policyRevisions[1].revision, 6);
  assert.equal(findAlert(view.tree()), '');
  assert.equal(findNotice(view.tree()), '主动辅助已关闭，记录已保留。');

  // Re-enable failure after a confirmed disable must NOT append the stale unconfirmed-disable warning.
  mode = 'fail-enable';
  findSettings(view.tree()).props.onChange({ enabled: true });
  await view.flush();
  assert.equal(findAlert(view.tree()), '请核对系统时间后重新载入。');

  // Re-enable succeeds and does not leave paused stuck true when viewing suggestions.
  mode = 'succeed';
  findSettings(view.tree()).props.onChange({ enabled: true });
  await view.flush();
  view.rerender({ api, settingsOnly: false, onPrepare: () => {} });
  assert.deepEqual(findArticles(view.tree()).map(node => node.props['aria-label']), ['建议 S1', '建议 S2']);

  // External disable causing VERSION_CONFLICT resyncs to enabled: false and clears paused warning.
  view.rerender({ api, settingsOnly: true });
  mode = 'conflict-already-disabled';
  findSettings(view.tree()).props.onChange({ enabled: false });
  await view.flush();
  assert.equal(findAlert(view.tree()), '建议或授权已变化，请重新载入后核对。');
  assert.equal(findSettings(view.tree()).props.policy.enabled, false);
  view.unmount();
});

test('updatePolicy rejects non-object inputs with SuggestionError INVALID_INPUT instead of TypeError', async t => {
  const f = await fixture(t);
  for (const bad of [null, undefined, [], 'bad', 42, { scenarios: null }, { scenarios: [] }]) {
    assert.throws(
      () => f.experience.updatePolicy(bad, checked(f.service)),
      error => error instanceof runtime.SuggestionError && error.code === 'INVALID_INPUT',
    );
  }
  assert.equal(f.reads(), 0);
});
test('refresh skips legacy and goal_review snoozed records without aborting later valid snoozed wakeups', async t => {
  const f = await fixture(t);
  f.service.updatePolicy({ enabled: true, cooldownMinutes: 0, scenarios: { task_risk: true, daily_planning: true, goal_review: true } }, checked(f.service));
  const shortExpiry = new Date(Date.parse(f.clock()) + 6 * 3600000).toISOString();
  const snoozeUntil = new Date(Date.parse(f.clock()) + 60000).toISOString();
  const goal = f.service.createSuggestion({ type: 'goal_review', topicKey: 'goal-review:g1', episodeKey: 'ep1', title: '目标复盘', description: '旧复盘', expiresAt: shortExpiry }, { expectedVersion: checked(f.service).expectedVersion });
  const legacyRisk = f.service.createSuggestion({ type: 'task_risk', topicKey: 'legacy-risk', episodeKey: 'ep1', title: '旧任务风险', description: '缺少依据', expiresAt: shortExpiry }, { expectedVersion: checked(f.service).expectedVersion });
  const legacyDaily = f.service.createSuggestion({ type: 'daily_planning', topicKey: 'legacy-daily', episodeKey: 'ep1', title: '旧每日邀请', description: '缺少依据', expiresAt: shortExpiry }, { expectedVersion: checked(f.service).expectedVersion });
  const deadline = new Date(Date.parse(f.clock()) + 12 * 3600000).toISOString();
  f.store.savePatch({ tasks: [task(deadline)] });
  const generated = generateTaskRiskSuggestions(f.read({ type: 'task_risk', taskId: 't1' }, f.clock()).tasks, f.service, f.clock());
  assert.equal(generated.created.length, 1);
  const valid = generated.created[0];
  for (const record of [goal, legacyRisk, legacyDaily, valid]) f.experience.snooze(record.id, snoozeUntil, checked(f.service));
  f.setClock(new Date(Date.parse(f.clock()) + 120000).toISOString());
  const readsBefore = f.reads();
  f.experience.refresh(checked(f.service));
  assert.equal(f.service.getSuggestion(valid.id).status, 'new');
  assert.equal(f.service.getSuggestion(goal.id).status, 'snoozed');
  assert.equal(f.service.getSuggestion(legacyRisk.id).status, 'snoozed');
  assert.equal(f.service.getSuggestion(legacyDaily.id).status, 'snoozed');
  assert.equal(f.reads() - readsBefore, 1);
  f.setClock(shortExpiry);
  f.experience.refresh(checked(f.service));
  assert.equal(f.service.getSuggestion(goal.id).status, 'expired');
  assert.equal(f.service.getSuggestion(legacyRisk.id).status, 'expired');
  assert.equal(f.service.getSuggestion(legacyDaily.id).status, 'expired');
  assert.equal(f.service.getSuggestion(valid.id).status, 'new');
});
test('refresh isolates per-item INVALID_INPUT context failures while propagating unexpected read errors', async t => {
  const f = await fixture(t);
  f.setClock('2030-05-01T02:00:00.000Z');
  f.service.updatePolicy({ enabled: true, cooldownMinutes: 0, scenarios: { task_risk: true, daily_planning: true } }, checked(f.service));
  const deadline = new Date(Date.parse(f.clock()) + 12 * 3600000).toISOString();
  f.store.savePatch({ tasks: [task(deadline)] });
  const { created: daily } = generateDailyPlanningSuggestion(f.read({ type: 'daily_planning' }, f.clock()), f.service, f.clock());
  assert.ok(daily);
  const risk = generateTaskRiskSuggestions(f.read({ type: 'task_risk', taskId: 't1' }, f.clock()).tasks, f.service, f.clock()).created[0];
  assert.ok(risk);
  const snoozeUntil = new Date(Date.parse(f.clock()) + 60000).toISOString();
  f.experience.snooze(daily.id, snoozeUntil, checked(f.service));
  f.experience.snooze(risk.id, snoozeUntil, checked(f.service));
  f.store.db.prepare("DELETE FROM documents WHERE key='courses'").run();
  f.setClock(new Date(Date.parse(f.clock()) + 120000).toISOString());
  f.experience.refresh(checked(f.service));
  assert.equal(f.service.getSuggestion(daily.id).status, 'snoozed');
  assert.equal(f.service.getSuggestion(risk.id).status, 'new');
  const nextSnooze = new Date(Date.parse(f.clock()) + 60000).toISOString();
  f.experience.snooze(risk.id, nextSnooze, checked(f.service));
  f.setClock(new Date(Date.parse(f.clock()) + 120000).toISOString());
  const failing = runtime.createProactiveExperience(f.service, () => { throw new Error('READ_FAILED'); }, () => false, f.clock);
  assert.throws(() => failing.refresh(checked(f.service)), /READ_FAILED/);
  assert.equal(f.service.getSuggestion(risk.id).status, 'snoozed');
});
test('refresh under a moving clock crossing expiresAt during draft or write expires r1 cleanly and wakes r2', async t => {
  const makeTwo = async () => {
    const f = await fixture(t);
    f.setClock('2030-05-01T02:00:00.000Z');
    f.service.updatePolicy({ enabled: true, cooldownMinutes: 0, scenarios: { task_risk: true, daily_planning: false } }, checked(f.service));
    const d1 = new Date(Date.parse(f.clock()) + 10 * 60000).toISOString();
    const d2 = new Date(Date.parse(f.clock()) + 12 * 3600000).toISOString();
    f.store.savePatch({ tasks: [{ ...task(d1), id: 't1', title: '任务一' }, { ...task(d2), id: 't2', title: '任务二' }] });
    const r1 = generateTaskRiskSuggestions(f.read({ type: 'task_risk', taskId: 't1' }, f.clock()).tasks, f.service, f.clock()).created[0];
    const r2 = generateTaskRiskSuggestions(f.read({ type: 'task_risk', taskId: 't2' }, f.clock()).tasks, f.service, f.clock()).created[0];
    assert.ok(r1 && r2);
    const snoozeUntil = new Date(Date.parse(f.clock()) + 60000).toISOString();
    f.experience.snooze(r1.id, snoozeUntil, checked(f.service));
    f.experience.snooze(r2.id, snoozeUntil, checked(f.service));
    f.setClock(new Date(Date.parse(f.clock()) + 2 * 60000).toISOString());
    return { f, r1, r2 };
  };
  {
    const { f, r1, r2 } = await makeTwo();
    const movingDuringDraft = runtime.createProactiveExperience(f.service, (record, at) => {
      const facts = f.read(record, at);
      if (record.id === r1.id) f.setClock(r1.expiresAt);
      return facts;
    }, () => false, f.clock);
    movingDuringDraft.refresh(checked(f.service));
    assert.equal(f.service.getSuggestion(r1.id).status, 'expired');
    assert.equal(f.service.getSuggestion(r2.id).status, 'new');
  }
  {
    const { f, r1, r2 } = await makeTwo();
    const racedService = Object.freeze({
      ...f.service,
      updateSuggestionStatus: (id, input, options) => {
        if (id === r1.id && input.status === 'new') f.setClock(r1.expiresAt);
        return f.service.updateSuggestionStatus(id, input, options);
      },
    });
    const movingDuringWrite = runtime.createProactiveExperience(racedService, f.read, () => false, f.clock);
    movingDuringWrite.refresh(checked(f.service));
    assert.equal(f.service.getSuggestion(r1.id).status, 'expired');
    assert.equal(f.service.getSuggestion(r2.id).status, 'new');
  }
  {
    const f = await fixture(t);
    f.setClock('2030-05-01T02:00:00.000Z');
    f.service.updatePolicy({ enabled: true, cooldownMinutes: 0, scenarios: { task_risk: true, daily_planning: false } }, checked(f.service));
    const d1 = new Date(Date.parse(f.clock()) + 12 * 3600000).toISOString();
    const d2 = new Date(Date.parse(f.clock()) + 10 * 60000).toISOString();
    f.store.savePatch({ tasks: [{ ...task(d1), id: 't1', title: '较晚任务' }] });
    const r1 = generateTaskRiskSuggestions(f.read({ type: 'task_risk', taskId: 't1' }, f.clock()).tasks, f.service, f.clock()).created[0];
    f.store.savePatch({ tasks: [{ ...task(d1), id: 't1', title: '较晚任务' }, { ...task(d2), id: 't2', title: '临近任务' }] });
    const r2 = generateTaskRiskSuggestions(f.read({ type: 'task_risk', taskId: 't2' }, f.clock()).tasks, f.service, f.clock()).created[0];
    const snoozeUntil = new Date(Date.parse(f.clock()) + 60000).toISOString();
    f.experience.snooze(r1.id, snoozeUntil, checked(f.service));
    f.experience.snooze(r2.id, snoozeUntil, checked(f.service));
    f.setClock(new Date(Date.parse(f.clock()) + 2 * 60000).toISOString());
    let r2Reads = 0;
    const movingBeforeSecond = runtime.createProactiveExperience(f.service, (record, at) => {
      if (record.id === r2.id) r2Reads++;
      const facts = f.read(record, at);
      if (record.id === r1.id) f.setClock(r2.expiresAt);
      return facts;
    }, () => false, f.clock);
    movingBeforeSecond.refresh(checked(f.service));
    assert.equal(f.service.getSuggestion(r1.id).status, 'new');
    assert.equal(f.service.getSuggestion(r2.id).status, 'expired');
    assert.equal(r2Reads, 0);
  }
});
