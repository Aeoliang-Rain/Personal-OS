const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const { PersonalOsStore } = require('./personal-os-store.cjs');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function flushMicrotasks(turns = 12) {
  let chain = Promise.resolve();
  for (let i = 0; i < turns; i += 1) chain = chain.then(() => {});
  return chain;
}

function createFocusTimerHarness() {
  const root = path.resolve(__dirname, '..');
  const slots = [];
  let hookIndex = 0;
  let rendering = false;
  let dirty = false;
  let renderFn = null;
  let currentResult = null;
  const layoutQueue = [];
  const passiveQueue = [];
  const storeCleanups = new Set();

  let timerSeq = 0;
  const intervals = new Map();
  const timeouts = new Map();
  const listeners = new Map();

  const mockWindow = {
    setInterval(fn) {
      const id = ++timerSeq;
      intervals.set(id, fn);
      return id;
    },
    clearInterval(id) {
      intervals.delete(id);
    },
    setTimeout(fn) {
      const id = ++timerSeq;
      timeouts.set(id, fn);
      return id;
    },
    clearTimeout(id) {
      timeouts.delete(id);
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
  };

  function depsChanged(prev, next) {
    if (!next || !prev || prev.length !== next.length) return true;
    for (let i = 0; i < next.length; i += 1) {
      if (!Object.is(prev[i], next[i])) return true;
    }
    return false;
  }

  function flushEffects(queue) {
    while (queue.length > 0) {
      const item = queue.shift();
      item.slot.cleanup?.();
      item.slot.deps = item.deps;
      const cleanup = item.fn();
      item.slot.cleanup = typeof cleanup === 'function' ? cleanup : undefined;
    }
  }

  function scheduleRender() {
    if (!renderFn) return;
    if (rendering) {
      dirty = true;
      return;
    }
    do {
      dirty = false;
      rendering = true;
      try {
        hookIndex = 0;
        currentResult = renderFn();
      } finally {
        rendering = false;
      }
      flushEffects(layoutQueue);
      flushEffects(passiveQueue);
    } while (dirty);
  }

  const reactStub = {
    useState(initial) {
      const index = hookIndex++;
      if (!(index in slots)) {
        slots[index] = {
          kind: 'state',
          value: typeof initial === 'function' ? initial() : initial,
        };
      }
      const slot = slots[index];
      const setState = (next) => {
        const value = typeof next === 'function' ? next(slot.value) : next;
        if (!Object.is(value, slot.value)) {
          slot.value = value;
          scheduleRender();
        }
      };
      return [slot.value, setState];
    },
    useRef(initial) {
      const index = hookIndex++;
      if (!(index in slots)) slots[index] = { kind: 'ref', current: initial };
      return slots[index];
    },
    useEffect(fn, deps) {
      const index = hookIndex++;
      const slot = slots[index] || (slots[index] = { kind: 'effect', deps: undefined, cleanup: undefined, mounted: false });
      if (!slot.mounted || depsChanged(slot.deps, deps)) {
        slot.mounted = true;
        passiveQueue.push({ slot, fn, deps });
      }
    },
    useLayoutEffect(fn, deps) {
      const index = hookIndex++;
      const slot = slots[index] || (slots[index] = { kind: 'layout', deps: undefined, cleanup: undefined, mounted: false });
      if (!slot.mounted || depsChanged(slot.deps, deps)) {
        slot.mounted = true;
        layoutQueue.push({ slot, fn, deps });
      }
    },
    useSyncExternalStore(subscribe, getSnapshot) {
      const index = hookIndex++;
      const slot = slots[index] || (slots[index] = { kind: 'store', subscribe: null, unsubscribe: null });
      if (slot.subscribe !== subscribe) {
        if (slot.unsubscribe) {
          slot.unsubscribe();
          storeCleanups.delete(slot.unsubscribe);
        }
        slot.subscribe = subscribe;
        const unsubscribe = subscribe(() => scheduleRender());
        slot.unsubscribe = unsubscribe;
        storeCleanups.add(unsubscribe);
      }
      return getSnapshot();
    },
    useCallback(fn) {
      return fn;
    },
  };

  const makeEl = (type) => (props) => ({ type, props });
  const jsxRuntime = {
    jsx: (type, props) => ({ type, props }),
    jsxs: (type, props) => ({ type, props }),
    Fragment: 'Fragment',
  };

  const moduleCache = new Map();
  function resolveTsFile(fromDir, specifier) {
    const base = path.resolve(fromDir, specifier);
    for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    }
    throw new Error(`Cannot resolve ${specifier} from ${fromDir}`);
  }

  function loadModule(filename) {
    if (moduleCache.has(filename)) return moduleCache.get(filename);
    const exports = {};
    moduleCache.set(filename, exports);
    const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText;

    const scope = {
      exports,
      window: mockWindow,
      performance: { now: () => 0 },
      console,
      Promise,
      Object,
      Array,
      Set,
      Map,
      Error,
      Math,
      Number,
      String,
      require(specifier) {
        if (specifier === 'react') return reactStub;
        if (specifier === 'react/jsx-runtime') return jsxRuntime;
        if (specifier === 'lucide-react') {
          return { Pause: makeEl('Pause'), Play: makeEl('Play'), RotateCcw: makeEl('RotateCcw'), TimerReset: makeEl('TimerReset') };
        }
        if (specifier.endsWith('/components/ui/dialog')) {
          return {
            DialogContent: makeEl('DialogContent'),
            DialogHeader: makeEl('DialogHeader'),
            DialogTitle: makeEl('DialogTitle'),
            DialogDescription: makeEl('DialogDescription'),
          };
        }
        if (specifier.endsWith('/components/ui/button')) {
          return { Button: makeEl('Button') };
        }
        if (specifier === '../calendar') {
          const safety = loadModule(path.join(root, 'modules/calendar/schedule-safety.ts'));
          return { remainingSeconds: safety.remainingSeconds };
        }
        if (specifier.startsWith('.')) {
          return loadModule(resolveTsFile(path.dirname(filename), specifier));
        }
        return require(specifier);
      },
    };
    vm.runInNewContext(source, scope, { filename });
    return exports;
  }

  const focusTimerModule = loadModule(path.join(root, 'modules/focus-review/focus-timer.tsx'));

  return {
    mount(fn) {
      renderFn = () => fn(focusTimerModule);
      scheduleRender();
    },
    get current() {
      return currentResult;
    },
    FocusTimerDialog: focusTimerModule.FocusTimerDialog,
    tickIntervals() {
      for (const fn of Array.from(intervals.values())) fn();
    },
    flushTimeouts() {
      while (timeouts.size > 0) {
        const entries = Array.from(timeouts.entries());
        timeouts.clear();
        for (const [, fn] of entries) fn();
      }
    },
    unmount() {
      for (const slot of slots) slot.cleanup?.();
      for (const unsubscribe of storeCleanups) unsubscribe();
      storeCleanups.clear();
      intervals.clear();
      timeouts.clear();
      listeners.clear();
    },
  };
}

function collectNodes(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) collectNodes(item, predicate, out);
    return out;
  }
  if (predicate(node)) out.push(node);
  if (node.props && 'children' in node.props) collectNodes(node.props.children, predicate, out);
  return out;
}

async function withTempStore(run) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'xike-focus-timer-'));
  const oldPath = path.join(dir, 'qishi-state.json');
  const dbPath = path.join(dir, 'qishi-personal-os.sqlite');
  let store;
  try {
    store = await new PersonalOsStore(dbPath).open(oldPath, {});
    await run(store);
  } finally {
    store?.close();
    assert(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep), 'Unsafe cleanup');
    await fsp.rm(dir, { recursive: true, force: true });
  }
}

test('rejected finish retains session handle and recovers via Start retry without permanent lockout', async () => {
  await withTempStore(async (store) => {
    const harness = createFocusTimerHarness();
    const notices = [];
    const commands = [];
    let nowMs = 0;
    let failFinishOnce = true;

    const desktop = {
      recordActivity: async (command) => {
        commands.push(command);
        if (command.type === 'finish' && failFinishOnce) {
          failFinishOnce = false;
          throw new Error('SQLITE_BUSY: database is locked');
        }
        return store.recordSession(command, new Date(Date.UTC(2026, 8, 24, 2, 0, 0) + nowMs));
      },
      notify: async () => ({ ok: true }),
    };

    try {
      harness.mount(({ useFocusTimer }) => useFocusTimer(desktop, undefined, (msg) => notices.push(msg), () => nowMs));

      await harness.current.togglePomodoro();
      assert.equal(harness.current.pomodoroRunning, true);
      const firstSessionId = store.listModels().activitySessions[0].id;
      assert.equal(store.listModels().activitySessions[0].status, 'running');

      // Advance clock to countdown completion and flush timers/microtasks.
      nowMs += 25 * 60 * 1000;
      harness.tickIntervals();
      harness.flushTimeouts();
      await flushMicrotasks();

      assert.equal(harness.current.pomodoroRunning, false);
      assert.equal(harness.current.pomodoroSeconds, 0);
      assert.equal(notices.at(-1), '专注已结束，但执行记录保存失败');
      assert.equal(store.listModels().activitySessions[0].status, 'running', 'transient finish failure leaves session running in SQLite');

      // Clicking Start must finish the pending session first, then start a new one cleanly.
      await harness.current.togglePomodoro();
      assert.equal(harness.current.pomodoroRunning, true, 'retry via Start must recover instead of locking out');
      assert.equal(notices.some((msg) => msg.includes('已有正在进行的专注')), false, `unexpected lockout notice: ${JSON.stringify(notices)}`);

      const sessions = store.listModels().activitySessions;
      assert.equal(sessions.length, 2);
      assert.equal(sessions.find((item) => item.id === firstSessionId).status, 'completed');
      assert.equal(sessions.filter((item) => item.status === 'running').length, 1);
      assert.deepEqual(commands.map((cmd) => cmd.type), ['start', 'finish', 'finish', 'start']);
    } finally {
      harness.unmount();
    }
  });
});

test('rejected finish retains session handle and recovers via Reset/preset cancel without permanent lockout', async () => {
  await withTempStore(async (store) => {
    const harness = createFocusTimerHarness();
    const notices = [];
    const commands = [];
    let nowMs = 0;
    let failFinishOnce = true;

    const desktop = {
      recordActivity: async (command) => {
        commands.push(command);
        if (command.type === 'finish' && failFinishOnce) {
          failFinishOnce = false;
          throw new Error('SQLITE_BUSY: database is locked');
        }
        return store.recordSession(command, new Date(Date.UTC(2026, 8, 24, 2, 0, 0) + nowMs));
      },
      notify: async () => ({ ok: true }),
    };

    try {
      harness.mount(({ useFocusTimer }) => useFocusTimer(desktop, undefined, (msg) => notices.push(msg), () => nowMs));

      await harness.current.togglePomodoro();
      const firstSessionId = store.listModels().activitySessions[0].id;

      nowMs += 25 * 60 * 1000;
      harness.tickIntervals();
      harness.flushTimeouts();
      await flushMicrotasks();

      assert.equal(harness.current.pomodoroRunning, false);
      assert.equal(store.listModels().activitySessions[0].status, 'running');

      // Reset / preset switch must cancel the retained session in SQLite.
      await harness.current.choosePomodoroMinutes(45);
      assert.equal(harness.current.pomodoroRunning, false);
      assert.equal(harness.current.pomodoroMinutes, 45);
      assert.equal(harness.current.pomodoroSeconds, 45 * 60);
      assert.equal(store.listModels().activitySessions.find((item) => item.id === firstSessionId).status, 'cancelled');

      // Starting a new focus session must succeed with zero lockout.
      await harness.current.togglePomodoro();
      assert.equal(harness.current.pomodoroRunning, true);
      assert.equal(notices.some((msg) => msg.includes('已有正在进行的专注')), false);
      assert.equal(store.listModels().activitySessions.filter((item) => item.status === 'running').length, 1);
      assert.deepEqual(commands.map((cmd) => cmd.type), ['start', 'finish', 'cancel', 'start']);
    } finally {
      harness.unmount();
    }
  });
});

test('double-clicking Start sends only one start IPC and exposes busy disabled state', async () => {
  await withTempStore(async (store) => {
    const harness = createFocusTimerHarness();
    const notices = [];
    const commands = [];
    const startGate = deferred();
    const nowMs = 0;

    const desktop = {
      recordActivity: async (command) => {
        commands.push(command);
        if (command.type === 'start') await startGate.promise;
        return store.recordSession(command, new Date(Date.UTC(2026, 8, 24, 2, 0, 0) + nowMs));
      },
      notify: async () => ({ ok: true }),
    };

    try {
      harness.mount(({ useFocusTimer }) => useFocusTimer(desktop, undefined, (msg) => notices.push(msg), () => nowMs));

      const first = harness.current.togglePomodoro();
      const second = harness.current.togglePomodoro();

      assert.equal(commands.length, 1, 'double-click Start must send only 1 start IPC');
      assert.equal(harness.current.busy, true, 'busy must be true while start IPC is in-flight');

      const tree = harness.FocusTimerDialog(harness.current);
      const interactiveButtons = collectNodes(tree, (node) => node.type === 'button' || (typeof node.type === 'function' && node.props?.onClick));
      assert.equal(interactiveButtons.length, 6, 'dialog has Enter Short Break + 3 preset buttons + Reset + Start/Pause');
      for (const btn of interactiveButtons) {
        assert.equal(btn.props.disabled, true, 'all timer controls must be disabled while busy');
      }

      startGate.resolve();
      await Promise.all([first, second]);

      assert.equal(commands.length, 1);
      assert.equal(harness.current.busy, false);
      assert.equal(harness.current.pomodoroRunning, true);
      assert.equal(notices.length, 0);
      assert.equal(store.listModels().activitySessions.filter((item) => item.status === 'running').length, 1);
    } finally {
      harness.unmount();
    }
  });
});

test('Reset or preset switch while start is in-flight cancels the late-resolved session cleanly', async () => {
  await withTempStore(async (store) => {
    const harness = createFocusTimerHarness();
    const notices = [];
    const commands = [];
    const runningObservations = [];
    const startGate = deferred();
    const nowMs = 0;

    const desktop = {
      recordActivity: async (command) => {
        commands.push(command);
        if (command.type === 'start') await startGate.promise;
        return store.recordSession(command, new Date(Date.UTC(2026, 8, 24, 2, 0, 0) + nowMs));
      },
      notify: async () => ({ ok: true }),
    };

    try {
      harness.mount(({ useFocusTimer }) => {
        const value = useFocusTimer(desktop, undefined, (msg) => notices.push(msg), () => nowMs);
        runningObservations.push(value.pomodoroRunning);
        return value;
      });

      const startPromise = harness.current.togglePomodoro();
      const resetPromise = harness.current.choosePomodoroMinutes(45);

      startGate.resolve();
      await Promise.all([startPromise, resetPromise]);

      assert.deepEqual(commands.map((cmd) => cmd.type), ['start', 'cancel']);
      assert.equal(runningObservations.includes(true), false, 'late start must never flip pomodoroRunning to true after reset');
      assert.equal(harness.current.pomodoroRunning, false);
      assert.equal(harness.current.pomodoroMinutes, 45);
      assert.equal(harness.current.pomodoroSeconds, 45 * 60);
      assert.equal(harness.current.busy, false);
      assert.equal(store.listModels().activitySessions.length, 1);
      assert.equal(store.listModels().activitySessions[0].status, 'cancelled');

      // Next Start must succeed cleanly with no orphan running session.
      await harness.current.togglePomodoro();
      assert.equal(harness.current.pomodoroRunning, true);
      assert.equal(harness.current.pomodoroSeconds, 45 * 60);
      assert.equal(notices.length, 0);
      assert.equal(store.listModels().activitySessions.filter((item) => item.status === 'running').length, 1);
    } finally {
      harness.unmount();
    }
  });
});

test('failed cancel after superseded start retains session handle and recovers via Start without state error', async () => {
  await withTempStore(async (store) => {
    const harness = createFocusTimerHarness();
    const notices = [];
    const commands = [];
    const startGate = deferred();
    let failCancelOnce = true;
    const nowMs = 0;

    const desktop = {
      recordActivity: async (command) => {
        commands.push(command);
        if (command.type === 'start') await startGate.promise;
        if (command.type === 'cancel' && failCancelOnce) {
          failCancelOnce = false;
          throw new Error('SQLITE_BUSY: database is locked');
        }
        return store.recordSession(command, new Date(Date.UTC(2026, 8, 24, 2, 0, 0) + nowMs));
      },
      notify: async () => ({ ok: true }),
    };

    try {
      harness.mount(({ useFocusTimer }) => useFocusTimer(desktop, undefined, (msg) => notices.push(msg), () => nowMs));

      const startPromise = harness.current.togglePomodoro();
      const resetPromise = harness.current.choosePomodoroMinutes(45);
      startGate.resolve();
      await Promise.all([startPromise, resetPromise]);

      assert.equal(harness.current.pomodoroRunning, false);
      assert.equal(notices.at(-1), '重置专注记录失败，请重试');
      const orphanId = store.listModels().activitySessions[0].id;
      assert.equal(store.listModels().activitySessions[0].status, 'running');

      // Clicking Start must cancel the stale running session first rather than sending invalid resume or colliding start.
      await harness.current.togglePomodoro();
      assert.equal(harness.current.pomodoroRunning, true);
      assert.equal(store.listModels().activitySessions.find((item) => item.id === orphanId).status, 'cancelled');
      assert.equal(store.listModels().activitySessions.filter((item) => item.status === 'running').length, 1);
      assert.deepEqual(commands.map((cmd) => cmd.type), ['start', 'cancel', 'cancel', 'start']);
    } finally {
      harness.unmount();
    }
  });
});

test('double-clicking Pause sends one pause and Reset during in-flight resume cancels cleanly', async () => {
  await withTempStore(async (store) => {
    const harness = createFocusTimerHarness();
    const notices = [];
    const commands = [];
    const pauseGate = deferred();
    const resumeGate = deferred();
    let nowMs = 0;

    const desktop = {
      recordActivity: async (command) => {
        commands.push(command);
        if (command.type === 'pause') await pauseGate.promise;
        if (command.type === 'resume') await resumeGate.promise;
        return store.recordSession(command, new Date(Date.UTC(2026, 8, 24, 2, 0, 0) + nowMs));
      },
      notify: async () => ({ ok: true }),
    };

    try {
      harness.mount(({ useFocusTimer }) => useFocusTimer(desktop, undefined, (msg) => notices.push(msg), () => nowMs));

      await harness.current.togglePomodoro();
      nowMs += 60 * 1000;

      const pause1 = harness.current.togglePomodoro();
      const pause2 = harness.current.togglePomodoro();
      assert.equal(commands.filter((cmd) => cmd.type === 'pause').length, 1, 'double-click Pause must send only 1 pause IPC');
      pauseGate.resolve();
      await Promise.all([pause1, pause2]);
      assert.equal(harness.current.pomodoroRunning, false);

      const resumePromise = harness.current.togglePomodoro();
      const resetPromise = harness.current.choosePomodoroMinutes(60);
      resumeGate.resolve();
      await Promise.all([resumePromise, resetPromise]);

      assert.equal(harness.current.pomodoroRunning, false);
      assert.equal(harness.current.pomodoroMinutes, 60);
      assert.equal(harness.current.pomodoroSeconds, 60 * 60);
      assert.equal(store.listModels().activitySessions[0].status, 'cancelled');
      assert.deepEqual(commands.map((cmd) => cmd.type), ['start', 'pause', 'resume', 'cancel']);
      assert.equal(notices.length, 0);
    } finally {
      harness.unmount();
    }
  });
});

test('Reset queued while finish is in-flight skips cancel if finish succeeds and cancels if finish fails', async () => {
  await withTempStore(async (store) => {
    const harness = createFocusTimerHarness();
    const notices = [];
    const commands = [];
    let finishGate = deferred();
    let failFinish = false;
    let nowMs = 0;

    const desktop = {
      recordActivity: async (command) => {
        commands.push(command);
        if (command.type === 'finish') {
          await finishGate.promise;
          if (failFinish) throw new Error('SQLITE_BUSY');
        }
        return store.recordSession(command, new Date(Date.UTC(2026, 8, 24, 2, 0, 0) + nowMs));
      },
      notify: async () => ({ ok: true }),
    };

    try {
      harness.mount(({ useFocusTimer }) => useFocusTimer(desktop, undefined, (msg) => notices.push(msg), () => nowMs));

      // Subcase A: finish succeeds while Reset is queued -> must NOT call cancel on completed session.
      await harness.current.togglePomodoro();
      const firstSessionId = store.listModels().activitySessions[0].id;
      nowMs += 25 * 60 * 1000;
      harness.tickIntervals();
      harness.flushTimeouts();
      const resetAfterSuccess = harness.current.choosePomodoroMinutes(45);
      finishGate.resolve();
      await resetAfterSuccess;
      await flushMicrotasks();

      assert.equal(harness.current.pomodoroMinutes, 45);
      assert.equal(harness.current.pomodoroSeconds, 45 * 60);
      assert.equal(store.listModels().activitySessions.find((item) => item.id === firstSessionId).status, 'completed');
      assert.deepEqual(commands.map((cmd) => cmd.type), ['start', 'finish']);

      // Subcase B: finish fails while Reset is queued -> queued Reset cancels the still-running session cleanly.
      finishGate = deferred();
      failFinish = true;
      await harness.current.togglePomodoro();
      const secondSessionId = store.listModels().activitySessions.find((item) => item.id !== firstSessionId).id;
      nowMs += 45 * 60 * 1000;
      harness.tickIntervals();
      harness.flushTimeouts();
      const resetAfterFailure = harness.current.choosePomodoroMinutes(25);
      finishGate.resolve();
      await resetAfterFailure;
      await flushMicrotasks();

      assert.equal(harness.current.pomodoroMinutes, 25);
      assert.equal(harness.current.pomodoroSeconds, 25 * 60);
      assert.equal(store.listModels().activitySessions.find((item) => item.id === secondSessionId).status, 'cancelled');
      assert.deepEqual(commands.map((cmd) => cmd.type), ['start', 'finish', 'start', 'finish', 'cancel']);
    } finally {
      harness.unmount();
    }
  });
});

test('retry finish succeeds then subsequent start fails: pendingFinish clears and next Start starts cleanly', async () => {
  await withTempStore(async (store) => {
    const harness = createFocusTimerHarness();
    const notices = [];
    const commands = [];
    let nowMs = 0;
    let failFinishOnce = true;
    let startCount = 0;

    const desktop = {
      recordActivity: async (command) => {
        commands.push(command);
        if (command.type === 'finish' && failFinishOnce) {
          failFinishOnce = false;
          throw new Error('SQLITE_BUSY');
        }
        if (command.type === 'start') {
          startCount += 1;
          if (startCount === 2) throw new Error('transient start failure');
        }
        return store.recordSession(command, new Date(Date.UTC(2026, 8, 24, 2, 0, 0) + nowMs));
      },
      notify: async () => ({ ok: true }),
    };

    try {
      harness.mount(({ useFocusTimer }) => useFocusTimer(desktop, undefined, (msg) => notices.push(msg), () => nowMs));

      await harness.current.togglePomodoro();
      const firstId = store.listModels().activitySessions[0].id;
      nowMs += 25 * 60 * 1000;
      harness.tickIntervals();
      harness.flushTimeouts();
      await flushMicrotasks();
      assert.equal(harness.current.pendingFinish, true);

      // Start retries finish (succeeds), then fails start -> must clear pendingFinish and NOT retry finish again.
      await harness.current.togglePomodoro();
      assert.equal(harness.current.pendingFinish, false);
      assert.equal(harness.current.pomodoroRunning, false);
      assert.equal(notices.at(-1), 'transient start failure');
      assert.equal(store.listModels().activitySessions.find((item) => item.id === firstId).status, 'completed');

      // Third Start goes straight to start without sending another finish.
      await harness.current.togglePomodoro();
      assert.equal(harness.current.pomodoroRunning, true);
      assert.deepEqual(commands.map((cmd) => cmd.type), ['start', 'finish', 'finish', 'start', 'start']);
    } finally {
      harness.unmount();
    }
  });
});

test('multiple preset clicks while start is in-flight send one cancel and settle on latest preset', async () => {
  await withTempStore(async (store) => {
    const harness = createFocusTimerHarness();
    const commands = [];
    const startGate = deferred();

    const desktop = {
      recordActivity: async (command) => {
        commands.push(command);
        if (command.type === 'start') await startGate.promise;
        return store.recordSession(command, new Date(Date.UTC(2026, 8, 24, 2, 0, 0)));
      },
      notify: async () => ({ ok: true }),
    };

    try {
      harness.mount(({ useFocusTimer }) => useFocusTimer(desktop, undefined, () => {}, () => 0));

      const pStart = harness.current.togglePomodoro();
      const p45 = harness.current.choosePomodoroMinutes(45);
      const p60 = harness.current.choosePomodoroMinutes(60);
      startGate.resolve();
      await Promise.all([pStart, p45, p60]);

      assert.deepEqual(commands.map((cmd) => cmd.type), ['start', 'cancel']);
      assert.equal(harness.current.pomodoroRunning, false);
      assert.equal(harness.current.pomodoroMinutes, 60);
      assert.equal(harness.current.pomodoroSeconds, 60 * 60);
      assert.equal(store.listModels().activitySessions[0].status, 'cancelled');
    } finally {
      harness.unmount();
    }
  });
});

test('browser mode without desktop supports start, tick, pause, resume, completion and reset', async () => {
  const harness = createFocusTimerHarness();
  const notices = [];
  let nowMs = 1000;

  try {
    harness.mount(({ useFocusTimer }) => useFocusTimer(undefined, undefined, (msg) => notices.push(msg), () => nowMs));

    await harness.current.togglePomodoro();
    assert.equal(harness.current.pomodoroRunning, true);
    assert.equal(harness.current.pomodoroSeconds, 25 * 60);

    nowMs += 5 * 60 * 1000;
    harness.tickIntervals();
    assert.equal(harness.current.pomodoroSeconds, 20 * 60);

    await harness.current.togglePomodoro();
    assert.equal(harness.current.pomodoroRunning, false);
    assert.equal(harness.current.pomodoroSeconds, 20 * 60);

    await harness.current.togglePomodoro();
    assert.equal(harness.current.pomodoroRunning, true);

    nowMs += 20 * 60 * 1000;
    harness.tickIntervals();
    harness.flushTimeouts();
    await flushMicrotasks();

    assert.equal(harness.current.pomodoroRunning, false);
    assert.equal(harness.current.pomodoroSeconds, 0);
    assert.equal(harness.current.completedRounds, 1);
    assert.equal(harness.current.pendingBreak, 'short_break');
    assert.equal(notices.at(-1), '第 1 轮专注完成，建议短休 5 分钟');

    await harness.current.choosePomodoroMinutes(45);
    assert.equal(harness.current.pomodoroMinutes, 45);
    assert.equal(harness.current.pomodoroSeconds, 45 * 60);
    assert.equal(harness.current.pendingBreak, null);
    assert.equal(harness.current.completedRounds, 1);
  } finally {
    harness.unmount();
  }
});

test('failed finish rolls back round state until retry via startBreak commits finish and enters break without extra IPC', async () => {
  await withTempStore(async (store) => {
    const harness = createFocusTimerHarness();
    const notices = [];
    const commands = [];
    let nowMs = 0;
    let remainingFinishFailures = 2;

    const desktop = {
      recordActivity: async (command) => {
        commands.push(command);
        if (command.type === 'finish' && remainingFinishFailures > 0) {
          remainingFinishFailures -= 1;
          throw new Error('SQLITE_BUSY: database is locked');
        }
        return store.recordSession(command, new Date(Date.UTC(2026, 8, 24, 2, 0, 0) + nowMs));
      },
      notify: async () => ({ ok: true }),
    };

    try {
      harness.mount(({ useFocusTimer }) => useFocusTimer(desktop, undefined, (msg) => notices.push(msg), () => nowMs));

      await harness.current.togglePomodoro();
      const firstSessionId = store.listModels().activitySessions[0].id;
      nowMs += 25 * 60 * 1000;
      harness.tickIntervals();
      harness.flushTimeouts();
      await flushMicrotasks();

      // First finish fails: cycle rolls back so round is not falsely credited, pendingFinish stays true.
      assert.equal(harness.current.pendingFinish, true);
      assert.equal(harness.current.completedRounds, 0);
      assert.equal(harness.current.pendingBreak, null);
      assert.equal(harness.current.phase, 'focus');

      // Second finish attempt via startBreak also fails: must abort break transition and retain handle.
      const aborted = await harness.current.startBreak('short_break');
      assert.equal(aborted, false);
      assert.equal(harness.current.pendingFinish, true);
      assert.equal(harness.current.phase, 'focus');
      assert.equal(harness.current.completedRounds, 0);

      // Third finish attempt via startBreak succeeds: credits round 1, commits SQLite session, enters short_break.
      const startedBreak = await harness.current.startBreak('short_break');
      assert.equal(startedBreak, true);
      assert.equal(harness.current.pendingFinish, false);
      assert.equal(harness.current.phase, 'short_break');
      assert.equal(harness.current.completedRounds, 1);
      assert.equal(harness.current.pomodoroRunning, true);
      assert.equal(store.listModels().activitySessions.find((item) => item.id === firstSessionId).status, 'completed');
      assert.deepEqual(commands.map((cmd) => cmd.type), ['start', 'finish', 'finish', 'finish']);

      // Break countdown completion makes zero additional recordActivity calls.
      nowMs += 5 * 60 * 1000;
      harness.tickIntervals();
      harness.flushTimeouts();
      await flushMicrotasks();
      assert.equal(harness.current.phase, 'focus');
      assert.equal(harness.current.pomodoroRunning, false);
      assert.deepEqual(commands.map((cmd) => cmd.type), ['start', 'finish', 'finish', 'finish']);
    } finally {
      harness.unmount();
    }
  });
});


