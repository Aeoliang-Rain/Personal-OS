'use client';

import { useEffect, useState } from 'react';
import { Pause, Play, RotateCcw, SkipForward, Timer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  REST_TIMER_MAX_SECONDS,
  adjustRestTimer,
  formatRestSeconds,
  pauseRestTimer,
  resumeRestTimer,
  settleRestTimer,
  skipRestTimer,
  startRestTimer,
  tickRestTimer,
  type RestTimerState,
} from './rest-timer';

export type RestTimerBarProps = {
  exerciseName: string;
  initialSeconds: number;
  startedAtMs: number;
  onDismiss: () => void;
};

export function monotonicNow(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

const statusText: Record<RestTimerState['status'], string> = {
  idle: '待开始',
  running: '休息中',
  paused: '已暂停',
  done: '休息完成',
};

export function RestTimerBar({
  exerciseName,
  initialSeconds,
  startedAtMs,
  onDismiss,
}: RestTimerBarProps) {
  const [timer, setTimer] = useState<RestTimerState>(() =>
    startRestTimer(initialSeconds, startedAtMs),
  );
  const [nowMs, setNowMs] = useState<number>(startedAtMs);

  useEffect(() => {
    if (timer.status !== 'running') return;
    const id = window.setInterval(() => {
      const now = monotonicNow();
      setNowMs(now);
      setTimer((current) => settleRestTimer(current, now));
    }, 200);
    return () => {
      window.clearInterval(id);
    };
  }, [timer.status]);

  const view = tickRestTimer(timer, nowMs);
  const progressPercent =
    view.totalSeconds > 0
      ? Math.max(0, Math.min(100, (view.remainingSeconds / view.totalSeconds) * 100))
      : 0;

  const handleAdjust = (deltaSeconds: number) => {
    const now = monotonicNow();
    setNowMs(now);
    setTimer((current) => adjustRestTimer(current, deltaSeconds, now));
  };

  const handlePause = () => {
    const now = monotonicNow();
    setNowMs(now);
    setTimer((current) => pauseRestTimer(current, now));
  };

  const handleResume = () => {
    const now = monotonicNow();
    setNowMs(now);
    setTimer((current) => resumeRestTimer(current, now));
  };

  const handleRestart = () => {
    const now = monotonicNow();
    setNowMs(now);
    setTimer(startRestTimer(initialSeconds, now));
  };

  const handleSkip = () => {
    setTimer((current) => skipRestTimer(current));
    onDismiss();
  };

  return (
    <section
      className={`health-section rest-timer-bar rest-timer-${view.status}`}
      aria-label="组间休息计时器"
    >
      <div className="health-heading">
        <div className="rest-timer-title">
          <Timer size={18} aria-hidden="true" />
          <strong>组间休息 · {exerciseName}</strong>
          <span className="fitness-metric-chip">{statusText[view.status]}</span>
        </div>
        <output className="rest-timer-clock" aria-live="polite">
          {formatRestSeconds(view.remainingSeconds)}
          <small> / {formatRestSeconds(view.totalSeconds)}</small>
        </output>
      </div>
      <div className="rest-timer-track" aria-hidden="true">
        <div
          className="rest-timer-fill"
          style={{ width: `${progressPercent}%` }}
        />
      </div>
      <div className="health-actions">
        <Button
          type="button"
          variant="outline"
          disabled={view.status === 'done' || view.status === 'idle'}
          onClick={() => handleAdjust(-15)}
        >
          -15s
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={
            view.status === 'done' ||
            view.status === 'idle' ||
            view.remainingSeconds >= REST_TIMER_MAX_SECONDS
          }
          onClick={() => handleAdjust(15)}
        >
          +15s
        </Button>
        {view.status === 'running' && (
          <Button type="button" variant="outline" onClick={handlePause}>
            <Pause />
            暂停
          </Button>
        )}
        {view.status === 'paused' && (
          <Button type="button" onClick={handleResume}>
            <Play />
            继续
          </Button>
        )}
        {view.status === 'done' && (
          <Button type="button" variant="outline" onClick={handleRestart}>
            <RotateCcw />
            重新计时
          </Button>
        )}
        <Button type="button" variant="ghost" onClick={handleSkip}>
          <SkipForward />
          {view.status === 'done' ? '关闭' : '跳过'}
        </Button>
      </div>
      <small>仅页面内临时计时，不会修改或保存训练记录。</small>
    </section>
  );
}
