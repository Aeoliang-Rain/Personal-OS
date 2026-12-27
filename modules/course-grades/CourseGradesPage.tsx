import { useState, useSyncExternalStore, type ChangeEvent, type SubmitEvent } from 'react';
import {
  AlertTriangle,
  Calculator,
  Check,
  Copy,
  Download,
  FileText,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  DEFAULT_TARGET_SCORES,
  MAX_COURSES,
  MAX_RUBRIC_ITEMS,
  RUBRIC_TEMPLATES,
  createCourseFromTemplate,
  createRubricFromTemplate,
  createSampleCourses,
  evaluateCourseRubric,
  exportCourseGradesJson,
  formatCourseGradesMarkdown,
  formatNumber,
  parseCourseGradesImport,
  rubricItemContribution,
  type CourseGradeRecord,
  type CourseGradesImportPreview,
  type RubricItem,
  type RubricTemplateId,
  type TargetLadderEntry,
  type TargetLadderStatus,
} from './calculator';
import { courseGradesStore } from './store';
import './styles.css';

type TemplateChoice = RubricTemplateId | 'custom';

type DraftRubricRow = Readonly<{
  id: string;
  label: string;
  weightPct: string;
  maxScore: string;
  isFinal: boolean;
}>;

function makeId(prefix: string): string {
  const randomPart = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}-${randomPart}`;
}

function defaultCustomRows(): DraftRubricRow[] {
  return [
    { id: makeId('row'), label: '平时作业', weightPct: '20', maxScore: '100', isFinal: false },
    { id: makeId('row'), label: '实验/测验', weightPct: '20', maxScore: '100', isFinal: false },
    { id: makeId('row'), label: '期末考试', weightPct: '60', maxScore: '100', isFinal: true },
  ];
}

function statusPillClass(status: TargetLadderStatus, requiredPct: number | null): string {
  if (status === 'achieved') return 'cg-pill-achieved';
  if (status === 'impossible') return 'cg-pill-impossible';
  if (status === 'invalid_weights') return 'cg-pill-invalid';
  if (requiredPct !== null && requiredPct >= 80) return 'cg-pill-tight';
  return 'cg-pill-reachable';
}

function statusLabel(status: TargetLadderStatus): string {
  switch (status) {
    case 'achieved':
      return '已达成';
    case 'reachable':
      return '可达';
    case 'impossible':
      return '不可达';
    case 'invalid_weights':
      return '权重无效';
  }
}

function formatLadderRawCell(entry: TargetLadderEntry): string {
  if (entry.status === 'invalid_weights') return '请先调整权重之和至 100%';
  if (entry.status === 'achieved') return '剩余项 0 分即可达成';
  if (entry.requiredPctOnRemaining === null) {
    return `已全部出分（差 ${formatNumber(entry.shortfall, 1)} 分）`;
  }
  if (entry.status === 'impossible') {
    if (entry.requiredRawScore !== null && entry.requiredRawMaxScore !== null) {
      return `需 ${formatNumber(entry.requiredRawScore, 1)} / ${formatNumber(entry.requiredRawMaxScore, 1)}（超满分，差 ${formatNumber(entry.shortfall, 1)} 总评）`;
    }
    return `需平均 ${formatNumber(entry.requiredPctOnRemaining, 1)}%（超满分 ${formatNumber(entry.shortfall, 1)} 分）`;
  }
  if (entry.requiredRawScore !== null && entry.requiredRawMaxScore !== null) {
    return `${formatNumber(entry.requiredRawScore, 1)} / ${formatNumber(entry.requiredRawMaxScore, 1)}`;
  }
  if (entry.requiredRawByItem.length > 1) {
    return entry.requiredRawByItem
      .map(
        (item) =>
          `${item.label} ${formatNumber(item.requiredScore, 1)}/${formatNumber(item.maxScore, 1)}`,
      )
      .join(' · ');
  }
  return '—';
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

function downloadTextFile(filename: string, content: string, mimeType: string): boolean {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) {
    return false;
  }
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  return true;
}

async function tryCopyText(text: string): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
    return false;
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

type ActiveCourseWorkbenchProps = Readonly<{
  course: CourseGradeRecord;
  onDeleteRequest: (courseId: string) => void;
  confirmingDelete: boolean;
  onConfirmDelete: (courseId: string) => void;
  onCancelDelete: () => void;
  onNotice: (message: string) => void;
}>;

function ActiveCourseWorkbench({
  course,
  onDeleteRequest,
  confirmingDelete,
  onConfirmDelete,
  onCancelDelete,
  onNotice,
}: ActiveCourseWorkbenchProps) {
  const [draftValues, setDraftValues] = useState<Record<string, string>>({});
  const [editError, setEditError] = useState<string | null>(null);
  const [customTargetText, setCustomTargetText] = useState<string>(
    course.targetScore !== undefined ? formatNumber(course.targetScore, 1) : '',
  );
  const [pendingTemplate, setPendingTemplate] = useState<RubricTemplateId | null>(null);

  const parsedCustomTarget = Number(customTargetText.trim());
  const hasValidCustomTarget =
    customTargetText.trim() !== '' &&
    Number.isFinite(parsedCustomTarget) &&
    parsedCustomTarget > 0 &&
    parsedCustomTarget <= 100;

  const ladderTargets =
    hasValidCustomTarget && !DEFAULT_TARGET_SCORES.some((score) => score === parsedCustomTarget)
      ? [...DEFAULT_TARGET_SCORES, parsedCustomTarget]
      : DEFAULT_TARGET_SCORES;

  const evaluation = evaluateCourseRubric(course, ladderTargets);

  function setDraftKey(key: string, value: string): void {
    setDraftValues((previous) => ({ ...previous, [key]: value }));
  }

  function clearDraftKey(key: string): void {
    setDraftValues((previous) => {
      if (!Object.hasOwn(previous, key)) return previous;
      const next = { ...previous };
      delete next[key];
      return next;
    });
  }

  function commitCourseUpdate(nextCourse: CourseGradeRecord, draftKey?: string): boolean {
    const result = courseGradesStore.updateCourse(nextCourse);
    if (!result.ok) {
      setEditError(result.error);
      return false;
    }
    setEditError(null);
    if (draftKey) clearDraftKey(draftKey);
    return true;
  }

  function handleMetaTextChange(field: 'name' | 'semester' | 'note', value: string): void {
    const key = `meta:${field}`;
    setDraftKey(key, value);
    if (field === 'name' && !value.trim()) {
      setEditError('课程名称不能为空');
      return;
    }
    const nextCourse: CourseGradeRecord = {
      ...course,
      name: field === 'name' ? value : course.name,
      semester: field === 'semester' ? (value.trim() || undefined) : course.semester,
      note: field === 'note' ? (value.trim() || undefined) : course.note,
    };
    commitCourseUpdate(nextCourse, key);
  }

  function handleSavePersonalTarget(): void {
    const raw = customTargetText.trim();
    if (!raw) {
      const nextCourse: CourseGradeRecord = {
        id: course.id,
        name: course.name,
        ...(course.semester ? { semester: course.semester } : {}),
        ...(course.note ? { note: course.note } : {}),
        rubric: course.rubric,
      };
      if (commitCourseUpdate(nextCourse)) {
        onNotice(`已清除「${course.name}」的个人目标分`);
      }
      return;
    }
    if (!hasValidCustomTarget) {
      setEditError('自定义目标分须在 (0, 100] 范围内');
      return;
    }
    if (commitCourseUpdate({ ...course, targetScore: parsedCustomTarget })) {
      onNotice(`已将「${course.name}」个人目标分设为 ${formatNumber(parsedCustomTarget, 1)} 分`);
    }
  }

  function handleItemLabelChange(itemId: string, value: string): void {
    const key = `label:${itemId}`;
    setDraftKey(key, value);
    if (!value.trim()) {
      setEditError('考核项名称不能为空');
      return;
    }
    const nextRubric = course.rubric.map((item) =>
      item.id === itemId ? { ...item, label: value } : item,
    );
    commitCourseUpdate({ ...course, rubric: nextRubric }, key);
  }

  function handleItemNumberChange(
    item: RubricItem,
    field: 'weightPct' | 'maxScore' | 'score',
    raw: string,
  ): void {
    const key = `${field}:${item.id}`;
    setDraftKey(key, raw);
    const trimmed = raw.trim();

    if (field === 'score' && trimmed === '') {
      const nextRubric = course.rubric.map((entry) =>
        entry.id === item.id ? { ...entry, score: null } : entry,
      );
      commitCourseUpdate({ ...course, rubric: nextRubric }, key);
      return;
    }

    const numeric = Number(trimmed);
    if (trimmed === '' || !Number.isFinite(numeric)) {
      setEditError(
        field === 'weightPct'
          ? '请输入有效的权重百分比'
          : field === 'maxScore'
            ? '请输入有效的满分数值'
            : '请输入有效得分或留空表示待出分',
      );
      return;
    }

    const nextRubric = course.rubric.map((entry) => {
      if (entry.id !== item.id) return entry;
      if (field === 'weightPct') return { ...entry, weightPct: numeric };
      if (field === 'maxScore') {
        const clampedScore =
          entry.score !== null && entry.score > numeric ? numeric : entry.score;
        return { ...entry, maxScore: numeric, score: clampedScore };
      }
      return { ...entry, score: numeric };
    });
    commitCourseUpdate({ ...course, rubric: nextRubric }, key);
  }

  function handleItemFinalToggle(itemId: string, isFinal: boolean): void {
    const nextRubric = course.rubric.map((item) => {
      if (item.id !== itemId) return item;
      if (isFinal) return { ...item, isFinal: true };
      const { isFinal: _removed, ...rest } = item;
      return rest;
    });
    commitCourseUpdate({ ...course, rubric: nextRubric });
  }

  function handleAddRubricItem(): void {
    if (course.rubric.length >= MAX_RUBRIC_ITEMS) {
      setEditError(`单门课程最多支持 ${MAX_RUBRIC_ITEMS} 项考核构成`);
      return;
    }
    const remainingTo100 = Math.max(0, 100 - evaluation.totalWeightPct);
    const suggestedWeight =
      remainingTo100 > 0 && remainingTo100 <= 100 ? Number(remainingTo100.toFixed(1)) : 10;
    const newItem: RubricItem = {
      id: makeId('item'),
      label: `考核项 ${course.rubric.length + 1}`,
      weightPct: suggestedWeight,
      maxScore: 100,
      score: null,
    };
    commitCourseUpdate({ ...course, rubric: [...course.rubric, newItem] });
  }

  function handleRemoveRubricItem(itemId: string): void {
    if (course.rubric.length <= 1) {
      setEditError('每门课程至少保留 1 项考核构成');
      return;
    }
    const nextRubric = course.rubric.filter((item) => item.id !== itemId);
    commitCourseUpdate({ ...course, rubric: nextRubric });
  }

  function handleApplyTemplate(templateId: RubricTemplateId): void {
    const hasEnteredScores = course.rubric.some((item) => item.score !== null);
    if (hasEnteredScores && pendingTemplate !== templateId) {
      setPendingTemplate(templateId);
      return;
    }
    const nextRubric = createRubricFromTemplate(templateId, makeId('item'));
    if (commitCourseUpdate({ ...course, rubric: nextRubric })) {
      setDraftValues({});
      setPendingTemplate(null);
      onNotice(`已为「${course.name}」套用 ${templateId.replaceAll('-', '/')} 模板`);
    }
  }

  const floorWidth = clampPercent(evaluation.guaranteedFloor);
  const ceilingWidth = clampPercent(evaluation.maxCeiling);

  return (
    <div className="cg-panel" aria-label={`课程详情：${course.name}`}>
      <div className="cg-panel-header">
        <div>
          <h3>{course.name}</h3>
          <span className="cg-muted">
            {course.semester ? `${course.semester} · ` : ''}
            权重合计 {formatNumber(evaluation.totalWeightPct, 2)}% · 共 {course.rubric.length} 项考核
          </span>
        </div>
        <div className="cg-toolbar">
          {evaluation.status === 'invalid_weights' ? (
            <span className="cg-pill cg-pill-invalid">权重须等于 100%</span>
          ) : evaluation.status === 'completed' ? (
            <span className="cg-pill cg-pill-achieved">
              已出总评 {formatNumber(evaluation.finalScore ?? 0, 1)} 分
            </span>
          ) : (
            <span className="cg-pill cg-pill-neutral">
              剩余权重 {formatNumber(evaluation.remainingWeightPct, 1)}%
            </span>
          )}
          <button
            type="button"
            className="cg-btn cg-btn-danger cg-btn-sm"
            onClick={() => onDeleteRequest(course.id)}
          >
            <Trash2 size={14} aria-hidden="true" />
            删除课程
          </button>
        </div>
      </div>

      {confirmingDelete && (
        <div className="cg-confirm-bar" role="alertdialog" aria-label="确认删除课程">
          <span>确认删除课程「{course.name}」及其所有考核记录？删除后无法自动恢复。</span>
          <div className="cg-confirm-actions">
            <button
              type="button"
              className="cg-btn cg-btn-danger cg-btn-sm"
              onClick={() => onConfirmDelete(course.id)}
            >
              确认删除
            </button>
            <button type="button" className="cg-btn cg-btn-sm" onClick={onCancelDelete}>
              取消
            </button>
          </div>
        </div>
      )}

      {editError && (
        <div className="cg-banner cg-banner-error" role="alert">
          <span>{editError}</span>
          <button
            type="button"
            className="cg-btn cg-btn-ghost cg-btn-sm"
            onClick={() => setEditError(null)}
          >
            关闭
          </button>
        </div>
      )}

      {evaluation.status === 'invalid_weights' && evaluation.validationError && (
        <output className="cg-banner cg-banner-warning">
          <span>
            <AlertTriangle size={14} aria-hidden="true" /> {evaluation.validationError}
            （调整下方各项权重使其合计为 100% 后自动恢复保分阶梯）
          </span>
        </output>
      )}

      <div className="cg-metrics-row">
        <div className="cg-metric">
          <span>保底总评（剩余全 0）</span>
          <strong>{formatNumber(evaluation.guaranteedFloor, 2)}</strong>
          <small>已出分权重 {formatNumber(evaluation.gradedWeightPct, 1)}%</small>
        </div>
        <div className="cg-metric">
          <span>最高上限（剩余满分）</span>
          <strong>{formatNumber(evaluation.maxCeiling, 2)}</strong>
          <small>剩余权重 {formatNumber(evaluation.remainingWeightPct, 1)}%</small>
        </div>
        <div className="cg-metric">
          <span>已录入 / 待出分项</span>
          <strong>
            {evaluation.gradedItemCount} / {evaluation.remainingItemCount}
          </strong>
          <small>共 {course.rubric.length} 项考核构成</small>
        </div>
      </div>

      <div className="cg-range-box" aria-label="保底与上限分数区间">
        <div className="cg-range-labels">
          <span>
            当前保底：<strong>{formatNumber(evaluation.guaranteedFloor, 1)}</strong> 分
          </span>
          <span>
            可冲上限：<strong>{formatNumber(evaluation.maxCeiling, 1)}</strong> 分
          </span>
          {course.targetScore !== undefined && (
            <span>
              个人目标：<strong>{formatNumber(course.targetScore, 1)}</strong> 分
            </span>
          )}
        </div>
        <div className="cg-range-track" aria-hidden="true">
          <div className="cg-range-ceiling" style={{ width: `${ceilingWidth}%` }} />
          <div className="cg-range-floor" style={{ width: `${floorWidth}%` }} />
          <div className="cg-range-marker cg-range-marker-pass" style={{ left: '60%' }} title="及格线 60 分" />
          <div className="cg-range-marker" style={{ left: '80%' }} title="80 分" />
          <div className="cg-range-marker" style={{ left: '90%' }} title="90 分" />
          {course.targetScore !== undefined && (
            <div
              className="cg-range-marker cg-range-marker-target"
              style={{ left: `${clampPercent(course.targetScore)}%` }}
              title={`个人目标 ${formatNumber(course.targetScore, 1)} 分`}
            />
          )}
        </div>
        <div className="cg-range-scale">
          <span>0</span>
          <span>60 及格</span>
          <span>75 良</span>
          <span>85</span>
          <span>90 优</span>
          <span>100</span>
        </div>
      </div>

      <div className="cg-form-grid">
        <label className="cg-field">
          <span>课程名称</span>
          <input
            className="cg-input"
            type="text"
            value={draftValues['meta:name'] ?? course.name}
            onChange={(event) => handleMetaTextChange('name', event.target.value)}
            maxLength={80}
          />
        </label>
        <label className="cg-field">
          <span>学期（可选）</span>
          <input
            className="cg-input"
            type="text"
            placeholder="例如：2026 秋"
            value={draftValues['meta:semester'] ?? course.semester ?? ''}
            onChange={(event) => handleMetaTextChange('semester', event.target.value)}
            maxLength={40}
          />
        </label>
        <label className="cg-field">
          <span>备注（可选）</span>
          <input
            className="cg-input"
            type="text"
            placeholder="闭卷/开卷、卷面满分等说明"
            value={draftValues['meta:note'] ?? course.note ?? ''}
            onChange={(event) => handleMetaTextChange('note', event.target.value)}
            maxLength={500}
          />
        </label>
      </div>

      <div className="cg-panel-header">
        <div>
          <h3>平时分与期末考核明细</h3>
          <span className="cg-muted">留空「实得」表示尚未出分，支持非百分制满分（如 25 分、150 分）</span>
        </div>
        <div className="cg-toolbar">
          <button
            type="button"
            className="cg-btn cg-btn-sm"
            onClick={handleAddRubricItem}
            disabled={course.rubric.length >= MAX_RUBRIC_ITEMS}
          >
            <Plus size={14} aria-hidden="true" />
            添加考核项
          </button>
        </div>
      </div>

      <div className="cg-template-chips" aria-label="快捷套用权重模板">
        {RUBRIC_TEMPLATES.map((template) => (
          <button
            key={template.id}
            type="button"
            className="cg-btn cg-btn-sm"
            onClick={() => handleApplyTemplate(template.id)}
          >
            套用 {template.id.replaceAll('-', '/')}
          </button>
        ))}
      </div>

      {pendingTemplate && (
        <div className="cg-banner cg-banner-warning" role="alertdialog" aria-label="确认替换考核构成">
          <span>
            当前课程已录入部分得分，套用 {pendingTemplate.replaceAll('-', '/')} 模板会重置现有考核项与得分。确认替换？
          </span>
          <div className="cg-confirm-actions">
            <button
              type="button"
              className="cg-btn cg-btn-primary cg-btn-sm"
              onClick={() => handleApplyTemplate(pendingTemplate)}
            >
              确认替换
            </button>
            <button
              type="button"
              className="cg-btn cg-btn-sm"
              onClick={() => setPendingTemplate(null)}
            >
              取消
            </button>
          </div>
        </div>
      )}

      <div className="cg-rubric-table-wrap">
        <table className="cg-table">
          <thead>
            <tr>
              <th>考核项</th>
              <th>权重 (%)</th>
              <th>满分</th>
              <th>实得（留空=待考）</th>
              <th>期末项</th>
              <th>加权贡献</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {course.rubric.map((item) => {
              const contribution = rubricItemContribution(item);
              const labelKey = `label:${item.id}`;
              const weightKey = `weightPct:${item.id}`;
              const maxKey = `maxScore:${item.id}`;
              const scoreKey = `score:${item.id}`;
              return (
                <tr key={item.id}>
                  <td>
                    <input
                      className="cg-input"
                      type="text"
                      aria-label={`${item.label} 名称`}
                      value={draftValues[labelKey] ?? item.label}
                      onChange={(event) => handleItemLabelChange(item.id, event.target.value)}
                      maxLength={40}
                    />
                  </td>
                  <td>
                    <input
                      className="cg-input cg-num-input"
                      type="number"
                      min="0.1"
                      max="100"
                      step="0.5"
                      aria-label={`${item.label} 权重百分比`}
                      value={draftValues[weightKey] ?? String(item.weightPct)}
                      onChange={(event) =>
                        handleItemNumberChange(item, 'weightPct', event.target.value)
                      }
                    />
                  </td>
                  <td>
                    <input
                      className="cg-input cg-num-input"
                      type="number"
                      min="1"
                      max="1000"
                      step="1"
                      aria-label={`${item.label} 满分`}
                      value={draftValues[maxKey] ?? String(item.maxScore)}
                      onChange={(event) =>
                        handleItemNumberChange(item, 'maxScore', event.target.value)
                      }
                    />
                  </td>
                  <td>
                    <input
                      className="cg-input cg-num-input"
                      type="number"
                      min="0"
                      max={item.maxScore}
                      step="0.5"
                      placeholder="待出分"
                      aria-label={`${item.label} 实得分数`}
                      value={
                        draftValues[scoreKey] ?? (item.score === null ? '' : String(item.score))
                      }
                      onChange={(event) =>
                        handleItemNumberChange(item, 'score', event.target.value)
                      }
                    />
                  </td>
                  <td className="cg-checkbox-cell">
                    <input
                      type="checkbox"
                      aria-label={`${item.label} 标记为期末考试`}
                      checked={Boolean(item.isFinal)}
                      onChange={(event) => handleItemFinalToggle(item.id, event.target.checked)}
                    />
                  </td>
                  <td>
                    {contribution === null ? (
                      <span className="cg-muted">待出分</span>
                    ) : (
                      <strong>{formatNumber(contribution, 2)}</strong>
                    )}
                  </td>
                  <td>
                    <button
                      type="button"
                      className="cg-btn cg-btn-ghost cg-btn-sm"
                      aria-label={`移除考核项 ${item.label}`}
                      disabled={course.rubric.length <= 1}
                      onClick={() => handleRemoveRubricItem(item.id)}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="cg-ladder-controls">
        <div>
          <h3>目标总评保分阶梯</h3>
          <span className="cg-muted">内置 及格 60 / 良 75 / 80 / 85 / 优 90，并可实时试算自定义目标分</span>
        </div>
        <div className="cg-inline-input">
          <label htmlFor={`cg-custom-target-${course.id}`}>自定义目标分</label>
          <input
            id={`cg-custom-target-${course.id}`}
            className="cg-input"
            type="number"
            min="1"
            max="100"
            step="0.5"
            placeholder="例如 88"
            value={customTargetText}
            onChange={(event) => setCustomTargetText(event.target.value)}
          />
          <button
            type="button"
            className="cg-btn cg-btn-sm"
            onClick={handleSavePersonalTarget}
          >
            <Check size={14} aria-hidden="true" />
            设为本课目标
          </button>
        </div>
      </div>

      <div className="cg-rubric-table-wrap">
        <table className="cg-table" aria-label="目标总评保分阶梯表">
          <thead>
            <tr>
              <th>目标总评</th>
              <th>状态</th>
              <th>剩余权重需达得分率</th>
              <th>剩余考核需考原始分</th>
            </tr>
          </thead>
          <tbody>
            {evaluation.targetLadder.map((entry) => {
              const isPersonal = course.targetScore === entry.targetScore;
              return (
                <tr key={entry.targetScore}>
                  <td>
                    <strong>{formatNumber(entry.targetScore, 1)} 分</strong>{' '}
                    <span className="cg-muted">
                      {entry.label}
                      {isPersonal ? ' · 本课目标' : ''}
                    </span>
                  </td>
                  <td>
                    <span
                      className={`cg-pill ${statusPillClass(entry.status, entry.requiredPctOnRemaining)}`}
                    >
                      {statusLabel(entry.status)}
                    </span>
                  </td>
                  <td>
                    {entry.requiredPctOnRemaining === null
                      ? '—'
                      : `${formatNumber(entry.requiredPctOnRemaining, 1)}%`}
                  </td>
                  <td>{formatLadderRawCell(entry)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function CourseGradesPage() {
  const state = useSyncExternalStore(
    courseGradesStore.subscribe,
    courseGradesStore.getSnapshot,
    courseGradesStore.getServerSnapshot,
  );

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newSemester, setNewSemester] = useState('');
  const [newTarget, setNewTarget] = useState('85');
  const [templateChoice, setTemplateChoice] = useState<TemplateChoice>('30-70');
  const [customRows, setCustomRows] = useState<DraftRubricRow[]>(defaultCustomRows);
  const [formError, setFormError] = useState<string | null>(null);

  const [notice, setNotice] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmResetAll, setConfirmResetAll] = useState(false);

  const [markdownPreview, setMarkdownPreview] = useState<string | null>(null);
  const [jsonExportPreview, setJsonExportPreview] = useState<string | null>(null);
  const [showImportPanel, setShowImportPanel] = useState(false);
  const [importText, setImportText] = useState('');
  const [importPreview, setImportPreview] = useState<CourseGradesImportPreview | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  const activeCourse =
    state.courses.find((course) => course.id === selectedId) ?? state.courses[0] ?? null;

  const customWeightSum = customRows.reduce((sum, row) => {
    const value = Number(row.weightPct);
    return Number.isFinite(value) ? sum + value : sum;
  }, 0);

  function handleAddCourseSubmit(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    setFormError(null);

    if (state.courses.length >= MAX_COURSES) {
      setFormError(`最多支持保存 ${MAX_COURSES} 门课程`);
      return;
    }

    const trimmedName = newName.trim();
    if (!trimmedName) {
      setFormError('请输入课程名称');
      return;
    }

    let parsedTarget: number | undefined;
    if (newTarget.trim() !== '') {
      const candidate = Number(newTarget.trim());
      if (!Number.isFinite(candidate) || candidate <= 0 || candidate > 100) {
        setFormError('个人目标分须在 (0, 100] 范围内，或留空');
        return;
      }
      parsedTarget = candidate;
    }

    const courseId = makeId('course');
    let nextCourse: CourseGradeRecord;

    if (templateChoice === 'custom') {
      if (customRows.length === 0 || customRows.length > MAX_RUBRIC_ITEMS) {
        setFormError(`考核项数量须在 1–${MAX_RUBRIC_ITEMS} 之间`);
        return;
      }
      const rubric: RubricItem[] = [];
      for (let i = 0; i < customRows.length; i++) {
        const row = customRows[i];
        const label = row.label.trim();
        const weightPct = Number(row.weightPct);
        const maxScore = Number(row.maxScore);
        if (!label) {
          setFormError(`第 ${i + 1} 行考核项名称不能为空`);
          return;
        }
        if (!Number.isFinite(weightPct) || weightPct <= 0 || weightPct > 100) {
          setFormError(`「${label}」权重须在 (0, 100] 范围内`);
          return;
        }
        if (!Number.isFinite(maxScore) || maxScore <= 0 || maxScore > 1000) {
          setFormError(`「${label}」满分须在 (0, 1000] 范围内`);
          return;
        }
        rubric.push({
          id: `${courseId}-item-${i + 1}`,
          label,
          weightPct,
          maxScore,
          score: null,
          ...(row.isFinal ? { isFinal: true } : {}),
        });
      }
      const trimmedSemester = newSemester.trim();
      nextCourse = {
        id: courseId,
        name: trimmedName,
        ...(trimmedSemester ? { semester: trimmedSemester } : {}),
        ...(parsedTarget !== undefined ? { targetScore: parsedTarget } : {}),
        rubric,
      };
    } else {
      nextCourse = createCourseFromTemplate(templateChoice, trimmedName, {
        id: courseId,
        semester: newSemester.trim() || undefined,
        targetScore: parsedTarget,
      });
    }

    const result = courseGradesStore.addCourse(nextCourse);
    if (!result.ok) {
      setFormError(result.error);
      return;
    }
    setSelectedId(nextCourse.id);
    setNewName('');
    setNewSemester('');
    setShowAddForm(false);
    setNotice(
      result.persisted
        ? `已添加课程「${nextCourse.name}」`
        : `已添加课程「${nextCourse.name}」（仅保存在当前会话内存）`,
    );
  }

  function handleLoadSamples(): void {
    const samples = createSampleCourses();
    const result = courseGradesStore.replaceCourses(samples);
    if (!result.ok) {
      setNotice(result.error);
      return;
    }
    setSelectedId(samples[0]?.id ?? null);
    setConfirmResetAll(false);
    setNotice('已载入 3 门合成示例课程，可直接修改分数体验保分阶梯');
  }

  function handleConfirmDeleteCourse(courseId: string): void {
    const target = state.courses.find((course) => course.id === courseId);
    const result = courseGradesStore.deleteCourse(courseId);
    setConfirmDeleteId(null);
    if (!result.ok) {
      setNotice(result.error);
      return;
    }
    if (selectedId === courseId) {
      setSelectedId(result.state.courses[0]?.id ?? null);
    }
    setNotice(`已删除课程「${target?.name ?? courseId}」`);
  }

  function handleConfirmResetAll(): void {
    const result = courseGradesStore.clearAll();
    setConfirmResetAll(false);
    setConfirmDeleteId(null);
    if (!result.ok) {
      setNotice(result.error);
      return;
    }
    setSelectedId(null);
    setNotice('已清空全部课程保分记录');
  }

  async function handleExportMarkdown(): Promise<void> {
    const markdown = formatCourseGradesMarkdown(state.courses);
    setMarkdownPreview(markdown);
    setJsonExportPreview(null);
    const copied = await tryCopyText(markdown);
    setNotice(
      copied
        ? '已复制 Markdown 保分报告到剪贴板，也可在下方预览或下载 .md 文件'
        : '当前环境无法自动写入剪贴板，已打开 Markdown 预览区供复制或下载',
    );
  }

  async function handleExportJson(): Promise<void> {
    const serialized = exportCourseGradesJson(state.courses);
    setJsonExportPreview(serialized);
    setMarkdownPreview(null);
    const copied = await tryCopyText(serialized);
    setNotice(
      copied
        ? '已复制 JSON 备份到剪贴板，也可在下方下载 .json 文件'
        : '已生成 JSON 备份预览，可直接复制或点击下载 .json 文件',
    );
  }

  function runImportValidation(raw: string): void {
    setImportText(raw);
    if (!raw.trim()) {
      setImportPreview(null);
      setImportError(null);
      return;
    }
    const parsed = parseCourseGradesImport(raw);
    if (!parsed.ok) {
      setImportPreview(null);
      setImportError(parsed.error);
      return;
    }
    setImportPreview(parsed.value);
    setImportError(null);
  }

  async function handleImportFile(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      runImportValidation(text);
    } catch {
      setImportPreview(null);
      setImportError('读取所选文件失败，请重试或直接粘贴 JSON 文本');
    }
  }

  function handleConfirmImport(): void {
    if (!importPreview) return;
    const result = courseGradesStore.replaceCourses(importPreview.courses);
    if (!result.ok) {
      setImportError(result.error);
      return;
    }
    setSelectedId(result.state.courses[0]?.id ?? null);
    setShowImportPanel(false);
    setImportText('');
    setImportPreview(null);
    setImportError(null);
    setNotice(`已成功导入 ${importPreview.total} 门课程保分记录`);
  }

  return (
    <section className="cg-page" aria-label="课程平时分与期末保分计算器">
      <header className="cg-header">
        <div className="cg-header-title">
          <h2>
            <Calculator size={20} aria-hidden="true" />
            <span>课程平时分与期末保分计算器</span>
          </h2>
          <p>
            按单门课程教学大纲录入平时作业、实验、期中与期末占比，实时计算当前保底分、最高上限与各档位（及格 60 / 良 75 / 80 / 85 / 优 90）期末需考分数线。数据独立保存在本地浏览器空间。
          </p>
        </div>
        <div className="cg-toolbar">
          <button
            type="button"
            className="cg-btn cg-btn-primary"
            onClick={() => {
              setShowAddForm((open) => !open);
              setFormError(null);
            }}
            disabled={state.courses.length >= MAX_COURSES}
          >
            <Plus size={15} aria-hidden="true" />
            {showAddForm ? '收起新增表单' : '新增课程'}
          </button>
          <button type="button" className="cg-btn" onClick={() => void handleExportMarkdown()}>
            <FileText size={15} aria-hidden="true" />
            导出 Markdown
          </button>
          <button type="button" className="cg-btn" onClick={() => void handleExportJson()}>
            <Download size={15} aria-hidden="true" />
            导出 JSON
          </button>
          <button
            type="button"
            className="cg-btn"
            onClick={() => {
              setShowImportPanel((open) => !open);
              setImportError(null);
            }}
          >
            <Upload size={15} aria-hidden="true" />
            导入 JSON
          </button>
          {state.courses.length > 0 && (
            <button
              type="button"
              className="cg-btn cg-btn-danger"
              onClick={() => setConfirmResetAll(true)}
            >
              <RotateCcw size={15} aria-hidden="true" />
              清空全部
            </button>
          )}
        </div>
      </header>

      {state.storageWarning && (
        <output className="cg-banner cg-banner-warning">
          <span>
            <AlertTriangle size={15} aria-hidden="true" /> {state.storageWarning}
          </span>
          <button
            type="button"
            className="cg-btn cg-btn-ghost cg-btn-sm"
            onClick={() => courseGradesStore.dismissWarning()}
          >
            知道了
          </button>
        </output>
      )}

      {notice && (
        <output className="cg-banner cg-banner-info">
          <span>{notice}</span>
          <button
            type="button"
            className="cg-btn cg-btn-ghost cg-btn-sm"
            onClick={() => setNotice(null)}
          >
            关闭
          </button>
        </output>
      )}

      {confirmResetAll && (
        <div className="cg-confirm-bar" role="alertdialog" aria-label="确认清空全部课程">
          <span>
            确认清空全部 {state.courses.length} 门课程保分记录？此操作将覆盖本地存储，建议先导出 JSON 备份。
          </span>
          <div className="cg-confirm-actions">
            <button
              type="button"
              className="cg-btn cg-btn-danger cg-btn-sm"
              onClick={handleConfirmResetAll}
            >
              确认清空全部
            </button>
            <button
              type="button"
              className="cg-btn cg-btn-sm"
              onClick={() => setConfirmResetAll(false)}
            >
              取消
            </button>
          </div>
        </div>
      )}

      {showAddForm && (
        <form className="cg-panel" onSubmit={handleAddCourseSubmit} aria-label="新增课程保分表单">
          <div className="cg-panel-header">
            <h3>新增课程</h3>
            <span className="cg-muted">
              当前已保存 {state.courses.length} / {MAX_COURSES} 门
            </span>
          </div>

          {formError && (
            <div className="cg-banner cg-banner-error" role="alert">
              <span>{formError}</span>
            </div>
          )}

          <div className="cg-form-grid">
            <label className="cg-field">
              <span>课程名称 *</span>
              <input
                className="cg-input"
                type="text"
                required
                placeholder="例如：概率论与数理统计"
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                maxLength={80}
              />
            </label>
            <label className="cg-field">
              <span>学期（可选）</span>
              <input
                className="cg-input"
                type="text"
                placeholder="例如：2026 秋"
                value={newSemester}
                onChange={(event) => setNewSemester(event.target.value)}
                maxLength={40}
              />
            </label>
            <label className="cg-field">
              <span>个人目标总评（可选）</span>
              <input
                className="cg-input"
                type="number"
                min="1"
                max="100"
                step="0.5"
                placeholder="例如：85"
                value={newTarget}
                onChange={(event) => setNewTarget(event.target.value)}
              />
            </label>
          </div>

          <div className="cg-field">
            <span>选择高校常见考核权重模板或自定义构成</span>
            <div className="cg-template-chips">
              {RUBRIC_TEMPLATES.map((template) => (
                <button
                  key={template.id}
                  type="button"
                  className={`cg-chip ${templateChoice === template.id ? 'cg-chip-active' : ''}`}
                  onClick={() => setTemplateChoice(template.id)}
                >
                  <strong>{template.name}</strong>
                  <small>{template.shortLabel}</small>
                </button>
              ))}
              <button
                type="button"
                className={`cg-chip ${templateChoice === 'custom' ? 'cg-chip-active' : ''}`}
                onClick={() => setTemplateChoice('custom')}
              >
                <strong>自定义权重</strong>
                <small>自由配置考核项、占比与满分</small>
              </button>
            </div>
          </div>

          {templateChoice === 'custom' && (
            <div className="cg-field">
              <div className="cg-panel-header">
                <span>
                  自定义考核项（当前权重合计：{formatNumber(customWeightSum, 1)}%
                  {Math.abs(customWeightSum - 100) <= 1e-6 ? ' · 有效' : ' · 建议调整至 100%'}）
                </span>
                <button
                  type="button"
                  className="cg-btn cg-btn-sm"
                  disabled={customRows.length >= MAX_RUBRIC_ITEMS}
                  onClick={() =>
                    setCustomRows((rows) => [
                      ...rows,
                      {
                        id: makeId('row'),
                        label: `考核项 ${rows.length + 1}`,
                        weightPct: '10',
                        maxScore: '100',
                        isFinal: false,
                      },
                    ])
                  }
                >
                  <Plus size={14} aria-hidden="true" />
                  增加一项
                </button>
              </div>
              <div className="cg-rubric-table-wrap">
                <table className="cg-table">
                  <thead>
                    <tr>
                      <th>考核项</th>
                      <th>权重 (%)</th>
                      <th>满分</th>
                      <th>期末项</th>
                      <th>移除</th>
                    </tr>
                  </thead>
                  <tbody>
                    {customRows.map((row) => (
                      <tr key={row.id}>
                        <td>
                          <input
                            className="cg-input"
                            type="text"
                            aria-label="自定义考核项名称"
                            value={row.label}
                            onChange={(event) =>
                              setCustomRows((rows) =>
                                rows.map((item) =>
                                  item.id === row.id
                                    ? { ...item, label: event.target.value }
                                    : item,
                                ),
                              )
                            }
                            maxLength={40}
                          />
                        </td>
                        <td>
                          <input
                            className="cg-input cg-num-input"
                            type="number"
                            min="0.1"
                            max="100"
                            step="0.5"
                            aria-label="自定义考核项权重"
                            value={row.weightPct}
                            onChange={(event) =>
                              setCustomRows((rows) =>
                                rows.map((item) =>
                                  item.id === row.id
                                    ? { ...item, weightPct: event.target.value }
                                    : item,
                                ),
                              )
                            }
                          />
                        </td>
                        <td>
                          <input
                            className="cg-input cg-num-input"
                            type="number"
                            min="1"
                            max="1000"
                            step="1"
                            aria-label="自定义考核项满分"
                            value={row.maxScore}
                            onChange={(event) =>
                              setCustomRows((rows) =>
                                rows.map((item) =>
                                  item.id === row.id
                                    ? { ...item, maxScore: event.target.value }
                                    : item,
                                ),
                              )
                            }
                          />
                        </td>
                        <td className="cg-checkbox-cell">
                          <input
                            type="checkbox"
                            aria-label="标记为期末考试"
                            checked={row.isFinal}
                            onChange={(event) =>
                              setCustomRows((rows) =>
                                rows.map((item) =>
                                  item.id === row.id
                                    ? { ...item, isFinal: event.target.checked }
                                    : item,
                                ),
                              )
                            }
                          />
                        </td>
                        <td>
                          <button
                            type="button"
                            className="cg-btn cg-btn-ghost cg-btn-sm"
                            aria-label="移除该行"
                            disabled={customRows.length <= 1}
                            onClick={() =>
                              setCustomRows((rows) => rows.filter((item) => item.id !== row.id))
                            }
                          >
                            <Trash2 size={14} aria-hidden="true" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="cg-toolbar">
            <button type="submit" className="cg-btn cg-btn-primary">
              <Check size={15} aria-hidden="true" />
              保存并开始算分
            </button>
            <button
              type="button"
              className="cg-btn"
              onClick={() => {
                setShowAddForm(false);
                setFormError(null);
              }}
            >
              取消
            </button>
          </div>
        </form>
      )}

      {markdownPreview !== null && (
        <div className="cg-panel" aria-label="Markdown 导出预览">
          <div className="cg-panel-header">
            <h3>Markdown 保分报告预览</h3>
            <div className="cg-toolbar">
              <button
                type="button"
                className="cg-btn cg-btn-sm"
                onClick={async () => {
                  const ok = await tryCopyText(markdownPreview);
                  setNotice(ok ? '已重新复制到剪贴板' : '无法访问剪贴板，请在文本框中手动全选复制');
                }}
              >
                <Copy size={14} aria-hidden="true" />
                复制文本
              </button>
              <button
                type="button"
                className="cg-btn cg-btn-sm"
                onClick={() => {
                  const ok = downloadTextFile(
                    'course-grades-report.md',
                    markdownPreview,
                    'text/markdown;charset=utf-8',
                  );
                  if (!ok) setNotice('当前环境不支持自动下载，请直接复制下方文本');
                }}
              >
                <Download size={14} aria-hidden="true" />
                下载 .md
              </button>
              <button
                type="button"
                className="cg-btn cg-btn-ghost cg-btn-sm"
                onClick={() => setMarkdownPreview(null)}
              >
                关闭预览
              </button>
            </div>
          </div>
          <textarea
            className="cg-textarea"
            aria-label="Markdown 保分报告内容"
            readOnly
            value={markdownPreview}
          />
        </div>
      )}

      {jsonExportPreview !== null && (
        <div className="cg-panel" aria-label="JSON 导出预览">
          <div className="cg-panel-header">
            <h3>JSON 备份数据预览</h3>
            <div className="cg-toolbar">
              <button
                type="button"
                className="cg-btn cg-btn-sm"
                onClick={async () => {
                  const ok = await tryCopyText(jsonExportPreview);
                  setNotice(ok ? '已复制 JSON 备份到剪贴板' : '无法访问剪贴板，请手动复制下方 JSON');
                }}
              >
                <Copy size={14} aria-hidden="true" />
                复制 JSON
              </button>
              <button
                type="button"
                className="cg-btn cg-btn-sm"
                onClick={() => {
                  const ok = downloadTextFile(
                    'course-grades-backup.json',
                    jsonExportPreview,
                    'application/json;charset=utf-8',
                  );
                  if (!ok) setNotice('当前环境不支持自动下载，请直接复制下方 JSON');
                }}
              >
                <Download size={14} aria-hidden="true" />
                下载 .json
              </button>
              <button
                type="button"
                className="cg-btn cg-btn-ghost cg-btn-sm"
                onClick={() => setJsonExportPreview(null)}
              >
                关闭预览
              </button>
            </div>
          </div>
          <textarea
            className="cg-textarea"
            aria-label="JSON 备份内容"
            readOnly
            value={jsonExportPreview}
          />
        </div>
      )}

      {showImportPanel && (
        <div className="cg-panel" aria-label="JSON 导入与校验预览">
          <div className="cg-panel-header">
            <h3>导入 JSON 备份（校验预览后确认覆盖）</h3>
            <button
              type="button"
              className="cg-btn cg-btn-ghost cg-btn-sm"
              onClick={() => {
                setShowImportPanel(false);
                setImportError(null);
              }}
            >
              关闭
            </button>
          </div>
          <div className="cg-form-grid">
            <label className="cg-field">
              <span>从本地选择 .json 文件</span>
              <input
                className="cg-input"
                type="file"
                accept=".json,application/json"
                onChange={(event) => void handleImportFile(event)}
              />
            </label>
          </div>
          <label className="cg-field">
            <span>或直接粘贴 JSON 备份内容</span>
            <textarea
              className="cg-textarea"
              placeholder='{"version": 1, "kind": "qishi-course-grades", "courses": [...]}'
              value={importText}
              onChange={(event) => runImportValidation(event.target.value)}
            />
          </label>

          {importError && (
            <div className="cg-banner cg-banner-error" role="alert">
              <span>校验未通过：{importError}</span>
            </div>
          )}

          {importPreview && (
            <div className="cg-import-preview">
              <output>
                <strong>
                  校验通过：待导入 {importPreview.total} 门课程（有效权重 {importPreview.validWeights} 门
                  {importPreview.invalidWeights > 0 ? `，权重待修正 ${importPreview.invalidWeights} 门` : ''}）
                </strong>
              </output>
              <ul className="cg-import-list">
                {importPreview.courses.slice(0, 8).map((course) => (
                  <li key={course.id}>
                    {course.name}（{course.rubric.length} 项考核）
                  </li>
                ))}
                {importPreview.courses.length > 8 && (
                  <li>… 以及其余 {importPreview.courses.length - 8} 门课程</li>
                )}
              </ul>
              <div className="cg-toolbar">
                <button
                  type="button"
                  className="cg-btn cg-btn-primary cg-btn-sm"
                  onClick={handleConfirmImport}
                >
                  <Check size={14} aria-hidden="true" />
                  确认导入并覆盖当前列表（现有 {state.courses.length} 门）
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {state.courses.length === 0 ? (
        <div className="cg-empty">
          <h3>还没有录入课程考核构成</h3>
          <p>
            可先选择「30/70」「20/30/50」「10/30/60」「40/60」或自定义权重添加课程，也可以载入一组合成示例课程快速体验平时分与期末保分阶梯计算。
          </p>
          <div className="cg-toolbar">
            <button
              type="button"
              className="cg-btn cg-btn-primary"
              onClick={() => setShowAddForm(true)}
            >
              <Plus size={15} aria-hidden="true" />
              添加第一门课程
            </button>
            <button type="button" className="cg-btn" onClick={handleLoadSamples}>
              <Sparkles size={15} aria-hidden="true" />
              载入合成示例课程
            </button>
          </div>
        </div>
      ) : (
        <div className="cg-workbench">
          <aside className="cg-course-list" aria-label="已录入课程列表">
            <div className="cg-course-list-header">
              <h3>课程列表 ({state.courses.length})</h3>
              <span className="cg-muted">上限 {MAX_COURSES}</span>
            </div>
            {state.courses.map((course) => {
              const evaluation = evaluateCourseRubric(course);
              const passEntry = evaluation.targetLadder.find((entry) => entry.targetScore === 60);
              const isSelected = activeCourse?.id === course.id;
              let badgeText = '待考';
              let badgeTone = 'cg-pill-neutral';
              if (evaluation.status === 'invalid_weights') {
                badgeText = '权重异常';
                badgeTone = 'cg-pill-invalid';
              } else if (evaluation.status === 'completed') {
                badgeText = `${formatNumber(evaluation.finalScore ?? 0, 1)}分`;
                badgeTone =
                  (evaluation.finalScore ?? 0) >= 60 ? 'cg-pill-achieved' : 'cg-pill-impossible';
              } else if (passEntry?.status === 'achieved') {
                badgeText = '已稳过';
                badgeTone = 'cg-pill-achieved';
              } else if (passEntry?.status === 'impossible') {
                badgeText = '难及格';
                badgeTone = 'cg-pill-impossible';
              } else if (passEntry?.requiredPctOnRemaining !== null && passEntry?.requiredPctOnRemaining !== undefined) {
                badgeText = `及格 ${formatNumber(passEntry.requiredPctOnRemaining, 0)}%`;
                badgeTone =
                  passEntry.requiredPctOnRemaining >= 75 ? 'cg-pill-tight' : 'cg-pill-reachable';
              }

              return (
                <button
                  key={course.id}
                  type="button"
                  className={`cg-course-tab ${isSelected ? 'cg-course-tab-active' : ''}`}
                  aria-current={isSelected ? 'true' : undefined}
                  onClick={() => {
                    setSelectedId(course.id);
                    setConfirmDeleteId(null);
                  }}
                >
                  <div className="cg-course-tab-top">
                    <strong>{course.name}</strong>
                    <span className={`cg-pill ${badgeTone}`}>{badgeText}</span>
                  </div>
                  <small>
                    保底 {formatNumber(evaluation.guaranteedFloor, 1)} · 上限{' '}
                    {formatNumber(evaluation.maxCeiling, 1)}
                    {course.semester ? ` · ${course.semester}` : ''}
                  </small>
                </button>
              );
            })}
          </aside>

          {activeCourse && (
            <ActiveCourseWorkbench
              key={activeCourse.id}
              course={activeCourse}
              onDeleteRequest={(id) => setConfirmDeleteId(id)}
              confirmingDelete={confirmDeleteId === activeCourse.id}
              onConfirmDelete={handleConfirmDeleteCourse}
              onCancelDelete={() => setConfirmDeleteId(null)}
              onNotice={setNotice}
            />
          )}
        </div>
      )}
    </section>
  );
}

export default CourseGradesPage;
