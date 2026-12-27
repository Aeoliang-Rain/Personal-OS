import { useSyncExternalStore } from 'react';
import {
  formatDeadlineLabel,
  formatPaceLabel,
  formatUnitTotals,
  getBeijingToday,
  READING_TYPE_LABELS,
  READING_URGENCY_LABELS,
  summarizeReadingLog,
} from './model';
import { readingLogStore, type ReadingLogStore } from './store';
import './styles.css';

export type ReadingLogCardProps = Readonly<{
  store?: ReadingLogStore;
  todayIso?: string;
}>;

export function ReadingLogCard({ store = readingLogStore, todayIso }: ReadingLogCardProps = {}) {
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getServerState);
  const today = todayIso ?? getBeijingToday();
  const summary = summarizeReadingLog(state.snapshot, today);
  const tightest = summary.tightestItem;

  return (
    <section className="reading-log-card" aria-label="阅读进度概览">
      <div className="reading-log-card-head">
        <strong>阅读进度</strong>
        <span className="reading-log-pill">
          在读 {summary.activeCount} 项 · 已完成 {summary.completedCount} 项
        </span>
      </div>

      {state.status === 'corrupt' ? (
        <div className="reading-log-banner reading-log-banner--error" role="alert">
          <span>本地阅读记录数据已损坏，已保留原始备份。请前往「阅读」页查看备份并确认恢复。</span>
        </div>
      ) : summary.totalItems === 0 ? (
        <p className="reading-log-subtitle">
          暂无阅读追踪条目，可在左侧「阅读」页添加教材、论文或书籍以追踪阅读节奏。
        </p>
      ) : (
        <>
          <div className="reading-log-card-stats">
            <span>平均进度 {summary.averageProgressPercent}%</span>
            <span>
              近 7 日：{summary.recent7dSessions} 次记录 · {formatUnitTotals(summary.recent7dByUnit)}（日均 {summary.recent7dVelocity}）
            </span>
            {summary.overdueCount > 0 && (
              <span className="reading-log-status reading-log-status--overdue">
                已逾期 {summary.overdueCount}
              </span>
            )}
            {summary.tightCount > 0 && (
              <span className="reading-log-status reading-log-status--tight">
                进度偏紧 {summary.tightCount}
              </span>
            )}
          </div>

          {tightest ? (
            <div className="reading-log-card-focus">
              <div className="reading-log-card-focus-top">
                <span>
                  最紧迫目标：<strong>{tightest.item.title}</strong>（{READING_TYPE_LABELS[tightest.item.type]}）
                </span>
                <span className={`reading-log-status reading-log-status--${tightest.metrics.urgency}`}>
                  {READING_URGENCY_LABELS[tightest.metrics.urgency]}
                </span>
              </div>
              <div className="reading-log-progress-bar" aria-hidden="true">
                <div
                  className={`reading-log-progress-fill reading-log-progress-fill--${tightest.metrics.urgency}`}
                  style={{ width: `${tightest.metrics.progressPercent}%` }}
                />
              </div>
              <div className="reading-log-metrics-row">
                <span>
                  {tightest.item.completedUnits}/{tightest.item.totalUnits} {tightest.item.unit}（{tightest.metrics.progressPercent}%）
                </span>
                <span>{formatDeadlineLabel(tightest.metrics, tightest.item.targetDate)}</span>
                <span>{formatPaceLabel(tightest.metrics, tightest.item.unit)}</span>
              </div>
            </div>
          ) : (
            <p className="reading-log-subtitle">
              当前在读项目均未设置截止日期，可按近 7 日节奏自由推进。
            </p>
          )}
        </>
      )}
    </section>
  );
}
