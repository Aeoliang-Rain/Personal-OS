import { useState, useSyncExternalStore, type ChangeEvent, type SyntheticEvent } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Download,
  Flame,
  GraduationCap,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  Undo2,
  Upload,
} from 'lucide-react';
import {
  DIFFICULTY_INTERVALS,
  DIFFICULTY_LABELS,
  addDaysIso,
  buildChapterCheckpoints,
  dailyReviewQueue,
  diffDaysIso,
  examReadiness,
  getBeijingTodayIso,
  suggestDailyPace,
  type ExamPlan,
  type ReviewDifficulty,
  type ReviewQueueItem,
} from './scheduler';
import {
  MAX_CHAPTERS_PER_EXAM,
  MAX_EXAMS,
  examSprintStore,
  exportExamSprintJson,
  parseExamSprintImport,
} from './storage';
import './styles.css';

interface LastUndoAction {
  readonly examId: string;
  readonly chapterId: string;
  readonly examTitle: string;
  readonly chapterTitle: string;
  readonly completedRound: number;
}

interface ChapterDraft {
  readonly title: string;
  readonly difficulty: ReviewDifficulty;
  readonly startDate: string;
}

type ConfirmTarget =
  | { readonly type: 'reset-all' }
  | { readonly type: 'delete-exam'; readonly examId: string; readonly title: string }
  | {
      readonly type: 'delete-chapter';
      readonly examId: string;
      readonly chapterId: string;
      readonly title: string;
    };

function buildSyntheticSampleExams(todayIso: string): ExamPlan[] {
  const mathExamDate = addDaysIso(todayIso, 12) ?? todayIso;
  const dsExamDate = addDaysIso(todayIso, 4) ?? todayIso;
  const threeDaysAgo = addDaysIso(todayIso, -3) ?? todayIso;
  const oneDayAgo = addDaysIso(todayIso, -1) ?? todayIso;

  const mathCh1 = buildChapterCheckpoints(threeDaysAgo, mathExamDate, 'hard');
  const mathCh2 = buildChapterCheckpoints(oneDayAgo, mathExamDate, 'medium');
  const mathCh3 = buildChapterCheckpoints(todayIso, mathExamDate, 'easy');
  const dsCh1 = buildChapterCheckpoints(todayIso, dsExamDate, 'hard');
  const dsCh2 = buildChapterCheckpoints(oneDayAgo, dsExamDate, 'medium');

  return [
    {
      id: 'sample-exam-math',
      title: '高等数学期末（合成示例）',
      subject: '数学',
      examDate: mathExamDate,
      createdAt: threeDaysAgo,
      chapters: [
        {
          id: 'sample-chap-math-1',
          title: '微分中值定理与泰勒展开',
          difficulty: 'hard',
          startDate: threeDaysAgo,
          checkpoints: mathCh1,
          completedStage: mathCh1.length > 0 ? 1 : 0,
          history:
            mathCh1.length > 0
              ? [{ completedStage: 0, checkpointDate: mathCh1[0], completedAt: oneDayAgo }]
              : [],
        },
        {
          id: 'sample-chap-math-2',
          title: '定积分的换元与分部积分',
          difficulty: 'medium',
          startDate: oneDayAgo,
          checkpoints: mathCh2,
          completedStage: 0,
          history: [],
        },
        {
          id: 'sample-chap-math-3',
          title: '常微分方程基础题型',
          difficulty: 'easy',
          startDate: todayIso,
          checkpoints: mathCh3,
          completedStage: 0,
          history: [],
        },
      ],
    },
    {
      id: 'sample-exam-ds',
      title: '数据结构期中冲刺（合成示例）',
      subject: '计算机',
      examDate: dsExamDate,
      createdAt: oneDayAgo,
      chapters: [
        {
          id: 'sample-chap-ds-1',
          title: '红黑树与平衡二叉树旋转',
          difficulty: 'hard',
          startDate: todayIso,
          checkpoints: dsCh1,
          completedStage: 0,
          history: [],
        },
        {
          id: 'sample-chap-ds-2',
          title: '最短路径与最小生成树',
          difficulty: 'medium',
          startDate: oneDayAgo,
          checkpoints: dsCh2,
          completedStage: 0,
          history: [],
        },
      ],
    },
  ];
}

function difficultyBadgeClass(difficulty: ReviewDifficulty): string {
  if (difficulty === 'hard') return 'exam-sprint-pill exam-sprint-pill--error';
  if (difficulty === 'medium') return 'exam-sprint-pill exam-sprint-pill--warning';
  return 'exam-sprint-pill exam-sprint-pill--info';
}

interface QueueColumnProps {
  readonly title: string;
  readonly toneClass: string;
  readonly emptyText: string;
  readonly items: readonly ReviewQueueItem[];
  readonly onCheckoff: (item: ReviewQueueItem) => void;
}

function QueueColumn({ title, toneClass, emptyText, items, onCheckoff }: QueueColumnProps) {
  return (
    <div className="exam-sprint-queue-column">
      <div className="exam-sprint-queue-column-head">
        <h4>{title}</h4>
        <span className={`exam-sprint-pill ${toneClass}`}>{items.length} 项</span>
      </div>
      {items.length === 0 ? (
        <p className="exam-sprint-queue-empty">{emptyText}</p>
      ) : (
        <ul className="exam-sprint-queue-list">
          {items.slice(0, 12).map(item => (
            <li
              key={`${item.examId}-${item.chapterId}-${item.stageIndex}`}
              className="exam-sprint-queue-item"
            >
              <div className="exam-sprint-queue-item-top">
                <strong>{item.chapterTitle}</strong>
                <span className={difficultyBadgeClass(item.difficulty)}>
                  {DIFFICULTY_LABELS[item.difficulty]}
                </span>
              </div>
              <div className="exam-sprint-queue-meta">
                <span>{item.examTitle}</span>
                <span>·</span>
                <span>
                  第 {item.stageIndex + 1}/{item.totalStages} 轮
                </span>
                <span>·</span>
                <span>计划 {item.checkpointDate}</span>
              </div>
              <div>
                {item.isNext ? (
                  <button
                    type="button"
                    className="exam-sprint-btn exam-sprint-btn--primary exam-sprint-btn--sm"
                    onClick={() => onCheckoff(item)}
                  >
                    <CheckCircle2 size={13} aria-hidden="true" />
                    完成本轮
                  </button>
                ) : (
                  <span className="exam-sprint-pill">待第 {item.stageIndex} 轮完成后解锁</span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface AddChapterFormProps {
  readonly exam: ExamPlan;
  readonly todayIso: string;
  readonly disabled: boolean;
  readonly onAdded: (message: string) => void;
}

function AddChapterForm({ exam, todayIso, disabled, onAdded }: AddChapterFormProps) {
  const [draft, setDraft] = useState<ChapterDraft>({
    title: '',
    difficulty: 'medium',
    startDate: todayIso,
  });
  const [error, setError] = useState<string | null>(null);

  const previewDates = buildChapterCheckpoints(draft.startDate, exam.examDate, draft.difficulty);
  const remaining = diffDaysIso(draft.startDate, exam.examDate);
  const intervals = DIFFICULTY_INTERVALS[draft.difficulty];
  const compressed =
    remaining !== null && remaining > 0 && intervals[intervals.length - 1] > remaining - 1;

  function handleSubmit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = examSprintStore.addChapter(exam.id, {
      title: draft.title,
      difficulty: draft.difficulty,
      startDate: draft.startDate,
    });
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setError(null);
    setDraft({ title: '', difficulty: draft.difficulty, startDate: draft.startDate });
    onAdded(`已为「${exam.title}」添加章节（生成 ${previewDates.length} 轮复习节点）`);
  }

  return (
    <div className="exam-sprint-add-chapter">
      <form className="exam-sprint-form" onSubmit={handleSubmit}>
        <div className="exam-sprint-field">
          <label htmlFor={`chap-title-${exam.id}`}>新增复习章节</label>
          <input
            id={`chap-title-${exam.id}`}
            type="text"
            placeholder="例如：第 3 章 线性空间与特征值"
            value={draft.title}
            maxLength={80}
            disabled={disabled}
            onChange={event => setDraft({ ...draft, title: event.target.value })}
          />
        </div>
        <div className="exam-sprint-field" style={{ flex: '0 1 180px' }}>
          <label htmlFor={`chap-diff-${exam.id}`}>难度预设</label>
          <select
            id={`chap-diff-${exam.id}`}
            value={draft.difficulty}
            disabled={disabled}
            onChange={event =>
              setDraft({ ...draft, difficulty: event.target.value as ReviewDifficulty })
            }
          >
            <option value="easy">基础（+2/6/14天）</option>
            <option value="medium">中等（+1/3/7/14天）</option>
            <option value="hard">重点难点（+1/2/4/7/12天）</option>
          </select>
        </div>
        <div className="exam-sprint-field" style={{ flex: '0 1 155px' }}>
          <label htmlFor={`chap-start-${exam.id}`}>开始复习日</label>
          <input
            id={`chap-start-${exam.id}`}
            type="date"
            value={draft.startDate}
            disabled={disabled}
            onChange={event => setDraft({ ...draft, startDate: event.target.value })}
          />
        </div>
        <button
          type="submit"
          className="exam-sprint-btn exam-sprint-btn--primary"
          disabled={disabled || exam.chapters.length >= MAX_CHAPTERS_PER_EXAM}
        >
          <Plus size={14} aria-hidden="true" />
          添加章节
        </button>
        <div className="exam-sprint-preview-hint">
          {previewDates.length > 0 ? (
            <>
              预计复习节点：{previewDates.join('、')}
              {compressed ? '（考前天数紧张，已按比例压缩至考前一日内并自动去重）' : ''}
            </>
          ) : (
            '开始日期不早于考试日，不会排定考前复习节点（可调整开始日期）'
          )}
        </div>
        {error && (
          <p className="exam-sprint-form-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </div>
  );
}

export default function ExamSprintPage() {
  const snapshot = useSyncExternalStore(
    examSprintStore.subscribe,
    examSprintStore.getSnapshot,
    examSprintStore.getServerSnapshot,
  );
  const todayIso = getBeijingTodayIso();
  const defaultExamDate = addDaysIso(todayIso, 14) ?? todayIso;

  const [examTitle, setExamTitle] = useState('');
  const [examSubject, setExamSubject] = useState('');
  const [examDate, setExamDate] = useState(defaultExamDate);
  const [examFormError, setExamFormError] = useState<string | null>(null);

  const [notice, setNotice] = useState<string | null>(null);
  const [lastUndo, setLastUndo] = useState<LastUndoAction | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<ConfirmTarget | null>(null);
  const [showIoPanel, setShowIoPanel] = useState(false);
  const [showPastExams, setShowPastExams] = useState(false);
  const [showCorruptRaw, setShowCorruptRaw] = useState(false);
  const [importDraft, setImportDraft] = useState('');

  const queue = dailyReviewQueue(snapshot.exams, todayIso);
  const activeExams = snapshot.exams
    .filter(exam => exam.examDate >= todayIso)
    .sort((a, b) => a.examDate.localeCompare(b.examDate));

  const averageReadiness = activeExams.length
    ? Math.round(
        activeExams.reduce((sum, exam) => sum + examReadiness(exam), 0) / activeExams.length,
      )
    : 0;

  const exportText = showIoPanel ? exportExamSprintJson(snapshot.exams, todayIso) : '';
  const importPreview =
    showIoPanel && importDraft.trim().length > 0 ? parseExamSprintImport(importDraft) : null;
  const corruptRawText =
    snapshot.hasCorruptRawBackup && showCorruptRaw ? (examSprintStore.readRawStorage() ?? '') : '';

  function handleAddExam(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = examSprintStore.addExam({
      title: examTitle,
      subject: examSubject,
      examDate,
    });
    if (!result.ok) {
      setExamFormError(result.error);
      return;
    }
    setExamFormError(null);
    setExamTitle('');
    setExamSubject('');
    setNotice(`已创建考试「${examTitle.trim()}」（考试日 ${examDate}）`);
  }

  function handleQueueCheckoff(item: ReviewQueueItem) {
    const result = examSprintStore.advanceChapter(item.examId, item.chapterId, todayIso);
    if (!result.ok) {
      setNotice(result.error);
      return;
    }
    setLastUndo({
      examId: item.examId,
      chapterId: item.chapterId,
      examTitle: item.examTitle,
      chapterTitle: item.chapterTitle,
      completedRound: item.stageIndex + 1,
    });
    setNotice(null);
  }

  function handleChapterAdvance(exam: ExamPlan, chapterId: string, chapterTitle: string, nextRound: number) {
    const result = examSprintStore.advanceChapter(exam.id, chapterId, todayIso);
    if (!result.ok) {
      setNotice(result.error);
      return;
    }
    setLastUndo({
      examId: exam.id,
      chapterId,
      examTitle: exam.title,
      chapterTitle,
      completedRound: nextRound,
    });
    setNotice(null);
  }

  function handleChapterUndo(examId: string, chapterId: string, label: string) {
    const result = examSprintStore.undoChapter(examId, chapterId);
    if (!result.ok) {
      setNotice(result.error);
      return;
    }
    if (lastUndo && lastUndo.examId === examId && lastUndo.chapterId === chapterId) {
      setLastUndo(null);
    }
    setNotice(`已撤销「${label}」上一轮复习打卡`);
  }

  function handleConfirmExecute() {
    if (!confirmTarget) return;
    if (confirmTarget.type === 'reset-all') {
      const result = examSprintStore.resetAll();
      setConfirmTarget(null);
      setLastUndo(null);
      setShowCorruptRaw(false);
      setNotice(result.ok ? '已清空本地考前冲刺数据' : result.error);
      return;
    }
    if (confirmTarget.type === 'delete-exam') {
      const result = examSprintStore.deleteExam(confirmTarget.examId);
      setConfirmTarget(null);
      if (lastUndo && lastUndo.examId === confirmTarget.examId) setLastUndo(null);
      setNotice(result.ok ? `已删除考试「${confirmTarget.title}」` : result.error);
      return;
    }
    const result = examSprintStore.deleteChapter(confirmTarget.examId, confirmTarget.chapterId);
    setConfirmTarget(null);
    if (
      lastUndo &&
      lastUndo.examId === confirmTarget.examId &&
      lastUndo.chapterId === confirmTarget.chapterId
    ) {
      setLastUndo(null);
    }
    setNotice(result.ok ? `已删除章节「${confirmTarget.title}」` : result.error);
  }

  function handleLoadSyntheticSample() {
    if (snapshot.hasCorruptRawBackup) {
      setNotice('请先备份或确认重置损坏数据，再载入示例。');
      return;
    }
    const samples = buildSyntheticSampleExams(todayIso);
    const existingIds = new Set(snapshot.exams.map(item => item.id));
    const toAppend = samples.filter(sample => !existingIds.has(sample.id));
    if (toAppend.length === 0) {
      setNotice('合成示例考试已在列表中。');
      return;
    }
    const merged = [...snapshot.exams, ...toAppend];
    if (merged.length > MAX_EXAMS) {
      setNotice(`考试数量已接近上限（${MAX_EXAMS}），请清理后再载入示例。`);
      return;
    }
    const result = examSprintStore.applyImport(merged);
    setNotice(result.ok ? '已载入 2 场合成示例考试（含考前比例压缩示例）' : result.error);
  }

  async function handleCopyText(text: string, successMessage: string) {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setNotice(successMessage);
        return;
      }
      setNotice('当前环境不支持自动剪贴板，请直接从文本框复制。');
    } catch {
      setNotice('复制失败，请手动选中文本框内容复制。');
    }
  }

  function handleDownloadJson() {
    try {
      const blob = new Blob([exportExamSprintJson(snapshot.exams, todayIso)], {
        type: 'application/json;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `exam-sprint-${todayIso}.json`;
      link.click();
      URL.revokeObjectURL(url);
      setNotice('已触发考前冲刺 JSON 备份下载');
    } catch {
      setNotice('浏览器阻止了文件下载，请使用复制 JSON 功能。');
    }
  }

  function handleImportFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setImportDraft(reader.result);
      }
    };
    reader.onerror = () => {
      setNotice('读取本地 JSON 文件失败');
    };
    reader.readAsText(file, 'utf-8');
    event.target.value = '';
  }

  function handleApplyImport() {
    if (!importPreview || !importPreview.ok) return;
    const result = examSprintStore.applyImport(importPreview.exams);
    if (!result.ok) {
      setNotice(result.error);
      return;
    }
    setImportDraft('');
    setLastUndo(null);
    setShowCorruptRaw(false);
    setNotice(
      `已导入 ${importPreview.examCount} 场考试、${importPreview.chapterCount} 个章节`,
    );
  }

  return (
    <div className="exam-sprint-page">
      <div className="exam-sprint-container">
        <header className="exam-sprint-hero">
          <div className="exam-sprint-hero-copy">
            <p className="exam-sprint-eyebrow">独立考前模块 · 北京时间 {todayIso}</p>
            <h2>考前冲刺 · 间隔重复复习排期</h2>
            <p>
              按章节难度自动生成严格早于考试日的复习节点；考期紧张时自动按比例压缩并去重，支持一键打卡与撤销。
            </p>
          </div>
          <div className="exam-sprint-toolbar">
            <button
              type="button"
              className="exam-sprint-btn"
              disabled={snapshot.hasCorruptRawBackup}
              onClick={handleLoadSyntheticSample}
            >
              <Sparkles size={14} aria-hidden="true" />
              载入合成示例
            </button>
            <button
              type="button"
              className="exam-sprint-btn"
              onClick={() => setShowIoPanel(prev => !prev)}
            >
              <Download size={14} aria-hidden="true" />
              {showIoPanel ? '收起导入导出' : '导入 / 导出'}
            </button>
            <button
              type="button"
              className="exam-sprint-btn exam-sprint-btn--danger"
              disabled={snapshot.exams.length === 0 && !snapshot.hasCorruptRawBackup}
              onClick={() => setConfirmTarget({ type: 'reset-all' })}
            >
              <RotateCcw size={14} aria-hidden="true" />
              重置清空
            </button>
          </div>
        </header>

        <section className="exam-sprint-kpis" aria-label="冲刺总览统计">
          <div className="exam-sprint-kpi">
            <span>活跃考试</span>
            <strong>{activeExams.length}</strong>
          </div>
          <div className="exam-sprint-kpi exam-sprint-kpi--overdue">
            <span>已逾期轮次</span>
            <strong>{queue.overdue.length}</strong>
          </div>
          <div className="exam-sprint-kpi exam-sprint-kpi--today">
            <span>今日待复习</span>
            <strong>{queue.dueToday.length}</strong>
          </div>
          <div className="exam-sprint-kpi">
            <span>加权平均准备度</span>
            <strong>{averageReadiness}%</strong>
          </div>
        </section>

        {snapshot.error && (
          <section className="exam-sprint-alert" role="alert">
            <div className="exam-sprint-alert-head">
              <AlertTriangle size={16} aria-hidden="true" />
              <span>存储状态提示：{snapshot.error}</span>
            </div>
            {snapshot.hasCorruptRawBackup && (
              <>
                <div className="exam-sprint-confirm-actions">
                  <button
                    type="button"
                    className="exam-sprint-btn exam-sprint-btn--sm"
                    onClick={() => setShowCorruptRaw(prev => !prev)}
                  >
                    {showCorruptRaw ? '隐藏原始损坏文本' : '查看原始损坏文本'}
                  </button>
                  <button
                    type="button"
                    className="exam-sprint-btn exam-sprint-btn--sm"
                    onClick={() => setShowIoPanel(true)}
                  >
                    通过 JSON 导入恢复
                  </button>
                  <button
                    type="button"
                    className="exam-sprint-btn exam-sprint-btn--danger exam-sprint-btn--sm"
                    onClick={() => setConfirmTarget({ type: 'reset-all' })}
                  >
                    确认重置损坏数据
                  </button>
                </div>
                {showCorruptRaw && (
                  <>
                    <textarea
                      aria-label="损坏的原始存储内容"
                      className="exam-sprint-textarea"
                      readOnly
                      value={corruptRawText}
                    />
                    <div>
                      <button
                        type="button"
                        className="exam-sprint-btn exam-sprint-btn--sm"
                        onClick={() =>
                          void handleCopyText(corruptRawText, '已复制原始损坏文本到剪贴板')
                        }
                      >
                        <Copy size={13} aria-hidden="true" />
                        复制原始备份
                      </button>
                    </div>
                  </>
                )}
              </>
            )}
          </section>
        )}

        {confirmTarget && (
          <div className="exam-sprint-confirm-box" role="alertdialog" aria-label="敏感操作确认">
            <span>
              {confirmTarget.type === 'reset-all'
                ? '确认清空所有本地考前冲刺数据？此操作不可撤销，建议先导出 JSON 备份。'
                : confirmTarget.type === 'delete-exam'
                  ? `确认删除考试「${confirmTarget.title}」及其全部章节与复习进度？`
                  : `确认删除章节「${confirmTarget.title}」及其打卡历史？`}
            </span>
            <div className="exam-sprint-confirm-actions">
              <button
                type="button"
                className="exam-sprint-btn exam-sprint-btn--danger exam-sprint-btn--sm"
                onClick={handleConfirmExecute}
              >
                确认执行
              </button>
              <button
                type="button"
                className="exam-sprint-btn exam-sprint-btn--sm"
                onClick={() => setConfirmTarget(null)}
              >
                取消
              </button>
            </div>
          </div>
        )}

        {lastUndo && (
          <output className="exam-sprint-undo-bar">
            <span>
              已完成「{lastUndo.examTitle} · {lastUndo.chapterTitle}」第 {lastUndo.completedRound}{' '}
              轮复习打卡
            </span>
            <button
              type="button"
              className="exam-sprint-btn exam-sprint-btn--sm"
              onClick={() =>
                handleChapterUndo(
                  lastUndo.examId,
                  lastUndo.chapterId,
                  `${lastUndo.examTitle} · ${lastUndo.chapterTitle}`,
                )
              }
            >
              <Undo2 size={13} aria-hidden="true" />
              1 键撤销
            </button>
          </output>
        )}

        {notice && <output className="exam-sprint-notice">{notice}</output>}

        {showIoPanel && (
          <section className="exam-sprint-panel" aria-label="JSON 导入与导出预览">
            <div className="exam-sprint-panel-head">
              <h3>
                <Upload size={16} aria-hidden="true" />
                JSON 备份导出与导入预览
              </h3>
            </div>
            <div className="exam-sprint-io-grid">
              <div className="exam-sprint-io-card">
                <h4>导出当前计划（隔离键 qishi-standalone-exam-sprint-v1）</h4>
                <textarea
                  aria-label="导出的考前冲刺 JSON"
                  className="exam-sprint-textarea"
                  readOnly
                  value={exportText}
                />
                <div className="exam-sprint-io-actions">
                  <button
                    type="button"
                    className="exam-sprint-btn exam-sprint-btn--sm"
                    onClick={() => void handleCopyText(exportText, '已复制导出 JSON')}
                  >
                    <Copy size={13} aria-hidden="true" />
                    复制 JSON
                  </button>
                  <button
                    type="button"
                    className="exam-sprint-btn exam-sprint-btn--sm"
                    onClick={handleDownloadJson}
                  >
                    <Download size={13} aria-hidden="true" />
                    下载文件
                  </button>
                </div>
              </div>

              <div className="exam-sprint-io-card">
                <h4>导入预览（校验通过并确认后才会覆盖写入）</h4>
                <textarea
                  aria-label="粘贴要导入的考前冲刺 JSON"
                  className="exam-sprint-textarea"
                  placeholder='粘贴 {"version": 1, "exams": [...]} 格式的备份 JSON'
                  value={importDraft}
                  onChange={event => setImportDraft(event.target.value)}
                />
                <div className="exam-sprint-io-actions">
                  <label className="exam-sprint-btn exam-sprint-btn--sm">
                    <Upload size={13} aria-hidden="true" />
                    选择 JSON 文件
                    <input
                      type="file"
                      accept=".json,application/json"
                      style={{ display: 'none' }}
                      onChange={handleImportFile}
                    />
                  </label>
                  <button
                    type="button"
                    className="exam-sprint-btn exam-sprint-btn--primary exam-sprint-btn--sm"
                    disabled={!importPreview || !importPreview.ok}
                    onClick={handleApplyImport}
                  >
                    确认覆盖导入
                  </button>
                  {importDraft && (
                    <button
                      type="button"
                      className="exam-sprint-btn exam-sprint-btn--ghost exam-sprint-btn--sm"
                      onClick={() => setImportDraft('')}
                    >
                      清空输入
                    </button>
                  )}
                </div>
                {importPreview &&
                  (importPreview.ok ? (
                    <div className="exam-sprint-import-summary">
                      校验通过：共 {importPreview.examCount} 场考试、{importPreview.chapterCount}{' '}
                      个章节（已完成 {importPreview.completedCheckpoints} /{' '}
                      {importPreview.totalCheckpoints} 轮复习）。点击「确认覆盖导入」生效。
                    </div>
                  ) : (
                    <div className="exam-sprint-import-error" role="alert">
                      校验失败：{importPreview.error}
                    </div>
                  ))}
              </div>
            </div>
          </section>
        )}

        <section className="exam-sprint-panel" aria-label="今日复习队列">
          <div className="exam-sprint-panel-head">
            <h3>
              <Flame size={16} aria-hidden="true" />
              今日复习队列
            </h3>
            <span className="exam-sprint-pill">
              仅统计未结束考试 · 按日期与难度自动排序
            </span>
          </div>
          <div className="exam-sprint-queue-grid">
            <QueueColumn
              title="已逾期"
              toneClass="exam-sprint-pill--error"
              emptyText="太棒了，当前没有逾期未复习的章节。"
              items={queue.overdue}
              onCheckoff={handleQueueCheckoff}
            />
            <QueueColumn
              title="今日待复习"
              toneClass="exam-sprint-pill--primary"
              emptyText="今天没有到期的复习节点。"
              items={queue.dueToday}
              onCheckoff={handleQueueCheckoff}
            />
            <QueueColumn
              title="近期预告"
              toneClass="exam-sprint-pill--info"
              emptyText="暂无后续排期的复习节点。"
              items={queue.upcoming}
              onCheckoff={handleQueueCheckoff}
            />
          </div>
        </section>

        <section className="exam-sprint-panel" aria-label="添加考试计划">
          <div className="exam-sprint-panel-head">
            <h3>
              <GraduationCap size={16} aria-hidden="true" />
              新增考试计划
            </h3>
            <span className="exam-sprint-pill">
              已用 {snapshot.exams.length} / {MAX_EXAMS}
            </span>
          </div>
          <form className="exam-sprint-form" onSubmit={handleAddExam}>
            <div className="exam-sprint-field">
              <label htmlFor="exam-sprint-title">考试名称</label>
              <input
                id="exam-sprint-title"
                type="text"
                placeholder="例如：概率论与数理统计期末"
                value={examTitle}
                maxLength={80}
                disabled={snapshot.hasCorruptRawBackup}
                onChange={event => setExamTitle(event.target.value)}
              />
            </div>
            <div className="exam-sprint-field" style={{ flex: '0 1 160px' }}>
              <label htmlFor="exam-sprint-subject">科目 / 分类（选填）</label>
              <input
                id="exam-sprint-subject"
                type="text"
                placeholder="例如：数学"
                value={examSubject}
                maxLength={40}
                disabled={snapshot.hasCorruptRawBackup}
                onChange={event => setExamSubject(event.target.value)}
              />
            </div>
            <div className="exam-sprint-field" style={{ flex: '0 1 165px' }}>
              <label htmlFor="exam-sprint-date">考试日期</label>
              <input
                id="exam-sprint-date"
                type="date"
                value={examDate}
                disabled={snapshot.hasCorruptRawBackup}
                onChange={event => setExamDate(event.target.value)}
              />
            </div>
            <button
              type="submit"
              className="exam-sprint-btn exam-sprint-btn--primary"
              disabled={snapshot.hasCorruptRawBackup || snapshot.exams.length >= MAX_EXAMS}
            >
              <Plus size={14} aria-hidden="true" />
              创建考试
            </button>
            {examFormError && (
              <p className="exam-sprint-form-error" role="alert">
                {examFormError}
              </p>
            )}
          </form>
        </section>

        <section className="exam-sprint-panel" aria-label="进行中的考试与章节">
          <div className="exam-sprint-panel-head">
            <h3>
              <BookOpen size={16} aria-hidden="true" />
              进行中的考试（{activeExams.length}）
            </h3>
            <span className="exam-sprint-pill">难度加权准备度：基础 1 · 中等 2 · 重点难点 3</span>
          </div>

          {activeExams.length === 0 ? (
            <p className="exam-sprint-card-empty">
              暂无进行中的考试。请在上方创建考试，或点击顶部「载入合成示例」体验间隔重复排期与考前压缩。
            </p>
          ) : (
            <div className="exam-sprint-exam-list">
              {activeExams.map(exam => {
                const readiness = examReadiness(exam);
                const pace = suggestDailyPace(exam, todayIso);
                const daysUntilExam = diffDaysIso(todayIso, exam.examDate) ?? 0;

                return (
                  <article key={exam.id} className="exam-sprint-exam-card">
                    <div className="exam-sprint-exam-head">
                      <div className="exam-sprint-exam-title-group">
                        <div className="exam-sprint-exam-title-line">
                          <h4>{exam.title}</h4>
                          {exam.subject && <span className="exam-sprint-pill">{exam.subject}</span>}
                          <span
                            className={`exam-sprint-pill ${
                              daysUntilExam <= 3
                                ? 'exam-sprint-pill--error'
                                : 'exam-sprint-pill--primary'
                            }`}
                          >
                            <Calendar size={11} aria-hidden="true" />
                            {daysUntilExam === 0
                              ? `${exam.examDate} · 今日开考`
                              : `${exam.examDate} · 距考 ${daysUntilExam} 天`}
                          </span>
                        </div>
                        <div className="exam-sprint-exam-submeta">
                          <span>共 {exam.chapters.length} 个章节</span>
                          <span>·</span>
                          <span>准备度 {readiness}%</span>
                        </div>
                      </div>

                      <button
                        type="button"
                        className="exam-sprint-btn exam-sprint-btn--ghost exam-sprint-btn--sm"
                        aria-label={`删除考试 ${exam.title}`}
                        onClick={() =>
                          setConfirmTarget({
                            type: 'delete-exam',
                            examId: exam.id,
                            title: exam.title,
                          })
                        }
                      >
                        <Trash2 size={13} aria-hidden="true" />
                        删除考试
                      </button>
                    </div>

                    <div className="exam-sprint-progress-row">
                      <progress
                        className="exam-sprint-progress"
                        aria-label={`${exam.title} 准备度`}
                        value={readiness}
                        max={100}
                      />
                      <span className="exam-sprint-progress-label">准备度 {readiness}%</span>
                    </div>

                    <div className={`exam-sprint-pace exam-sprint-pace--${pace.status}`}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <Clock size={13} aria-hidden="true" />
                        每日节奏建议：{pace.label}
                      </span>
                    </div>

                    {exam.chapters.length > 0 && (
                      <div className="exam-sprint-chapter-list">
                        {exam.chapters.map(chapter => {
                          const total = chapter.checkpoints.length;
                          const done = chapter.completedStage;
                          const isFinished = total > 0 && done >= total;
                          return (
                            <div key={chapter.id} className="exam-sprint-chapter-row">
                              <div className="exam-sprint-chapter-top">
                                <div className="exam-sprint-chapter-name">
                                  <strong>{chapter.title}</strong>
                                  <span className={difficultyBadgeClass(chapter.difficulty)}>
                                    {DIFFICULTY_LABELS[chapter.difficulty]}
                                  </span>
                                  <span className="exam-sprint-pill">
                                    进度 {done}/{total}
                                  </span>
                                </div>
                                <div className="exam-sprint-chapter-actions">
                                  {total > 0 && !isFinished && (
                                    <button
                                      type="button"
                                      className="exam-sprint-btn exam-sprint-btn--primary exam-sprint-btn--sm"
                                      onClick={() =>
                                        handleChapterAdvance(
                                          exam,
                                          chapter.id,
                                          chapter.title,
                                          done + 1,
                                        )
                                      }
                                    >
                                      <CheckCircle2 size={12} aria-hidden="true" />
                                      完成第 {done + 1} 轮
                                    </button>
                                  )}
                                  {done > 0 && (
                                    <button
                                      type="button"
                                      className="exam-sprint-btn exam-sprint-btn--sm"
                                      onClick={() =>
                                        handleChapterUndo(
                                          exam.id,
                                          chapter.id,
                                          `${exam.title} · ${chapter.title}`,
                                        )
                                      }
                                    >
                                      <Undo2 size={12} aria-hidden="true" />
                                      撤销一轮
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    className="exam-sprint-btn exam-sprint-btn--ghost exam-sprint-btn--sm"
                                    aria-label={`删除章节 ${chapter.title}`}
                                    onClick={() =>
                                      setConfirmTarget({
                                        type: 'delete-chapter',
                                        examId: exam.id,
                                        chapterId: chapter.id,
                                        title: chapter.title,
                                      })
                                    }
                                  >
                                    <Trash2 size={12} aria-hidden="true" />
                                    删除
                                  </button>
                                </div>
                              </div>

                              <div className="exam-sprint-checkpoints">
                                {chapter.checkpoints.length === 0 ? (
                                  <span className="exam-sprint-queue-empty">
                                    无考前排期节点（开始日不早于考试日）
                                  </span>
                                ) : (
                                  chapter.checkpoints.map((date, idx) => {
                                    let chipClass = 'exam-sprint-checkpoint-chip';
                                    if (idx < done) {
                                      chipClass += ' exam-sprint-checkpoint-chip--done';
                                    } else if (date < todayIso) {
                                      chipClass += ' exam-sprint-checkpoint-chip--overdue';
                                    } else if (date === todayIso) {
                                      chipClass += ' exam-sprint-checkpoint-chip--today';
                                    }
                                    return (
                                      <span key={`${chapter.id}-${date}`} className={chipClass}>
                                        R{idx + 1} · {date}
                                      </span>
                                    );
                                  })
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    <AddChapterForm
                      exam={exam}
                      todayIso={todayIso}
                      disabled={snapshot.hasCorruptRawBackup}
                      onAdded={setNotice}
                    />
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {queue.pastExams.length > 0 && (
          <section className="exam-sprint-panel" aria-label="已结束考试归档">
            <div className="exam-sprint-panel-head">
              <h3>已结束考试（{queue.pastExams.length}）</h3>
              <button
                type="button"
                className="exam-sprint-btn exam-sprint-btn--sm"
                onClick={() => setShowPastExams(prev => !prev)}
              >
                {showPastExams ? (
                  <>
                    <ChevronUp size={13} aria-hidden="true" />
                    收起
                  </>
                ) : (
                  <>
                    <ChevronDown size={13} aria-hidden="true" />
                    展开查看
                  </>
                )}
              </button>
            </div>
            {showPastExams && (
              <div className="exam-sprint-exam-list">
                {queue.pastExams.map(exam => (
                  <div key={exam.id} className="exam-sprint-card-task">
                    <div className="exam-sprint-card-task-info">
                      <strong>
                        {exam.title}
                        {exam.subject ? ` · ${exam.subject}` : ''}
                      </strong>
                      <small>
                        考试日 {exam.examDate}（已结束） · 共 {exam.chapters.length} 章 · 最终准备度{' '}
                        {examReadiness(exam)}%
                      </small>
                    </div>
                    <button
                      type="button"
                      className="exam-sprint-btn exam-sprint-btn--ghost exam-sprint-btn--sm"
                      onClick={() =>
                        setConfirmTarget({
                          type: 'delete-exam',
                          examId: exam.id,
                          title: exam.title,
                        })
                      }
                    >
                      <Trash2 size={13} aria-hidden="true" />
                      删除归档
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
