import { remainingSeconds } from '../calendar';

export type FocusTimerClock = () => number;

export type FocusActivityCommand = {
  type: 'start' | 'pause' | 'resume' | 'finish' | 'cancel';
  id?: string;
  sessionId?: string;
  taskId?: string;
  blockId?: string;
  source?: string;
};

export type FocusTimerDesktop = {
  recordActivity: (command: FocusActivityCommand) => Promise<{ id: string; status: string; activeSeconds?: number }>;
  notify: (title: string, body: string) => Promise<unknown>;
};

export type FocusTarget = {
  id: string;
  taskId?: string | null;
};

export type FocusTimerPorts = {
  desktop: FocusTimerDesktop | undefined;
  focused: FocusTarget | undefined;
  onNotice: (message: string) => void;
  clock: FocusTimerClock;
};

export type FocusTimerSnapshot = {
  pomodoroSeconds: number;
  pomodoroMinutes: number;
  pomodoroRunning: boolean;
  busy: boolean;
  pendingFinish: boolean;
};

export type FocusTimerController = {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => FocusTimerSnapshot;
  toggle: (ports: FocusTimerPorts) => Promise<void>;
  chooseMinutes: (minutes: number, ports: FocusTimerPorts) => Promise<void>;
  tick: (ports: FocusTimerPorts) => Promise<void> | undefined;
};

type PendingResolution = 'none' | 'finish' | 'cancel';
type QueuedReset = { minutes: number; epoch: number; ports: FocusTimerPorts };

export function createFocusTimerController(initialMinutes = 25): FocusTimerController {
  let pomodoroMinutes = initialMinutes;
  let pomodoroSeconds = initialMinutes * 60;
  let pomodoroRunning = false;
  let sessionId: string | null = null;
  let pendingResolution: PendingResolution = 'none';
  let deadline: number | null = null;
  let epoch = 0;
  let locked = false;
  let inFlight: Promise<void> | null = null;
  let queuedReset: QueuedReset | null = null;
  const listeners = new Set<() => void>();

  let snapshot: FocusTimerSnapshot = {
    pomodoroSeconds,
    pomodoroMinutes,
    pomodoroRunning,
    busy: false,
    pendingFinish: false,
  };

  function emit() {
    const nextPendingFinish = pendingResolution === 'finish';
    if (
      snapshot.pomodoroSeconds === pomodoroSeconds &&
      snapshot.pomodoroMinutes === pomodoroMinutes &&
      snapshot.pomodoroRunning === pomodoroRunning &&
      snapshot.busy === locked &&
      snapshot.pendingFinish === nextPendingFinish
    ) {
      return;
    }
    snapshot = {
      pomodoroSeconds,
      pomodoroMinutes,
      pomodoroRunning,
      busy: locked,
      pendingFinish: nextPendingFinish,
    };
    for (const listener of listeners) listener();
  }

  async function applyReset(reset: QueuedReset): Promise<void> {
    const { desktop, onNotice } = reset.ports;
    if (desktop && sessionId) {
      try {
        await desktop.recordActivity({ type: 'cancel', sessionId });
      } catch {
        if (epoch === reset.epoch) onNotice('重置专注记录失败，请重试');
        return;
      }
      sessionId = null;
      pendingResolution = 'none';
    }
    if (epoch !== reset.epoch) return;
    deadline = null;
    pomodoroRunning = false;
    pomodoroMinutes = reset.minutes;
    pomodoroSeconds = reset.minutes * 60;
    emit();
  }

  function runSerialized(task: () => Promise<void>): Promise<void> {
    locked = true;
    let release!: () => void;
    const done = new Promise<void>((resolve) => {
      release = resolve;
    });
    inFlight = done;
    emit();
    void (async () => {
      try {
        await task();
      } finally {
        while (queuedReset !== null) {
          const nextReset = queuedReset;
          queuedReset = null;
          await applyReset(nextReset);
        }
        locked = false;
        inFlight = null;
        emit();
        release();
      }
    })();
    return done;
  }

  function complete(ports: FocusTimerPorts): Promise<void> {
    if (locked) return Promise.resolve();
    const { desktop, onNotice } = ports;
    deadline = null;
    pomodoroRunning = false;
    pomodoroSeconds = 0;

    if (!desktop || !sessionId) {
      emit();
      onNotice('本轮专注完成，起来活动一下吧');
      if (desktop) {
        void desktop.notify('番茄钟完成', '本轮专注已经结束，休息几分钟再继续。').catch(() => {
          onNotice('本轮专注完成，但系统通知发送失败');
        });
      }
      return Promise.resolve();
    }

    pendingResolution = 'finish';
    const finishingSessionId = sessionId;
    return runSerialized(async () => {
      try {
        await desktop.recordActivity({ type: 'finish', sessionId: finishingSessionId });
      } catch {
        onNotice('专注已结束，但执行记录保存失败');
        return;
      }
      sessionId = null;
      pendingResolution = 'none';
      onNotice('本轮专注完成，起来活动一下吧');
      void desktop.notify('番茄钟完成', '本轮专注已经结束，休息几分钟再继续。').catch(() => {
        onNotice('本轮专注完成，但系统通知发送失败');
      });
    });
  }

  function toggle(ports: FocusTimerPorts): Promise<void> {
    if (locked) return Promise.resolve();
    const myEpoch = epoch;
    return runSerialized(async () => {
      const { desktop, focused, onNotice, clock } = ports;
      if (pomodoroRunning) {
        if (desktop && sessionId) {
          try {
            await desktop.recordActivity({ type: 'pause', sessionId });
          } catch {
            if (epoch === myEpoch) onNotice('暂停记录保存失败，请重试');
            return;
          }
        }
        if (epoch !== myEpoch) {
          deadline = null;
          pomodoroRunning = false;
          return;
        }
        if (deadline !== null) pomodoroSeconds = remainingSeconds(deadline, clock());
        deadline = null;
        pomodoroRunning = false;
        emit();
        return;
      }

      if (desktop) {
        if (sessionId && pendingResolution === 'finish') {
          try {
            await desktop.recordActivity({ type: 'finish', sessionId });
            sessionId = null;
            pendingResolution = 'none';
          } catch {
            if (epoch === myEpoch) onNotice('专注已结束，但执行记录保存失败');
            return;
          }
          if (epoch !== myEpoch) return;
        }

        if (sessionId && pendingResolution === 'cancel') {
          try {
            await desktop.recordActivity({ type: 'cancel', sessionId });
            sessionId = null;
            pendingResolution = 'none';
          } catch {
            if (epoch === myEpoch) onNotice('重置专注记录失败，请重试');
            return;
          }
          if (epoch !== myEpoch) return;
        }

        try {
          if (sessionId) {
            await desktop.recordActivity({ type: 'resume', sessionId });
          } else {
            const session = await desktop.recordActivity({
              type: 'start',
              taskId: focused?.taskId ?? undefined,
              blockId: focused?.id,
              source: 'pomodoro',
            });
            sessionId = session.id;
          }
        } catch (error) {
          if (epoch === myEpoch) onNotice(error instanceof Error ? error.message : '开始专注失败');
          return;
        }

        if (epoch !== myEpoch) {
          // A reset/preset switch arrived while start/resume was in-flight:
          // keep sessionId marked for cancel so the queued reset cleans it up
          // and never flip pomodoroRunning to true.
          pendingResolution = 'cancel';
          return;
        }
      } else if (epoch !== myEpoch) {
        return;
      }

      const seconds = pomodoroSeconds || pomodoroMinutes * 60;
      deadline = clock() + seconds * 1000;
      pomodoroSeconds = seconds;
      pomodoroRunning = true;
      emit();
    });
  }

  function chooseMinutes(minutes: number, ports: FocusTimerPorts): Promise<void> {
    epoch += 1;
    const reset: QueuedReset = { minutes, epoch, ports };
    if (locked && inFlight) {
      queuedReset = reset;
      return inFlight;
    }
    return runSerialized(() => applyReset(reset));
  }

  function tick(ports: FocusTimerPorts): Promise<void> | undefined {
    if (!pomodoroRunning || deadline === null || locked) return;
    const next = remainingSeconds(deadline, ports.clock());
    if (next > 0) {
      if (next !== pomodoroSeconds) {
        pomodoroSeconds = next;
        emit();
      }
      return;
    }
    return complete(ports);
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot() {
      return snapshot;
    },
    toggle,
    chooseMinutes,
    tick,
  };
}
