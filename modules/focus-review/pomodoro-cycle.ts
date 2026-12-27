export type PomodoroPhase = 'focus' | 'short_break' | 'long_break';

export type BreakPhase = Exclude<PomodoroPhase, 'focus'>;

export interface PomodoroCyclePolicy {
  readonly shortBreakMinutes: number;
  readonly longBreakMinutes: number;
  readonly longBreakInterval: number;
}

export type PomodoroCyclePolicyInput = Partial<PomodoroCyclePolicy>;

export const POMODORO_POLICY_BOUNDS = {
  shortBreakMinutes: { min: 1, max: 30, default: 5 },
  longBreakMinutes: { min: 5, max: 60, default: 15 },
  longBreakInterval: { min: 2, max: 8, default: 4 },
} as const;

export const DEFAULT_POMODORO_CYCLE_POLICY: PomodoroCyclePolicy = {
  shortBreakMinutes: POMODORO_POLICY_BOUNDS.shortBreakMinutes.default,
  longBreakMinutes: POMODORO_POLICY_BOUNDS.longBreakMinutes.default,
  longBreakInterval: POMODORO_POLICY_BOUNDS.longBreakInterval.default,
};

export interface PomodoroCycleState {
  readonly phase: PomodoroPhase;
  readonly completedRounds: number;
  readonly pendingBreak: BreakPhase | null;
  readonly policy: PomodoroCyclePolicy;
}

export interface PomodoroCycleBanner {
  readonly kind: 'pending_break' | 'active_break';
  readonly breakPhase: BreakPhase;
  readonly minutes: number;
  readonly text: string;
}

export interface FocusActivityCommand {
  type: 'start' | 'pause' | 'resume' | 'finish' | 'cancel';
  id?: string;
  sessionId?: string;
  taskId?: string;
  blockId?: string;
  source?: string;
}

export interface FocusTimerDesktopPort {
  recordActivity: (command: FocusActivityCommand) => Promise<{ id: string; status: string; activeSeconds?: number }>;
  notify: (title: string, body: string) => Promise<unknown>;
}

export interface FocusTimerTarget {
  id: string;
  taskId?: string | null;
}

export interface PomodoroTimerSnapshot {
  readonly pomodoroSeconds: number;
  readonly pomodoroMinutes: number;
  readonly pomodoroRunning: boolean;
  readonly busy: boolean;
  readonly pendingFinish: boolean;
  readonly phase: PomodoroPhase;
  readonly completedRounds: number;
  readonly pendingBreak: BreakPhase | null;
  readonly policy: PomodoroCyclePolicy;
  readonly hasActiveFocusSession: boolean;
}

export interface PomodoroTimerControllerDeps {
  desktop?: FocusTimerDesktopPort;
  focused?: FocusTimerTarget;
  showNotice: (message: string) => void;
  clock?: () => number;
  initialFocusMinutes?: number;
  policy?: PomodoroCyclePolicyInput;
}

export interface PomodoroTimerController {
  getSnapshot: () => PomodoroTimerSnapshot;
  subscribe: (listener: (snapshot: PomodoroTimerSnapshot) => void) => () => void;
  setDeps: (deps: Partial<Pick<PomodoroTimerControllerDeps, 'desktop' | 'focused' | 'showNotice' | 'clock'>>) => void;
  toggle: () => Promise<boolean>;
  chooseFocusMinutes: (minutes: number) => Promise<boolean>;
  startBreak: (explicitPhase?: BreakPhase) => Promise<boolean>;
  skipBreak: () => boolean;
  returnToFocus: () => boolean;
  resetCurrentPhase: () => Promise<boolean>;
  resetCycle: () => Promise<boolean>;
  updatePolicy: (patch: PomodoroCyclePolicyInput) => PomodoroCyclePolicy;
  tick: () => PomodoroTimerSnapshot;
}

function validateBoundedInteger(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${label} 必须为 ${min} 到 ${max} 之间的整数`);
  }
  return value;
}

export function validatePomodoroCyclePolicy(input?: PomodoroCyclePolicyInput): PomodoroCyclePolicy {
  if (input === undefined) return { ...DEFAULT_POMODORO_CYCLE_POLICY };
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new RangeError('番茄周期配置必须为对象');
  }
  const shortBreakMinutes =
    input.shortBreakMinutes === undefined
      ? POMODORO_POLICY_BOUNDS.shortBreakMinutes.default
      : validateBoundedInteger(
          input.shortBreakMinutes,
          'shortBreakMinutes',
          POMODORO_POLICY_BOUNDS.shortBreakMinutes.min,
          POMODORO_POLICY_BOUNDS.shortBreakMinutes.max,
        );
  const longBreakMinutes =
    input.longBreakMinutes === undefined
      ? POMODORO_POLICY_BOUNDS.longBreakMinutes.default
      : validateBoundedInteger(
          input.longBreakMinutes,
          'longBreakMinutes',
          POMODORO_POLICY_BOUNDS.longBreakMinutes.min,
          POMODORO_POLICY_BOUNDS.longBreakMinutes.max,
        );
  const longBreakInterval =
    input.longBreakInterval === undefined
      ? POMODORO_POLICY_BOUNDS.longBreakInterval.default
      : validateBoundedInteger(
          input.longBreakInterval,
          'longBreakInterval',
          POMODORO_POLICY_BOUNDS.longBreakInterval.min,
          POMODORO_POLICY_BOUNDS.longBreakInterval.max,
        );
  return { shortBreakMinutes, longBreakMinutes, longBreakInterval };
}

export function isBreakPhase(phase: PomodoroPhase): phase is BreakPhase {
  return phase === 'short_break' || phase === 'long_break';
}

/** Accounting invariant: only focus phases may write to activity_sessions. */
export function shouldRecordActivity(phase: PomodoroPhase): boolean {
  return phase === 'focus';
}

export function nextBreakPhase(completedRounds: number, policy: PomodoroCyclePolicy = DEFAULT_POMODORO_CYCLE_POLICY): BreakPhase {
  const validPolicy = validatePomodoroCyclePolicy(policy);
  if (typeof completedRounds !== 'number' || !Number.isFinite(completedRounds) || !Number.isInteger(completedRounds) || completedRounds < 0) {
    throw new RangeError('completedRounds 必须为非负整数');
  }
  return completedRounds > 0 && completedRounds % validPolicy.longBreakInterval === 0 ? 'long_break' : 'short_break';
}

export function breakDurationMinutes(phase: BreakPhase, policy: PomodoroCyclePolicy = DEFAULT_POMODORO_CYCLE_POLICY): number {
  const validPolicy = validatePomodoroCyclePolicy(policy);
  if (!isBreakPhase(phase)) throw new RangeError('休息阶段必须为 short_break 或 long_break');
  return phase === 'long_break' ? validPolicy.longBreakMinutes : validPolicy.shortBreakMinutes;
}

export function phaseDurationSeconds(
  phase: PomodoroPhase,
  focusMinutes: number,
  policy: PomodoroCyclePolicy = DEFAULT_POMODORO_CYCLE_POLICY,
): number {
  if (phase === 'focus') {
    const validFocus = validateBoundedInteger(focusMinutes, 'focusMinutes', 1, 180);
    return validFocus * 60;
  }
  return breakDurationMinutes(phase, policy) * 60;
}

export function createPomodoroCycle(policy?: PomodoroCyclePolicyInput): PomodoroCycleState {
  return {
    phase: 'focus',
    completedRounds: 0,
    pendingBreak: null,
    policy: validatePomodoroCyclePolicy(policy),
  };
}

/**
 * Completes a focus round: increments completedRounds and queues short_break or
 * long_break without auto-starting the break phase.
 */
export function completeFocusRound(state: PomodoroCycleState): PomodoroCycleState {
  if (state.phase !== 'focus') {
    throw new Error('当前不在专注阶段，无法结算专注轮次');
  }
  const completedRounds = state.completedRounds + 1;
  const queuedBreak = nextBreakPhase(completedRounds, state.policy);
  return {
    ...state,
    phase: 'focus',
    completedRounds,
    pendingBreak: queuedBreak,
  };
}

export function startBreak(state: PomodoroCycleState, explicitPhase?: BreakPhase): PomodoroCycleState {
  if (explicitPhase !== undefined && !isBreakPhase(explicitPhase)) {
    throw new RangeError('休息阶段必须为 short_break 或 long_break');
  }
  const target: BreakPhase =
    explicitPhase ?? state.pendingBreak ?? (isBreakPhase(state.phase) ? state.phase : 'short_break');
  return {
    ...state,
    phase: target,
    pendingBreak: null,
  };
}

export function completeBreak(state: PomodoroCycleState): PomodoroCycleState {
  if (!isBreakPhase(state.phase)) return state;
  return {
    ...state,
    phase: 'focus',
    pendingBreak: null,
  };
}

export function skipBreak(state: PomodoroCycleState): PomodoroCycleState {
  return {
    ...state,
    phase: 'focus',
    pendingBreak: null,
  };
}

export function returnToFocus(state: PomodoroCycleState): PomodoroCycleState {
  return {
    ...state,
    phase: 'focus',
    pendingBreak: null,
  };
}

export function completeCurrentPhase(state: PomodoroCycleState): PomodoroCycleState {
  return state.phase === 'focus' ? completeFocusRound(state) : completeBreak(state);
}

export function updateCyclePolicy(state: PomodoroCycleState, patch: PomodoroCyclePolicyInput): PomodoroCycleState {
  const policy = validatePomodoroCyclePolicy({ ...state.policy, ...patch });
  const pendingBreak =
    state.pendingBreak !== null && state.completedRounds > 0 ? nextBreakPhase(state.completedRounds, policy) : null;
  return { ...state, policy, pendingBreak };
}

export function resetCycle(state: PomodoroCycleState): PomodoroCycleState {
  return {
    phase: 'focus',
    completedRounds: 0,
    pendingBreak: null,
    policy: state.policy,
  };
}

export function describeCycleBanner(state: PomodoroCycleState): PomodoroCycleBanner | null {
  if (state.pendingBreak !== null) {
    const label = state.pendingBreak === 'long_break' ? '长休' : '短休';
    const minutes = breakDurationMinutes(state.pendingBreak, state.policy);
    return {
      kind: 'pending_break',
      breakPhase: state.pendingBreak,
      minutes,
      text: `第 ${state.completedRounds} 轮专注完成 · 建议${label} ${minutes} 分钟`,
    };
  }
  if (isBreakPhase(state.phase)) {
    const label = state.phase === 'long_break' ? '长休' : '短休';
    const minutes = breakDurationMinutes(state.phase, state.policy);
    return {
      kind: 'active_break',
      breakPhase: state.phase,
      minutes,
      text: `${label}中（${minutes} 分钟）· 休息仅本地计时，不计入专注记录`,
    };
  }
  return null;
}

function remainingSecondsFromDeadline(deadlineMs: number, nowMs: number): number {
  return Math.max(0, Math.ceil((deadlineMs - nowMs) / 1000));
}

type PendingResolution = 'none' | 'finish' | 'cancel';
type InFlightKind = 'none' | 'toggle' | 'reset' | 'finish' | 'break' | 'reset-cycle';
type QueuedReset = {
  minutes: number;
  epoch: number;
  waiters: Array<(ok: boolean) => void>;
};

export function createPomodoroTimerController(initialDeps: PomodoroTimerControllerDeps): PomodoroTimerController {
  let desktop = initialDeps.desktop;
  let focused = initialDeps.focused;
  let showNotice = initialDeps.showNotice;
  let clock = initialDeps.clock ?? (() => Date.now());
  let focusMinutes = validateBoundedInteger(initialDeps.initialFocusMinutes ?? 25, 'initialFocusMinutes', 1, 180);
  let cycle = createPomodoroCycle(initialDeps.policy);
  let pomodoroSeconds = focusMinutes * 60;
  let pomodoroRunning = false;
  let activitySessionId: string | null = null;
  let pendingResolution: PendingResolution = 'none';
  let deadlineMs: number | null = null;
  let epoch = 0;
  let locked = false;
  let inFlight: Promise<boolean> | null = null;
  let inFlightKind: InFlightKind = 'none';
  let queuedReset: QueuedReset | null = null;
  const listeners = new Set<(snapshot: PomodoroTimerSnapshot) => void>();

  const buildSnapshot = (): PomodoroTimerSnapshot => ({
    pomodoroSeconds,
    pomodoroMinutes: focusMinutes,
    pomodoroRunning,
    busy: locked,
    pendingFinish: pendingResolution === 'finish',
    phase: cycle.phase,
    completedRounds: cycle.completedRounds,
    pendingBreak: cycle.pendingBreak,
    policy: cycle.policy,
    hasActiveFocusSession: activitySessionId !== null,
  });

  let snapshot = buildSnapshot();

  const emit = () => {
    const nextPendingFinish = pendingResolution === 'finish';
    const nextHasActive = activitySessionId !== null;
    if (
      snapshot.pomodoroSeconds === pomodoroSeconds &&
      snapshot.pomodoroMinutes === focusMinutes &&
      snapshot.pomodoroRunning === pomodoroRunning &&
      snapshot.busy === locked &&
      snapshot.pendingFinish === nextPendingFinish &&
      snapshot.phase === cycle.phase &&
      snapshot.completedRounds === cycle.completedRounds &&
      snapshot.pendingBreak === cycle.pendingBreak &&
      snapshot.policy === cycle.policy &&
      snapshot.hasActiveFocusSession === nextHasActive
    ) {
      return;
    }
    snapshot = buildSnapshot();
    for (const listener of listeners) listener(snapshot);
  };

  const notifyFocusRoundCompleted = (completedCycle: PomodoroCycleState) => {
    const queued = completedCycle.pendingBreak;
    const label = queued === 'long_break' ? '长休' : '短休';
    const minutes = queued ? breakDurationMinutes(queued, completedCycle.policy) : completedCycle.policy.shortBreakMinutes;
    showNotice(`第 ${completedCycle.completedRounds} 轮专注完成，建议${label} ${minutes} 分钟`);
    if (desktop) {
      void desktop
        .notify('番茄钟完成', `第 ${completedCycle.completedRounds} 轮专注已经结束，建议${label} ${minutes} 分钟后再继续。`)
        .catch(() => showNotice('本轮专注完成，但系统通知发送失败'));
    }
  };

  const cancelActiveFocusSession = async (failureMessage: string, expectedEpoch?: number): Promise<boolean> => {
    if (!activitySessionId) return true;
    if (desktop) {
      try {
        await desktop.recordActivity({ type: 'cancel', sessionId: activitySessionId });
      } catch {
        if (expectedEpoch === undefined || epoch === expectedEpoch) showNotice(failureMessage);
        return false;
      }
    }
    activitySessionId = null;
    pendingResolution = 'none';
    return true;
  };

  const applyReset = async (reset: QueuedReset): Promise<boolean> => {
    if (!(await cancelActiveFocusSession('重置专注记录失败，请重试', reset.epoch))) {
      return false;
    }
    if (epoch !== reset.epoch) return false;
    deadlineMs = null;
    pomodoroRunning = false;
    focusMinutes = reset.minutes;
    cycle = returnToFocus(cycle);
    pomodoroSeconds = reset.minutes * 60;
    emit();
    return true;
  };

  const runSerialized = (kind: InFlightKind, task: () => Promise<boolean>): Promise<boolean> => {
    locked = true;
    inFlightKind = kind;
    let release!: (ok: boolean) => void;
    const done = new Promise<boolean>((resolve) => {
      release = resolve;
    });
    inFlight = done;
    emit();
    void (async () => {
      let taskResult = false;
      const settledResetWaiters: Array<(ok: boolean) => void> = [];
      let lastResetOk = false;
      try {
        taskResult = await task();
      } finally {
        while (queuedReset !== null) {
          const nextReset = queuedReset;
          queuedReset = null;
          lastResetOk = await applyReset(nextReset);
          settledResetWaiters.push(...nextReset.waiters);
        }
        locked = false;
        inFlight = null;
        inFlightKind = 'none';
        emit();
        release(taskResult);
        for (const resolveWaiter of settledResetWaiters) resolveWaiter(lastResetOk);
      }
    })();
    return done;
  };

  const toggle = async (): Promise<boolean> => {
    if (locked) return false;

    if (!shouldRecordActivity(cycle.phase)) {
      // Break phase: strictly local monotonic clock only, NEVER calls desktop.recordActivity.
      if (pomodoroRunning) {
        if (deadlineMs !== null) pomodoroSeconds = remainingSecondsFromDeadline(deadlineMs, clock());
        deadlineMs = null;
        pomodoroRunning = false;
        emit();
        return true;
      }
      const duration =
        pomodoroSeconds > 0 ? pomodoroSeconds : breakDurationMinutes(cycle.phase as BreakPhase, cycle.policy) * 60;
      deadlineMs = clock() + duration * 1000;
      pomodoroSeconds = duration;
      pomodoroRunning = true;
      emit();
      return true;
    }

    const myEpoch = epoch;
    return runSerialized('toggle', async () => {
      if (pomodoroRunning) {
        if (desktop && activitySessionId) {
          try {
            await desktop.recordActivity({ type: 'pause', sessionId: activitySessionId });
          } catch {
            if (epoch === myEpoch) showNotice('暂停记录保存失败，请重试');
            return false;
          }
        }
        if (epoch !== myEpoch) {
          deadlineMs = null;
          pomodoroRunning = false;
          return false;
        }
        if (deadlineMs !== null) pomodoroSeconds = remainingSecondsFromDeadline(deadlineMs, clock());
        deadlineMs = null;
        pomodoroRunning = false;
        emit();
        return true;
      }

      if (desktop) {
        if (activitySessionId && pendingResolution === 'finish') {
          try {
            await desktop.recordActivity({ type: 'finish', sessionId: activitySessionId });
            activitySessionId = null;
            pendingResolution = 'none';
            cycle = completeFocusRound(cycle);
            emit();
          } catch {
            if (epoch === myEpoch) showNotice('专注已结束，但执行记录保存失败');
            return false;
          }
          if (epoch !== myEpoch) return false;
        }

        if (activitySessionId && pendingResolution === 'cancel') {
          try {
            await desktop.recordActivity({ type: 'cancel', sessionId: activitySessionId });
            activitySessionId = null;
            pendingResolution = 'none';
          } catch {
            if (epoch === myEpoch) showNotice('重置专注记录失败，请重试');
            return false;
          }
          if (epoch !== myEpoch) return false;
        }

        try {
          if (activitySessionId) {
            await desktop.recordActivity({ type: 'resume', sessionId: activitySessionId });
          } else {
            const session = await desktop.recordActivity({
              type: 'start',
              taskId: focused?.taskId ?? undefined,
              blockId: focused?.id,
              source: 'pomodoro',
            });
            activitySessionId = session.id;
          }
        } catch (error) {
          if (epoch === myEpoch) showNotice(error instanceof Error ? error.message : '开始专注失败');
          return false;
        }

        if (epoch !== myEpoch) {
          // A reset/preset switch arrived while start/resume was in-flight:
          // mark sessionId for cancel so the queued reset cleans it up
          // and never flip pomodoroRunning to true.
          pendingResolution = 'cancel';
          return false;
        }
      } else if (epoch !== myEpoch) {
        return false;
      }

      if (cycle.pendingBreak !== null) {
        cycle = { ...cycle, pendingBreak: null };
      }
      const duration = pomodoroSeconds > 0 ? pomodoroSeconds : focusMinutes * 60;
      deadlineMs = clock() + duration * 1000;
      pomodoroSeconds = duration;
      pomodoroRunning = true;
      emit();
      return true;
    });
  };

  const chooseFocusMinutes = (minutes: number): Promise<boolean> => {
    const validMinutes = validateBoundedInteger(minutes, 'focusMinutes', 1, 180);
    epoch += 1;
    const myEpoch = epoch;
    if (locked && inFlight) {
      const priorWaiters = queuedReset ? queuedReset.waiters : [];
      return new Promise<boolean>((resolve) => {
        queuedReset = {
          minutes: validMinutes,
          epoch: myEpoch,
          waiters: [...priorWaiters, resolve],
        };
      });
    }
    return runSerialized('reset', () => applyReset({ minutes: validMinutes, epoch: myEpoch, waiters: [] }));
  };

  const startBreakAction = async (explicitPhase?: BreakPhase): Promise<boolean> => {
    if (explicitPhase !== undefined && !isBreakPhase(explicitPhase)) {
      throw new RangeError('休息阶段必须为 short_break 或 long_break');
    }
    const myEpoch = epoch;
    if (locked && inFlight) {
      if (inFlightKind !== 'finish') return false;
      await inFlight;
      if (locked || epoch !== myEpoch) return false;
    }
    return runSerialized('break', async () => {
      if (desktop && activitySessionId) {
        if (pendingResolution === 'finish') {
          try {
            await desktop.recordActivity({ type: 'finish', sessionId: activitySessionId });
            activitySessionId = null;
            pendingResolution = 'none';
            cycle = completeFocusRound(cycle);
            emit();
          } catch {
            if (epoch === myEpoch) showNotice('专注已结束，但执行记录保存失败');
            return false;
          }
        } else {
          // Switching out of an active focus session into break must cancel DB focus session first.
          if (!(await cancelActiveFocusSession('取消当前专注记录失败，未切换至休息，请重试', myEpoch))) {
            return false;
          }
        }
      } else if (activitySessionId) {
        activitySessionId = null;
        pendingResolution = 'none';
      }
      if (epoch !== myEpoch) return false;
      cycle = startBreak(cycle, explicitPhase);
      const duration = breakDurationMinutes(cycle.phase as BreakPhase, cycle.policy) * 60;
      deadlineMs = clock() + duration * 1000;
      pomodoroSeconds = duration;
      pomodoroRunning = true;
      emit();
      return true;
    });
  };

  const skipBreakAction = (): boolean => {
    if (locked) return false;
    if (!isBreakPhase(cycle.phase) && cycle.pendingBreak === null) return false;
    deadlineMs = null;
    pomodoroRunning = false;
    cycle = skipBreak(cycle);
    pomodoroSeconds = focusMinutes * 60;
    emit();
    return true;
  };

  const returnToFocusAction = (): boolean => {
    if (locked) return false;
    if (!isBreakPhase(cycle.phase) && cycle.pendingBreak === null) return false;
    deadlineMs = null;
    pomodoroRunning = false;
    cycle = returnToFocus(cycle);
    pomodoroSeconds = focusMinutes * 60;
    emit();
    return true;
  };

  const resetCurrentPhase = async (): Promise<boolean> => {
    if (isBreakPhase(cycle.phase)) {
      if (locked) return false;
      deadlineMs = null;
      pomodoroRunning = false;
      pomodoroSeconds = breakDurationMinutes(cycle.phase, cycle.policy) * 60;
      emit();
      return true;
    }
    return chooseFocusMinutes(focusMinutes);
  };

  const resetCycleAction = async (): Promise<boolean> => {
    const myEpoch = epoch;
    if (locked && inFlight) {
      if (inFlightKind !== 'finish') return false;
      await inFlight;
      if (locked || epoch !== myEpoch) return false;
    }
    return runSerialized('reset-cycle', async () => {
      if (!(await cancelActiveFocusSession('重置番茄周期失败，请重试', myEpoch))) return false;
      if (epoch !== myEpoch) return false;
      deadlineMs = null;
      pomodoroRunning = false;
      cycle = resetCycle(cycle);
      pomodoroSeconds = focusMinutes * 60;
      emit();
      return true;
    });
  };

  const updatePolicyAction = (patch: PomodoroCyclePolicyInput): PomodoroCyclePolicy => {
    cycle = updateCyclePolicy(cycle, patch);
    if (!pomodoroRunning && isBreakPhase(cycle.phase)) {
      pomodoroSeconds = breakDurationMinutes(cycle.phase, cycle.policy) * 60;
    }
    emit();
    return cycle.policy;
  };

  const tick = (): PomodoroTimerSnapshot => {
    if (locked || !pomodoroRunning || deadlineMs === null) return snapshot;
    const next = remainingSecondsFromDeadline(deadlineMs, clock());
    if (next > 0) {
      if (next !== pomodoroSeconds) {
        pomodoroSeconds = next;
        emit();
      }
      return snapshot;
    }

    pomodoroRunning = false;
    deadlineMs = null;
    pomodoroSeconds = 0;

    if (shouldRecordActivity(cycle.phase)) {
      const previousCycle = cycle;
      const completedCycle = completeFocusRound(cycle);
      if (!desktop || !activitySessionId) {
        activitySessionId = null;
        pendingResolution = 'none';
        cycle = completedCycle;
        emit();
        notifyFocusRoundCompleted(completedCycle);
        return snapshot;
      }

      // Advance cycle optimistically for immediate snapshot consumers while retaining
      // activitySessionId + pendingResolution = 'finish' until IPC commits.
      // If finish rejects, roll cycle back and retain the handle for retry or cancel.
      cycle = completedCycle;
      pendingResolution = 'finish';
      const finishDesktop = desktop;
      const finishingSessionId = activitySessionId;
      void runSerialized('finish', async () => {
        try {
          await finishDesktop.recordActivity({ type: 'finish', sessionId: finishingSessionId });
        } catch {
          cycle = previousCycle;
          emit();
          showNotice('专注已结束，但执行记录保存失败');
          return false;
        }
        activitySessionId = null;
        pendingResolution = 'none';
        emit();
        notifyFocusRoundCompleted(completedCycle);
        return true;
      });
      return snapshot;
    }

    // Break completion: strictly local, NEVER calls desktop.recordActivity.
    const finishedLabel = cycle.phase === 'long_break' ? '长休' : '短休';
    cycle = completeBreak(cycle);
    pomodoroSeconds = focusMinutes * 60;
    emit();
    showNotice(`${finishedLabel}已结束，可以开始下一轮专注了`);
    if (desktop) {
      void desktop
        .notify('休息结束', `${finishedLabel}时间已到，准备开始下一轮专注吧。`)
        .catch(() => showNotice('休息已结束，但系统通知发送失败'));
    }
    return snapshot;
  };

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setDeps: (deps) => {
      if ('desktop' in deps) desktop = deps.desktop;
      if ('focused' in deps) focused = deps.focused;
      if (deps.showNotice) showNotice = deps.showNotice;
      if (deps.clock) clock = deps.clock;
    },
    toggle,
    chooseFocusMinutes,
    startBreak: startBreakAction,
    skipBreak: skipBreakAction,
    returnToFocus: returnToFocusAction,
    resetCurrentPhase,
    resetCycle: resetCycleAction,
    updatePolicy: updatePolicyAction,
    tick,
  };
}
