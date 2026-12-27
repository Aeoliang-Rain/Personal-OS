/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const ROOT = path.resolve(__dirname, '..');

function createTsLoader(overrides = {}) {
  const cache = new Map();
  function resolveFile(baseDir, specifier) {
    let target;
    if (specifier.startsWith('@/')) {
      target = path.join(ROOT, specifier.slice(2));
    } else if (specifier.startsWith('.')) {
      target = path.resolve(baseDir, specifier);
    } else {
      return null;
    }
    if (fs.existsSync(target) && fs.statSync(target).isFile()) return target;
    for (const ext of ['.ts', '.tsx', '.js', '.cjs', '.mjs']) {
      if (fs.existsSync(target + ext)) return target + ext;
    }
    for (const indexFile of ['index.ts', 'index.tsx', 'index.js']) {
      const candidate = path.join(target, indexFile);
      if (fs.existsSync(candidate)) return candidate;
    }
    throw new Error(`Cannot resolve module ${specifier} from ${baseDir}`);
  }

  function load(filename) {
    const resolved = path.resolve(filename);
    if (cache.has(resolved)) return cache.get(resolved).exports;
    if (resolved.endsWith('.css')) {
      throw new Error(`Forbidden direct CSS import in Node test: ${resolved}`);
    }
    const loaded = { exports: {} };
    cache.set(resolved, loaded);
    const source = fs.readFileSync(resolved, 'utf8');
    const output = ts.transpileModule(source, {
      fileName: resolved,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText;
    const localRequire = (specifier) => {
      if (Object.hasOwn(overrides, specifier)) return overrides[specifier];
      if (!specifier.startsWith('.') && !specifier.startsWith('@/')) {
        return require(specifier);
      }
      const next = resolveFile(path.dirname(resolved), specifier);
      if (next.endsWith('.ts') || next.endsWith('.tsx')) return load(next);
      return require(next);
    };
    vm.runInThisContext(
      `(function(exports, require, module) {\n${output}\n})`,
      {
        filename: resolved,
      },
    )(loaded.exports, localRequire, loaded);
    return loaded.exports;
  }

  return load;
}

const load = createTsLoader();
const prefs = load(path.join(ROOT, 'modules/preferences/index.ts'));
const {
  MEMORY_PRESETS,
  summarizeMemoryImpact,
  diffPresetAgainstSnapshot,
  formatPreferencesMarkdown,
  createMemoryService,
  emptyMemorySnapshot,
  validateCreateMemory,
} = prefs;

const BASE_TIME = '2030-05-01T08:00:00.000Z';

function makeRecord(id, preference, extra = {}) {
  return Object.freeze({
    id,
    ...preference,
    source: 'user_confirmed',
    enabled: true,
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME,
    ...extra,
  });
}

function makeSnapshot(extra = {}) {
  return Object.freeze({
    schemaVersion: 1,
    generation: 'gen_synthetic_42',
    revision: 7,
    enabled: true,
    memories: Object.freeze([]),
    ...extra,
  });
}

function createInMemoryService(initial = emptyMemorySnapshot()) {
  let state = initial;
  let seq = 0;
  const store = {
    read: () => state,
    transact: (expected, change) => {
      if (
        state.generation !== expected.generation ||
        state.revision !== expected.revision
      ) {
        const err = new Error('VERSION_CONFLICT');
        err.code = 'VERSION_CONFLICT';
        throw err;
      }
      state = change(state);
      return state;
    },
  };
  return createMemoryService(store, {
    now: () => BASE_TIME,
    createId: () => `synthetic_mem_${++seq}`,
  });
}

// --- Interactive React harness for MemorySettings (no DOM dependency) ---
function createHookHarness() {
  let states = [];
  let refs = [];
  let memos = [];
  let effects = [];
  let cleanups = [];
  let stateIdx = 0;
  let refIdx = 0;
  let memoIdx = 0;
  let effectIdx = 0;
  let pendingEffects = [];

  function depsChanged(prev, next) {
    if (!prev || !next) return true;
    if (prev.length !== next.length) return true;
    return prev.some((value, index) => !Object.is(value, next[index]));
  }

  const reactShim = {
    ...React,
    useState(initial) {
      const idx = stateIdx++;
      if (!(idx in states)) {
        states[idx] = typeof initial === 'function' ? initial() : initial;
      }
      const setState = (next) => {
        states[idx] = typeof next === 'function' ? next(states[idx]) : next;
      };
      return [states[idx], setState];
    },
    useRef(initial) {
      const idx = refIdx++;
      if (!(idx in refs)) refs[idx] = { current: initial };
      return refs[idx];
    },
    useMemo(factory, deps) {
      const idx = memoIdx++;
      const existing = memos[idx];
      if (!existing || depsChanged(existing.deps, deps)) {
        const value = factory();
        memos[idx] = { value, deps };
        return value;
      }
      return existing.value;
    },
    useEffect(effect, deps) {
      const idx = effectIdx++;
      const existing = effects[idx];
      if (!existing || depsChanged(existing.deps, deps)) {
        effects[idx] = { deps };
        pendingEffects.push({ idx, effect });
      }
    },
  };

  function resetCursors() {
    stateIdx = 0;
    refIdx = 0;
    memoIdx = 0;
    effectIdx = 0;
    pendingEffects = [];
  }

  function runEffects() {
    const queue = pendingEffects;
    pendingEffects = [];
    for (const item of queue) {
      if (typeof cleanups[item.idx] === 'function') cleanups[item.idx]();
      cleanups[item.idx] = item.effect();
    }
  }

  function cleanupAll() {
    for (const fn of cleanups) {
      if (typeof fn === 'function') fn();
    }
    states = [];
    refs = [];
    memos = [];
    effects = [];
    cleanups = [];
  }

  return { reactShim, resetCursors, runEffects, cleanupAll };
}

function collectNodes(node, out = []) {
  if (
    node == null ||
    typeof node === 'boolean' ||
    typeof node === 'string' ||
    typeof node === 'number'
  ) {
    return out;
  }
  if (Array.isArray(node)) {
    for (const child of node) collectNodes(child, out);
    return out;
  }
  if (typeof node === 'object' && 'type' in node && 'props' in node) {
    if (typeof node.type === 'function') {
      collectNodes(node.type(node.props), out);
      return out;
    }
    out.push(node);
    collectNodes(node.props?.children, out);
  }
  return out;
}

function textContent(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textContent).join('');
  if (typeof node === 'object' && 'type' in node && 'props' in node) {
    if (typeof node.type === 'function') {
      return textContent(node.type(node.props));
    }
    return textContent(node.props?.children);
  }
  return '';
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

test('MEMORY_PRESETS provides 3 student presets passing validateCreateMemory and round-tripping through MemoryService', () => {
  assert.ok(Array.isArray(MEMORY_PRESETS));
  assert.equal(MEMORY_PRESETS.length, 3);
  assert.ok(Object.isFrozen(MEMORY_PRESETS));
  assert.deepEqual(
    MEMORY_PRESETS.map((preset) => preset.name),
    ['早起高效', '晚间深度', '轻松碎片'],
  );
  const ids = new Set(MEMORY_PRESETS.map((preset) => preset.id));
  assert.equal(ids.size, 3);

  for (const preset of MEMORY_PRESETS) {
    assert.ok(Object.isFrozen(preset));
    assert.ok(preset.tagline.length > 0);
    assert.ok(preset.description.length > 0);
    assert.equal(preset.items.length, 3);
    assert.deepEqual(
      preset.items.map((item) => item.key),
      [
        'preferred_planning_window',
        'preferred_focus_minutes',
        'response_detail',
      ],
    );
    const service = createInMemoryService();
    for (const item of preset.items) {
      const validated = validateCreateMemory(item);
      assert.equal(validated.source, 'user_confirmed');
      const snap = service.getSnapshot();
      const created = service.createMemory(item, {
        userConfirmed: true,
        expectedVersion: {
          generation: snap.generation,
          revision: snap.revision,
        },
      });
      assert.equal(created.key, item.key);
      assert.deepEqual(created.value, item.value);
    }
    assert.equal(service.listMemories().length, 3);
  }
});

test('summarizeMemoryImpact accurately summarizes empty, global-paused, item-paused, both-paused, and active snapshots', () => {
  const empty = emptyMemorySnapshot();
  const emptySummary = summarizeMemoryImpact(empty);
  assert.equal(emptySummary.globalEnabled, false);
  assert.equal(emptySummary.totalSlots, 3);
  assert.equal(emptySummary.configuredCount, 0);
  assert.equal(emptySummary.activeCount, 0);
  assert.equal(emptySummary.pausedCount, 0);
  assert.equal(emptySummary.missingCount, 3);
  assert.deepEqual(
    emptySummary.slots.map((slot) => slot.status),
    ['missing', 'missing', 'missing'],
  );
  assert.ok(Object.isFrozen(emptySummary));
  assert.ok(Object.isFrozen(emptySummary.slots));

  // Verify consumer scope descriptions are accurate and transparent
  const windowSlot = emptySummary.slots.find(
    (s) => s.key === 'preferred_planning_window',
  );
  const focusSlot = emptySummary.slots.find(
    (s) => s.key === 'preferred_focus_minutes',
  );
  const detailSlot = emptySummary.slots.find(
    (s) => s.key === 'response_detail',
  );
  assert.match(windowSlot.consumerScope, /规划时段/);
  assert.match(focusSlot.consumerScope, /暂不|参考/);
  assert.match(detailSlot.consumerScope, /详略|标准/);

  // Global switch off with 2 enabled records -> both paused due to global_disabled
  const globalOff = makeSnapshot({
    enabled: false,
    memories: Object.freeze([
      makeRecord('m1', MEMORY_PRESETS[0].items[0], { enabled: true }),
      makeRecord('m2', MEMORY_PRESETS[0].items[1], { enabled: false }),
    ]),
  });
  const globalOffSummary = summarizeMemoryImpact(globalOff);
  assert.equal(globalOffSummary.activeCount, 0);
  assert.equal(globalOffSummary.pausedCount, 2);
  assert.equal(globalOffSummary.missingCount, 1);
  assert.equal(globalOffSummary.slots[0].status, 'paused');
  assert.equal(globalOffSummary.slots[0].pauseReason, 'global_disabled');
  assert.equal(globalOffSummary.slots[1].status, 'paused');
  assert.equal(globalOffSummary.slots[1].pauseReason, 'both_disabled');
  assert.equal(globalOffSummary.slots[2].status, 'missing');
  assert.equal(globalOffSummary.slots[2].pauseReason, null);

  // Global switch on with 2 enabled + 1 disabled -> 2 active, 1 paused (item_disabled)
  const mixed = makeSnapshot({
    enabled: true,
    memories: Object.freeze([
      makeRecord('m1', MEMORY_PRESETS[0].items[0], { enabled: true }),
      makeRecord('m2', MEMORY_PRESETS[0].items[1], { enabled: false }),
      makeRecord('m3', MEMORY_PRESETS[0].items[2], { enabled: true }),
    ]),
  });
  const beforeJson = JSON.stringify(mixed);
  const mixedSummary = summarizeMemoryImpact(mixed);
  assert.equal(
    JSON.stringify(mixed),
    beforeJson,
    'summarizeMemoryImpact must not mutate snapshot',
  );
  assert.equal(mixedSummary.globalEnabled, true);
  assert.equal(mixedSummary.activeCount, 2);
  assert.equal(mixedSummary.pausedCount, 1);
  assert.equal(mixedSummary.missingCount, 0);
  assert.equal(mixedSummary.slots[0].status, 'active');
  assert.equal(
    mixedSummary.slots[0].currentValueText,
    '08:00–11:30 · 北京时间',
  );
  assert.equal(mixedSummary.slots[1].status, 'paused');
  assert.equal(mixedSummary.slots[1].pauseReason, 'item_disabled');
  assert.equal(mixedSummary.slots[1].currentValueText, '50 分钟');
  assert.equal(mixedSummary.slots[2].status, 'active');
  assert.equal(mixedSummary.slots[2].currentValueText, '简洁');

  // Invalid snapshot rejected
  assert.throws(
    () => summarizeMemoryImpact({ schemaVersion: 99 }),
    (error) => error.code === 'INVALID_INPUT',
  );
});

test('diffPresetAgainstSnapshot handles create, update, unchanged, and paused slots without mutating snapshot', () => {
  const morning = MEMORY_PRESETS[0];

  // 1. Empty snapshot -> all create
  const emptyDiff = diffPresetAgainstSnapshot(morning, emptyMemorySnapshot());
  assert.equal(emptyDiff.presetId, morning.id);
  assert.deepEqual(emptyDiff.counts, { create: 3, update: 0, unchanged: 0 });
  assert.equal(emptyDiff.hasChanges, true);
  assert.deepEqual(
    emptyDiff.items.map((item) => item.action),
    ['create', 'create', 'create'],
  );
  assert.ok(emptyDiff.items.every((item) => item.existingRecord === null));

  // 2. Mixed: unchanged (enabled match), update (value differs), create (missing)
  const mixedSnap = makeSnapshot({
    enabled: true,
    memories: Object.freeze([
      makeRecord('m_win', morning.items[0], { enabled: true }),
      makeRecord(
        'm_focus',
        {
          category: 'task_preference',
          key: 'preferred_focus_minutes',
          value: 30,
        },
        { enabled: true },
      ),
    ]),
  });
  const before = JSON.stringify(mixedSnap);
  const mixedDiff = diffPresetAgainstSnapshot(morning, mixedSnap);
  assert.equal(
    JSON.stringify(mixedSnap),
    before,
    'diffPresetAgainstSnapshot must not mutate snapshot',
  );
  assert.deepEqual(mixedDiff.counts, { create: 1, update: 1, unchanged: 1 });
  assert.equal(mixedDiff.hasChanges, true);
  assert.equal(mixedDiff.items[0].action, 'unchanged');
  assert.equal(mixedDiff.items[0].existingRecord.id, 'm_win');
  assert.equal(mixedDiff.items[0].valueChanged, false);
  assert.equal(mixedDiff.items[0].enabledChanged, false);
  assert.equal(mixedDiff.items[1].action, 'update');
  assert.equal(mixedDiff.items[1].existingRecord.id, 'm_focus');
  assert.equal(mixedDiff.items[1].valueChanged, true);
  assert.equal(mixedDiff.items[1].enabledChanged, false);
  assert.equal(mixedDiff.items[1].currentValueText, '30 分钟');
  assert.equal(mixedDiff.items[1].nextValueText, '50 分钟');
  assert.equal(mixedDiff.items[2].action, 'create');
  assert.equal(mixedDiff.items[2].existingRecord, null);

  // 3. Paused item slot with identical value -> MUST be 'update' (re-enable), NOT 'unchanged'
  const pausedItemSnap = makeSnapshot({
    enabled: true,
    memories: Object.freeze([
      makeRecord('m_win', morning.items[0], { enabled: false }),
      makeRecord(
        'm_focus',
        {
          category: 'task_preference',
          key: 'preferred_focus_minutes',
          value: 90,
        },
        { enabled: false },
      ),
      makeRecord('m_detail', morning.items[2], { enabled: true }),
    ]),
  });
  const pausedItemDiff = diffPresetAgainstSnapshot(morning, pausedItemSnap);
  assert.deepEqual(pausedItemDiff.counts, {
    create: 0,
    update: 2,
    unchanged: 1,
  });
  assert.equal(pausedItemDiff.items[0].action, 'update');
  assert.equal(pausedItemDiff.items[0].valueChanged, false);
  assert.equal(pausedItemDiff.items[0].enabledChanged, true);
  assert.equal(pausedItemDiff.items[0].currentEnabled, false);
  assert.equal(pausedItemDiff.items[0].nextEnabled, true);
  assert.equal(pausedItemDiff.items[1].action, 'update');
  assert.equal(pausedItemDiff.items[1].valueChanged, true);
  assert.equal(pausedItemDiff.items[1].enabledChanged, true);
  assert.equal(pausedItemDiff.items[2].action, 'unchanged');

  // 4. Global switch disabled with all 3 records matching & item-enabled -> unchanged + pausedByGlobal
  const globalPausedSnap = makeSnapshot({
    enabled: false,
    memories: Object.freeze([
      makeRecord('m_win', morning.items[0], { enabled: true }),
      makeRecord('m_focus', morning.items[1], { enabled: true }),
      makeRecord('m_detail', morning.items[2], { enabled: true }),
    ]),
  });
  const globalPausedDiff = diffPresetAgainstSnapshot(morning, globalPausedSnap);
  assert.deepEqual(globalPausedDiff.counts, {
    create: 0,
    update: 0,
    unchanged: 3,
  });
  assert.equal(globalPausedDiff.hasChanges, false);
  assert.equal(globalPausedDiff.globalEnabled, false);
  assert.ok(
    globalPausedDiff.items.every((item) => item.pausedByGlobal === true),
  );
  assert.ok(Object.isFrozen(globalPausedDiff));

  // 5. Malformed preset or duplicate slots rejected
  assert.throws(
    () => diffPresetAgainstSnapshot(null, emptyMemorySnapshot()),
    (error) => error.code === 'INVALID_INPUT',
  );
  assert.throws(
    () =>
      diffPresetAgainstSnapshot(
        {
          id: 'dup',
          name: '重复',
          tagline: 'dup',
          description: 'dup',
          items: [morning.items[0], morning.items[0]],
        },
        emptyMemorySnapshot(),
      ),
    (error) => error.code === 'INVALID_INPUT',
  );
});

test('formatPreferencesMarkdown outputs a clean, human-readable, strictly ID-free Markdown summary', () => {
  const emptyMd = formatPreferencesMarkdown(emptyMemorySnapshot());
  assert.match(emptyMd, /^# /);
  assert.match(emptyMd, /已关闭/);
  assert.match(emptyMd, /未配置/);

  const globalOffSnap = makeSnapshot({
    generation: 'secret_gen_off',
    revision: 55,
    enabled: false,
    memories: Object.freeze([
      makeRecord('rec_global_off', MEMORY_PRESETS[0].items[0], {
        enabled: true,
      }),
    ]),
  });
  const globalOffMd = formatPreferencesMarkdown(globalOffSnap);
  assert.match(globalOffMd, /Memory 总开关已关闭/);
  assert.equal(globalOffMd.includes('secret_gen_off'), false);
  assert.equal(globalOffMd.includes('rec_global_off'), false);

  const populated = makeSnapshot({
    generation: 'secret_generation_token_991',
    revision: 88,
    enabled: true,
    memories: Object.freeze([
      makeRecord('rec_internal_id_alpha', MEMORY_PRESETS[1].items[0], {
        enabled: true,
      }),
      makeRecord('rec_internal_id_beta', MEMORY_PRESETS[1].items[1], {
        enabled: false,
      }),
      makeRecord('rec_internal_id_gamma', MEMORY_PRESETS[1].items[2], {
        enabled: true,
      }),
    ]),
  });
  const before = JSON.stringify(populated);
  const md = formatPreferencesMarkdown(populated);
  assert.equal(JSON.stringify(populated), before);

  // Contains human-readable values and active/paused status
  assert.match(md, /19:00–22:30 · 北京时间/);
  assert.match(md, /60 分钟/);
  assert.match(md, /详细/);
  assert.match(md, /生效中/);
  assert.match(md, /已暂停/);
  assert.match(md, /规划时段/);

  // Strictly no internal IDs, generations, revisions, raw source tokens, or paths
  for (const forbidden of [
    'secret_generation_token_991',
    'rec_internal_id_alpha',
    'rec_internal_id_beta',
    'rec_internal_id_gamma',
    'revision',
    'generation',
    'schemaVersion',
    'user_confirmed',
    '88',
    '/home/',
    'C:\\',
  ]) {
    assert.equal(
      md.includes(forbidden),
      false,
      `Markdown must not expose "${forbidden}"`,
    );
  }
});

test('MemorySettings renders SSR cleanly without direct CSS imports', () => {
  const { MemorySettings } = load(
    path.join(ROOT, 'modules/preferences/MemorySettings.tsx'),
  );
  const html = renderToStaticMarkup(React.createElement(MemorySettings, {}));
  assert.match(html, /偏好记忆 · Memory/);
  assert.match(html, /请在支持偏好管理的桌面应用中使用/);
});

test('MemorySettings interactive flow: impact strip, preset diff preview, prefill without auto-save, explicit confirmation, and Markdown copy fallback', async () => {
  const harness = createHookHarness();
  const ButtonStub = (props) =>
    React.createElement('button', props, props.children);
  const InputStub = (props) => React.createElement('input', props);
  const SwitchStub = ({ onCheckedChange, checked, ...rest }) =>
    React.createElement('button', {
      type: 'button',
      role: 'switch',
      'aria-checked': checked,
      onClick: () => onCheckedChange?.(!checked),
      ...rest,
    });

  const interactiveLoad = createTsLoader({
    react: harness.reactShim,
    '@/components/ui/button': { Button: ButtonStub },
    '@/components/ui/input': { Input: InputStub },
    '@/components/ui/switch': { Switch: SwitchStub },
  });
  const { MemorySettings } = interactiveLoad(
    path.join(ROOT, 'modules/preferences/MemorySettings.tsx'),
  );

  // Seed a synthetic MemoryService with 1 paused task preference (value 45, enabled: false)
  const service = createInMemoryService();
  let seeded = service.getSnapshot();
  const existingTask = service.createMemory(
    {
      category: 'task_preference',
      key: 'preferred_focus_minutes',
      value: 45,
      source: 'user_confirmed',
      enabled: false,
    },
    {
      userConfirmed: true,
      expectedVersion: {
        generation: seeded.generation,
        revision: seeded.revision,
      },
    },
  );
  seeded = service.getSnapshot();
  service.setMemoryEnabled(true, {
    userConfirmed: true,
    expectedVersion: {
      generation: seeded.generation,
      revision: seeded.revision,
    },
  });

  const calls = {
    getSnapshot: 0,
    createMemory: 0,
    updateMemory: 0,
    deleteMemory: 0,
    disableMemory: 0,
    setMemoryEnabled: 0,
  };
  let lastWriteOptions = null;

  const api = {
    getSnapshot: async () => {
      calls.getSnapshot++;
      return { ok: true, snapshot: service.getSnapshot() };
    },
    createMemory: async (input, options) => {
      calls.createMemory++;
      lastWriteOptions = options;
      service.createMemory(input, options);
      return { ok: true, snapshot: service.getSnapshot() };
    },
    updateMemory: async (id, input, options) => {
      calls.updateMemory++;
      lastWriteOptions = options;
      service.updateMemory(id, input, options);
      return { ok: true, snapshot: service.getSnapshot() };
    },
    deleteMemory: async (id, options) => {
      calls.deleteMemory++;
      service.deleteMemory(id, options);
      return { ok: true, snapshot: service.getSnapshot() };
    },
    disableMemory: async (id, options) => {
      calls.disableMemory++;
      service.disableMemory(id, options);
      return { ok: true, snapshot: service.getSnapshot() };
    },
    setMemoryEnabled: async (enabled, options) => {
      calls.setMemoryEnabled++;
      service.setMemoryEnabled(enabled, options);
      return { ok: true, snapshot: service.getSnapshot() };
    },
  };

  function render() {
    harness.resetCursors();
    const tree = MemorySettings({ api });
    harness.runEffects();
    return tree;
  }

  try {
    // Mount & load initial snapshot
    render();
    await flushMicrotasks();
    let tree = render();
    assert.equal(calls.getSnapshot, 1);

    // Verify impact strip renders accurate active/paused/missing state
    let nodes = collectNodes(tree);
    const impactSection = nodes.find(
      (n) => n.type === 'section' && n.props['aria-label'] === '生效影响总览',
    );
    assert.ok(impactSection, 'Impact overview section should render');
    const impactText = textContent(impactSection);
    assert.match(impactText, /生效 0/);
    assert.match(impactText, /暂停 1/);
    assert.match(impactText, /未配置 2/);
    assert.match(impactText, /45 分钟/);

    // Verify existing <article> selector count is strictly preserved (only saved memories)
    const articles = nodes.filter((n) => n.type === 'article');
    assert.equal(
      articles.length,
      1,
      'Only saved preference records may use <article>',
    );

    // Verify preset selector renders all 3 templates and allows switching
    const presetSection = nodes.find(
      (n) => n.type === 'section' && n.props['aria-label'] === '方案模板预填',
    );
    assert.ok(presetSection, 'Preset selector section should render');
    const eveningButton = nodes.find(
      (n) => n.type === 'button' && textContent(n).includes('晚间深度'),
    );
    assert.ok(eveningButton, '晚间深度 preset button should exist');
    eveningButton.props.onClick();
    tree = render();
    nodes = collectNodes(tree);

    const eveningBtnAfter = nodes.find(
      (n) => n.type === 'button' && textContent(n).includes('晚间深度'),
    );
    assert.equal(eveningBtnAfter.props['aria-pressed'], true);
    const presetTextAfter = textContent(
      nodes.find(
        (n) => n.type === 'section' && n.props['aria-label'] === '方案模板预填',
      ),
    );
    assert.match(presetTextAfter, /19:00–22:30/);
    assert.match(presetTextAfter, /60 分钟/);
    assert.match(presetTextAfter, /详细/);

    // Prefill schedule_preference (create) -> populates draft WITHOUT calling any write API
    const prefillScheduleBtn = nodes.find(
      (n) =>
        n.type === 'button' &&
        n.props['aria-label'] === '将「晚间深度」的日程偏好预填到表单',
    );
    assert.ok(
      prefillScheduleBtn,
      'Prefill button for schedule_preference should render',
    );
    prefillScheduleBtn.props.onClick();
    tree = render();
    nodes = collectNodes(tree);

    // STRICT PRE-COMMIT BOUNDARY: zero write calls on prefill
    assert.equal(calls.createMemory, 0);
    assert.equal(calls.updateMemory, 0);
    assert.equal(calls.setMemoryEnabled, 0);

    const editorForm = nodes.find(
      (n) => n.type === 'form' && n.props['aria-label'] === '偏好编辑',
    );
    assert.ok(editorForm, 'Draft editor form should open upon prefill');
    const startInput = nodes.find(
      (n) => n.type === 'input' && n.props.id === 'memory-start',
    );
    const endInput = nodes.find(
      (n) => n.type === 'input' && n.props.id === 'memory-end',
    );
    assert.equal(startInput.props.value, '19:00');
    assert.equal(endInput.props.value, '22:30');
    assert.match(textContent(editorForm), /晚间深度/);
    assert.match(textContent(editorForm), /尚未保存/);

    // Explicit user confirmation submits createMemory with userConfirmed: true
    editorForm.props.onSubmit({ preventDefault() {} });
    await flushMicrotasks();
    tree = render();
    nodes = collectNodes(tree);
    assert.equal(calls.createMemory, 1);
    assert.equal(lastWriteOptions.userConfirmed, true);
    assert.equal(service.listMemories().length, 2);

    // Impact strip now reflects 1 active + 1 paused + 1 missing
    const impactAfterCreate = textContent(
      nodes.find(
        (n) => n.type === 'section' && n.props['aria-label'] === '生效影响总览',
      ),
    );
    assert.match(impactAfterCreate, /生效 1/);
    assert.match(impactAfterCreate, /暂停 1/);
    assert.match(impactAfterCreate, /未配置 1/);

    // Prefill paused task_preference (update) -> opens edit mode for existing record without auto-saving
    const prefillTaskBtn = nodes.find(
      (n) =>
        n.type === 'button' &&
        n.props['aria-label'] === '将「晚间深度」的任务偏好预填到表单',
    );
    assert.ok(
      prefillTaskBtn,
      'Prefill button for paused task_preference should render',
    );
    prefillTaskBtn.props.onClick();
    tree = render();
    nodes = collectNodes(tree);
    assert.equal(calls.updateMemory, 0, 'Prefill update must not auto-save');

    const editForm = nodes.find(
      (n) => n.type === 'form' && n.props['aria-label'] === '偏好编辑',
    );
    const minutesInput = nodes.find(
      (n) => n.type === 'input' && n.props.id === 'memory-minutes',
    );
    const enabledCheckbox = nodes.find(
      (n) => n.type === 'input' && n.props.type === 'checkbox',
    );
    assert.equal(minutesInput.props.value, '60');
    assert.equal(enabledCheckbox.props.checked, true);

    // Confirm update -> updates existing record and re-enables it
    editForm.props.onSubmit({ preventDefault() {} });
    await flushMicrotasks();
    tree = render();
    nodes = collectNodes(tree);
    assert.equal(calls.updateMemory, 1);
    assert.equal(lastWriteOptions.userConfirmed, true);
    const updatedTask = service.getMemory(existingTask.id);
    assert.equal(updatedTask.value, 60);
    assert.equal(updatedTask.enabled, true);

    // Saved schedule & task items now show disabled '已一致' buttons in 晚间深度 preset
    const unchangedScheduleBtn = nodes.find(
      (n) =>
        n.type === 'button' &&
        n.props['aria-label'] === '日程偏好与「晚间深度」已一致',
    );
    const unchangedTaskBtn = nodes.find(
      (n) =>
        n.type === 'button' &&
        n.props['aria-label'] === '任务偏好与「晚间深度」已一致',
    );
    assert.ok(
      unchangedScheduleBtn && unchangedScheduleBtn.props.disabled === true,
    );
    assert.ok(unchangedTaskBtn && unchangedTaskBtn.props.disabled === true);

    // Prefill interaction_preference then cancel -> zero extra writes and form closes
    const prefillDetailBtn = nodes.find(
      (n) =>
        n.type === 'button' &&
        n.props['aria-label'] === '将「晚间深度」的交互偏好预填到表单',
    );
    assert.ok(
      prefillDetailBtn,
      'Prefill button for interaction_preference should render',
    );
    prefillDetailBtn.props.onClick();
    tree = render();
    nodes = collectNodes(tree);
    const detailSelect = nodes.find(
      (n) => n.type === 'select' && n.props.id === 'memory-detail',
    );
    assert.equal(detailSelect.props.value, 'detailed');
    const prefillDisabledWhileEditing = nodes.find(
      (n) =>
        n.type === 'button' &&
        n.props['aria-label'] === '将「晚间深度」的交互偏好预填到表单',
    );
    assert.equal(
      prefillDisabledWhileEditing.props.disabled,
      true,
      'Prefill buttons stay disabled while editor is open',
    );
    const cancelEditBtn = nodes.find(
      (n) => n.type === 'button' && textContent(n) === '取消编辑',
    );
    cancelEditBtn.props.onClick();
    tree = render();
    nodes = collectNodes(tree);
    assert.equal(
      calls.createMemory,
      1,
      'Canceling prefill must not call createMemory',
    );
    assert.equal(service.listMemories().length, 2);

    // Test Markdown copy: 1) working clipboard, 2) clipboard rejection -> <textarea> fallback, 3) missing clipboard
    const originalNavigatorDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      'navigator',
    );
    try {
      let copiedText = '';
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: {
          clipboard: {
            writeText: async (value) => {
              copiedText = value;
            },
          },
        },
      });
      const copyBtn = nodes.find(
        (n) =>
          n.type === 'button' && textContent(n) === '复制偏好摘要 (Markdown)',
      );
      assert.ok(copyBtn, 'Copy Markdown button should render');
      await copyBtn.props.onClick();
      await flushMicrotasks();
      tree = render();
      nodes = collectNodes(tree);
      assert.equal(
        copiedText,
        formatPreferencesMarkdown(service.getSnapshot()),
      );
      assert.equal(copiedText.includes(existingTask.id), false);
      assert.equal(
        nodes.some((n) => n.type === 'textarea'),
        false,
        'No fallback textarea when clipboard succeeds',
      );

      // Simulate clipboard error -> fallback <textarea> appears gracefully
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: {
          clipboard: {
            writeText: async () => {
              throw new Error('Clipboard permission denied');
            },
          },
        },
      });
      const copyBtnAgain = nodes.find(
        (n) =>
          n.type === 'button' && textContent(n) === '复制偏好摘要 (Markdown)',
      );
      await copyBtnAgain.props.onClick();
      await flushMicrotasks();
      tree = render();
      nodes = collectNodes(tree);
      const fallbackArea = nodes.find(
        (n) =>
          n.type === 'textarea' &&
          n.props['aria-label'] === '偏好摘要 Markdown',
      );
      assert.ok(
        fallbackArea,
        'Fallback textarea should render when clipboard fails',
      );
      assert.equal(fallbackArea.props.readOnly, true);
      assert.equal(
        fallbackArea.props.value,
        formatPreferencesMarkdown(service.getSnapshot()),
      );
      assert.equal(fallbackArea.props.value.includes(existingTask.id), false);

      // Closing fallback hides textarea
      const closeFallbackBtn = nodes.find(
        (n) => n.type === 'button' && textContent(n) === '收起摘要',
      );
      assert.ok(closeFallbackBtn, 'Close fallback button should render');
      closeFallbackBtn.props.onClick();
      tree = render();
      nodes = collectNodes(tree);
      assert.equal(
        nodes.some((n) => n.type === 'textarea'),
        false,
      );

      // Missing navigator.clipboard entirely -> fallback <textarea> still opens cleanly
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: {},
      });
      const copyBtnNoClipboard = nodes.find(
        (n) =>
          n.type === 'button' && textContent(n) === '复制偏好摘要 (Markdown)',
      );
      await copyBtnNoClipboard.props.onClick();
      await flushMicrotasks();
      tree = render();
      nodes = collectNodes(tree);
      assert.ok(
        nodes.some(
          (n) =>
            n.type === 'textarea' &&
            n.props['aria-label'] === '偏好摘要 Markdown',
        ),
        'Fallback textarea should render when clipboard API is absent',
      );
    } finally {
      if (originalNavigatorDescriptor) {
        Object.defineProperty(
          globalThis,
          'navigator',
          originalNavigatorDescriptor,
        );
      } else {
        delete globalThis.navigator;
      }
    }
  } finally {
    harness.cleanupAll();
  }
});
