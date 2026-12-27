'use client';

import { useMemo, useState } from 'react';
import { AlertTriangle, BarChart3, ChevronDown, ChevronUp, Clock, Plus, Sparkles } from 'lucide-react';
import type { CalendarEvent, CalendarSnapshot, Course } from '../contracts';
import { dayNames } from '../format';
import {
  DEFAULT_DAY_END,
  DEFAULT_DAY_START,
  DEFAULT_DEEP_WORK_MINUTES,
  OVERLOAD_DAILY_MINUTES,
  analyzeWeekWorkload,
  type DeepWorkSlot,
} from '../week-analytics';
import './week-workload-summary.css';

const DEEP_WORK_PRESETS = [60, 90, 120, 180] as const;
const INITIAL_VISIBLE_SLOTS = 8;

export type WeekWorkloadSummaryProps = {
  weekNumber: number;
  weekDates: readonly { label: string; date: string; month: number; active: boolean }[];
  livePosition: { week: number; day: number };
  visibleCourses: readonly Course[];
  visibleCustom: readonly CalendarEvent[];
  annotations: CalendarSnapshot['annotations'];
  onDay: (day: number) => void;
  onCreate: (day: number, start: string, end: string) => void;
  now?: Date | number | string;
};

function formatDuration(minutes: number): string {
  if (minutes <= 0) return '0 分钟';
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  if (hours === 0) return `${remainder} 分钟`;
  if (remainder === 0) return `${hours} 小时`;
  return `${hours} 小时 ${remainder} 分`;
}

function formatCompactHours(minutes: number): string {
  if (minutes <= 0) return '0h';
  const hours = minutes / 60;
  return Number.isInteger(hours) ? `${hours}h` : `${hours.toFixed(1)}h`;
}

function formatDisplayEnd(endTime: string): string {
  return endTime === '00:00' ? '24:00' : endTime;
}

export function WeekWorkloadSummary({
  weekNumber,
  weekDates,
  livePosition,
  visibleCourses,
  visibleCustom,
  annotations,
  onDay,
  onCreate,
  now,
}: WeekWorkloadSummaryProps) {
  const [expanded, setExpanded] = useState(false);
  const [minDeepWorkMinutes, setMinDeepWorkMinutes] = useState<number>(DEFAULT_DEEP_WORK_MINUTES);
  const [onlyRemaining, setOnlyRemaining] = useState(false);
  const [capturedNowMs, setCapturedNowMs] = useState<number | null>(null);
  const [showAllSlots, setShowAllSlots] = useState(false);

  const isCurrentWeek = weekNumber === livePosition.week;
  const applyOnlyRemaining = isCurrentWeek && onlyRemaining;
  const effectiveNow = now ?? capturedNowMs ?? undefined;

  const report = useMemo(
    () =>
      analyzeWeekWorkload(
        {
          weekNumber,
          courses: visibleCourses,
          events: visibleCustom,
          annotations,
        },
        {
          minDeepWorkMinutes,
          dayStart: DEFAULT_DAY_START,
          dayEnd: DEFAULT_DAY_END,
          onlyRemaining: applyOnlyRemaining,
          ...(applyOnlyRemaining && effectiveNow !== undefined ? { now: effectiveNow } : {}),
        },
      ),
    [weekNumber, visibleCourses, visibleCustom, annotations, minDeepWorkMinutes, applyOnlyRemaining, effectiveNow],
  );

  const visibleSlots: readonly DeepWorkSlot[] = showAllSlots
    ? report.deepWorkSlots
    : report.deepWorkSlots.slice(0, INITIAL_VISIBLE_SLOTS);
  const hiddenSlotCount = Math.max(0, report.deepWorkSlots.length - visibleSlots.length);

  const handleToggleRemaining = () => {
    const next = !onlyRemaining;
    setOnlyRemaining(next);
    if (next && now === undefined) {
      setCapturedNowMs(Date.now());
    }
  };

  return (
    <section className="week-workload-summary" aria-label="本周负荷与深度工作">
      <button
        type="button"
        className="week-workload-toggle"
        aria-expanded={expanded}
        aria-controls="week-workload-panel"
        onClick={() => setExpanded((value) => !value)}
      >
        <div className="week-workload-toggle-left">
          <span className="week-workload-title">
            <BarChart3 size={14} aria-hidden="true" />
            <span>本周负荷摘要</span>
          </span>
          <div className="week-workload-badges">
            <span className="week-workload-pill">总负荷 {formatDuration(report.totalBusyMinutes)}</span>
            <span className="week-workload-pill">
              课程 {formatCompactHours(report.effectiveCourseMinutes)} · 日程 {formatCompactHours(report.activeEventMinutes)}
            </span>
            {report.holidayExemptCourseCount > 0 && (
              <span className="week-workload-pill info">假期免出席 {report.holidayExemptCourseCount} 节</span>
            )}
            <span className="week-workload-pill info">深度窗口 {report.deepWorkSlots.length} 段</span>
            {report.conflicts.length > 0 && (
              <span className="week-workload-pill danger">冲突 {report.conflicts.length}</span>
            )}
            {report.overloadDays.length > 0 && (
              <span className="week-workload-pill warn">超负荷 {report.overloadDays.length} 天</span>
            )}
          </div>
        </div>
        <span className="week-workload-chevron" aria-hidden="true">
          {expanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
        </span>
      </button>

      {expanded && (
        <div id="week-workload-panel" className="week-workload-panel">
          <div className="week-workload-stats">
            <div className="week-workload-stat">
              <span>有效课程</span>
              <strong>{formatDuration(report.effectiveCourseMinutes)}</strong>
              <small>
                {report.effectiveCourseCount} 节
                {report.holidayExemptCourseCount > 0 ? ` · 假期免出席 ${report.holidayExemptCourseCount} 节` : ''}
              </small>
            </div>
            <div className="week-workload-stat">
              <span>待办日程</span>
              <strong>{formatDuration(report.activeEventMinutes)}</strong>
              <small>未完成非休息事项</small>
            </div>
            <div className="week-workload-stat">
              <span>休息安排</span>
              <strong>{formatDuration(report.restEventMinutes)}</strong>
              <small>不计入负荷与冲突</small>
            </div>
            <div className="week-workload-stat">
              <span>已完成</span>
              <strong>{formatDuration(report.completedEventMinutes)}</strong>
              <small>已结项个人日程</small>
            </div>
            <div className="week-workload-stat">
              <span>可深度工作</span>
              <strong>{formatDuration(report.totalDeepWorkMinutes)}</strong>
              <small>{report.deepWorkSlots.length} 段（≥ {report.options.minDeepWorkMinutes} 分）</small>
            </div>
          </div>

          <div className="week-workload-days">
            {report.days.map((daySummary, index) => {
              const label = weekDates[index]?.label ?? dayNames[index] ?? `第${daySummary.day}天`;
              const isToday = weekNumber === livePosition.week && daySummary.day === livePosition.day;
              const widthPct = Math.min(100, Math.round((daySummary.totalBusyMinutes / OVERLOAD_DAILY_MINUTES) * 100));
              return (
                <button
                  key={daySummary.date}
                  type="button"
                  className={`week-workload-day${daySummary.overloaded ? ' overloaded' : ''}${isToday ? ' today' : ''}`}
                  aria-label={`查看${label}日程，有效负荷 ${formatDuration(daySummary.totalBusyMinutes)}`}
                  onClick={() => onDay(daySummary.day)}
                >
                  <div className="week-workload-day-head">
                    <span>{label}</span>
                    <strong>{formatCompactHours(daySummary.totalBusyMinutes)}</strong>
                  </div>
                  <div className="week-workload-bar-track" aria-hidden="true">
                    <div className="week-workload-bar-fill" style={{ width: `${widthPct}%` }} />
                  </div>
                  <div className="week-workload-day-flags">
                    {daySummary.overloaded && <span className="week-workload-day-flag overload">超负荷</span>}
                    {daySummary.conflictCount > 0 && (
                      <span className="week-workload-day-flag conflict">冲突 {daySummary.conflictCount}</span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          {(report.conflicts.length > 0 || report.overloadDays.length > 0) && (
            <div className="week-workload-alerts">
              {report.conflicts.length > 0 && (
                <section className="week-workload-alert-box danger" aria-label="时间冲突提醒">
                  <span className="week-workload-alert-title">
                    <AlertTriangle size={13} aria-hidden="true" />
                    <span>时间冲突提醒（{report.conflicts.length} 处）</span>
                  </span>
                  <ul className="week-workload-alert-list">
                    {report.conflicts.map((item) => (
                      <li key={`${item.date}-${item.leftId}-${item.rightId}-${item.startTime}`}>
                        {dayNames[item.day - 1] ?? item.date} {item.startTime}–{formatDisplayEnd(item.endTime)}：「{item.leftTitle}」与「{item.rightTitle}」重叠 {item.overlapMinutes} 分钟
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {report.overloadDays.length > 0 && (
                <section className="week-workload-alert-box warn" aria-label="超负荷日提醒">
                  <span className="week-workload-alert-title">
                    <Clock size={13} aria-hidden="true" />
                    <span>超负荷日提醒（{report.overloadDays.length} 天）</span>
                  </span>
                  <ul className="week-workload-alert-list">
                    {report.overloadDays.map((daySummary) => {
                      const reasons: string[] = [];
                      if (daySummary.overloadReasons.includes('daily_total')) {
                        reasons.push(`全天负荷 ${formatDuration(daySummary.totalBusyMinutes)}（≥ 8 小时）`);
                      }
                      if (daySummary.overloadReasons.includes('continuous_stretch') && daySummary.longestContinuousStretch) {
                        reasons.push(
                          `连续负荷 ${formatDuration(daySummary.longestContinuousMinutes)}（${daySummary.longestContinuousStretch.startTime}–${formatDisplayEnd(daySummary.longestContinuousStretch.endTime)}，间隔不足 15 分钟）`,
                        );
                      }
                      return (
                        <li key={daySummary.date}>
                          {dayNames[daySummary.day - 1] ?? daySummary.date}（{daySummary.date}）：{reasons.join('；')}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}
            </div>
          )}

          <div className="week-workload-deepwork">
            <div className="week-workload-deepwork-head">
              <span className="week-workload-deepwork-title">
                <Sparkles size={13} aria-hidden="true" />
                <span>深度工作空闲窗口（{DEFAULT_DAY_START}–{DEFAULT_DAY_END}）</span>
              </span>
              <div className="week-workload-deepwork-controls">
                {DEEP_WORK_PRESETS.map((minutes) => (
                  <button
                    key={minutes}
                    type="button"
                    className={`week-workload-chip-btn${minDeepWorkMinutes === minutes ? ' active' : ''}`}
                    aria-pressed={minDeepWorkMinutes === minutes}
                    onClick={() => setMinDeepWorkMinutes(minutes)}
                  >
                    ≥ {minutes} 分
                  </button>
                ))}
                {isCurrentWeek && (
                  <button
                    type="button"
                    className={`week-workload-chip-btn${applyOnlyRemaining ? ' active' : ''}`}
                    aria-pressed={applyOnlyRemaining}
                    onClick={handleToggleRemaining}
                  >
                    仅看此刻之后
                  </button>
                )}
              </div>
            </div>

            {visibleSlots.length > 0 ? (
              <>
                <ul className="week-workload-slot-list" aria-label="本周深度工作窗口">
                  {visibleSlots.map((slot) => (
                    <li key={`${slot.date}-${slot.startTime}-${slot.endTime}`}>
                      <button
                        type="button"
                        className="week-workload-slot-btn"
                        aria-label={`在${dayNames[slot.day - 1] ?? slot.date} ${slot.startTime}至${formatDisplayEnd(slot.endTime)}新建深度工作日程`}
                        onClick={() => onCreate(slot.day, slot.startTime, slot.endTime)}
                      >
                        <strong>{dayNames[slot.day - 1] ?? slot.date}</strong>
                        <span>{slot.startTime}–{formatDisplayEnd(slot.endTime)}</span>
                        <small>{formatDuration(slot.durationMinutes)}</small>
                        <Plus size={12} aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
                {hiddenSlotCount > 0 && (
                  <div>
                    <button
                      type="button"
                      className="week-workload-chip-btn"
                      onClick={() => setShowAllSlots(true)}
                    >
                      展开其余 {hiddenSlotCount} 段窗口
                    </button>
                  </div>
                )}
                {showAllSlots && report.deepWorkSlots.length > INITIAL_VISIBLE_SLOTS && (
                  <div>
                    <button
                      type="button"
                      className="week-workload-chip-btn"
                      onClick={() => setShowAllSlots(false)}
                    >
                      收起部分窗口
                    </button>
                  </div>
                )}
              </>
            ) : (
              <p className="week-workload-hint">
                当前条件下暂无满足 ≥ {minDeepWorkMinutes} 分钟的连续深度工作窗口。
              </p>
            )}
            <p className="week-workload-hint">点击窗口将打开预填的日程编辑表单，需你确认后才会保存。</p>
          </div>
        </div>
      )}
    </section>
  );
}
