import { useEffect, useId, useRef, useState } from 'react';
import {
  BookOpenCheck,
  CalendarPlus,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  TriangleAlert,
} from 'lucide-react';
import type { StudyTask } from '../domain.mjs';
import type {
  HomeworkDeadlineGroup,
  HomeworkDeadlineSummary,
} from '../homework';
import {
  analyzeHomeworkBottlenecks,
  formatHomeworkMinutes,
  formatHomeworkRadarMarkdown,
  type HomeworkBucketLoad,
} from '../homework-risk';

const groups: readonly {
  key: HomeworkDeadlineGroup;
  label: string;
  hint: string;
}[] = [
  { key: 'overdue', label: '已逾期', hint: '仍未完成' },
  { key: 'urgent', label: '即将到期', hint: '未来 72 小时' },
  { key: 'recent', label: '近期作业', hint: '3～7 天内' },
];
const visiblePerGroup = 3;

export type HomeworkDeadlinesCardProps = {
  summary: HomeworkDeadlineSummary;
  onOpen: (task: StudyTask) => void;
  onComplete: (task: StudyTask) => Promise<void>;
  onSchedule?: (task: StudyTask) => void;
  onManage: () => void;
  busy?: boolean;
  scheduledTaskIds?: ReadonlySet<string>;
};

function formatBucketEstimate(bucket: HomeworkBucketLoad): string {
  if (bucket.unscheduledCount === 0) return '';
  if (bucket.unscheduledWithEstimateCount === 0) return '（待估时）';
  const extra =
    bucket.unscheduledWithoutEstimateCount > 0
      ? ` +${bucket.unscheduledWithoutEstimateCount} 未估`
      : '';
  return `（约 ${formatHomeworkMinutes(bucket.unscheduledKnownMinutes)}${extra}）`;
}

export function HomeworkDeadlinesCard({
  summary,
  onOpen,
  onComplete,
  onSchedule,
  onManage,
  busy = false,
  scheduledTaskIds,
}: HomeworkDeadlinesCardProps) {
  const headingId = useId();
  const pending = useRef(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; text: string } | null>(null);
  const [expanded, setExpanded] = useState<HomeworkDeadlineGroup[]>([]);
  const [radarOpen, setRadarOpen] = useState(true);
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'fallback'>(
    'idle',
  );

  useEffect(
    () => () => {
      if (copyTimer.current !== null) clearTimeout(copyTimer.current);
    },
    [],
  );

  const complete = async (task: StudyTask) => {
    if (pending.current || busy) return;
    pending.current = true;
    setPendingId(task.id);
    setError(null);
    try {
      await onComplete(task);
    } catch (cause) {
      setError({
        id: task.id,
        text:
          cause instanceof Error ? cause.message : '未能保存完成状态，请重试。',
      });
    } finally {
      pending.current = false;
      setPendingId(null);
    }
  };

  const disabled = busy || pendingId !== null;
  const radar =
    summary.total > 0
      ? analyzeHomeworkBottlenecks(
          summary,
          scheduledTaskIds ? { scheduledTaskIds } : undefined,
        )
      : null;
  const radarMarkdown = radar ? formatHomeworkRadarMarkdown(radar) : '';

  const copyRadarMarkdown = async () => {
    if (!radarMarkdown) return;
    if (copyTimer.current !== null) {
      clearTimeout(copyTimer.current);
      copyTimer.current = null;
    }
    const clipboard =
      typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    if (clipboard && typeof clipboard.writeText === 'function') {
      try {
        await clipboard.writeText(radarMarkdown);
        setCopyStatus('copied');
        copyTimer.current = setTimeout(() => {
          copyTimer.current = null;
          setCopyStatus((previous) =>
            previous === 'copied' ? 'idle' : previous,
          );
        }, 2500);
        return;
      } catch {
        setCopyStatus('fallback');
        return;
      }
    }
    setCopyStatus('fallback');
  };

  const topRisk = radar?.highestRiskUnscheduled ?? null;

  return (
    <section className="homework-deadlines-card" aria-label="作业与截止提醒">
      <header className="homework-card-heading">
        <h2>
          <BookOpenCheck size={17} />
          作业与截止提醒{summary.total > 0 && <span>{summary.total}</span>}
        </h2>
        <button onClick={onManage} disabled={disabled}>
          查看任务
          <ChevronRight size={14} />
        </button>
      </header>
      {summary.total === 0 ? (
        <p className="homework-empty">
          暂无逾期或未来 7 天内到期的作业，按自己的节奏继续。
        </p>
      ) : (
        <>
          {radar && (
            <section
              className="homework-radar"
              aria-labelledby={`${headingId}-radar`}
            >
              <div className="homework-radar-header">
                <div className="homework-radar-title">
                  <TriangleAlert size={14} aria-hidden="true" />
                  <h3 id={`${headingId}-radar`}>负荷雷达</h3>
                  <span className="homework-radar-pill">
                    {radar.unscheduledCount > 0
                      ? `未排期 ${radar.unscheduledCount} 项`
                      : '均已排期'}
                    {radar.unscheduledWithEstimateCount > 0
                      ? ` · 已知 ${formatHomeworkMinutes(radar.unscheduledKnownMinutes)}`
                      : radar.unscheduledCount > 0
                        ? ' · 待估时'
                        : ''}
                  </span>
                  {radar.bottleneckDays.length > 0 && (
                    <span className="homework-radar-pill homework-radar-pill-warn">
                      {radar.bottleneckDays.length} 个拥堵日
                    </span>
                  )}
                </div>
                <div className="homework-radar-controls">
                  <button
                    type="button"
                    className="homework-radar-copy"
                    onClick={() => void copyRadarMarkdown()}
                  >
                    {copyStatus === 'copied' ? (
                      <Check size={13} aria-hidden="true" />
                    ) : (
                      <Copy size={13} aria-hidden="true" />
                    )}
                    {copyStatus === 'copied'
                      ? '已复制 Markdown'
                      : '复制7日作业雷达 (Markdown)'}
                  </button>
                  <button
                    type="button"
                    className="homework-radar-toggle"
                    aria-expanded={radarOpen}
                    aria-controls={`${headingId}-radar-body`}
                    onClick={() => setRadarOpen((open) => !open)}
                  >
                    {radarOpen ? '收起雷达' : '展开雷达'}
                    {radarOpen ? (
                      <ChevronUp size={13} aria-hidden="true" />
                    ) : (
                      <ChevronDown size={13} aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>

              {radarOpen && (
                <div
                  id={`${headingId}-radar-body`}
                  className="homework-radar-body"
                >
                  <div className="homework-radar-buckets">
                    <span>
                      已逾期未排期 {radar.buckets.overdue.unscheduledCount} 项
                      {formatBucketEstimate(radar.buckets.overdue)}
                    </span>
                    <span>
                      72h 内未排期 {radar.buckets.urgent.unscheduledCount} 项
                      {formatBucketEstimate(radar.buckets.urgent)}
                    </span>
                    <span>
                      3–7 天未排期 {radar.buckets.recent.unscheduledCount} 项
                      {formatBucketEstimate(radar.buckets.recent)}
                    </span>
                  </div>

                  {radar.bottleneckDays.length > 0 ? (
                    <div className="homework-radar-bottlenecks">
                      <span className="homework-radar-label">拥堵日</span>
                      <ul className="homework-radar-day-list">
                        {radar.bottleneckDays.map((day) => (
                          <li key={day.date} className="homework-radar-day">
                            <strong>
                              {day.date}
                              {day.isToday ? '（今天）' : ''}
                            </strong>
                            <span>
                              {day.count} 项截止
                              {day.unscheduledCount > 0
                                ? ` · ${day.unscheduledCount} 项未排期`
                                : ' · 均已排期'}
                              {day.knownEstimatedMinutes > 0
                                ? ` · 约 ${formatHomeworkMinutes(day.knownEstimatedMinutes)}`
                                : ''}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : (
                    <p className="homework-radar-note">
                      未来 7 天暂无同日多份作业扎堆的拥堵日。
                    </p>
                  )}

                  {topRisk && (
                    <div
                      className={`homework-radar-callout${topRisk.group === 'overdue' ? ' homework-radar-callout-overdue' : ''}`}
                    >
                      <div className="homework-radar-callout-info">
                        <span className="homework-radar-callout-tag">
                          {topRisk.reasonLabel}
                        </span>
                        <strong>{topRisk.item.title}</strong>
                        <span>
                          {topRisk.item.course} · {topRisk.item.deadlineLabel}
                          {topRisk.estimatedMinutes !== null
                            ? ` · 约 ${formatHomeworkMinutes(topRisk.estimatedMinutes)}`
                            : ''}
                        </span>
                      </div>
                      {onSchedule && (
                        <button
                          type="button"
                          className="homework-radar-schedule"
                          aria-label={`立即安排：${topRisk.item.title}`}
                          onClick={() => onSchedule(topRisk.task)}
                          disabled={disabled}
                        >
                          <CalendarPlus size={14} aria-hidden="true" />
                          立即安排
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}

              {copyStatus === 'fallback' && (
                <div className="homework-radar-fallback">
                  <div className="homework-radar-fallback-bar">
                    <span>
                      当前环境无法直接写入剪贴板，请手动复制 Markdown 摘要：
                    </span>
                    <button
                      type="button"
                      className="homework-radar-fallback-close"
                      onClick={() => setCopyStatus('idle')}
                    >
                      收起
                    </button>
                  </div>
                  <textarea
                    className="homework-radar-fallback-text"
                    readOnly
                    rows={6}
                    aria-label="7日作业雷达 Markdown 摘要"
                    value={radarMarkdown}
                    onFocus={(event) => event.currentTarget.select()}
                  />
                </div>
              )}
            </section>
          )}
          <div className="homework-groups">
            {groups.map((group) => {
              const items = summary[group.key],
                showAll = expanded.includes(group.key);
              if (!items.length) return null;
              return (
                <section
                  key={group.key}
                  className={`homework-group homework-${group.key}`}
                  aria-labelledby={`${headingId}-${group.key}`}
                >
                  <div className="homework-group-heading">
                    <h3 id={`${headingId}-${group.key}`}>
                      {group.label}
                      <span>{items.length}</span>
                    </h3>
                    <small>{group.hint}</small>
                  </div>
                  <ul>
                    {(showAll ? items : items.slice(0, visiblePerGroup)).map(
                      (item) => (
                        <li key={item.id} data-homework-task-id={item.id}>
                          <div className="homework-row">
                            <button
                              className="homework-open"
                              aria-label={`打开任务：${item.title}`}
                              onClick={() => onOpen(item.task)}
                              disabled={disabled}
                            >
                              <strong>{item.title}</strong>
                              <span>
                                {item.course} · {item.deadlineLabel}
                              </span>
                            </button>
                            <span className="homework-remaining">
                              {item.remainingLabel}
                            </span>
                            <div className="homework-actions">
                              <button
                                aria-label={`标记完成：${item.title}`}
                                onClick={() => void complete(item.task)}
                                disabled={disabled}
                              >
                                <Check size={14} />
                                {pendingId === item.id ? '保存中…' : '完成'}
                              </button>
                              {onSchedule && (
                                <button
                                  aria-label={`安排时间：${item.title}`}
                                  onClick={() => onSchedule(item.task)}
                                  disabled={disabled}
                                >
                                  <CalendarPlus size={14} />
                                  安排
                                </button>
                              )}
                            </div>
                          </div>
                          {error?.id === item.id && (
                            <p className="homework-save-error" role="alert">
                              {error.text}
                            </p>
                          )}
                        </li>
                      ),
                    )}
                  </ul>
                  {items.length > visiblePerGroup && (
                    <button
                      className="homework-expand"
                      aria-expanded={showAll}
                      onClick={() =>
                        setExpanded((previous) =>
                          showAll
                            ? previous.filter((key) => key !== group.key)
                            : [...previous, group.key],
                        )
                      }
                    >
                      {showAll
                        ? '收起'
                        : `展开其余 ${items.length - visiblePerGroup} 项`}
                    </button>
                  )}
                </section>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
