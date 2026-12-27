import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { Pause, Play, RotateCcw, TimerReset } from 'lucide-react';
import { DialogContent, DialogHeader, DialogTitle, DialogDescription } from '../../components/ui/dialog';
import { Button } from '../../components/ui/button';
import { createFocusTimerController, type FocusTarget, type FocusTimerClock, type FocusTimerPorts } from './focus-timer-controller';

const monotonic: FocusTimerClock = () => performance.now();

export function useFocusTimer(
  desktop: Pick<NonNullable<Window['qishiDesktop']>, 'recordActivity' | 'notify'> | undefined,
  focused: FocusTarget | undefined,
  showNotice: (message: string) => void,
  clock: FocusTimerClock = monotonic,
) {
  const [controller] = useState(() => createFocusTimerController());
  const ports = useRef<FocusTimerPorts>({ desktop, focused, onNotice: showNotice, clock });
  useLayoutEffect(() => {
    ports.current = { desktop, focused, onNotice: showNotice, clock };
  });
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);

  useEffect(() => {
    if (!snapshot.pomodoroRunning) return;
    const refresh = () => {
      void controller.tick(ports.current);
    };
    const timer = window.setInterval(refresh, 250);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [controller, snapshot.pomodoroRunning]);

  const togglePomodoro = () => controller.toggle(ports.current);
  const choosePomodoroMinutes = (minutes: number) => controller.chooseMinutes(minutes, ports.current);

  return {
    pomodoroSeconds: snapshot.pomodoroSeconds,
    pomodoroMinutes: snapshot.pomodoroMinutes,
    pomodoroRunning: snapshot.pomodoroRunning,
    busy: snapshot.busy,
    pendingFinish: snapshot.pendingFinish,
    togglePomodoro,
    choosePomodoroMinutes,
  };
}

export function FocusTimerDialog({ pomodoroSeconds, pomodoroMinutes, pomodoroRunning, busy, pendingFinish, choosePomodoroMinutes, togglePomodoro }: ReturnType<typeof useFocusTimer>) {
  return <DialogContent className="qishi-dialog pomodoro-dialog">
          <DialogHeader><div className="detail-icon ai"><TimerReset /></div><DialogTitle>番茄钟专注</DialogTitle><DialogDescription>选择一段专注时长。倒计时结束后会发送系统提醒。</DialogDescription></DialogHeader>
          <div className="pomodoro-presets">{[25, 45, 60].map((minutes) => <button key={minutes} className={pomodoroMinutes === minutes ? 'active' : ''} disabled={busy} onClick={() => void choosePomodoroMinutes(minutes)}>{minutes}<small>分钟</small></button>)}</div>
          <div className="pomodoro-clock" style={{ '--pomodoro-progress': `${pomodoroMinutes ? (1 - pomodoroSeconds / (pomodoroMinutes * 60)) * 360 : 0}deg` } as CSSProperties}><span><small>{pomodoroRunning ? '专注中' : pendingFinish ? '待保存' : pomodoroSeconds === 0 ? '已完成' : '准备开始'}</small><strong>{String(Math.floor(pomodoroSeconds / 60)).padStart(2, '0')}:{String(pomodoroSeconds % 60).padStart(2, '0')}</strong></span></div>
          <div className="pomodoro-actions"><Button variant="outline" disabled={busy} onClick={() => void choosePomodoroMinutes(pomodoroMinutes)}><RotateCcw />重置</Button><Button disabled={busy} onClick={() => { void togglePomodoro(); }}>{pomodoroRunning ? <Pause /> : <Play />}{pomodoroRunning ? '暂停' : '开始专注'}</Button></div>
        </DialogContent>;
}
