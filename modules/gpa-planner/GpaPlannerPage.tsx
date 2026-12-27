import { useId, useState, useSyncExternalStore, type ChangeEvent, type SubmitEvent } from 'react';
import {
  AlertTriangle,
  Calculator,
  Check,
  Copy,
  Download,
  FlaskConical,
  GraduationCap,
  Pencil,
  Plus,
  RotateCcw,
  Sparkles,
  Target,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  createSyntheticSampleCourses,
  getScaleSpec,
  GPA_SCALES,
  isCoursePassed,
  scoreToGradePoint,
  simulateTargetGpa,
  summarizeGpa,
  validateCourseInput,
  validateGpaSnapshot,
  type CourseGrading,
  type CourseStatus,
  type GpaCourse,
  type GpaPlannerSnapshot,
  type GpaScaleId,
} from './domain';
import { gpaStore } from './storage';
import './styles.css';

type FilterMode = 'all' | 'completed' | 'planned';

interface CourseFormDraft {
  readonly name: string;
  readonly term: string;
  readonly credits: string;
  readonly score: string;
  readonly status: CourseStatus;
  readonly grading: CourseGrading;
}

interface TargetEditDraft {
  readonly targetGpa: string;
  readonly remainingCredits: string;
}

const BLANK_COURSE: CourseFormDraft = {
  name: '',
  term: '',
  credits: '3',
  score: '88',
  status: 'completed',
  grading: 'graded',
};

function formatGpa(value: number | null): string {
  return value === null ? '—' : value.toFixed(2);
}

function courseToDraft(course: GpaCourse): CourseFormDraft {
  return {
    name: course.name,
    term: course.term,
    credits: String(course.credits),
    score: String(course.score),
    status: course.status,
    grading: course.grading,
  };
}

export function GpaPlannerPage() {
  const state = useSyncExternalStore(
    gpaStore.subscribe,
    gpaStore.getState,
    gpaStore.getServerState,
  );
  const { snapshot, status: storageStatus, notice: storageNotice } = state;
  const spec = getScaleSpec(snapshot.scale);
  const summary = summarizeGpa(snapshot.courses, snapshot.scale);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<CourseFormDraft>(BLANK_COURSE);
  const [formError, setFormError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [filter, setFilter] = useState<FilterMode>('all');
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);

  const [targetEdit, setTargetEdit] = useState<TargetEditDraft | null>(null);
  const [targetError, setTargetError] = useState('');
  const [includePlannedInTarget, setIncludePlannedInTarget] = useState(false);

  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState('');
  const [importPreview, setImportPreview] = useState<GpaPlannerSnapshot | null>(null);

  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmCorruptReset, setConfirmCorruptReset] = useState(false);
  const [rawCorruptedPreview, setRawCorruptedPreview] = useState<string | null>(null);

  const nameId = useId();
  const termId = useId();
  const creditsId = useId();
  const gradingId = useId();
  const scoreId = useId();
  const statusId = useId();
  const targetGpaId = useId();
  const remainingCreditsId = useId();
  const importTextareaId = useId();
  const importFileId = useId();

  const isCorrupted = storageStatus === 'corrupted';

  const displayedTargetGpa = targetEdit ? targetEdit.targetGpa : String(snapshot.target.targetGpa);
  const displayedRemainingCredits = targetEdit
    ? targetEdit.remainingCredits
    : String(snapshot.target.remainingCredits);

  const parsedTargetGpa = Number(displayedTargetGpa);
  const parsedRemainingCredits = Number(displayedRemainingCredits);

  const targetBaseGpa = includePlannedInTarget ? summary.projectedGpa : summary.confirmedGpa;
  const targetBaseCredits = includePlannedInTarget
    ? summary.gradedCredits + summary.plannedGradedCredits
    : summary.gradedCredits;

  const targetResult = simulateTargetGpa({
    currentGpa: targetBaseGpa,
    completedGradedCredits: targetBaseCredits,
    remainingCredits: displayedRemainingCredits.trim() === '' ? Number.NaN : parsedRemainingCredits,
    targetGpa: displayedTargetGpa.trim() === '' ? Number.NaN : parsedTargetGpa,
    maxGpa: spec.maxGpa,
  });

  const filteredCourses = snapshot.courses.filter(course => {
    if (filter === 'completed') return course.status === 'completed';
    if (filter === 'planned') return course.status === 'planned';
    return true;
  });

  const liveDraftScore = Number(draft.score);
  const liveDraftGp = draft.grading === 'graded'
    && draft.score.trim() !== ''
    && Number.isFinite(liveDraftScore)
    && liveDraftScore >= 0
    && liveDraftScore <= 100
    ? scoreToGradePoint(liveDraftScore, snapshot.scale)
    : null;

  const projectedDelta = summary.confirmedGpa !== null && summary.projectedGpa !== null
    ? summary.projectedGpa - summary.confirmedGpa
    : null;

  const exportJsonText = JSON.stringify(snapshot, null, 2);

  function handleScaleChange(nextScale: GpaScaleId) {
    setFeedback('');
    const result = gpaStore.setScale(nextScale);
    if (!result.ok) {
      setFormError(result.error ?? '切换绩点制失败。');
      return;
    }
    setTargetEdit(null);
    setTargetError('');
    setFormError('');
    setFeedback(`已切换为${getScaleSpec(nextScale).label}。`);
  }

  function handleCourseSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError('');
    setFeedback('');

    const creditsValue = draft.credits.trim() === '' ? Number.NaN : Number(draft.credits);
    const scoreValue = draft.score.trim() === '' ? Number.NaN : Number(draft.score);
    const candidate = {
      name: draft.name,
      term: draft.term,
      credits: creditsValue,
      score: scoreValue,
      status: draft.status,
      grading: draft.grading,
    };

    const validated = validateCourseInput(candidate);
    if (!validated.ok) {
      setFormError(validated.error);
      return;
    }

    const result = editingId
      ? gpaStore.updateCourse(editingId, validated.value)
      : gpaStore.addCourse(validated.value);

    if (!result.ok) {
      setFormError(result.error ?? '保存课程失败。');
      return;
    }

    setFeedback(editingId ? `已更新课程「${validated.value.name}」。` : `已添加课程「${validated.value.name}」。`);
    setEditingId(null);
    setDraft(BLANK_COURSE);
    setPendingDeleteId(null);
  }

  function handleEditStart(course: GpaCourse) {
    setEditingId(course.id);
    setDraft(courseToDraft(course));
    setFormError('');
    setPendingDeleteId(null);
  }

  function handleEditCancel() {
    setEditingId(null);
    setDraft(BLANK_COURSE);
    setFormError('');
  }

  function handleToggleStatus(course: GpaCourse) {
    setFormError('');
    const result = gpaStore.toggleCourseStatus(course.id);
    if (!result.ok) {
      setFormError(result.error ?? '切换状态失败。');
      return;
    }
    const nextLabel = course.status === 'completed' ? '模拟课程' : '已确认课程';
    setFeedback(`「${course.name}」已切换为${nextLabel}。`);
  }

  function handleConfirmDelete(course: GpaCourse) {
    const result = gpaStore.deleteCourse(course.id);
    setPendingDeleteId(null);
    if (!result.ok) {
      setFormError(result.error ?? '删除课程失败。');
      return;
    }
    if (editingId === course.id) {
      setEditingId(null);
      setDraft(BLANK_COURSE);
    }
    setFeedback(`已删除课程「${course.name}」。`);
  }

  function handleApplyTarget(nextTargetGpa: string, nextRemaining: string) {
    setTargetEdit({ targetGpa: nextTargetGpa, remainingCredits: nextRemaining });
    setTargetError('');
    if (nextTargetGpa.trim() === '' || nextRemaining.trim() === '') return;

    const targetNum = Number(nextTargetGpa);
    const remainingNum = Number(nextRemaining);
    if (!Number.isFinite(targetNum) || !Number.isFinite(remainingNum)) return;

    const result = gpaStore.setTarget({
      targetGpa: targetNum,
      remainingCredits: remainingNum,
    });
    if (!result.ok) {
      setTargetError(result.error ?? '目标参数无效。');
    }
  }

  function handleSelectPreset(presetTarget: number) {
    setTargetError('');
    const remaining = Number.isFinite(parsedRemainingCredits) && parsedRemainingCredits >= 0
      ? parsedRemainingCredits
      : snapshot.target.remainingCredits;
    const result = gpaStore.setTarget({
      targetGpa: presetTarget,
      remainingCredits: remaining,
    });
    if (!result.ok) {
      setTargetError(result.error ?? '应用目标预设失败。');
      return;
    }
    setTargetEdit(null);
    setFeedback(`已应用目标线 ${presetTarget.toFixed(2)}。`);
  }

  function handleLoadSyntheticSample() {
    setFormError('');
    const sample = createSyntheticSampleCourses();
    const result = gpaStore.importSnapshot({
      version: 1,
      scale: snapshot.scale,
      courses: sample,
      target: snapshot.target,
      updatedAt: '',
    });
    if (!result.ok) {
      setFormError(result.error ?? '载入示例失败。');
      return;
    }
    setFeedback('已载入 4 门合成示例课程（含已出分、P/F 与模拟课程）。');
  }

  async function handleCopyJson() {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(exportJsonText);
        setFeedback('已复制 JSON 备份到剪贴板。');
        return;
      }
      setFeedback('当前环境不支持自动剪贴板，请直接从导出框复制。');
    } catch {
      setFeedback('复制失败，请手动选中导出框内容复制。');
    }
  }

  function handleDownloadJson() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const blob = new Blob([exportJsonText], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `gpa-planner-${snapshot.scale}.json`;
    link.click();
    URL.revokeObjectURL(url);
    setFeedback('已导出 JSON 备份文件。');
  }

  async function handleImportFileSelect(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const content = await file.text();
      setImportText(content);
      setImportError('');
      setImportPreview(null);
      setFeedback(`已读取文件「${file.name}」，请点击「解析并预览」核对后确认导入。`);
    } catch {
      setImportError('读取文件失败，请重试或直接粘贴 JSON 内容。');
    }
  }

  function handlePreviewImport() {
    setImportError('');
    setImportPreview(null);
    if (!importText.trim()) {
      setImportError('请先粘贴 JSON 备份内容或选择备份文件。');
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(importText);
    } catch {
      setImportError('JSON 语法有误，无法解析。');
      return;
    }
    const validated = validateGpaSnapshot(parsed);
    if (!validated.ok) {
      setImportError(validated.error);
      return;
    }
    setImportPreview(validated.value);
  }

  function handleConfirmImport() {
    if (!importPreview) return;
    const result = gpaStore.importSnapshot(importPreview);
    if (!result.ok) {
      setImportError(result.error ?? '导入失败。');
      return;
    }
    setImportPreview(null);
    setImportText('');
    setImportError('');
    setTargetEdit(null);
    setEditingId(null);
    setDraft(BLANK_COURSE);
    setConfirmCorruptReset(false);
    setRawCorruptedPreview(null);
    setFeedback(`已确认导入 ${result.state.snapshot.courses.length} 门课程。`);
  }

  function handleConfirmResetAll() {
    const result = gpaStore.resetAll(snapshot.scale);
    setConfirmReset(false);
    setConfirmCorruptReset(false);
    setRawCorruptedPreview(null);
    if (!result.ok) {
      setFormError(result.error ?? '重置失败。');
      return;
    }
    setEditingId(null);
    setDraft(BLANK_COURSE);
    setTargetEdit(null);
    setPendingDeleteId(null);
    setFeedback('已重置全部绩点数据。');
  }

  function handleInspectCorrupted() {
    const raw = gpaStore.readRawCorrupted();
    setRawCorruptedPreview(raw ?? '（无法读取原始存储内容）');
  }

  const previewSummary = importPreview
    ? summarizeGpa(importPreview.courses, importPreview.scale)
    : null;

  return (
    <div className="gpa-page" aria-label="学分绩点规划">
      {/* 1. Overview & scale switcher */}
      <section className="gpa-section" aria-label="绩点概览与算法切换">
        <div className="gpa-section-header">
          <div>
            <h2 className="gpa-section-title">
              <GraduationCap size={18} aria-hidden="true" />
              学分绩点规划
            </h2>
            <p className="gpa-subtitle">
              独立本地沙箱存储（不修改主数据库），支持 4 种高校常见绩点算法、What-if 模拟与目标线反推。
            </p>
          </div>
          <fieldset className="gpa-scale-group" aria-label="选择绩点算法">
            {GPA_SCALES.map(item => (
              <button
                key={item.id}
                type="button"
                className="gpa-scale-btn"
                aria-pressed={snapshot.scale === item.id}
                disabled={isCorrupted}
                onClick={() => handleScaleChange(item.id)}
              >
                {item.shortLabel}
              </button>
            ))}
          </fieldset>
        </div>

        <p className="gpa-formula-hint">
          当前算法：<strong>{spec.label}</strong>（满分 {spec.maxGpa.toFixed(1)}）— {spec.formulaHint}
        </p>

        <div className="gpa-kpi-grid">
          <div className="gpa-kpi-card gpa-kpi-card--primary">
            <span className="gpa-kpi-label">已确认绩点</span>
            <div className="gpa-kpi-value">
              <span>{formatGpa(summary.confirmedGpa)}</span>
              <small>/ {spec.maxGpa.toFixed(1)}</small>
            </div>
            <span className="gpa-kpi-meta">
              计绩点学分 {summary.gradedCredits.toFixed(1)} · 已出分 {summary.completedCount} 门
            </span>
          </div>

          <div className="gpa-kpi-card">
            <span className="gpa-kpi-label">What-if 预估绩点</span>
            <div className="gpa-kpi-value">
              <span>{formatGpa(summary.projectedGpa)}</span>
              {summary.plannedCount > 0 && projectedDelta !== null && (
                <small>{projectedDelta >= 0 ? `+${projectedDelta.toFixed(2)}` : projectedDelta.toFixed(2)}</small>
              )}
            </div>
            <span className="gpa-kpi-meta">
              {summary.plannedCount > 0
                ? `含 ${summary.plannedCount} 门模拟课程（${summary.plannedCredits.toFixed(1)} 学分）`
                : '添加或切换模拟课程以预览变化'}
            </span>
          </div>

          <div className="gpa-kpi-card">
            <span className="gpa-kpi-label">已获学分 / 模拟学分</span>
            <div className="gpa-kpi-value">
              <span>{summary.earnedCredits.toFixed(1)}</span>
              <small>+ {summary.plannedCredits.toFixed(1)} 模拟</small>
            </div>
            <span className="gpa-kpi-meta">
              含已通过的 P/F 课程（不污染 GPA 分母）
            </span>
          </div>

          <div className="gpa-kpi-card">
            <span className="gpa-kpi-label">加权百分均分</span>
            <div className="gpa-kpi-value">
              <span>{summary.weightedAvgScore === null ? '—' : summary.weightedAvgScore.toFixed(1)}</span>
              <small>/ 100</small>
            </div>
            <span className="gpa-kpi-meta">
              仅统计已确认的计绩点课程
            </span>
          </div>
        </div>
      </section>

      {/* Corrupt storage non-destructive recovery banner */}
      {isCorrupted && (
        <div className="gpa-banner gpa-banner--error" role="alert">
          <div>
            <strong><AlertTriangle size={15} aria-hidden="true" /> 检测到本地存储数据异常</strong>
            <div>{storageNotice}</div>
          </div>
          <div className="gpa-banner-actions">
            <button type="button" className="gpa-btn" onClick={handleInspectCorrupted}>
              查看原始异常内容
            </button>
            {!confirmCorruptReset ? (
              <button
                type="button"
                className="gpa-btn gpa-btn--danger"
                onClick={() => setConfirmCorruptReset(true)}
              >
                <RotateCcw size={14} aria-hidden="true" />
                重置本地存储
              </button>
            ) : (
              <>
                <button type="button" className="gpa-btn gpa-btn--danger" onClick={handleConfirmResetAll}>
                  <Check size={14} aria-hidden="true" />
                  确认覆盖损坏数据
                </button>
                <button type="button" className="gpa-btn" onClick={() => setConfirmCorruptReset(false)}>
                  取消
                </button>
              </>
            )}
          </div>
          {rawCorruptedPreview !== null && (
            <textarea
              className="gpa-textarea"
              readOnly
              aria-label="损坏的原始存储内容"
              value={rawCorruptedPreview}
            />
          )}
        </div>
      )}

      {!isCorrupted && storageNotice && (
        <div
          className={`gpa-banner ${storageStatus === 'write-error' ? 'gpa-banner--error' : 'gpa-banner--warning'}`}
          role="alert"
        >
          {storageNotice}
        </div>
      )}

      {feedback && (
        <output className="gpa-banner gpa-banner--success" aria-live="polite">
          {feedback}
        </output>
      )}

      {/* 2. Main workspace: course management + target GPA reverse calculator */}
      <div className="gpa-workspace-grid">
        {/* Left: Add/Edit form + Course list */}
        <section className="gpa-section" aria-label="课程成绩与模拟管理">
          <div className="gpa-section-header">
            <h3 className="gpa-section-title">
              <Plus size={16} aria-hidden="true" />
              {editingId ? '编辑课程' : '录入课程 / 模拟课程'}
            </h3>
            {summary.courseCount === 0 && !isCorrupted && (
              <button type="button" className="gpa-btn gpa-btn--small" onClick={handleLoadSyntheticSample}>
                <Sparkles size={13} aria-hidden="true" />
                填入合成示例
              </button>
            )}
          </div>

          <form onSubmit={handleCourseSubmit}>
            <div className="gpa-form-grid">
              <div className="gpa-field">
                <label htmlFor={nameId}>课程名称</label>
                <input
                  id={nameId}
                  className="gpa-input"
                  type="text"
                  maxLength={100}
                  required
                  disabled={isCorrupted}
                  placeholder="例如：数据结构"
                  value={draft.name}
                  onChange={event => setDraft(prev => ({ ...prev, name: event.target.value }))}
                />
              </div>

              <div className="gpa-field">
                <label htmlFor={termId}>学期（选填）</label>
                <input
                  id={termId}
                  className="gpa-input"
                  type="text"
                  maxLength={40}
                  disabled={isCorrupted}
                  placeholder="例如：2025-2026 秋"
                  value={draft.term}
                  onChange={event => setDraft(prev => ({ ...prev, term: event.target.value }))}
                />
              </div>

              <div className="gpa-field">
                <label htmlFor={creditsId}>学分（0.5–30）</label>
                <input
                  id={creditsId}
                  className="gpa-input"
                  type="number"
                  min={0.5}
                  max={30}
                  step={0.5}
                  required
                  disabled={isCorrupted}
                  value={draft.credits}
                  onChange={event => setDraft(prev => ({ ...prev, credits: event.target.value }))}
                />
              </div>

              <div className="gpa-field">
                <label htmlFor={gradingId}>评分方式</label>
                <select
                  id={gradingId}
                  className="gpa-select"
                  disabled={isCorrupted}
                  value={draft.grading}
                  onChange={event => {
                    const nextGrading = event.target.value as CourseGrading;
                    setDraft(prev => ({
                      ...prev,
                      grading: nextGrading,
                      score: nextGrading === 'pass_fail'
                        ? (Number(prev.score) >= 60 ? '100' : '0')
                        : (prev.score === '0' || prev.score === '100' ? '88' : prev.score),
                    }));
                  }}
                >
                  <option value="graded">百分制（计入 GPA）</option>
                  <option value="pass_fail">通过/不通过 P/F（不计入 GPA）</option>
                </select>
              </div>

              <div className="gpa-field">
                <label htmlFor={scoreId}>
                  {draft.grading === 'graded' ? '百分制成绩（0–100）' : '通过状态'}
                </label>
                {draft.grading === 'graded' ? (
                  <input
                    id={scoreId}
                    className="gpa-input"
                    type="number"
                    min={0}
                    max={100}
                    step={0.5}
                    required
                    disabled={isCorrupted}
                    value={draft.score}
                    onChange={event => setDraft(prev => ({ ...prev, score: event.target.value }))}
                  />
                ) : (
                  <select
                    id={scoreId}
                    className="gpa-select"
                    disabled={isCorrupted}
                    value={Number(draft.score) >= 60 ? '100' : '0'}
                    onChange={event => setDraft(prev => ({ ...prev, score: event.target.value }))}
                  >
                    <option value="100">通过（计入已获学分）</option>
                    <option value="0">未通过（不计学分）</option>
                  </select>
                )}
              </div>

              <div className="gpa-field">
                <label htmlFor={statusId}>课程状态</label>
                <select
                  id={statusId}
                  className="gpa-select"
                  disabled={isCorrupted}
                  value={draft.status}
                  onChange={event => setDraft(prev => ({ ...prev, status: event.target.value as CourseStatus }))}
                >
                  <option value="completed">已确认出分</option>
                  <option value="planned">What-if 模拟课程</option>
                </select>
              </div>
            </div>

            {formError && (
              <p className="gpa-banner gpa-banner--error" role="alert" style={{ marginTop: 10 }}>
                {formError}
              </p>
            )}

            <div className="gpa-form-actions">
              <span className="gpa-subtitle">
                {draft.grading === 'graded'
                  ? `实时换算绩点：${liveDraftGp !== null ? `${liveDraftGp.toFixed(2)} / ${spec.maxGpa.toFixed(1)}` : '—'}`
                  : 'P/F 课程仅计入已获学分，不污染绩点分母'}
              </span>
              <div className="gpa-course-actions">
                {editingId && (
                  <button type="button" className="gpa-btn" onClick={handleEditCancel}>
                    取消编辑
                  </button>
                )}
                <button type="submit" className="gpa-btn gpa-btn--primary" disabled={isCorrupted}>
                  <Plus size={14} aria-hidden="true" />
                  {editingId ? '保存修改' : '添加课程'}
                </button>
              </div>
            </div>
          </form>

          <hr style={{ margin: '16px 0', border: 0, borderTop: '1px solid var(--color-border)' }} />

          <div className="gpa-section-header">
            <h3 className="gpa-section-title">课程清单（{snapshot.courses.length}）</h3>
            <fieldset className="gpa-tabs" aria-label="筛选课程状态">
              <button
                type="button"
                className="gpa-tab"
                aria-pressed={filter === 'all'}
                onClick={() => setFilter('all')}
              >
                全部 ({summary.courseCount})
              </button>
              <button
                type="button"
                className="gpa-tab"
                aria-pressed={filter === 'completed'}
                onClick={() => setFilter('completed')}
              >
                已确认 ({summary.completedCount})
              </button>
              <button
                type="button"
                className="gpa-tab"
                aria-pressed={filter === 'planned'}
                onClick={() => setFilter('planned')}
              >
                模拟 ({summary.plannedCount})
              </button>
            </fieldset>
          </div>

          {filteredCourses.length === 0 ? (
            <div className="gpa-empty-state">
              <p>
                {summary.courseCount === 0
                  ? '还没有课程记录。在上方录入成绩，或点击「填入合成示例」体验。'
                  : '当前筛选条件下没有课程。'}
              </p>
            </div>
          ) : (
            <ul className="gpa-course-list">
              {filteredCourses.map(course => {
                const gp = course.grading === 'graded'
                  ? scoreToGradePoint(course.score, snapshot.scale)
                  : null;
                const passed = isCoursePassed(course);
                const confirmingDelete = pendingDeleteId === course.id;
                return (
                  <li
                    key={course.id}
                    className={`gpa-course-item ${course.status === 'planned' ? 'gpa-course-item--planned' : ''}`}
                  >
                    <div className="gpa-course-row">
                      <div className="gpa-course-info">
                        <div className="gpa-course-title">
                          <strong>{course.name}</strong>
                          {course.status === 'planned' && (
                            <span className="gpa-pill gpa-pill--planned">
                              <FlaskConical size={11} aria-hidden="true" />
                              What-if 模拟
                            </span>
                          )}
                          {course.grading === 'pass_fail' && (
                            <span className="gpa-pill gpa-pill--pf">
                              P/F · {passed ? '通过' : '未通过'}
                            </span>
                          )}
                        </div>
                        <div className="gpa-course-meta">
                          <span>{course.credits.toFixed(1)} 学分</span>
                          <span>
                            {course.grading === 'graded'
                              ? `${course.score} 分${passed ? '' : '（未及格）'}`
                              : (passed ? '计入已获学分' : '未获得学分')}
                          </span>
                          {course.term && <span>{course.term}</span>}
                        </div>
                      </div>

                      <div className="gpa-course-score">
                        <div className="gpa-gp-badge">
                          <b>{gp === null ? 'P/F' : gp.toFixed(2)}</b>
                          <small>{gp === null ? '不计 GPA' : '单科绩点'}</small>
                        </div>

                        <div className="gpa-course-actions">
                          <button
                            type="button"
                            className="gpa-btn gpa-btn--small"
                            disabled={isCorrupted}
                            title={course.status === 'completed' ? '切换为模拟课程' : '转为已确认课程'}
                            onClick={() => handleToggleStatus(course)}
                          >
                            <FlaskConical size={12} aria-hidden="true" />
                            {course.status === 'completed' ? '模拟' : '确认'}
                          </button>
                          <button
                            type="button"
                            className="gpa-btn gpa-btn--small"
                            disabled={isCorrupted}
                            aria-label={`编辑${course.name}`}
                            onClick={() => handleEditStart(course)}
                          >
                            <Pencil size={12} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="gpa-btn gpa-btn--small gpa-btn--danger"
                            disabled={isCorrupted}
                            aria-label={`删除${course.name}`}
                            onClick={() => setPendingDeleteId(confirmingDelete ? null : course.id)}
                          >
                            <Trash2 size={12} aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    </div>

                    {confirmingDelete && (
                      <div className="gpa-confirm-box" role="alert">
                        <span>确认删除「{course.name}」吗？删除后将立即重算绩点。</span>
                        <div className="gpa-course-actions">
                          <button
                            type="button"
                            className="gpa-btn gpa-btn--small gpa-btn--danger"
                            onClick={() => handleConfirmDelete(course)}
                          >
                            确认删除
                          </button>
                          <button
                            type="button"
                            className="gpa-btn gpa-btn--small"
                            onClick={() => setPendingDeleteId(null)}
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Right: Target GPA reverse calculator */}
        <section className="gpa-section" aria-label="目标绩点反推计算器">
          <div className="gpa-section-header">
            <div>
              <h3 className="gpa-section-title">
                <Target size={16} aria-hidden="true" />
                保研 / 奖学金目标线反推
              </h3>
              <p className="gpa-subtitle">
                根据当前绩点与剩余学分，计算后续课程所需的平均绩点。
              </p>
            </div>
          </div>

          <fieldset className="gpa-presets" aria-label="常用目标线预设">
            {spec.presets.map(preset => (
              <button
                key={preset.label}
                type="button"
                className="gpa-btn gpa-btn--small"
                disabled={isCorrupted}
                onClick={() => handleSelectPreset(preset.targetGpa)}
              >
                {preset.label}
              </button>
            ))}
          </fieldset>

          <div className="gpa-form-grid">
            <div className="gpa-field">
              <label htmlFor={targetGpaId}>目标总绩点（0–{spec.maxGpa.toFixed(1)}）</label>
              <input
                id={targetGpaId}
                className="gpa-input"
                type="number"
                min={0}
                max={spec.maxGpa}
                step={0.01}
                disabled={isCorrupted}
                value={displayedTargetGpa}
                onChange={event => handleApplyTarget(event.target.value, displayedRemainingCredits)}
                onBlur={() => {
                  if (!targetError && targetEdit) setTargetEdit(null);
                }}
              />
            </div>

            <div className="gpa-field">
              <label htmlFor={remainingCreditsId}>剩余计绩点学分</label>
              <input
                id={remainingCreditsId}
                className="gpa-input"
                type="number"
                min={0}
                max={300}
                step={0.5}
                disabled={isCorrupted}
                value={displayedRemainingCredits}
                onChange={event => handleApplyTarget(displayedTargetGpa, event.target.value)}
                onBlur={() => {
                  if (!targetError && targetEdit) setTargetEdit(null);
                }}
              />
            </div>
          </div>

          {summary.plannedGradedCredits > 0 && (
            <div style={{ marginTop: 10 }}>
              <label className="gpa-toggle-inline">
                <input
                  type="checkbox"
                  checked={includePlannedInTarget}
                  onChange={event => setIncludePlannedInTarget(event.target.checked)}
                />
                基于含模拟课程的基线计算（{summary.gradedCredits + summary.plannedGradedCredits} 学分）
              </label>
            </div>
          )}

          {targetError && (
            <p className="gpa-banner gpa-banner--error" role="alert" style={{ marginTop: 10 }}>
              {targetError}
            </p>
          )}

          <div className="gpa-target-result" aria-live="polite">
            <div className="gpa-target-result-head">
              <strong>
                <Calculator size={14} aria-hidden="true" style={{ display: 'inline', marginRight: 5 }} />
                反推结果
              </strong>
              <span
                className={
                  targetResult.status === 'achieved'
                    ? 'gpa-pill gpa-pill--success'
                    : targetResult.status === 'feasible'
                      ? 'gpa-pill'
                      : targetResult.status === 'impossible'
                        ? 'gpa-pill gpa-pill--error'
                        : 'gpa-pill gpa-pill--warning'
                }
              >
                {targetResult.status === 'achieved'
                  ? '已达成'
                  : targetResult.status === 'feasible'
                    ? `需均绩 ${targetResult.requiredGpa?.toFixed(2)}`
                    : targetResult.status === 'impossible'
                      ? '超出上限'
                      : '参数无效'}
              </span>
            </div>
            <p>{targetResult.message}</p>
            {targetResult.minPossibleGpa !== null && targetResult.maxPossibleGpa !== null && (
              <div className="gpa-target-range">
                当前基线：{formatGpa(targetBaseGpa)}（{targetBaseCredits.toFixed(1)} 学分）·
                毕业可达区间：{targetResult.minPossibleGpa.toFixed(2)} – {targetResult.maxPossibleGpa.toFixed(2)}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* 3. JSON Export / Import Preview + Explicit Reset Confirmation */}
      <section className="gpa-section" aria-label="备份导出、导入预览与重置">
        <div className="gpa-section-header">
          <div>
            <h3 className="gpa-section-title">数据导出 / 导入预览与重置</h3>
            <p className="gpa-subtitle">
              存储键：<code>qishi-standalone-gpa-v1</code>。导入前会先校验并展示预览，确认后才替换本地数据。
            </p>
          </div>

          {!confirmReset ? (
            <button
              type="button"
              className="gpa-btn gpa-btn--danger"
              disabled={isCorrupted || summary.courseCount === 0}
              onClick={() => setConfirmReset(true)}
            >
              <RotateCcw size={14} aria-hidden="true" />
              清空全部课程
            </button>
          ) : (
            <div className="gpa-confirm-box" role="alert">
              <span>确定清空全部 {summary.courseCount} 门课程并重置目标设置吗？此操作不可撤销。</span>
              <div className="gpa-course-actions">
                <button
                  type="button"
                  className="gpa-btn gpa-btn--small gpa-btn--danger"
                  onClick={handleConfirmResetAll}
                >
                  确认清空
                </button>
                <button
                  type="button"
                  className="gpa-btn gpa-btn--small"
                  onClick={() => setConfirmReset(false)}
                >
                  取消
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="gpa-io-grid">
          <div className="gpa-io-panel">
            <h3>导出当前 JSON 快照</h3>
            <textarea
              className="gpa-textarea"
              readOnly
              aria-label="当前绩点 JSON 快照"
              value={exportJsonText}
            />
            <div className="gpa-banner-actions">
              <button type="button" className="gpa-btn" onClick={() => void handleCopyJson()}>
                <Copy size={13} aria-hidden="true" />
                复制 JSON
              </button>
              <button type="button" className="gpa-btn" onClick={handleDownloadJson}>
                <Download size={13} aria-hidden="true" />
                下载 .json 文件
              </button>
            </div>
          </div>

          <div className="gpa-io-panel">
            <h3>导入 JSON（先预览后确认）</h3>
            <label htmlFor={importTextareaId} className="gpa-subtitle" style={{ marginTop: 0 }}>
              粘贴 JSON 文本或选择本地备份文件
            </label>
            <textarea
              id={importTextareaId}
              className="gpa-textarea"
              placeholder='{"version": 1, "scale": "standard_4", "courses": [...]}'
              value={importText}
              onChange={event => {
                setImportText(event.target.value);
                setImportPreview(null);
                setImportError('');
              }}
            />
            <div className="gpa-banner-actions">
              <label htmlFor={importFileId} className="gpa-btn">
                <Upload size={13} aria-hidden="true" />
                选择 JSON 文件
              </label>
              <input
                id={importFileId}
                type="file"
                accept=".json,application/json"
                style={{ display: 'none' }}
                onChange={event => void handleImportFileSelect(event)}
              />
              <button type="button" className="gpa-btn gpa-btn--primary" onClick={handlePreviewImport}>
                解析并预览
              </button>
            </div>

            {importError && (
              <p className="gpa-banner gpa-banner--error" role="alert">
                {importError}
              </p>
            )}

            {importPreview && previewSummary && (
              <section className="gpa-preview-card" aria-label="导入预览">
                <strong>导入校验通过（尚未写入）</strong>
                <div className="gpa-preview-stats">
                  <span>算法：{getScaleSpec(importPreview.scale).label}</span>
                  <span>课程数：{previewSummary.courseCount} 门</span>
                  <span>已确认绩点：{formatGpa(previewSummary.confirmedGpa)}</span>
                  <span>已获学分：{previewSummary.earnedCredits.toFixed(1)}</span>
                  <span>模拟课程：{previewSummary.plannedCount} 门</span>
                </div>
                <span>确认导入后将替换当前全部课程记录。</span>
                <div className="gpa-banner-actions">
                  <button type="button" className="gpa-btn gpa-btn--primary" onClick={handleConfirmImport}>
                    <Check size={13} aria-hidden="true" />
                    确认导入并替换
                  </button>
                  <button type="button" className="gpa-btn" onClick={() => setImportPreview(null)}>
                    取消预览
                  </button>
                </div>
              </section>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
