'use client';

import { useEffect, useId, useRef, useState } from 'react';
import type { CourseInput } from '../domain.mjs';
import {
  analyzeUpcomingHolidays,
  formatSemesterHolidayMarkdown,
  inferSemesterStart,
  inferSemesterTotalWeeks,
  summarizeSemesterProgress,
  type HolidayAnnotationInput,
  type SemesterProgressSummary,
} from '../semester-holidays';

export type ClipboardLike = {
  writeText: (text: string) => Promise<void>;
};

export async function copySemesterHolidayMarkdown(
  markdown: string,
  clipboard?: ClipboardLike | null,
): Promise<'copied' | 'fallback'> {
  if (!clipboard || typeof clipboard.writeText !== 'function') {
    return 'fallback';
  }
  try {
    await clipboard.writeText(markdown);
    return 'copied';
  } catch {
    return 'fallback';
  }
}

export type SemesterHolidayOverviewProps = {
  todayDate: string;
  courses: readonly CourseInput[];
  annotations: readonly HolidayAnnotationInput[];
  semesterStart?: string;
  totalWeeks?: number;
  defaultOpen?: boolean;
  defaultShowMarkdown?: boolean;
};

function describeProgress(progress: SemesterProgressSummary): string {
  switch (progress.phase) {
    case 'before':
      return `未开学 · 距离开学还有 ${progress.daysUntilStart} 天（共 ${progress.totalWeeks} 周）`;
    case 'active':
      return `第 ${progress.currentWeek} / ${progress.totalWeeks} 周 · 剩余 ${progress.remainingWeeks} 周（${progress.remainingDays} 天）`;
    case 'completed':
      return `本学期已结束 · 共 ${progress.totalWeeks} 周`;
    case 'unconfigured':
      return '尚未配置有效学期参数';
  }
}

export function SemesterHolidayOverview({
  todayDate,
  courses,
  annotations,
  semesterStart,
  totalWeeks,
  defaultOpen = true,
  defaultShowMarkdown = false,
}: SemesterHolidayOverviewProps) {
  const [expanded, setExpanded] = useState(defaultOpen);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'fallback'>(
    defaultShowMarkdown ? 'fallback' : 'idle',
  );
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const panelId = useId();

  useEffect(
    () => () => {
      if (resetTimerRef.current !== null) {
        clearTimeout(resetTimerRef.current);
      }
    },
    [],
  );

  const resolvedStart =
    semesterStart !== undefined
      ? semesterStart
      : inferSemesterStart(courses, todayDate);
  const resolvedTotalWeeks =
    totalWeeks !== undefined
      ? totalWeeks
      : inferSemesterTotalWeeks(courses, resolvedStart);

  const progress = summarizeSemesterProgress(
    todayDate,
    resolvedTotalWeeks,
    resolvedStart,
  );
  const holidays = analyzeUpcomingHolidays(
    todayDate,
    courses,
    annotations,
    resolvedStart,
    resolvedTotalWeeks,
  );
  const markdown = formatSemesterHolidayMarkdown(progress, holidays);
  const readout = describeProgress(progress);
  const nextHoliday = holidays[0] ?? null;

  async function handleCopyMarkdown() {
    if (resetTimerRef.current !== null) {
      clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
    const clipboard =
      typeof navigator !== 'undefined' && navigator.clipboard
        ? navigator.clipboard
        : null;
    const outcome = await copySemesterHolidayMarkdown(markdown, clipboard);
    setCopyState(outcome);
    if (outcome === 'copied') {
      resetTimerRef.current = setTimeout(() => {
        setCopyState('idle');
        resetTimerRef.current = null;
      }, 3000);
    }
  }

  return (
    <section
      className="semester-holiday-overview"
      aria-label="学期进度与法定假期总览"
    >
      <header className="sh-header">
        <div className="sh-top-row">
          <div className="sh-heading">
            <h3 className="sh-title">学期进度与法定假期总览</h3>
            <p className="sh-readout">{readout}</p>
          </div>
          <div className="sh-actions">
            {nextHoliday && (
              <span
                className={`sh-next-badge ${nextHoliday.status === 'active' ? 'is-active' : ''}`}
              >
                {nextHoliday.status === 'active'
                  ? `假期中：${nextHoliday.name}`
                  : `下一假期：${nextHoliday.name} · ${nextHoliday.countdownDays} 天后`}
              </span>
            )}
            <button
              type="button"
              className="sh-copy-btn"
              onClick={() => {
                void handleCopyMarkdown();
              }}
            >
              复制假期影响摘要 (Markdown)
            </button>
            <button
              type="button"
              className="sh-toggle-btn"
              aria-expanded={expanded}
              aria-controls={panelId}
              onClick={() => setExpanded((current) => !current)}
            >
              {expanded ? '收起详情' : '展开详情'}
            </button>
          </div>
        </div>

        <div className="sh-progress-row">
          <progress
            className="sh-progress-bar"
            max={100}
            value={progress.percent}
            aria-label="学期进度"
            aria-valuetext={`${readout}（${progress.percent}%）`}
          />
          <span className="sh-progress-percent">{progress.percent}%</span>
        </div>
      </header>

      {copyState === 'copied' && (
        <output className="sh-copy-status" aria-live="polite">
          已复制 Markdown 摘要到剪贴板。
        </output>
      )}

      {copyState === 'fallback' && (
        <section
          className="sh-export-fallback"
          aria-label="Markdown 摘要手动复制区"
        >
          <div className="sh-export-fallback-head">
            <output className="sh-copy-status" aria-live="polite">
              当前环境暂不支持自动剪贴板，请手动全选复制下方 Markdown 摘要：
            </output>
            <button
              type="button"
              className="sh-dismiss-btn"
              onClick={() => setCopyState('idle')}
            >
              关闭预览
            </button>
          </div>
          <textarea
            className="sh-export-textarea"
            readOnly
            rows={8}
            aria-label="假期影响摘要 Markdown"
            value={markdown}
          />
        </section>
      )}

      {expanded && (
        <div id={panelId} className="sh-body">
          {progress.phase !== 'unconfigured' && (
            <p className="sh-meta">
              学期区间：{progress.semesterStart} 至 {progress.semesterEnd} ·
              统计日期：
              {progress.todayDate}
            </p>
          )}

          {holidays.length === 0 ? (
            <p className="sh-empty">
              暂无已内置的后续法定假期安排（2027 年安排尚未内置，不推算调休）。
            </p>
          ) : (
            <ul className="sh-holiday-list">
              {holidays.map((holiday) => (
                <li
                  key={`${holiday.name}-${holiday.start}`}
                  className={`sh-holiday-item ${holiday.status === 'active' ? 'is-active' : ''}`}
                >
                  <div className="sh-holiday-head">
                    <div className="sh-holiday-main">
                      <strong>{holiday.name}</strong>
                      <span className="sh-holiday-dates">
                        {holiday.start} 至 {holiday.end} · 共{' '}
                        {holiday.durationDays} 天
                      </span>
                    </div>
                    <span
                      className={`sh-countdown-badge ${holiday.status === 'active' ? 'is-active' : ''}`}
                    >
                      {holiday.status === 'active'
                        ? '假期进行中'
                        : `还有 ${holiday.countdownDays} 天`}
                    </span>
                  </div>

                  <div className="sh-pills">
                    {holiday.affectedCourseCount > 0 ? (
                      <>
                        <span className="sh-pill sh-pill-info">
                          受影响课程 {holiday.affectedCourseCount} 节
                        </span>
                        <span className="sh-pill sh-pill-success">
                          已标注不出席 {holiday.annotatedCourseCount} 节
                        </span>
                        {holiday.unannotatedCourseCount > 0 && (
                          <span className="sh-pill sh-pill-warning">
                            待核对 {holiday.unannotatedCourseCount} 节
                          </span>
                        )}
                      </>
                    ) : (
                      <span className="sh-pill sh-pill-neutral">
                        暂无已排课程冲突
                      </span>
                    )}
                    {!holiday.inSemester &&
                      progress.phase !== 'unconfigured' && (
                        <span className="sh-pill sh-pill-neutral">
                          当前学期外
                        </span>
                      )}
                  </div>

                  {holiday.affectedCourses.length > 0 && (
                    <ul className="sh-course-impact-list">
                      {holiday.affectedCourses.map((course, index) => (
                        <li
                          key={`${course.date}-${course.startTime}-${course.title}-${index}`}
                        >
                          <span>
                            {course.date} {course.startTime}–{course.endTime} ·{' '}
                            {course.title}
                          </span>
                          <span
                            className={`sh-course-tag ${course.annotated ? 'is-annotated' : 'is-pending'}`}
                          >
                            {course.annotated ? '已标注不出席' : '未标注'}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}

                  {holiday.makeupWorkdays.length > 0 && (
                    <div className="sh-makeup-callout">
                      <span className="sh-makeup-label">调休上班提醒</span>
                      <ul className="sh-makeup-list">
                        {holiday.makeupWorkdays.map((workday) => (
                          <li key={workday.date}>
                            <strong>{workday.date}</strong>（
                            {workday.weekdayLabel} · {workday.label}）
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}

          <p className="sh-note">
            只读分析总览：原课程记录保持固定，本视图不会自动修改课表或创建假期标注。
          </p>
        </div>
      )}
    </section>
  );
}
