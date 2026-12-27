import { useState, useSyncExternalStore, type SyntheticEvent } from 'react';
import {
  compareReadingAnalytics,
  formatDeadlineLabel,
  formatPaceLabel,
  formatReadingLogMarkdown,
  formatUnitTotals,
  getBeijingToday,
  MAX_READING_ITEMS,
  parseReadingLogImport,
  READING_ITEM_TYPES,
  READING_TYPE_LABELS,
  READING_UNITS,
  READING_URGENCIES,
  READING_URGENCY_LABELS,
  serializeReadingLogExport,
  summarizeReadingLog,
  type ReadingItem,
  type ReadingItemType,
  type ReadingLogImportPreview,
  type ReadingUnit,
  type ReadingUrgency,
} from './model';
import { readingLogStore, type ReadingLogStore } from './store';
import './styles.css';

export type ReadingLogPageProps = Readonly<{
  store?: ReadingLogStore;
  todayIso?: string;
}>;

type FormDraft = {
  type: ReadingItemType;
  title: string;
  tag: string;
  unit: ReadingUnit;
  totalUnits: string;
  completedUnits: string;
  targetDate: string;
};

type PendingImportState = Readonly<{
  rawJson: string;
  preview: ReadingLogImportPreview;
}>;

type NoticeState = Readonly<{
  tone: 'success' | 'error' | 'info';
  text: string;
}>;

const QUICK_STEPS = [5, 10, 20] as const;

function emptyDraft(): FormDraft {
  return {
    type: 'paper',
    title: '',
    tag: '',
    unit: '页',
    totalUnits: '20',
    completedUnits: '0',
    targetDate: '',
  };
}

function draftFromItem(item: ReadingItem): FormDraft {
  return {
    type: item.type,
    title: item.title,
    tag: item.tag,
    unit: item.unit,
    totalUnits: String(item.totalUnits),
    completedUnits: String(item.completedUnits),
    targetDate: item.targetDate,
  };
}

export function ReadingLogPage({ store = readingLogStore, todayIso }: ReadingLogPageProps = {}) {
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getServerState);
  const today = todayIso ?? getBeijingToday();
  const summary = summarizeReadingLog(state.snapshot, today);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<FormDraft>(emptyDraft);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<NoticeState | null>(null);

  const [typeFilter, setTypeFilter] = useState<ReadingItemType | 'all'>('all');
  const [urgencyFilter, setUrgencyFilter] = useState<ReadingUrgency | 'all'>('all');
  const [keyword, setKeyword] = useState('');

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  const [activeLogItemId, setActiveLogItemId] = useState<string | null>(null);
  const [sessionDelta, setSessionDelta] = useState('10');
  const [sessionDate, setSessionDate] = useState(today);
  const [sessionNote, setSessionNote] = useState('');
  const [sessionError, setSessionError] = useState<string | null>(null);

  const [showMarkdownFallback, setShowMarkdownFallback] = useState(false);
  const [showExportJson, setShowExportJson] = useState(false);
  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [pendingImport, setPendingImport] = useState<PendingImportState | null>(null);

  const markdownReport = formatReadingLogMarkdown(state.snapshot, today);
  const exportJson = serializeReadingLogExport(state.snapshot);

  const normalizedQuery = keyword.trim().toLowerCase();
  const filteredItems = summary.items
    .filter(({ item, metrics }) => {
      if (typeFilter !== 'all' && item.type !== typeFilter) return false;
      if (urgencyFilter !== 'all' && metrics.urgency !== urgencyFilter) return false;
      if (normalizedQuery) {
        const haystack = `${item.title} ${item.tag}`.toLowerCase();
        if (!haystack.includes(normalizedQuery)) return false;
      }
      return true;
    })
    .slice()
    .sort(compareReadingAnalytics);

  const isCorrupt = state.status === 'corrupt';

  function handleSubmitItem(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    setNotice(null);

    const parsedTotal = Number(draft.totalUnits.trim());
    const parsedCompleted = draft.completedUnits.trim() === '' ? 0 : Number(draft.completedUnits.trim());

    const payload = {
      type: draft.type,
      title: draft.title,
      tag: draft.tag,
      unit: draft.unit,
      totalUnits: parsedTotal,
      completedUnits: parsedCompleted,
      targetDate: draft.targetDate,
    };

    const result = editingId
      ? store.updateItem(editingId, payload)
      : store.addItem(payload);

    if (!result.ok) {
      setFormError(result.error);
      return;
    }

    setNotice({
      tone: 'success',
      text: editingId ? '已更新阅读条目。' : '已添加新的阅读条目。',
    });
    setEditingId(null);
    setDraft(emptyDraft());
  }

  function handleStartEdit(item: ReadingItem) {
    setEditingId(item.id);
    setDraft(draftFromItem(item));
    setFormError(null);
    setConfirmDeleteId(null);
  }

  function handleCancelEdit() {
    setEditingId(null);
    setDraft(emptyDraft());
    setFormError(null);
  }

  function handleQuickAdvance(item: ReadingItem, step: number) {
    const remaining = Math.max(0, item.totalUnits - item.completedUnits);
    if (remaining === 0) return;
    const applied = Math.min(step, remaining);
    const result = store.logSession(item.id, {
      date: today,
      deltaUnits: applied,
      note: `快速推进 +${applied}${item.unit}`,
    });
    if (!result.ok) {
      setNotice({ tone: 'error', text: result.error });
      return;
    }
    setNotice({
      tone: 'success',
      text: `已为《${item.title}》记录 +${applied} ${item.unit}。`,
    });
  }

  function handleOpenSessionPanel(item: ReadingItem) {
    if (activeLogItemId === item.id) {
      setActiveLogItemId(null);
      setSessionError(null);
      return;
    }
    const remaining = Math.max(0, item.totalUnits - item.completedUnits);
    setActiveLogItemId(item.id);
    setSessionDelta(String(Math.min(10, Math.max(1, remaining))));
    setSessionDate(today);
    setSessionNote('');
    setSessionError(null);
  }

  function handleSubmitSession(event: SyntheticEvent<HTMLFormElement>, item: ReadingItem) {
    event.preventDefault();
    setSessionError(null);
    const parsedDelta = Number(sessionDelta.trim());
    const result = store.logSession(item.id, {
      date: sessionDate,
      deltaUnits: parsedDelta,
      note: sessionNote,
    });
    if (!result.ok) {
      setSessionError(result.error);
      return;
    }
    setNotice({
      tone: 'success',
      text: `已记录《${item.title}》推进 +${parsedDelta} ${item.unit}。`,
    });
    setSessionNote('');
    const remainingAfter = Math.max(0, item.totalUnits - (item.completedUnits + parsedDelta));
    if (remainingAfter === 0) {
      setActiveLogItemId(null);
    } else {
      setSessionDelta(String(Math.min(10, remainingAfter)));
    }
  }

  function handleConfirmDelete(itemId: string) {
    const result = store.deleteItem(itemId);
    setConfirmDeleteId(null);
    if (!result.ok) {
      setNotice({ tone: 'error', text: result.error });
      return;
    }
    if (editingId === itemId) {
      setEditingId(null);
      setDraft(emptyDraft());
    }
    if (activeLogItemId === itemId) {
      setActiveLogItemId(null);
    }
    setNotice({ tone: 'info', text: '已删除该阅读条目。' });
  }

  function handleConfirmReset() {
    const result = store.resetAll();
    setConfirmReset(false);
    if (!result.ok) {
      setNotice({ tone: 'error', text: result.error });
      return;
    }
    setEditingId(null);
    setDraft(emptyDraft());
    setActiveLogItemId(null);
    setConfirmDeleteId(null);
    setNotice({ tone: 'info', text: '已清空本地阅读记录并重置存储。' });
  }

  async function handleCopyMarkdown() {
    try {
      const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
      if (!clipboard || typeof clipboard.writeText !== 'function') {
        setShowMarkdownFallback(true);
        setNotice({ tone: 'info', text: '当前环境不支持直接剪贴板写入，已在下方展示只读 Markdown 文本供手动复制。' });
        return;
      }
      await clipboard.writeText(markdownReport);
      setNotice({ tone: 'success', text: '已复制无 ID / 无路径的 Markdown 阅读报告。' });
    } catch {
      setShowMarkdownFallback(true);
      setNotice({ tone: 'info', text: '剪贴板复制受限，已在下方展开只读文本框以便手动复制。' });
    }
  }

  function handlePreviewImport() {
    setImportError(null);
    setPendingImport(null);
    const parsed = parseReadingLogImport(importText);
    if (!parsed.ok) {
      setImportError(parsed.error);
      return;
    }
    setPendingImport({
      rawJson: importText,
      preview: parsed.preview,
    });
  }

  function handleCommitImport() {
    if (!pendingImport) return;
    const result = store.importSnapshot(pendingImport.rawJson);
    if (!result.ok) {
      setImportError(result.error);
      setPendingImport(null);
      return;
    }
    setPendingImport(null);
    setImportText('');
    setImportError(null);
    setEditingId(null);
    setDraft(emptyDraft());
    setNotice({
      tone: 'success',
      text: `已导入 ${result.preview.itemCount} 条阅读记录（含 ${result.preview.logCount} 条推进日志）。`,
    });
  }

  return (
    <div className="reading-log-page">
      <header className="reading-log-header">
        <div>
          <h2>学术文献与阅读进度追踪</h2>
          <p className="reading-log-subtitle">
            追踪教材、论文、书籍与讲义进度，按北京时间（{summary.today}）计算每日所需节奏与近 7 日推进速率。
          </p>
        </div>
        <div className="reading-log-header-badges">
          <span className="reading-log-pill">
            容量 {summary.totalItems} / {MAX_READING_ITEMS}
          </span>
          <span className="reading-log-pill">
            {state.persistent ? '本地隔离存储' : '仅会话内存'}
          </span>
        </div>
      </header>

      {isCorrupt && (
        <section className="reading-log-banner reading-log-banner--error" role="alert" aria-label="损坏数据恢复">
          <strong>检测到损坏的本地阅读数据（已只读保留原始备份，未覆盖原存储）</strong>
          <span>{state.storageError}</span>
          <label className="reading-log-field">
            <span>原始数据备份（只读，请先复制留存）</span>
            <textarea
              className="reading-log-textarea"
              readOnly
              value={state.rawBackup ?? ''}
              aria-label="损坏数据原始备份"
            />
          </label>
          <div className="reading-log-actions">
            {!confirmReset ? (
              <button
                type="button"
                className="reading-log-btn reading-log-btn--danger"
                onClick={() => setConfirmReset(true)}
              >
                清空损坏数据并重建
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="reading-log-btn reading-log-btn--danger"
                  onClick={handleConfirmReset}
                >
                  确认清空并重建
                </button>
                <button
                  type="button"
                  className="reading-log-btn"
                  onClick={() => setConfirmReset(false)}
                >
                  取消
                </button>
              </>
            )}
          </div>
        </section>
      )}

      {!isCorrupt && state.storageError && (
        <div className="reading-log-banner reading-log-banner--warning" role="alert">
          <span>{state.storageError}</span>
        </div>
      )}

      {notice && (
        <output className={`reading-log-banner reading-log-banner--${notice.tone}`}>
          <span>{notice.text}</span>
        </output>
      )}

      <section className="reading-log-kpi-grid" aria-label="阅读进度统计">
        <div className="reading-log-kpi">
          <span className="reading-log-kpi-label">在读条目</span>
          <span className="reading-log-kpi-value">{summary.activeCount}</span>
          <span className="reading-log-kpi-meta">已完成 {summary.completedCount} 项</span>
        </div>
        <div className="reading-log-kpi">
          <span className="reading-log-kpi-label">需重点关注</span>
          <span className="reading-log-kpi-value">{summary.overdueCount + summary.tightCount}</span>
          <span className="reading-log-kpi-meta">
            逾期 {summary.overdueCount} · 偏紧 {summary.tightCount}
          </span>
        </div>
        <div className="reading-log-kpi">
          <span className="reading-log-kpi-label">近 7 日推进</span>
          <span className="reading-log-kpi-value">{summary.recent7dVelocity}</span>
          <span className="reading-log-kpi-meta">
            {summary.recent7dSessions} 次 · {formatUnitTotals(summary.recent7dByUnit)}
          </span>
        </div>
        <div className="reading-log-kpi">
          <span className="reading-log-kpi-label">平均完成度</span>
          <span className="reading-log-kpi-value">{summary.averageProgressPercent}%</span>
          <span className="reading-log-kpi-meta">正常推进 {summary.onTrackCount} 项</span>
        </div>
      </section>

      {summary.tightestItem && (
        <section className="reading-log-banner reading-log-banner--info" aria-label="最紧迫阅读目标">
          <strong>
            最紧迫目标：《{summary.tightestItem.item.title}》 ·{' '}
            {READING_URGENCY_LABELS[summary.tightestItem.metrics.urgency]}
          </strong>
          <span>
            {formatDeadlineLabel(summary.tightestItem.metrics, summary.tightestItem.item.targetDate)} ·{' '}
            剩余 {summary.tightestItem.metrics.remainingUnits} {summary.tightestItem.item.unit} ·{' '}
            {formatPaceLabel(summary.tightestItem.metrics, summary.tightestItem.item.unit)}
          </span>
        </section>
      )}

      <section className="reading-log-section" aria-label={editingId ? '编辑阅读条目' : '新增阅读条目'}>
        <div className="reading-log-section-head">
          <h3>{editingId ? '编辑阅读条目' : '添加阅读条目'}</h3>
          {editingId && (
            <button type="button" className="reading-log-btn reading-log-btn--compact" onClick={handleCancelEdit}>
              取消编辑
            </button>
          )}
        </div>

        <form onSubmit={handleSubmitItem}>
          <div className="reading-log-form-grid">
            <label className="reading-log-field">
              <span>类型</span>
              <select
                className="reading-log-select"
                value={draft.type}
                onChange={(event) => setDraft({ ...draft, type: event.target.value as ReadingItemType })}
                disabled={isCorrupt}
              >
                {READING_ITEM_TYPES.map((itemType) => (
                  <option key={itemType} value={itemType}>
                    {READING_TYPE_LABELS[itemType]}
                  </option>
                ))}
              </select>
            </label>

            <label className="reading-log-field">
              <span>标题 *</span>
              <input
                type="text"
                className="reading-log-input"
                value={draft.title}
                onChange={(event) => setDraft({ ...draft, title: event.target.value })}
                placeholder="例如：深入理解计算机系统 / Attention Is All You Need"
                maxLength={120}
                disabled={isCorrupt}
              />
            </label>

            <label className="reading-log-field">
              <span>作者 / 课程标签（可选）</span>
              <input
                type="text"
                className="reading-log-input"
                value={draft.tag}
                onChange={(event) => setDraft({ ...draft, tag: event.target.value })}
                placeholder="例如：CSAPP / NLP 研讨课"
                maxLength={80}
                disabled={isCorrupt}
              />
            </label>

            <label className="reading-log-field">
              <span>单位</span>
              <select
                className="reading-log-select"
                value={draft.unit}
                onChange={(event) => setDraft({ ...draft, unit: event.target.value as ReadingUnit })}
                disabled={isCorrupt}
              >
                {READING_UNITS.map((unitOption) => (
                  <option key={unitOption} value={unitOption}>
                    {unitOption}
                  </option>
                ))}
              </select>
            </label>

            <label className="reading-log-field">
              <span>总量 *</span>
              <input
                type="number"
                className="reading-log-input"
                min={1}
                max={100000}
                step={1}
                value={draft.totalUnits}
                onChange={(event) => setDraft({ ...draft, totalUnits: event.target.value })}
                disabled={isCorrupt}
              />
            </label>

            <label className="reading-log-field">
              <span>已完成量</span>
              <input
                type="number"
                className="reading-log-input"
                min={0}
                max={100000}
                step={1}
                value={draft.completedUnits}
                onChange={(event) => setDraft({ ...draft, completedUnits: event.target.value })}
                disabled={isCorrupt}
              />
            </label>

            <label className="reading-log-field">
              <span>目标完成日（可选）</span>
              <input
                type="date"
                className="reading-log-input"
                value={draft.targetDate}
                onChange={(event) => setDraft({ ...draft, targetDate: event.target.value })}
                disabled={isCorrupt}
              />
            </label>
          </div>

          {formError && (
            <p className="reading-log-banner reading-log-banner--error" role="alert">
              {formError}
            </p>
          )}

          <div className="reading-log-actions" style={{ marginTop: '12px' }}>
            <button
              type="submit"
              className="reading-log-btn reading-log-btn--primary"
              disabled={isCorrupt || (!editingId && summary.totalItems >= MAX_READING_ITEMS)}
            >
              {editingId ? '保存修改' : '添加到阅读清单'}
            </button>
          </div>
        </form>
      </section>

      <section className="reading-log-section" aria-label="阅读清单">
        <div className="reading-log-toolbar">
          <div className="reading-log-filter-group">
            <label className="reading-log-field">
              <span>按类型筛选</span>
              <select
                className="reading-log-select"
                value={typeFilter}
                onChange={(event) => setTypeFilter(event.target.value as ReadingItemType | 'all')}
              >
                <option value="all">全部类型</option>
                {READING_ITEM_TYPES.map((itemType) => (
                  <option key={itemType} value={itemType}>
                    {READING_TYPE_LABELS[itemType]}
                  </option>
                ))}
              </select>
            </label>

            <label className="reading-log-field">
              <span>按状态筛选</span>
              <select
                className="reading-log-select"
                value={urgencyFilter}
                onChange={(event) => setUrgencyFilter(event.target.value as ReadingUrgency | 'all')}
              >
                <option value="all">全部状态</option>
                {READING_URGENCIES.map((urgencyOption) => (
                  <option key={urgencyOption} value={urgencyOption}>
                    {READING_URGENCY_LABELS[urgencyOption]}
                  </option>
                ))}
              </select>
            </label>

            <label className="reading-log-field">
              <span>检索标题或标签</span>
              <input
                type="search"
                className="reading-log-input"
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
                placeholder="输入关键词…"
              />
            </label>
          </div>

          <div className="reading-log-actions">
            <button type="button" className="reading-log-btn" onClick={() => void handleCopyMarkdown()}>
              复制 Markdown 报告
            </button>
            <button
              type="button"
              className="reading-log-btn"
              onClick={() => setShowMarkdownFallback((prev) => !prev)}
            >
              {showMarkdownFallback ? '收起 Markdown 文本' : '查看 / 手动复制报告'}
            </button>
          </div>
        </div>

        {showMarkdownFallback && (
          <label className="reading-log-field">
            <span>Markdown 进度报告（只读，不含内部 ID 与本机路径）</span>
            <textarea
              className="reading-log-textarea"
              readOnly
              value={markdownReport}
              aria-label="Markdown 阅读进度报告"
            />
          </label>
        )}

        {filteredItems.length === 0 ? (
          <div className="reading-log-empty">
            {summary.totalItems === 0
              ? '还没有阅读条目。请在上方表单添加第一本教材、论文或书籍。'
              : '没有符合当前筛选条件的阅读条目。'}
          </div>
        ) : (
          <div className="reading-log-list">
            {filteredItems.map(({ item, metrics }) => {
              const isCompleted = metrics.remainingUnits === 0;
              const isLogging = activeLogItemId === item.id;
              const isConfirmingDelete = confirmDeleteId === item.id;

              return (
                <article key={item.id} className="reading-log-item">
                  <div className="reading-log-item-head">
                    <div className="reading-log-item-title-row">
                      <h4 className="reading-log-item-title">{item.title}</h4>
                      <span className="reading-log-tag">{READING_TYPE_LABELS[item.type]}</span>
                      {item.tag && <span className="reading-log-tag">{item.tag}</span>}
                    </div>
                    <span className={`reading-log-status reading-log-status--${metrics.urgency}`}>
                      {READING_URGENCY_LABELS[metrics.urgency]}
                    </span>
                  </div>

                  <div className="reading-log-progress-wrap">
                    <div className="reading-log-progress-bar" aria-hidden="true">
                      <div
                        className={`reading-log-progress-fill reading-log-progress-fill--${metrics.urgency}`}
                        style={{ width: `${metrics.progressPercent}%` }}
                      />
                    </div>
                    <div className="reading-log-metrics-row">
                      <span>
                        进度：{item.completedUnits} / {item.totalUnits} {item.unit}（{metrics.progressPercent}%，剩余 {metrics.remainingUnits} {item.unit}）
                      </span>
                      <span>{formatDeadlineLabel(metrics, item.targetDate)}</span>
                      <span>{formatPaceLabel(metrics, item.unit)}</span>
                      <span>近 7 日：{metrics.recent7dVelocity} {item.unit}/天</span>
                    </div>
                  </div>

                  <div className="reading-log-actions">
                    {!isCompleted && QUICK_STEPS.map((step) => {
                      const applied = Math.min(step, metrics.remainingUnits);
                      const label = applied < step ? `读完 (+${applied})` : `+${step} ${item.unit}`;
                      return (
                        <button
                          key={step}
                          type="button"
                          className="reading-log-btn reading-log-btn--compact"
                          onClick={() => handleQuickAdvance(item, step)}
                          disabled={isCorrupt}
                        >
                          {label}
                        </button>
                      );
                    })}

                    <button
                      type="button"
                      className="reading-log-btn reading-log-btn--compact"
                      onClick={() => handleOpenSessionPanel(item)}
                      disabled={isCorrupt}
                    >
                      {isLogging ? '收起记录' : `记录与日志 (${item.logs.length})`}
                    </button>

                    <button
                      type="button"
                      className="reading-log-btn reading-log-btn--compact"
                      onClick={() => handleStartEdit(item)}
                      disabled={isCorrupt}
                    >
                      编辑
                    </button>

                    {!isConfirmingDelete && (
                      <button
                        type="button"
                        className="reading-log-btn reading-log-btn--danger reading-log-btn--compact"
                        onClick={() => setConfirmDeleteId(item.id)}
                        disabled={isCorrupt}
                      >
                        删除
                      </button>
                    )}
                  </div>

                  {isConfirmingDelete && (
                    <div className="reading-log-confirm-box" role="alert">
                      <span>确认删除《{item.title}》及其全部 {item.logs.length} 条推进记录？此操作不可撤销。</span>
                      <div className="reading-log-actions">
                        <button
                          type="button"
                          className="reading-log-btn reading-log-btn--danger reading-log-btn--compact"
                          onClick={() => handleConfirmDelete(item.id)}
                        >
                          确认删除
                        </button>
                        <button
                          type="button"
                          className="reading-log-btn reading-log-btn--compact"
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  )}

                  {isLogging && (
                    <div className="reading-log-session-panel">
                      {!isCompleted && (
                        <form onSubmit={(event) => handleSubmitSession(event, item)}>
                          <div className="reading-log-form-grid">
                            <label className="reading-log-field">
                              <span>日期</span>
                              <input
                                type="date"
                                className="reading-log-input"
                                value={sessionDate}
                                onChange={(event) => setSessionDate(event.target.value)}
                              />
                            </label>
                            <label className="reading-log-field">
                              <span>本次推进（{item.unit}，最多 {metrics.remainingUnits}）</span>
                              <input
                                type="number"
                                className="reading-log-input"
                                min={1}
                                max={metrics.remainingUnits}
                                step={1}
                                value={sessionDelta}
                                onChange={(event) => setSessionDelta(event.target.value)}
                              />
                            </label>
                            <label className="reading-log-field">
                              <span>简短笔记（可选）</span>
                              <input
                                type="text"
                                className="reading-log-input"
                                value={sessionNote}
                                onChange={(event) => setSessionNote(event.target.value)}
                                placeholder="例如：精读第三节实验部分"
                                maxLength={200}
                              />
                            </label>
                          </div>
                          {sessionError && (
                            <p className="reading-log-banner reading-log-banner--error" role="alert">
                              {sessionError}
                            </p>
                          )}
                          <div className="reading-log-actions" style={{ marginTop: '8px' }}>
                            <button type="submit" className="reading-log-btn reading-log-btn--primary reading-log-btn--compact">
                              保存本次记录
                            </button>
                          </div>
                        </form>
                      )}

                      {item.logs.length > 0 ? (
                        <ul className="reading-log-session-list">
                          {item.logs.slice(0, 10).map((log) => (
                            <li key={log.id}>
                              {log.date} · +{log.deltaUnits} {item.unit}
                              {log.note ? ` · ${log.note}` : ''}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <span className="reading-log-subtitle">暂无推进日志。</span>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="reading-log-section" aria-label="备份导入与重置">
        <div className="reading-log-section-head">
          <h3>JSON 备份导出、校验导入与重置</h3>
          <div className="reading-log-actions">
            <button
              type="button"
              className="reading-log-btn"
              onClick={() => setShowExportJson((prev) => !prev)}
            >
              {showExportJson ? '隐藏导出 JSON' : '查看 / 导出 JSON 备份'}
            </button>
            {!confirmReset ? (
              <button
                type="button"
                className="reading-log-btn reading-log-btn--danger"
                onClick={() => setConfirmReset(true)}
                disabled={summary.totalItems === 0 && !isCorrupt}
              >
                清空全部记录
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="reading-log-btn reading-log-btn--danger"
                  onClick={handleConfirmReset}
                >
                  确认清空全部
                </button>
                <button
                  type="button"
                  className="reading-log-btn"
                  onClick={() => setConfirmReset(false)}
                >
                  取消清空
                </button>
              </>
            )}
          </div>
        </div>

        {showExportJson && (
          <label className="reading-log-field">
            <span>版本化 JSON 备份（v1，只读）</span>
            <textarea
              className="reading-log-textarea"
              readOnly
              value={exportJson}
              aria-label="阅读进度 JSON 备份"
            />
          </label>
        )}

        <label className="reading-log-field">
          <span>粘贴 JSON 备份以预览并校验导入（提交前需确认）</span>
          <textarea
            className="reading-log-textarea"
            value={importText}
            onChange={(event) => {
              setImportText(event.target.value);
              setPendingImport(null);
              setImportError(null);
            }}
            placeholder='{"format":"qishi-reading-log","version":1,"updatedAt":"2026-05-10","items":[]}'
          />
        </label>

        <div className="reading-log-actions">
          <button
            type="button"
            className="reading-log-btn"
            onClick={handlePreviewImport}
            disabled={!importText.trim()}
          >
            校验并预览导入
          </button>
        </div>

        {importError && (
          <div className="reading-log-banner reading-log-banner--error" role="alert">
            <span>导入校验未通过：{importError}</span>
          </div>
        )}

        {pendingImport && (
          <section className="reading-log-import-preview" aria-label="导入预览确认">
            <strong>导入校验通过，请确认以下变更（将替换当前全部阅读记录）：</strong>
            <span>
              共 {pendingImport.preview.itemCount} 条阅读项目（在读 {pendingImport.preview.activeCount}，已完成 {pendingImport.preview.completedCount}），包含 {pendingImport.preview.logCount} 条推进日志。
            </span>
            <span>
              分类分布：书籍 {pendingImport.preview.byType.book} · 论文 {pendingImport.preview.byType.paper} · 教材 {pendingImport.preview.byType.textbook} · 讲义笔记 {pendingImport.preview.byType.notes}
            </span>
            <div className="reading-log-actions">
              <button
                type="button"
                className="reading-log-btn reading-log-btn--primary"
                onClick={handleCommitImport}
              >
                确认覆盖导入
              </button>
              <button
                type="button"
                className="reading-log-btn"
                onClick={() => setPendingImport(null)}
              >
                取消导入
              </button>
            </div>
          </section>
        )}
      </section>
    </div>
  );
}
