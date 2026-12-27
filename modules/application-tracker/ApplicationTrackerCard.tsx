import { useSyncExternalStore } from 'react';
import {
  formatCountdownLabel,
  getBeijingToday,
  summarizeApplications,
} from './model';
import { applicationTrackerStore } from './store';
import './styles.css';

export function ApplicationTrackerCard() {
  const state = useSyncExternalStore(
    applicationTrackerStore.subscribe,
    applicationTrackerStore.getSnapshot,
    applicationTrackerStore.getSnapshot,
  );

  const today = getBeijingToday();
  const summary = summarizeApplications(state.items, today);
  const nearestEvents = [
    ...summary.overdueDeadlines.slice(0, 1),
    ...summary.upcomingEvents.slice(0, 3),
  ].slice(0, 3);

  return (
    <section className="app-tracker-card" aria-label="申请投递追踪">
      <header className="app-tracker-card-header">
        <h2 className="app-tracker-card-title">申请投递追踪</h2>
        {state.status === 'corrupt' ? (
          <span className="app-tracker-card-pill is-error">存储备份待处理</span>
        ) : (
          <span className="app-tracker-card-pill">
            活跃 {summary.activeCount} / 共 {summary.totalCount} 条
          </span>
        )}
      </header>

      {state.status === 'corrupt' ? (
        <p className="app-tracker-card-empty">
          检测到本地申请数据格式异常，已保留原始备份未覆盖。请进入「申请追踪」页面查看备份并恢复。
        </p>
      ) : summary.totalCount === 0 ? (
        <p className="app-tracker-card-empty">
          还没有申请记录。可在左侧「申请追踪」登记实习、科研进组、奖学金、竞赛与深造投递进度。
        </p>
      ) : (
        <>
          <div className="app-tracker-card-metrics">
            <div className="app-tracker-metric">
              <span>进行中</span>
              <strong>{summary.inProgressCount}</strong>
              <small>已归档 {summary.archivedCount}</small>
            </div>
            <div className="app-tracker-metric">
              <span>已录用</span>
              <strong>{summary.funnel.offerCount}</strong>
              <small>总录用率 {summary.funnel.submittedToOfferRate}%</small>
            </div>
            <div className="app-tracker-metric">
              <span>材料完成度</span>
              <strong>{summary.checklistPercent}%</strong>
              <small>
                {summary.checklistCompleted}/{summary.checklistTotal} 项
              </small>
            </div>
          </div>

          <p className="app-tracker-card-funnel">
            转化漏斗：已投递及以上 {summary.funnel.submittedCount} → 面试及以上{' '}
            {summary.funnel.interviewCount}（{summary.funnel.submittedToInterviewRate}%）→ 已录用{' '}
            {summary.funnel.offerCount}（面试转录用 {summary.funnel.interviewToOfferRate}%）
          </p>

          {nearestEvents.length > 0 ? (
            <div className="app-tracker-card-events">
              {nearestEvents.map(event => {
                const badgeClass = event.overdue
                  ? 'app-tracker-countdown is-overdue'
                  : event.kind === 'interview'
                    ? 'app-tracker-countdown is-interview'
                    : event.daysRemaining <= 3
                      ? 'app-tracker-countdown is-urgent'
                      : 'app-tracker-countdown';
                const kindLabel = event.kind === 'interview' ? '面试' : '截止';
                return (
                  <div
                    key={`${event.recordId}-${event.kind}`}
                    className="app-tracker-event-chip"
                  >
                    <div>
                      <strong>
                        {event.organization} · {event.role}
                      </strong>
                      <small>
                        {kindLabel} {event.date} · {event.stage}
                      </small>
                    </div>
                    <span className={badgeClass}>{formatCountdownLabel(event.daysRemaining)}</span>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="app-tracker-card-empty">暂无即将到来的截止日期或面试日程。</p>
          )}
        </>
      )}
    </section>
  );
}

export default ApplicationTrackerCard;
