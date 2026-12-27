export const REST_TIMER_MIN_SECONDS = 0;
export const REST_TIMER_MAX_SECONDS = 600;
export const REST_TIMER_DEFAULT_SECONDS = 90;

export type RestTimerStatus = 'idle' | 'running' | 'paused' | 'done';

export type RestTimerState = {
  status: RestTimerStatus;
  totalSeconds: number;
  remainingMs: number;
  startedAtMs: number | null;
};

export type RestTimerView = {
  status: RestTimerStatus;
  remainingSeconds: number;
  totalSeconds: number;
};

export type RestTimerController = {
  start: (seconds: number | undefined, nowMs: number) => RestTimerView;
  pause: (nowMs: number) => RestTimerView;
  resume: (nowMs: number) => RestTimerView;
  adjust: (deltaSeconds: number, nowMs: number) => RestTimerView;
  skip: () => RestTimerView;
  tick: (nowMs: number) => RestTimerView;
  snapshot: (nowMs?: number) => RestTimerView;
};

const MAX_MS = REST_TIMER_MAX_SECONDS * 1000;

export function clampRestSeconds(
  seconds: number | undefined,
  fallback: number = REST_TIMER_DEFAULT_SECONDS,
): number {
  const safeFallback = Number.isFinite(fallback)
    ? Math.max(
        REST_TIMER_MIN_SECONDS,
        Math.min(REST_TIMER_MAX_SECONDS, Math.round(fallback)),
      )
    : REST_TIMER_DEFAULT_SECONDS;
  if (seconds === undefined || !Number.isFinite(seconds)) return safeFallback;
  return Math.max(
    REST_TIMER_MIN_SECONDS,
    Math.min(REST_TIMER_MAX_SECONDS, Math.round(seconds)),
  );
}

function clampMs(ms: number): number {
  if (!Number.isFinite(ms)) return 0;
  return Math.max(0, Math.min(MAX_MS, ms));
}

function safeClock(nowMs: number): number {
  return Number.isFinite(nowMs) ? nowMs : 0;
}

function remainingMsAt(state: RestTimerState, nowMs: number): number {
  if (state.status === 'running' && state.startedAtMs !== null) {
    const elapsedMs = Number.isFinite(nowMs)
      ? Math.max(0, nowMs - state.startedAtMs)
      : 0;
    return clampMs(state.remainingMs - elapsedMs);
  }
  if (state.status === 'paused') return clampMs(state.remainingMs);
  return 0;
}

export function createRestTimerState(initialSeconds?: number): RestTimerState {
  const totalSeconds = clampRestSeconds(initialSeconds);
  return {
    status: 'idle',
    totalSeconds,
    remainingMs: 0,
    startedAtMs: null,
  };
}

export function startRestTimer(
  seconds: number | undefined,
  nowMs: number,
  fallbackSeconds: number = REST_TIMER_DEFAULT_SECONDS,
): RestTimerState {
  const totalSeconds = clampRestSeconds(seconds, fallbackSeconds);
  if (totalSeconds === 0) {
    return {
      status: 'done',
      totalSeconds: 0,
      remainingMs: 0,
      startedAtMs: null,
    };
  }
  return {
    status: 'running',
    totalSeconds,
    remainingMs: totalSeconds * 1000,
    startedAtMs: safeClock(nowMs),
  };
}

export function pauseRestTimer(
  state: RestTimerState,
  nowMs: number,
): RestTimerState {
  if (state.status !== 'running') return state;
  const remainingMs = remainingMsAt(state, nowMs);
  if (remainingMs <= 0) {
    return {
      status: 'done',
      totalSeconds: state.totalSeconds,
      remainingMs: 0,
      startedAtMs: null,
    };
  }
  return {
    status: 'paused',
    totalSeconds: state.totalSeconds,
    remainingMs,
    startedAtMs: null,
  };
}

export function resumeRestTimer(
  state: RestTimerState,
  nowMs: number,
): RestTimerState {
  if (state.status !== 'paused') return state;
  if (state.remainingMs <= 0) {
    return {
      status: 'done',
      totalSeconds: state.totalSeconds,
      remainingMs: 0,
      startedAtMs: null,
    };
  }
  return {
    status: 'running',
    totalSeconds: state.totalSeconds,
    remainingMs: clampMs(state.remainingMs),
    startedAtMs: safeClock(nowMs),
  };
}

export function adjustRestTimer(
  state: RestTimerState,
  deltaSeconds: number,
  nowMs: number,
): RestTimerState {
  if (!Number.isFinite(deltaSeconds)) return state;
  const roundedDelta = Math.round(deltaSeconds);
  const deltaMs = roundedDelta * 1000;

  if (state.status === 'idle') {
    const nextTotal = clampRestSeconds(state.totalSeconds + roundedDelta);
    return {
      status: 'idle',
      totalSeconds: nextTotal,
      remainingMs: 0,
      startedAtMs: null,
    };
  }

  if (state.status === 'done') return state;

  if (state.status === 'running') {
    const currentRemainingMs = remainingMsAt(state, nowMs);
    if (currentRemainingMs <= 0) {
      return {
        status: 'done',
        totalSeconds: state.totalSeconds,
        remainingMs: 0,
        startedAtMs: null,
      };
    }
    const nextRemainingMs = clampMs(currentRemainingMs + deltaMs);
    if (nextRemainingMs <= 0) {
      return {
        status: 'done',
        totalSeconds: state.totalSeconds,
        remainingMs: 0,
        startedAtMs: null,
      };
    }
    const nextSeconds = Math.ceil(nextRemainingMs / 1000);
    return {
      status: 'running',
      totalSeconds: Math.min(
        REST_TIMER_MAX_SECONDS,
        Math.max(state.totalSeconds, nextSeconds),
      ),
      remainingMs: nextRemainingMs,
      startedAtMs: safeClock(nowMs),
    };
  }

  const nextRemainingMs = clampMs(state.remainingMs + deltaMs);
  if (nextRemainingMs <= 0) {
    return {
      status: 'done',
      totalSeconds: state.totalSeconds,
      remainingMs: 0,
      startedAtMs: null,
    };
  }
  const nextSeconds = Math.ceil(nextRemainingMs / 1000);
  return {
    status: 'paused',
    totalSeconds: Math.min(
      REST_TIMER_MAX_SECONDS,
      Math.max(state.totalSeconds, nextSeconds),
    ),
    remainingMs: nextRemainingMs,
    startedAtMs: null,
  };
}

export function skipRestTimer(state: RestTimerState): RestTimerState {
  return {
    status: 'idle',
    totalSeconds: state.totalSeconds,
    remainingMs: 0,
    startedAtMs: null,
  };
}

export function settleRestTimer(
  state: RestTimerState,
  nowMs: number,
): RestTimerState {
  if (state.status !== 'running') return state;
  const remainingMs = remainingMsAt(state, nowMs);
  if (remainingMs <= 0) {
    return {
      status: 'done',
      totalSeconds: state.totalSeconds,
      remainingMs: 0,
      startedAtMs: null,
    };
  }
  return state;
}

export function tickRestTimer(
  state: RestTimerState,
  nowMs: number,
): RestTimerView {
  if (state.status === 'idle') {
    return {
      status: 'idle',
      remainingSeconds: 0,
      totalSeconds: state.totalSeconds,
    };
  }
  if (state.status === 'done') {
    return {
      status: 'done',
      remainingSeconds: 0,
      totalSeconds: state.totalSeconds,
    };
  }
  if (state.status === 'paused') {
    const remainingSeconds = Math.ceil(clampMs(state.remainingMs) / 1000);
    if (remainingSeconds <= 0) {
      return {
        status: 'done',
        remainingSeconds: 0,
        totalSeconds: state.totalSeconds,
      };
    }
    return {
      status: 'paused',
      remainingSeconds,
      totalSeconds: state.totalSeconds,
    };
  }
  const remainingMs = remainingMsAt(state, nowMs);
  if (remainingMs <= 0) {
    return {
      status: 'done',
      remainingSeconds: 0,
      totalSeconds: state.totalSeconds,
    };
  }
  return {
    status: 'running',
    remainingSeconds: Math.ceil(remainingMs / 1000),
    totalSeconds: state.totalSeconds,
  };
}

export function createRestTimer(initialSeconds?: number): RestTimerController {
  const defaultSeconds = clampRestSeconds(initialSeconds);
  let state = createRestTimerState(defaultSeconds);

  const viewAt = (nowMs: number): RestTimerView => {
    state = settleRestTimer(state, nowMs);
    return tickRestTimer(state, nowMs);
  };

  return {
    start(seconds, nowMs) {
      state = startRestTimer(seconds, nowMs, defaultSeconds);
      return tickRestTimer(state, nowMs);
    },
    pause(nowMs) {
      state = pauseRestTimer(state, nowMs);
      return tickRestTimer(state, nowMs);
    },
    resume(nowMs) {
      state = resumeRestTimer(state, nowMs);
      return tickRestTimer(state, nowMs);
    },
    adjust(deltaSeconds, nowMs) {
      state = adjustRestTimer(state, deltaSeconds, nowMs);
      return tickRestTimer(state, nowMs);
    },
    skip() {
      state = skipRestTimer(state);
      return tickRestTimer(state, 0);
    },
    tick(nowMs) {
      return viewAt(nowMs);
    },
    snapshot(nowMs) {
      return nowMs === undefined
        ? tickRestTimer(state, state.startedAtMs ?? 0)
        : viewAt(nowMs);
    },
  };
}

export function formatRestSeconds(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, Math.round(seconds)) : 0;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
