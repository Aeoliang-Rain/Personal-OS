import { useEffect, useLayoutEffect, useState, useSyncExternalStore, type CSSProperties, type SubmitEvent } from 'react';
import { Pause, Play, RotateCcw, TimerReset } from 'lucide-react';
import { DialogContent, DialogHeader, DialogTitle, DialogDescription } from '../../components/ui/dialog';
import { Button } from '../../components/ui/button';
import {
  POMODORO_POLICY_BOUNDS,
  createPomodoroTimerController,
  describeCycleBanner,
  isBreakPhase,
  phaseDurationSeconds,
  type BreakPhase,
  type PomodoroCyclePolicyInput,
} from './pomodoro-cycle';

type Clock = () => number;
type FocusTimerDesktop = Pick<NonNullable<Window['qishiDesktop']>, 'recordActivity' | 'notify'>;
const monotonic: Clock = () => performance.now();

export function useFocusTimer(
  desktop: FocusTimerDesktop | undefined,
  focused: { id: string; taskId?: string | null } | undefined,
  showNotice: (message: string) => void,
  clock: Clock = monotonic,
  initialPolicy?: PomodoroCyclePolicyInput,
) {
  const [controller] = useState(() =>
    createPomodoroTimerController({
      desktop,
      focused,
      showNotice,
      clock,
      policy: initialPolicy,
    }),
  );

  useLayoutEffect(() => {
    controller.setDeps({ desktop, focused, showNotice, clock });
  }, [controller, desktop, focused, showNotice, clock]);

  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);

  useEffect(() => {
    if (!snapshot.pomodoroRunning) return;
    const refresh = () => {
      controller.tick();
    };
    const timer = window.setInterval(refresh, 250);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [controller, snapshot.pomodoroRunning]);

  const togglePomodoro = () => controller.toggle();
  const choosePomodoroMinutes = (minutes: number) => controller.chooseFocusMinutes(minutes);
  const startBreak = (phase?: BreakPhase) => controller.startBreak(phase);
  const skipBreak = () => {
    controller.skipBreak();
  };
  const returnToFocus = () => {
    controller.returnToFocus();
  };
  const resetTimer = () => controller.resetCurrentPhase();
  const resetCycle = () => controller.resetCycle();
  const updatePolicy = (patch: PomodoroCyclePolicyInput): string | null => {
    try {
      controller.updatePolicy(patch);
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : '休息节奏配置无效';
    }
  };

  return {
    pomodoroSeconds: snapshot.pomodoroSeconds,
    pomodoroMinutes: snapshot.pomodoroMinutes,
    pomodoroRunning: snapshot.pomodoroRunning,
    busy: snapshot.busy,
    pendingFinish: snapshot.pendingFinish,
    phase: snapshot.phase,
    completedRounds: snapshot.completedRounds,
    pendingBreak: snapshot.pendingBreak,
    policy: snapshot.policy,
    togglePomodoro,
    choosePomodoroMinutes,
    startBreak,
    skipBreak,
    returnToFocus,
    resetTimer,
    resetCycle,
    updatePolicy,
  };
}

export function FocusTimerDialog({
  pomodoroSeconds,
  pomodoroMinutes,
  pomodoroRunning,
  busy,
  pendingFinish,
  phase,
  completedRounds,
  pendingBreak,
  policy,
  choosePomodoroMinutes,
  togglePomodoro,
  startBreak,
  skipBreak,
  returnToFocus,
  resetTimer,
  resetCycle,
  updatePolicy,
}: ReturnType<typeof useFocusTimer>) {
  const [shortDraft, setShortDraft] = useState(String(policy.shortBreakMinutes));
  const [longDraft, setLongDraft] = useState(String(policy.longBreakMinutes));
  const [intervalDraft, setIntervalDraft] = useState(String(policy.longBreakInterval));
  const [policyError, setPolicyError] = useState<string | null>(null);

  const banner = describeCycleBanner({ phase, completedRounds, pendingBreak, policy });
  const totalSeconds = phaseDurationSeconds(phase, pomodoroMinutes, policy);
  const progressDeg = totalSeconds > 0 ? Math.min(360, Math.max(0, (1 - pomodoroSeconds / totalSeconds) * 360)) : 0;
  const phaseLabel =
    phase === 'short_break'
      ? pomodoroRunning
        ? '短休中'
        : '短休暂停'
      : phase === 'long_break'
        ? pomodoroRunning
          ? '长休中'
          : '长休暂停'
        : pomodoroRunning
          ? '专注中'
          : pendingFinish
            ? '待保存'
            : pendingBreak
              ? '本轮完成'
              : pomodoroSeconds === 0
                ? '已完成'
                : '准备开始';

  const applyPolicy = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parseDraft = (raw: string) => (raw.trim() === '' ? Number.NaN : Number(raw));
    const error = updatePolicy({
      shortBreakMinutes: parseDraft(shortDraft),
      longBreakMinutes: parseDraft(longDraft),
      longBreakInterval: parseDraft(intervalDraft),
    });
    setPolicyError(error);
  };

  return (
    <DialogContent className="qishi-dialog pomodoro-dialog">
      <DialogHeader>
        <div className="detail-icon ai">
          <TimerReset />
        </div>
        <DialogTitle>番茄钟专注</DialogTitle>
        <DialogDescription>选择一段专注时长。专注结束后按轮次提示休息，休息不计入专注执行记录。</DialogDescription>
      </DialogHeader>

      <div className="pomodoro-cycle-meta">
        <span>
          已完成 <strong>{completedRounds}</strong> 轮专注 · 短休 {policy.shortBreakMinutes} 分钟 / 每{' '}
          {policy.longBreakInterval} 轮长休 {policy.longBreakMinutes} 分钟
        </span>
        <div className="pomodoro-cycle-banner-actions">
          {phase === 'focus' && !pendingBreak && (
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void startBreak('short_break')}>
              进入短休
            </Button>
          )}
          {completedRounds > 0 && (
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void resetCycle()}>
              重置轮次
            </Button>
          )}
        </div>
      </div>

      {banner && (
        <div className={`pomodoro-cycle-banner ${banner.kind === 'pending_break' ? 'is-pending' : ''}`}>
          <output>{banner.text}</output>
          {banner.kind === 'pending_break' && <small>点击「开始休息」后开始本地休息倒计时，不会自动启动。</small>}
          <div className="pomodoro-cycle-banner-actions">
            {banner.kind === 'pending_break' ? (
              <>
                <Button type="button" size="sm" disabled={busy} onClick={() => void startBreak()}>
                  开始休息
                </Button>
                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={skipBreak}>
                  跳过休息
                </Button>
              </>
            ) : (
              <>
                <Button type="button" size="sm" disabled={busy} onClick={returnToFocus}>
                  返回专注
                </Button>
                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={skipBreak}>
                  跳过休息
                </Button>
              </>
            )}
          </div>
        </div>
      )}

      <div className="pomodoro-presets">
        {[25, 45, 60].map((minutes) => (
          <button
            type="button"
            key={minutes}
            className={phase === 'focus' && pomodoroMinutes === minutes ? 'active' : ''}
            disabled={busy}
            onClick={() => void choosePomodoroMinutes(minutes)}
          >
            {minutes}
            <small>分钟</small>
          </button>
        ))}
      </div>

      <div className="pomodoro-clock" style={{ '--pomodoro-progress': `${progressDeg}deg` } as CSSProperties}>
        <span>
          <small>{phaseLabel}</small>
          <strong>
            {String(Math.floor(pomodoroSeconds / 60)).padStart(2, '0')}:{String(pomodoroSeconds % 60).padStart(2, '0')}
          </strong>
        </span>
      </div>

      <div className="pomodoro-actions">
        <Button type="button" variant="outline" disabled={busy} onClick={() => void resetTimer()}>
          <RotateCcw />
          重置
        </Button>
        <Button
          type="button"
          disabled={busy}
          onClick={() => {
            void togglePomodoro();
          }}
        >
          {pomodoroRunning ? <Pause /> : <Play />}
          {pomodoroRunning ? '暂停' : isBreakPhase(phase) ? '继续休息' : '开始专注'}
        </Button>
      </div>

      <details className="pomodoro-cycle-settings">
        <summary>休息节奏设置</summary>
        <form onSubmit={applyPolicy}>
          <div className="pomodoro-cycle-policy-grid">
            <label>
              短休（{POMODORO_POLICY_BOUNDS.shortBreakMinutes.min}–{POMODORO_POLICY_BOUNDS.shortBreakMinutes.max} 分钟）
              <input
                type="number"
                min={POMODORO_POLICY_BOUNDS.shortBreakMinutes.min}
                max={POMODORO_POLICY_BOUNDS.shortBreakMinutes.max}
                step={1}
                value={shortDraft}
                onChange={(event) => {
                  setShortDraft(event.target.value);
                  setPolicyError(null);
                }}
              />
            </label>
            <label>
              长休（{POMODORO_POLICY_BOUNDS.longBreakMinutes.min}–{POMODORO_POLICY_BOUNDS.longBreakMinutes.max} 分钟）
              <input
                type="number"
                min={POMODORO_POLICY_BOUNDS.longBreakMinutes.min}
                max={POMODORO_POLICY_BOUNDS.longBreakMinutes.max}
                step={1}
                value={longDraft}
                onChange={(event) => {
                  setLongDraft(event.target.value);
                  setPolicyError(null);
                }}
              />
            </label>
            <label>
              长休间隔（{POMODORO_POLICY_BOUNDS.longBreakInterval.min}–{POMODORO_POLICY_BOUNDS.longBreakInterval.max} 轮）
              <input
                type="number"
                min={POMODORO_POLICY_BOUNDS.longBreakInterval.min}
                max={POMODORO_POLICY_BOUNDS.longBreakInterval.max}
                step={1}
                value={intervalDraft}
                onChange={(event) => {
                  setIntervalDraft(event.target.value);
                  setPolicyError(null);
                }}
              />
            </label>
          </div>
          {policyError && <p className="pomodoro-cycle-policy-error">{policyError}</p>}
          <div className="pomodoro-cycle-banner-actions" style={{ marginTop: 8 }}>
            <Button type="submit" size="sm" variant="outline">
              应用节奏
            </Button>
          </div>
        </form>
      </details>
    </DialogContent>
  );
}
