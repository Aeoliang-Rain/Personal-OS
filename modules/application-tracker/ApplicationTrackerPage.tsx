import { type SyntheticEvent, useState, useSyncExternalStore } from 'react';
import {
  APPLICATION_CATEGORIES,
  APPLICATION_STAGES,
  computeChecklistProgress,
  containsLocalDiskPath,
  DEFAULT_CHECKLIST_PRESETS,
  diffCalendarDays,
  exportApplicationTrackerJson,
  filterApplications,
  formatApplicationTrackerMarkdown,
  formatCountdownLabel,
  generateTrackerId,
  getBeijingToday,
  getNextApplicationStage,
  MAX_APPLICATIONS,
  MAX_CHECKLIST_ITEMS,
  MAX_CHECKLIST_LABEL_LENGTH,
  MAX_NOTE_LENGTH,
  MAX_ORGANIZATION_LENGTH,
  MAX_ROLE_LENGTH,
  parseApplicationTrackerImport,
  summarizeApplications,
  type ApplicationCategory,
  type ApplicationRecord,
  type ApplicationStage,
  type ApplicationTrackerSnapshot,
  type ChecklistItem,
} from './model';
import { applicationTrackerStore } from './store';
import './styles.css';

type EditorFormState = Readonly<{
  category: ApplicationCategory;
  organization: string;
  role: string;
  stage: ApplicationStage;
  deadlineDate: string;
  interviewDate: string;
  checklist: readonly ChecklistItem[];
  note: string;
}>;

function createEmptyForm(): EditorFormState {
  return {
    category: '实习',
    organization: '',
    role: '',
    stage: '准备材料',
    deadlineDate: '',
    interviewDate: '',
    checklist: [],
    note: '',
  };
}

function recordToForm(record: ApplicationRecord): EditorFormState {
  return {
    category: record.category,
    organization: record.organization,
    role: record.role,
    stage: record.stage,
    deadlineDate: record.deadlineDate ?? '',
    interviewDate: record.interviewDate ?? '',
    checklist: record.checklist.map(item => ({ ...item })),
    note: record.note,
  };
}

function stageBadgeClass(stage: ApplicationStage): string {
  if (stage === '已录用') return 'app-tracker-badge is-offer';
  if (stage === '面试中') return 'app-tracker-badge is-interview';
  if (stage === '已归档') return 'app-tracker-badge is-archived';
  return 'app-tracker-badge';
}

export function ApplicationTrackerPage() {
  const state = useSyncExternalStore(
    applicationTrackerStore.subscribe,
    applicationTrackerStore.getSnapshot,
    applicationTrackerStore.getSnapshot,
  );

  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<EditorFormState>(createEmptyForm);
  const [customChecklistInput, setCustomChecklistInput] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [categoryFilter, setCategoryFilter] = useState<ApplicationCategory | '全部'>('全部');
  const [stageFilter, setStageFilter] = useState<ApplicationStage | '全部'>('全部');
  const [queryFilter, setQueryFilter] = useState('');

  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [confirmResetAll, setConfirmResetAll] = useState(false);
  const [confirmCorruptReset, setConfirmCorruptReset] = useState(false);

  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);
  const [jsonCopyFeedback, setJsonCopyFeedback] = useState<string | null>(null);
  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [importPreview, setImportPreview] = useState<ApplicationTrackerSnapshot | null>(null);

  const today = getBeijingToday();
  const summary = summarizeApplications(state.items, today);
  const filteredItems = filterApplications(state.items, {
    category: categoryFilter,
    stage: stageFilter,
    query: queryFilter,
  });
  const markdownReport = formatApplicationTrackerMarkdown(state.items, today);
  const exportedJson = exportApplicationTrackerJson(state.items);
  const previewSummary = importPreview ? summarizeApplications(importPreview.items, today) : null;
  const isCorrupt = state.status === 'corrupt';

  function resetEditor() {
    setEditingId(null);
    setForm(createEmptyForm());
    setCustomChecklistInput('');
    setFormError(null);
  }

  function addDraftChecklistLabel(rawLabel: string) {
    const trimmed = rawLabel.trim();
    if (!trimmed) {
      setFormError('请输入材料清单名称');
      return;
    }
    if (trimmed.length > MAX_CHECKLIST_LABEL_LENGTH) {
      setFormError(`材料名称不能超过 ${MAX_CHECKLIST_LABEL_LENGTH} 个字符`);
      return;
    }
    if (containsLocalDiskPath(trimmed)) {
      setFormError('材料清单仅保存纯文本名称，请勿填写本地文件路径');
      return;
    }
    if (form.checklist.length >= MAX_CHECKLIST_ITEMS) {
      setFormError(`单条申请的材料清单最多 ${MAX_CHECKLIST_ITEMS} 项`);
      return;
    }
    const lower = trimmed.toLocaleLowerCase();
    if (form.checklist.some(item => item.label.toLocaleLowerCase() === lower)) {
      setFormError(`材料清单中已存在「${trimmed}」`);
      return;
    }
    setFormError(null);
    setForm(prev => ({
      ...prev,
      checklist: [...prev.checklist, { id: generateTrackerId('chk'), label: trimmed, done: false }],
    }));
    setCustomChecklistInput('');
  }

  function handleFormSubmit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    setStatusMessage(null);

    const draft = {
      category: form.category,
      organization: form.organization,
      role: form.role,
      stage: form.stage,
      deadlineDate: form.deadlineDate || null,
      interviewDate: form.interviewDate || null,
      checklist: form.checklist,
      note: form.note,
    };

    const result = editingId
      ? applicationTrackerStore.updateItem(editingId, draft)
      : applicationTrackerStore.addItem(draft);

    if (!result.ok) {
      setFormError(result.error);
      return;
    }

    setStatusMessage(editingId ? '已保存申请修改' : '已添加新的申请记录');
    resetEditor();
  }

  function handleStartEdit(record: ApplicationRecord) {
    setEditingId(record.id);
    setForm(recordToForm(record));
    setCustomChecklistInput('');
    setFormError(null);
    setStatusMessage(null);
    setPendingDeleteId(null);
  }

  function handleAdvanceStage(id: string) {
    setStatusMessage(null);
    const result = applicationTrackerStore.advanceStage(id);
    if (!result.ok) {
      setFormError(result.error);
      return;
    }
    setStatusMessage('已推进申请阶段');
  }

  function handleArchive(id: string) {
    setStatusMessage(null);
    const result = applicationTrackerStore.setStage(id, '已归档');
    if (!result.ok) {
      setFormError(result.error);
      return;
    }
    setStatusMessage('已将申请移至归档');
  }

  function handleToggleInlineChecklist(recordId: string, checklistItemId: string) {
    const result = applicationTrackerStore.toggleChecklist(recordId, checklistItemId);
    if (!result.ok) {
      setFormError(result.error);
    }
  }

  function handleConfirmDelete(id: string) {
    const result = applicationTrackerStore.deleteItem(id);
    setPendingDeleteId(null);
    if (!result.ok) {
      setFormError(result.error);
      return;
    }
    if (editingId === id) {
      resetEditor();
    }
    setStatusMessage('已删除该申请记录');
  }

  async function handleCopyText(text: string, setMessage: (msg: string) => void) {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setMessage('已复制到剪贴板');
        return;
      }
      setMessage('当前环境不支持自动剪贴板，请直接从下方只读文本框全选复制');
    } catch {
      setMessage('剪贴板写入被拒绝，请直接从下方只读文本框手动复制');
    }
  }

  function handlePreviewImport() {
    setImportError(null);
    setStatusMessage(null);
    const parsed = parseApplicationTrackerImport(importText);
    if (!parsed.ok) {
      setImportPreview(null);
      setImportError(parsed.error);
      return;
    }
    setImportPreview(parsed.value);
  }

  function handleConfirmImport() {
    if (!importPreview) return;
    const result = applicationTrackerStore.importJson(importText);
    if (!result.ok) {
      setImportError(result.error);
      return;
    }
    setImportPreview(null);
    setImportError(null);
    setImportText('');
    setConfirmCorruptReset(false);
    resetEditor();
    setStatusMessage(`已导入 ${result.state.items.length} 条申请记录`);
  }

  function handleConfirmResetAll() {
    const result = applicationTrackerStore.resetAll();
    setConfirmResetAll(false);
    setConfirmCorruptReset(false);
    setPendingDeleteId(null);
    if (!result.ok) {
      setFormError(result.error);
      return;
    }
    resetEditor();
    setStatusMessage('已清空全部申请记录');
  }

  return (
    <div className="app-tracker-page">
      <div className="app-tracker-shell">
        {isCorrupt && (
          <section className="app-tracker-banner is-error" role="alert" aria-label="损坏存储恢复">
            <strong>本地存储数据损坏，已保护原始备份</strong>
            <span>{state.error}</span>
            <label htmlFor="app-tracker-raw-backup">原始备份内容（只读，可全选复制保存）</label>
            <textarea
              id="app-tracker-raw-backup"
              className="app-tracker-textarea is-mono"
              readOnly
              value={state.rawBackup ?? ''}
            />
            <div className="app-tracker-banner-actions">
              {!confirmCorruptReset ? (
                <button
                  type="button"
                  className="app-tracker-btn is-danger"
                  onClick={() => setConfirmCorruptReset(true)}
                >
                  清空损坏数据并恢复使用
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="app-tracker-btn is-danger"
                    onClick={handleConfirmResetAll}
                  >
                    确认清空损坏备份
                  </button>
                  <button
                    type="button"
                    className="app-tracker-btn"
                    onClick={() => setConfirmCorruptReset(false)}
                  >
                    取消
                  </button>
                </>
              )}
              <span>也可以在页面下方「导入 JSON」中粘贴修复后的快照覆盖恢复。</span>
            </div>
          </section>
        )}

        {!isCorrupt && state.error && (
          <section className="app-tracker-banner is-warning" role="alert">
            <span>{state.error}</span>
            <div className="app-tracker-banner-actions">
              <button
                type="button"
                className="app-tracker-btn"
                onClick={() => applicationTrackerStore.clearError()}
              >
                知道了
              </button>
            </div>
          </section>
        )}

        {statusMessage && (
          <output className="app-tracker-banner is-info">{statusMessage}</output>
        )}

        <section className="app-tracker-panel" aria-label="申请转化漏斗与倒计时总览">
          <div className="app-tracker-section-head">
            <h2>投递转化漏斗与准备进度</h2>
            <small>
              基准日期（北京时间）：{summary.todayDate} · 共 {summary.totalCount} / {MAX_APPLICATIONS}{' '}
              条 · 活跃 {summary.activeCount} 条 · 已归档 {summary.archivedCount} 条
            </small>
          </div>

          <div className="app-tracker-funnel-grid">
            <div className="app-tracker-funnel-step">
              <span>准备材料</span>
              <strong>{summary.stageCounts['准备材料']}</strong>
              <small>待完善材料清单</small>
            </div>
            <div className="app-tracker-funnel-step">
              <span>已投递及以上</span>
              <strong>{summary.funnel.submittedCount}</strong>
              <small>含测评 {summary.funnel.assessmentCount} 条</small>
            </div>
            <div className="app-tracker-funnel-step">
              <span>进入面试</span>
              <strong>{summary.funnel.interviewCount}</strong>
              <small>投递→面试 {summary.funnel.submittedToInterviewRate}%</small>
            </div>
            <div className="app-tracker-funnel-step">
              <span>已录用</span>
              <strong>{summary.funnel.offerCount}</strong>
              <small>
                面试转录用 {summary.funnel.interviewToOfferRate}% · 总录用率{' '}
                {summary.funnel.submittedToOfferRate}%
              </small>
            </div>
          </div>

          <div className="app-tracker-progress-row">
            <span>材料清单整体完成度</span>
            <progress
              className="app-tracker-progress"
              value={summary.checklistCompleted}
              max={Math.max(1, summary.checklistTotal)}
              aria-label="材料清单整体完成度"
            />
            <strong>
              {summary.checklistCompleted}/{summary.checklistTotal}（{summary.checklistPercent}%）
            </strong>
          </div>

          {(summary.overdueDeadlines.length > 0 || summary.upcomingEvents.length > 0) && (
            <div className="app-tracker-card-events">
              {[...summary.overdueDeadlines.slice(0, 2), ...summary.upcomingEvents.slice(0, 4)].map(
                event => {
                  const kindLabel = event.kind === 'interview' ? '面试' : '截止';
                  const badgeClass = event.overdue
                    ? 'app-tracker-countdown is-overdue'
                    : event.kind === 'interview'
                      ? 'app-tracker-countdown is-interview'
                      : event.daysRemaining <= 3
                        ? 'app-tracker-countdown is-urgent'
                        : 'app-tracker-countdown';
                  return (
                    <div
                      key={`${event.recordId}-${event.kind}`}
                      className="app-tracker-event-chip"
                    >
                      <div>
                        <strong>
                          [{event.category}] {event.organization} · {event.role}
                        </strong>
                        <small>
                          {kindLabel} {event.date} · {event.stage}
                        </small>
                      </div>
                      <span className={badgeClass}>{formatCountdownLabel(event.daysRemaining)}</span>
                    </div>
                  );
                },
              )}
            </div>
          )}
        </section>

        <section className="app-tracker-panel" aria-label="新增或编辑申请记录">
          <div className="app-tracker-section-head">
            <h2>{editingId ? '编辑申请记录' : '新增申请记录'}</h2>
            <small>仅保存纯文本元信息，请勿录入账号密码、令牌或本地磁盘路径</small>
          </div>

          <form onSubmit={handleFormSubmit} className="app-tracker-form-grid">
            <div className="app-tracker-field">
              <label htmlFor="app-tracker-category">申请分类</label>
              <select
                id="app-tracker-category"
                className="app-tracker-select"
                value={form.category}
                disabled={isCorrupt}
                onChange={event =>
                  setForm(prev => ({
                    ...prev,
                    category: event.target.value as ApplicationCategory,
                  }))
                }
              >
                {APPLICATION_CATEGORIES.map(category => (
                  <option key={category} value={category}>
                    {category}
                  </option>
                ))}
              </select>
            </div>

            <div className="app-tracker-field">
              <label htmlFor="app-tracker-stage">当前阶段</label>
              <select
                id="app-tracker-stage"
                className="app-tracker-select"
                value={form.stage}
                disabled={isCorrupt}
                onChange={event =>
                  setForm(prev => ({
                    ...prev,
                    stage: event.target.value as ApplicationStage,
                  }))
                }
              >
                {APPLICATION_STAGES.map(stage => (
                  <option key={stage} value={stage}>
                    {stage}
                  </option>
                ))}
              </select>
            </div>

            <div className="app-tracker-field">
              <label htmlFor="app-tracker-org">机构 / 项目名称</label>
              <input
                id="app-tracker-org"
                type="text"
                className="app-tracker-input"
                maxLength={MAX_ORGANIZATION_LENGTH}
                placeholder="例如：星海研究院 / 国家奖学金 / 全国大学生数模竞赛"
                value={form.organization}
                disabled={isCorrupt}
                onChange={event =>
                  setForm(prev => ({ ...prev, organization: event.target.value }))
                }
              />
            </div>

            <div className="app-tracker-field">
              <label htmlFor="app-tracker-role">岗位 / 赛道方向</label>
              <input
                id="app-tracker-role"
                type="text"
                className="app-tracker-input"
                maxLength={MAX_ROLE_LENGTH}
                placeholder="例如：前端研发实习生 / 机器学习组 / 本科生一等奖"
                value={form.role}
                disabled={isCorrupt}
                onChange={event => setForm(prev => ({ ...prev, role: event.target.value }))}
              />
            </div>

            <div className="app-tracker-field">
              <label htmlFor="app-tracker-deadline">截止日期（北京日期，可选）</label>
              <input
                id="app-tracker-deadline"
                type="date"
                className="app-tracker-input"
                value={form.deadlineDate}
                disabled={isCorrupt}
                onChange={event =>
                  setForm(prev => ({ ...prev, deadlineDate: event.target.value }))
                }
              />
            </div>

            <div className="app-tracker-field">
              <label htmlFor="app-tracker-interview">面试日期（北京日期，可选）</label>
              <input
                id="app-tracker-interview"
                type="date"
                className="app-tracker-input"
                value={form.interviewDate}
                disabled={isCorrupt}
                onChange={event =>
                  setForm(prev => ({ ...prev, interviewDate: event.target.value }))
                }
              />
            </div>

            <div className="app-tracker-field is-full">
              <label htmlFor="app-tracker-checklist-input">
                材料清单（纯文本，最多 {MAX_CHECKLIST_ITEMS} 项，当前 {form.checklist.length} 项）
              </label>
              <div className="app-tracker-checklist-editor">
                <div className="app-tracker-preset-row">
                  {DEFAULT_CHECKLIST_PRESETS.map(preset => (
                    <button
                      key={preset}
                      type="button"
                      className="app-tracker-btn"
                      disabled={isCorrupt || form.checklist.length >= MAX_CHECKLIST_ITEMS}
                      onClick={() => addDraftChecklistLabel(preset)}
                    >
                      + {preset}
                    </button>
                  ))}
                </div>
                <div className="app-tracker-checklist-add">
                  <input
                    id="app-tracker-checklist-input"
                    type="text"
                    className="app-tracker-input"
                    maxLength={MAX_CHECKLIST_LABEL_LENGTH}
                    placeholder="添加自定义纯文本材料项（如：研究计划书、语言成绩）"
                    value={customChecklistInput}
                    disabled={isCorrupt}
                    onChange={event => setCustomChecklistInput(event.target.value)}
                  />
                  <button
                    type="button"
                    className="app-tracker-btn"
                    disabled={isCorrupt || form.checklist.length >= MAX_CHECKLIST_ITEMS}
                    onClick={() => addDraftChecklistLabel(customChecklistInput)}
                  >
                    添加材料项
                  </button>
                </div>
                {form.checklist.length > 0 && (
                  <div className="app-tracker-checklist-tags">
                    {form.checklist.map(item => (
                      <span key={item.id} className="app-tracker-checklist-chip">
                        <label>
                          <input
                            type="checkbox"
                            checked={item.done}
                            disabled={isCorrupt}
                            onChange={() =>
                              setForm(prev => ({
                                ...prev,
                                checklist: prev.checklist.map(entry =>
                                  entry.id === item.id ? { ...entry, done: !entry.done } : entry,
                                ),
                              }))
                            }
                          />{' '}
                          {item.label}
                        </label>
                        <button
                          type="button"
                          aria-label={`移除材料 ${item.label}`}
                          disabled={isCorrupt}
                          onClick={() =>
                            setForm(prev => ({
                              ...prev,
                              checklist: prev.checklist.filter(entry => entry.id !== item.id),
                            }))
                          }
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="app-tracker-field is-full">
              <label htmlFor="app-tracker-note">简短备注（可选，最多 {MAX_NOTE_LENGTH} 字）</label>
              <textarea
                id="app-tracker-note"
                className="app-tracker-textarea"
                maxLength={MAX_NOTE_LENGTH}
                placeholder="记录投递批次、内推进展或面试关注重点（勿填密码或本地路径）"
                value={form.note}
                disabled={isCorrupt}
                onChange={event => setForm(prev => ({ ...prev, note: event.target.value }))}
              />
            </div>

            {formError && (
              <div className="app-tracker-field is-full">
                <div className="app-tracker-banner is-error" role="alert">
                  {formError}
                </div>
              </div>
            )}

            <div className="app-tracker-field is-full">
              <div className="app-tracker-banner-actions">
                <button
                  type="submit"
                  className="app-tracker-btn is-primary"
                  disabled={isCorrupt}
                >
                  {editingId ? '保存修改' : '添加申请记录'}
                </button>
                {editingId && (
                  <button type="button" className="app-tracker-btn" onClick={resetEditor}>
                    取消编辑
                  </button>
                )}
              </div>
            </div>
          </form>
        </section>

        <section className="app-tracker-panel" aria-label="申请列表与筛选">
          <div className="app-tracker-section-head">
            <h2>申请投递列表</h2>
            <small>
              显示 {filteredItems.length} / {state.items.length} 条
            </small>
          </div>

          <div className="app-tracker-filters">
            <fieldset className="app-tracker-filter-row" aria-label="按分类筛选">
              <span className="app-tracker-filter-label">分类：</span>
              {(['全部', ...APPLICATION_CATEGORIES] as const).map(category => (
                <button
                  key={category}
                  type="button"
                  aria-pressed={categoryFilter === category}
                  className={`app-tracker-btn ${categoryFilter === category ? 'is-active' : ''}`}
                  onClick={() => setCategoryFilter(category)}
                >
                  {category}
                </button>
              ))}
            </fieldset>

            <fieldset className="app-tracker-filter-row" aria-label="按阶段筛选">
              <span className="app-tracker-filter-label">阶段：</span>
              {(['全部', ...APPLICATION_STAGES] as const).map(stage => (
                <button
                  key={stage}
                  type="button"
                  aria-pressed={stageFilter === stage}
                  className={`app-tracker-btn ${stageFilter === stage ? 'is-active' : ''}`}
                  onClick={() => setStageFilter(stage)}
                >
                  {stage}
                </button>
              ))}
            </fieldset>

            <div className="app-tracker-field">
              <label htmlFor="app-tracker-search">关键词筛选</label>
              <input
                id="app-tracker-search"
                type="search"
                className="app-tracker-input"
                placeholder="按机构、岗位、材料名称或备注筛选…"
                value={queryFilter}
                onChange={event => setQueryFilter(event.target.value)}
              />
            </div>
          </div>

          {filteredItems.length === 0 ? (
            <p className="app-tracker-hint">
              {state.items.length === 0
                ? '暂无申请记录，请使用上方表单添加第一条实习、科研、奖学金、竞赛或深造申请。'
                : '当前筛选条件下没有匹配的申请记录。'}
            </p>
          ) : (
            <div className="app-tracker-list">
              {filteredItems.map(item => {
                const progress = computeChecklistProgress(item.checklist);
                const nextStage = getNextApplicationStage(item.stage);
                const deadlineDays = item.deadlineDate
                  ? diffCalendarDays(today, item.deadlineDate)
                  : null;
                const interviewDays = item.interviewDate
                  ? diffCalendarDays(today, item.interviewDate)
                  : null;
                const isConfirmingDelete = pendingDeleteId === item.id;

                return (
                  <article key={item.id} className="app-tracker-item">
                    <div className="app-tracker-item-head">
                      <div className="app-tracker-item-title">
                        <div className="app-tracker-badges">
                          <span className="app-tracker-badge">{item.category}</span>
                          <span className={stageBadgeClass(item.stage)}>{item.stage}</span>
                          {item.deadlineDate && deadlineDays !== null && (
                            <span
                              className={
                                deadlineDays < 0 && item.stage !== '已归档'
                                  ? 'app-tracker-countdown is-overdue'
                                  : deadlineDays <= 3 && item.stage !== '已归档'
                                    ? 'app-tracker-countdown is-urgent'
                                    : 'app-tracker-countdown'
                              }
                            >
                              截止 {item.deadlineDate} · {formatCountdownLabel(deadlineDays)}
                            </span>
                          )}
                          {item.interviewDate && interviewDays !== null && (
                            <span className="app-tracker-countdown is-interview">
                              面试 {item.interviewDate} · {formatCountdownLabel(interviewDays)}
                            </span>
                          )}
                        </div>
                        <h3>
                          {item.organization} · {item.role}
                        </h3>
                      </div>

                      <div className="app-tracker-item-actions">
                        {nextStage && (
                          <button
                            type="button"
                            className="app-tracker-btn is-primary"
                            disabled={isCorrupt}
                            onClick={() => handleAdvanceStage(item.id)}
                          >
                            推进至「{nextStage}」
                          </button>
                        )}
                        {item.stage !== '已归档' && (
                          <button
                            type="button"
                            className="app-tracker-btn"
                            disabled={isCorrupt}
                            onClick={() => handleArchive(item.id)}
                          >
                            归档
                          </button>
                        )}
                        <button
                          type="button"
                          className="app-tracker-btn"
                          disabled={isCorrupt}
                          onClick={() => handleStartEdit(item)}
                        >
                          编辑
                        </button>
                        {!isConfirmingDelete ? (
                          <button
                            type="button"
                            className="app-tracker-btn is-danger"
                            disabled={isCorrupt}
                            onClick={() => setPendingDeleteId(item.id)}
                          >
                            删除
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="app-tracker-btn is-danger"
                              onClick={() => handleConfirmDelete(item.id)}
                            >
                              确认删除
                            </button>
                            <button
                              type="button"
                              className="app-tracker-btn"
                              onClick={() => setPendingDeleteId(null)}
                            >
                              取消
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {item.checklist.length > 0 && (
                      <>
                        <div className="app-tracker-progress-row">
                          <span>材料进度</span>
                          <progress
                            className="app-tracker-progress"
                            value={progress.completed}
                            max={Math.max(1, progress.total)}
                            aria-label={`${item.organization} 材料准备进度`}
                          />
                          <strong>
                            {progress.completed}/{progress.total}（{progress.percent}%）
                          </strong>
                        </div>
                        <div className="app-tracker-inline-checklist">
                          {item.checklist.map(entry => (
                            <label
                              key={entry.id}
                              className={`app-tracker-inline-check ${entry.done ? 'is-done' : ''}`}
                            >
                              <input
                                type="checkbox"
                                checked={entry.done}
                                disabled={isCorrupt}
                                onChange={() => handleToggleInlineChecklist(item.id, entry.id)}
                              />
                              <span>{entry.label}</span>
                            </label>
                          ))}
                        </div>
                      </>
                    )}

                    {item.note && <p className="app-tracker-note">{item.note}</p>}
                  </article>
                );
              })}
            </div>
          )}
        </section>

        <section className="app-tracker-panel" aria-label="导出、备份导入与重置">
          <div className="app-tracker-section-head">
            <h2>报告导出与 JSON 备份迁移</h2>
            <small>报告不含内部编号与本地路径；导入需先通过校验与预览确认</small>
          </div>

          <div className="app-tracker-tools-grid">
            <div className="app-tracker-tool-box">
              <h3>Markdown 申请追踪报告</h3>
              <div className="app-tracker-banner-actions">
                <button
                  type="button"
                  className="app-tracker-btn is-primary"
                  onClick={() => void handleCopyText(markdownReport, setCopyFeedback)}
                >
                  复制 Markdown 报告
                </button>
                {copyFeedback && <span className="app-tracker-hint">{copyFeedback}</span>}
              </div>
              <textarea
                aria-label="Markdown 申请追踪报告"
                className="app-tracker-textarea is-mono"
                readOnly
                value={markdownReport}
              />
            </div>

            <div className="app-tracker-tool-box">
              <h3>JSON 版本化导出与导入预览</h3>
              <div className="app-tracker-banner-actions">
                <button
                  type="button"
                  className="app-tracker-btn"
                  onClick={() => void handleCopyText(exportedJson, setJsonCopyFeedback)}
                >
                  复制 JSON 快照
                </button>
                {jsonCopyFeedback && <span className="app-tracker-hint">{jsonCopyFeedback}</span>}
              </div>
              <textarea
                aria-label="导出的 JSON 快照"
                className="app-tracker-textarea is-mono"
                readOnly
                value={exportedJson}
              />

              <label htmlFor="app-tracker-import-input">粘贴 JSON 快照以校验导入</label>
              <textarea
                id="app-tracker-import-input"
                className="app-tracker-textarea is-mono"
                placeholder='{"schemaVersion": 1, "items": [...]}'
                value={importText}
                onChange={event => {
                  setImportText(event.target.value);
                  setImportPreview(null);
                  setImportError(null);
                }}
              />
              <div className="app-tracker-banner-actions">
                <button
                  type="button"
                  className="app-tracker-btn"
                  onClick={handlePreviewImport}
                >
                  校验并预览导入
                </button>
              </div>

              {importError && (
                <div className="app-tracker-banner is-error" role="alert">
                  {importError}
                </div>
              )}

              {importPreview && previewSummary && (
                <section className="app-tracker-preview-box" aria-label="JSON 导入预览">
                  <strong>
                    校验通过：将替换当前 {state.items.length} 条记录为 {previewSummary.totalCount}{' '}
                    条
                  </strong>
                  <span>
                    活跃 {previewSummary.activeCount} 条 · 进入面试{' '}
                    {previewSummary.funnel.interviewCount} 条 · 已录用{' '}
                    {previewSummary.funnel.offerCount} 条 · 材料完成度{' '}
                    {previewSummary.checklistPercent}%
                  </span>
                  <div className="app-tracker-banner-actions">
                    <button
                      type="button"
                      className="app-tracker-btn is-primary"
                      onClick={handleConfirmImport}
                    >
                      确认覆盖导入
                    </button>
                    <button
                      type="button"
                      className="app-tracker-btn"
                      onClick={() => setImportPreview(null)}
                    >
                      取消预览
                    </button>
                  </div>
                </section>
              )}
            </div>
          </div>

          <div className="app-tracker-banner-actions">
            {!confirmResetAll ? (
              <button
                type="button"
                className="app-tracker-btn is-danger"
                disabled={state.items.length === 0 && !isCorrupt}
                onClick={() => setConfirmResetAll(true)}
              >
                清空全部申请记录
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="app-tracker-btn is-danger"
                  onClick={handleConfirmResetAll}
                >
                  确认清空全部记录（不可撤销）
                </button>
                <button
                  type="button"
                  className="app-tracker-btn"
                  onClick={() => setConfirmResetAll(false)}
                >
                  取消
                </button>
              </>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

export default ApplicationTrackerPage;
