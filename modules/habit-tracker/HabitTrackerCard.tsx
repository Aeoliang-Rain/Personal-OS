import { useEffect, useState, useSyncExternalStore } from 'react';
import { CheckCircle2, Circle, Flame } from 'lucide-react';
import {
  computeHabitOverview,
  computeHabitStats,
  getBeijingToday,
} from './model';
import { habitTrackerStore } from './store';
import './styles.css';

function useBeijingToday(): string {
  const [todayIso, setTodayIso] = useState<string>(() => getBeijingToday());

  useEffect(() => {
    const refresh = () => {
      const next = getBeijingToday();
      setTodayIso((prev) => (prev === next ? prev : next));
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  return todayIso;
}

export function HabitTrackerCard() {
  const state = useSyncExternalStore(
    habitTrackerStore.subscribe,
    habitTrackerStore.getState,
    habitTrackerStore.getState,
  );
  const todayIso = useBeijingToday();
  const [feedback, setFeedback] = useState<string>('');

  const overview = computeHabitOverview(state.snapshot.habits, todayIso);
  const activeHabits = state.snapshot.habits.filter((item) => !item.archived);
  const quickHabits = activeHabits.slice(0, 4);

  function handleQuickToggle(habitId: string) {
    const result = habitTrackerStore.toggleCheckin(habitId, todayIso, todayIso);
    if (!result.ok) {
      setFeedback(result.error);
      return;
    }
    setFeedback('');
  }

  return (
    <section className="habit-dashboard-card" aria-label="每日习惯打卡总览">
      <div className="habit-card-head">
        <div className="habit-card-title">
          <Flame size={17} aria-hidden="true" />
          <strong>每日习惯</strong>
          <small>{todayIso}</small>
        </div>
        {state.status === 'corrupt' ? (
          <span className="habit-badge habit-badge--muted">数据待恢复</span>
        ) : (
          <span
            className={`habit-badge ${
              overview.activeCount > 0 && overview.checkedTodayCount === overview.activeCount
                ? 'habit-badge--success'
                : ''
            }`}
          >
            今日 {overview.checkedTodayCount}/{overview.activeCount} · {overview.todayCompletionRate}%
          </span>
        )}
      </div>

      {state.status === 'corrupt' ? (
        <p className="habit-kpi-sub">
          检测到本地习惯数据损坏，已保留原始备份。请从侧边栏进入「习惯」页导出备份后重建或导入。
        </p>
      ) : activeHabits.length === 0 ? (
        <p className="habit-kpi-sub">
          暂无进行中的习惯。打开侧边栏「习惯」页面添加每日目标并开启连续打卡。
        </p>
      ) : (
        <>
          <progress
            className="habit-card-progress"
            aria-label="今日习惯完成进度"
            value={overview.todayCompletionRate}
            max={100}
          />

          <div className="habit-card-meta">
            <span>
              当前最长连续：
              <b>
                {overview.topActiveStreak
                  ? `${overview.topActiveStreak.name} · ${overview.topActiveStreak.currentStreak} 天`
                  : '今日待开启'}
              </b>
            </span>
            <span>
              本周达标：
              <b>
                {overview.weeklyMetCount}/{overview.activeCount}
              </b>
            </span>
          </div>

          <div className="habit-quick-list">
            {quickHabits.map((habit) => {
              const stats = computeHabitStats(habit, todayIso);
              return (
                <button
                  key={habit.id}
                  type="button"
                  className={`habit-quick-chip ${stats.checkedToday ? 'habit-quick-chip--checked' : ''}`}
                  aria-pressed={stats.checkedToday}
                  onClick={() => handleQuickToggle(habit.id)}
                >
                  {stats.checkedToday ? (
                    <CheckCircle2 size={14} aria-hidden="true" />
                  ) : (
                    <Circle size={14} aria-hidden="true" />
                  )}
                  <span>{habit.name}</span>
                  <small>{stats.currentStreak}天</small>
                </button>
              );
            })}
            {activeHabits.length > quickHabits.length && (
              <span className="habit-badge habit-badge--muted">
                +{activeHabits.length - quickHabits.length} 项
              </span>
            )}
          </div>
        </>
      )}

      {feedback && <output className="habit-kpi-sub">{feedback}</output>}
    </section>
  );
}

export default HabitTrackerCard;
