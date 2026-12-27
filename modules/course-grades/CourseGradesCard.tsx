import { useSyncExternalStore } from 'react';
import { AlertTriangle, Calculator } from 'lucide-react';
import {
  formatNumber,
  summarizeCoursesForDashboard,
  type DashboardCourseHighlight,
  type TargetLadderEntry,
} from './calculator';
import { courseGradesStore } from './store';
import './styles.css';

function formatCardBadge(highlight: DashboardCourseHighlight): {
  text: string;
  toneClass: string;
} {
  const { passEntry, focusEntry } = highlight;
  if (passEntry.status === 'impossible') {
    return { text: '及格不可达', toneClass: 'cg-pill-impossible' };
  }
  if (passEntry.status === 'reachable') {
    const pct = passEntry.requiredPctOnRemaining ?? 0;
    const rawPart =
      passEntry.requiredRawScore !== null && passEntry.requiredRawMaxScore !== null
        ? ` (${formatNumber(passEntry.requiredRawScore, 1)}/${formatNumber(passEntry.requiredRawMaxScore, 1)})`
        : '';
    return {
      text: `及格需 ${formatNumber(pct, 1)}%${rawPart}`,
      toneClass: pct >= 75 ? 'cg-pill-tight' : 'cg-pill-reachable',
    };
  }
  if (focusEntry.status === 'achieved') {
    return {
      text: `目标 ${formatNumber(focusEntry.targetScore, 1)} 已稳`,
      toneClass: 'cg-pill-achieved',
    };
  }
  if (focusEntry.status === 'impossible') {
    return {
      text: `已稳过 · ${formatNumber(focusEntry.targetScore, 1)}不可达`,
      toneClass: 'cg-pill-tight',
    };
  }
  const focusPct = focusEntry.requiredPctOnRemaining ?? 0;
  return {
    text: `已稳过 · ${formatNumber(focusEntry.targetScore, 1)}需 ${formatNumber(focusPct, 1)}%`,
    toneClass: focusPct >= 85 ? 'cg-pill-tight' : 'cg-pill-achieved',
  };
}

function formatFocusDetail(entry: TargetLadderEntry): string {
  if (entry.status === 'achieved') {
    return `目标 ${formatNumber(entry.targetScore, 1)} 分已保底达成`;
  }
  if (entry.status === 'impossible') {
    return `目标 ${formatNumber(entry.targetScore, 1)} 分不可达（差 ${formatNumber(entry.shortfall, 1)} 分）`;
  }
  if (entry.requiredRawScore !== null && entry.requiredRawMaxScore !== null) {
    return `目标 ${formatNumber(entry.targetScore, 1)} 分需剩余项 ${formatNumber(entry.requiredRawScore, 1)}/${formatNumber(entry.requiredRawMaxScore, 1)}（${formatNumber(entry.requiredPctOnRemaining ?? 0, 1)}%）`;
  }
  return `目标 ${formatNumber(entry.targetScore, 1)} 分需剩余权重均达 ${formatNumber(entry.requiredPctOnRemaining ?? 0, 1)}%`;
}

export function CourseGradesCard() {
  const state = useSyncExternalStore(
    courseGradesStore.subscribe,
    courseGradesStore.getSnapshot,
    courseGradesStore.getServerSnapshot,
  );
  const summary = summarizeCoursesForDashboard(state.courses);
  const visibleHighlights = summary.highlights.slice(0, 4);

  return (
    <section className="cg-card" aria-label="课程平时分与期末保分摘要">
      <header className="cg-card-header">
        <h2>
          <Calculator size={16} aria-hidden="true" />
          <span>课程平时分与期末保分</span>
        </h2>
        <div className="cg-card-summary">
          {summary.totalCourses === 0 ? (
            <span>尚未录入课程</span>
          ) : (
            <>
              <span>待考 {summary.inProgressCount} 门</span>
              <span>已保底及格 {summary.guaranteedPassCount} 门</span>
              {summary.completedCount > 0 && <span>已出总评 {summary.completedCount} 门</span>}
              {summary.passAtRiskCount > 0 && (
                <span className="cg-pill cg-pill-tight">
                  及格需重点冲刺 {summary.passAtRiskCount} 门
                </span>
              )}
            </>
          )}
        </div>
      </header>

      {state.storageWarning && (
        <output className="cg-banner cg-banner-warning">
          <span>
            <AlertTriangle size={14} aria-hidden="true" /> {state.storageWarning}
          </span>
        </output>
      )}

      {summary.totalCourses === 0 ? (
        <p className="cg-card-empty">
          在左侧「保分」页按课程录入平时作业、实验、期中占比与得分，实时计算保底分、最高上限及期末需考分数线。
        </p>
      ) : visibleHighlights.length > 0 ? (
        <div className="cg-card-grid">
          {visibleHighlights.map((highlight) => {
            const badge = formatCardBadge(highlight);
            const { course, evaluation, focusEntry } = highlight;
            return (
              <article key={course.id} className="cg-card-item">
                <div className="cg-card-item-top">
                  <strong>{course.name}</strong>
                  <span className={`cg-pill ${badge.toneClass}`}>{badge.text}</span>
                </div>
                <div className="cg-card-item-meta">
                  保底 {formatNumber(evaluation.guaranteedFloor, 1)} · 上限{' '}
                  {formatNumber(evaluation.maxCeiling, 1)} · 剩余权重{' '}
                  {formatNumber(evaluation.remainingWeightPct, 1)}%
                </div>
                <div className="cg-card-item-meta">{formatFocusDetail(focusEntry)}</div>
              </article>
            );
          })}
        </div>
      ) : (
        <p className="cg-card-empty">
          {summary.completedCount > 0
            ? `已录入的 ${summary.completedCount} 门有效课程均已全部出分，无待考期末项。`
            : '当前录入的课程权重之和尚不等于 100%，请前往「保分」页调整考核占比。'}
        </p>
      )}

      {summary.invalidWeightCount > 0 && (
        <p className="cg-card-empty">
          另有 {summary.invalidWeightCount} 门课程考核权重之和不等于 100%，待修正后参与保分计算。
        </p>
      )}
    </section>
  );
}

export default CourseGradesCard;
