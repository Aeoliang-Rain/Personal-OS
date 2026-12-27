import { useSyncExternalStore } from 'react';
import {
  formatCents,
  formatMonthLabel,
  getBeijingCurrentMonth,
  getBeijingToday,
  getBudgetStatusLabel,
  summarizeMonthlyBudget,
} from './model';
import { studyBudgetStore } from './store';
import './styles.css';

export function StudyBudgetCard() {
  const state = useSyncExternalStore(
    studyBudgetStore.subscribe,
    studyBudgetStore.getState,
    studyBudgetStore.getState,
  );
  const todayIso = getBeijingToday();
  const currentMonth = getBeijingCurrentMonth();

  if (state.status === 'corrupt') {
    return (
      <article className="sb-card" aria-label="学习预算卡片">
        <div className="sb-card-head">
          <div>
            <h3 className="sb-card-title">学习预算簿</h3>
            <span className="sb-card-month">
              {formatMonthLabel(currentMonth)}
            </span>
          </div>
          <span className="sb-badge sb-badge-over">需恢复</span>
        </div>
        <div className="sb-card-alert">
          本地预算数据损坏，已保护原始备份。请进入「预算」页面复制原始数据并完成恢复。
        </div>
      </article>
    );
  }

  const summary = summarizeMonthlyBudget(
    state.snapshot,
    currentMonth,
    todayIso,
  );
  const isEmpty = summary.totalBudgetCents === 0 && summary.expenseCount === 0;

  return (
    <article className="sb-card" aria-label="学习预算卡片">
      <div className="sb-card-head">
        <div>
          <h3 className="sb-card-title">学习预算簿</h3>
          <span className="sb-card-month">
            {formatMonthLabel(summary.month)}（{summary.month}）
          </span>
        </div>
        <span className={`sb-badge sb-badge-${summary.overallStatus}`}>
          {getBudgetStatusLabel(summary.overallStatus)}
        </span>
      </div>

      {isEmpty ? (
        <p className="sb-muted">
          本月尚未设置预算或记录支出。打开侧栏「预算」设置生活费与学习预算包。
        </p>
      ) : (
        <>
          <div className="sb-card-metrics">
            <div className="sb-card-metric">
              <span className="sb-card-metric-label">本月已支出</span>
              <span className="sb-card-metric-value">
                {formatCents(summary.totalSpentCents)}
              </span>
            </div>
            <div className="sb-card-metric">
              <span className="sb-card-metric-label">
                {summary.overspentCents > 0 ? '已超支' : '剩余预算'}
              </span>
              <span
                className={`sb-card-metric-value ${
                  summary.overspentCents > 0 ? 'sb-kpi-value-over' : ''
                }`}
              >
                {summary.totalBudgetCents > 0
                  ? formatCents(
                      summary.overspentCents > 0
                        ? summary.overspentCents
                        : summary.remainingBudgetCents,
                    )
                  : '未设预算'}
              </span>
            </div>
            <div className="sb-card-metric">
              <span className="sb-card-metric-label">
                日均可用（余 {summary.remainingDays} 天）
              </span>
              <span className="sb-card-metric-value">
                {formatCents(summary.dailySafeSpendCents)}
              </span>
            </div>
          </div>

          <progress
            className={`sb-progress sb-progress-${summary.overallStatus}`}
            value={summary.progressPercent}
            max={100}
            aria-label="本月预算使用进度"
          />

          {summary.hasOverspendAlert ? (
            <div className="sb-card-alert">
              超支提醒：
              {summary.overallStatus === 'over'
                ? `本月总预算已超支 ${formatCents(summary.overspentCents)}`
                : ''}
              {summary.overallStatus === 'over' &&
              summary.overBudgetCategories.length > 0
                ? '；'
                : ''}
              {summary.overBudgetCategories.length > 0
                ? summary.overBudgetCategories
                    .map(
                      (cat) =>
                        `${cat.category}超支 ${formatCents(cat.overspentCents)}`,
                    )
                    .join('、')
                : ''}
            </div>
          ) : summary.watchCategories.length > 0 ? (
            <div className="sb-card-watch">
              预算预警：
              {summary.watchCategories
                .map((cat) => `${cat.category}已用 ${cat.utilizationPercent}%`)
                .join('、')}
            </div>
          ) : null}

          <div className="sb-card-foot">
            <span>
              预算{' '}
              {summary.totalBudgetCents > 0
                ? formatCents(summary.totalBudgetCents)
                : '未设置'}{' '}
              · {summary.expenseCount} 笔支出
            </span>
            <span>预计月末 {formatCents(summary.projectedMonthEndCents)}</span>
          </div>
        </>
      )}
    </article>
  );
}

export default StudyBudgetCard;
