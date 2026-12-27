import { useSyncExternalStore } from 'react';
import { GraduationCap } from 'lucide-react';
import { getScaleSpec, simulateTargetGpa, summarizeGpa } from './domain';
import { gpaStore } from './storage';
import './styles.css';

function formatGpa(value: number | null): string {
  return value === null ? '—' : value.toFixed(2);
}

function targetBadgeLabel(status: 'achieved' | 'feasible' | 'impossible' | 'invalid'): string {
  switch (status) {
    case 'achieved':
      return '已达成';
    case 'feasible':
      return '可行';
    case 'impossible':
      return '超出上限';
    case 'invalid':
      return '待配置';
  }
}

function targetBadgeClass(status: 'achieved' | 'feasible' | 'impossible' | 'invalid'): string {
  switch (status) {
    case 'achieved':
      return 'gpa-pill gpa-pill--success';
    case 'feasible':
      return 'gpa-pill';
    case 'impossible':
      return 'gpa-pill gpa-pill--error';
    case 'invalid':
      return 'gpa-pill gpa-pill--pf';
  }
}

export function GpaDashboardCard() {
  const state = useSyncExternalStore(
    gpaStore.subscribe,
    gpaStore.getState,
    gpaStore.getServerState,
  );
  const { snapshot, status } = state;
  const spec = getScaleSpec(snapshot.scale);
  const summary = summarizeGpa(snapshot.courses, snapshot.scale);
  const targetSim = simulateTargetGpa({
    currentGpa: summary.confirmedGpa,
    completedGradedCredits: summary.gradedCredits,
    remainingCredits: snapshot.target.remainingCredits,
    targetGpa: snapshot.target.targetGpa,
    maxGpa: spec.maxGpa,
  });

  const delta = summary.confirmedGpa !== null && summary.projectedGpa !== null
    ? summary.projectedGpa - summary.confirmedGpa
    : null;

  return (
    <section className="gpa-dashboard-card" aria-label="学分绩点概览">
      <header>
        <h2>
          <GraduationCap size={17} aria-hidden="true" />
          学分绩点
        </h2>
        <span className="gpa-pill">{spec.shortLabel}</span>
      </header>

      {status === 'corrupted' ? (
        <p className="gpa-card-empty" role="alert">
          本地绩点存储格式异常（原始数据未覆盖），请前往侧边栏「绩点」页恢复或重置。
        </p>
      ) : summary.courseCount === 0 ? (
        <p className="gpa-card-empty">
          尚未录入课程成绩。前往侧边栏「绩点」页添加已出分或 What-if 模拟课程，反推保研与奖学金目标线。
        </p>
      ) : (
        <>
          <div className="gpa-card-metrics">
            <div className="gpa-card-metric">
              <span>已确认绩点</span>
              <strong>{formatGpa(summary.confirmedGpa)}</strong>
              <small>满分 {spec.maxGpa.toFixed(1)} · 计绩点 {summary.gradedCredits.toFixed(1)} 学分</small>
            </div>
            <div className="gpa-card-metric">
              <span>{summary.plannedCount > 0 ? '模拟预估绩点' : '加权均分'}</span>
              <strong>
                {summary.plannedCount > 0
                  ? formatGpa(summary.projectedGpa)
                  : (summary.weightedAvgScore === null ? '—' : summary.weightedAvgScore.toFixed(1))}
              </strong>
              <small>
                {summary.plannedCount > 0
                  ? (delta !== null
                    ? `${delta >= 0 ? '+' : ''}${delta.toFixed(2)}（含 ${summary.plannedCount} 门模拟）`
                    : `含 ${summary.plannedCount} 门模拟课程`)
                  : `已获学分 ${summary.earnedCredits.toFixed(1)}`}
              </small>
            </div>
            <div className="gpa-card-metric">
              <span>已获学分</span>
              <strong>{summary.earnedCredits.toFixed(1)}</strong>
              <small>
                已确认 {summary.completedCount} 门
                {summary.plannedCount > 0 ? ` · 模拟 ${summary.plannedCount} 门` : ''}
              </small>
            </div>
          </div>

          <div className="gpa-card-footer">
            <span>
              目标线 {snapshot.target.targetGpa.toFixed(2)}（剩余 {snapshot.target.remainingCredits.toFixed(1)} 学分）：
              {targetSim.status === 'feasible' && targetSim.requiredGpa !== null
                ? `需均绩 ${targetSim.requiredGpa.toFixed(2)}`
                : targetSim.status === 'achieved'
                  ? '已锁定达标'
                  : targetSim.status === 'impossible'
                    ? `最高可达 ${targetSim.maxPossibleGpa?.toFixed(2) ?? '—'}`
                    : '请在绩点页设置参数'}
            </span>
            <span className={targetBadgeClass(targetSim.status)}>
              {targetBadgeLabel(targetSim.status)}
            </span>
          </div>
        </>
      )}
    </section>
  );
}
