import { useState, useSyncExternalStore } from 'react';
import { AlertTriangle, CheckCircle2, GraduationCap, Undo2 } from 'lucide-react';
import {
  DIFFICULTY_LABELS,
  dailyReviewQueue,
  diffDaysIso,
  examReadiness,
  getBeijingTodayIso,
  suggestDailyPace,
} from './scheduler';
import { examSprintStore } from './storage';
import './styles.css';

interface LastCardCheckoff {
  readonly examId: string;
  readonly chapterId: string;
  readonly label: string;
}

export default function ExamSprintCard() {
  const snapshot = useSyncExternalStore(
    examSprintStore.subscribe,
    examSprintStore.getSnapshot,
    examSprintStore.getServerSnapshot,
  );
  const [lastCheckoff, setLastCheckoff] = useState<LastCardCheckoff | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const todayIso = getBeijingTodayIso();
  const queue = dailyReviewQueue(snapshot.exams, todayIso);
  const activeExams = snapshot.exams
    .filter(exam => exam.examDate >= todayIso)
    .sort((a, b) => a.examDate.localeCompare(b.examDate));

  const actionableItems = [...queue.overdue, ...queue.dueToday]
    .filter(item => item.isNext)
    .slice(0, 3);

  function handleQuickComplete(examId: string, chapterId: string, label: string) {
    const result = examSprintStore.advanceChapter(examId, chapterId, todayIso);
    if (!result.ok) {
      setActionError(result.error);
      return;
    }
    setActionError(null);
    setLastCheckoff({ examId, chapterId, label });
  }

  function handleQuickUndo() {
    if (!lastCheckoff) return;
    const result = examSprintStore.undoChapter(lastCheckoff.examId, lastCheckoff.chapterId);
    if (!result.ok) {
      setActionError(result.error);
      return;
    }
    setActionError(null);
    setLastCheckoff(null);
  }

  return (
    <section className="exam-sprint-card" aria-label="考前冲刺概览">
      <div className="exam-sprint-card-header">
        <h2 className="exam-sprint-card-title">
          <GraduationCap size={17} aria-hidden="true" />
          考前冲刺
        </h2>
        <div className="exam-sprint-card-badges">
          {queue.overdue.length > 0 && (
            <span className="exam-sprint-pill exam-sprint-pill--error">
              已逾期 {queue.overdue.length}
            </span>
          )}
          {queue.dueToday.length > 0 && (
            <span className="exam-sprint-pill exam-sprint-pill--primary">
              今日待复习 {queue.dueToday.length}
            </span>
          )}
          {queue.overdue.length === 0 && queue.dueToday.length === 0 && activeExams.length > 0 && (
            <span className="exam-sprint-pill exam-sprint-pill--success">今日复习已清零</span>
          )}
        </div>
      </div>

      {snapshot.error && (
        <div className="exam-sprint-alert" role="alert">
          <div className="exam-sprint-alert-head">
            <AlertTriangle size={15} aria-hidden="true" />
            <span>{snapshot.error}</span>
          </div>
        </div>
      )}

      {actionError && !snapshot.error && (
        <div className="exam-sprint-import-error" role="alert">
          {actionError}
        </div>
      )}

      {lastCheckoff && (
        <output className="exam-sprint-undo-bar">
          <span>已完成「{lastCheckoff.label}」本轮复习</span>
          <button
            type="button"
            className="exam-sprint-btn exam-sprint-btn--sm"
            onClick={handleQuickUndo}
          >
            <Undo2 size={12} aria-hidden="true" />
            撤销
          </button>
        </output>
      )}

      {activeExams.length === 0 && !snapshot.error ? (
        <p className="exam-sprint-card-empty">
          还没有进行中的考前冲刺计划。打开左侧「冲刺」添加考试与章节，系统将按难度自动排定间隔重复复习节点。
        </p>
      ) : (
        <>
          {activeExams.length > 0 && (
            <div className="exam-sprint-card-exams">
              {activeExams.slice(0, 3).map(exam => {
                const readiness = examReadiness(exam);
                const daysLeft = diffDaysIso(todayIso, exam.examDate) ?? 0;
                const pace = suggestDailyPace(exam, todayIso);
                return (
                  <div key={exam.id} className="exam-sprint-card-exam">
                    <div className="exam-sprint-card-exam-top">
                      <strong>{exam.title}</strong>
                      <small>{daysLeft === 0 ? '今日开考' : `距考 ${daysLeft} 天`}</small>
                    </div>
                    <div className="exam-sprint-progress-row">
                      <progress
                        className="exam-sprint-progress"
                        aria-label={`${exam.title} 准备度`}
                        value={readiness}
                        max={100}
                      />
                      <span className="exam-sprint-progress-label">{readiness}%</span>
                    </div>
                    <div className="exam-sprint-queue-meta" style={{ marginTop: 4 }}>
                      <span>{pace.label}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {actionableItems.length > 0 && (
            <div className="exam-sprint-card-queue">
              {actionableItems.map(item => {
                const label = `${item.examTitle} · ${item.chapterTitle}`;
                return (
                  <div
                    key={`${item.examId}-${item.chapterId}-${item.stageIndex}`}
                    className="exam-sprint-card-task"
                  >
                    <div className="exam-sprint-card-task-info">
                      <strong>{item.chapterTitle}</strong>
                      <small>
                        {item.examTitle} · {DIFFICULTY_LABELS[item.difficulty]} · 第{' '}
                        {item.stageIndex + 1}/{item.totalStages} 轮 ·{' '}
                        {item.daysUntilCheckpoint < 0
                          ? `逾期 ${Math.abs(item.daysUntilCheckpoint)} 天`
                          : '今日到期'}
                      </small>
                    </div>
                    <button
                      type="button"
                      className="exam-sprint-btn exam-sprint-btn--primary exam-sprint-btn--sm"
                      onClick={() => handleQuickComplete(item.examId, item.chapterId, label)}
                    >
                      <CheckCircle2 size={13} aria-hidden="true" />
                      打卡
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </section>
  );
}
