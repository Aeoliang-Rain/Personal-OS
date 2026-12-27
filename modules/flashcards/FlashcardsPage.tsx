import { useState, useSyncExternalStore, type ChangeEvent, type SyntheticEvent } from 'react';
import {
  FLASHCARD_CATEGORIES,
  MASTERY_LABELS,
  MAX_FLASHCARDS,
  REVIEW_RATINGS,
  formatFlashcardsMarkdown,
  getCardMastery,
  getTodayBeijingDate,
  parseBulkFlashcards,
  parseFlashcardsJson,
  previewReviewIntervals,
  selectDueCards,
  serializeFlashcardsJson,
  summarizeFlashcards,
  type BulkParseResult,
  type CardMasteryStatus,
  type Flashcard,
  type FlashcardCategory,
  type FlashcardsImportPreview,
  type ReviewRating,
} from './model';
import { flashcardsStore } from './store';
import './styles.css';

type PageTab = 'study' | 'manage' | 'bulk' | 'backup';
type MasteryFilter = 'all' | 'due' | CardMasteryStatus;

type CardFormState = Readonly<{
  deck: string;
  category: FlashcardCategory;
  front: string;
  back: string;
  hint: string;
  tag: string;
}>;

const EMPTY_FORM: CardFormState = {
  deck: '',
  category: '概念',
  front: '',
  back: '',
  hint: '',
  tag: '',
};

const RATING_CLASS: Readonly<Record<ReviewRating, string>> = {
  again: 'fc-rating-btn fc-rating-again',
  hard: 'fc-rating-btn fc-rating-hard',
  good: 'fc-rating-btn fc-rating-good',
  easy: 'fc-rating-btn fc-rating-easy',
};

const MASTERY_PILL_CLASS: Readonly<Record<CardMasteryStatus, string>> = {
  new: 'fc-pill fc-pill-info',
  learning: 'fc-pill fc-pill-warning',
  mastered: 'fc-pill fc-pill-success',
};

async function copyTextWithFallback(text: string): Promise<boolean> {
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

export function FlashcardsPage() {
  const snapshot = useSyncExternalStore(
    flashcardsStore.subscribe,
    flashcardsStore.getSnapshot,
    flashcardsStore.getServerSnapshot,
  );
  const todayDate = getTodayBeijingDate();
  const cards = snapshot.state.cards;
  const summary = summarizeFlashcards(cards, todayDate);
  const deckNames = summary.decks.map((deck) => deck.deck);
  const isCorrupt = snapshot.status === 'corrupt';

  const [activeTab, setActiveTab] = useState<PageTab>('study');
  const [notice, setNotice] = useState<{ kind: 'success' | 'error' | 'info'; text: string } | null>(
    null,
  );

  // Study session state
  const [studyDeck, setStudyDeck] = useState<string>('');
  const [flippedCardId, setFlippedCardId] = useState<string | null>(null);
  const [hintCardId, setHintCardId] = useState<string | null>(null);

  // Manage & CRUD state
  const [filterDeck, setFilterDeck] = useState<string>('');
  const [filterCategory, setFilterCategory] = useState<string>('all');
  const [filterMastery, setFilterMastery] = useState<MasteryFilter>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<CardFormState>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);

  // Bulk import state (explicit pre-commit preview — never auto-saves)
  const [bulkDeck, setBulkDeck] = useState<string>('');
  const [bulkCategory, setBulkCategory] = useState<FlashcardCategory>('概念');
  const [bulkRaw, setBulkRaw] = useState<string>('');
  const [bulkPreview, setBulkPreview] = useState<BulkParseResult | null>(null);

  // Backup / Markdown / JSON import / 2-step reset state
  const [exportDeck, setExportDeck] = useState<string>('');
  const [showMarkdownFallback, setShowMarkdownFallback] = useState<boolean>(false);
  const [showJsonFallback, setShowJsonFallback] = useState<boolean>(false);
  const [importRaw, setImportRaw] = useState<string>('');
  const [importError, setImportError] = useState<string | null>(null);
  const [importPreview, setImportPreview] = useState<FlashcardsImportPreview | null>(null);
  const [confirmResetStep, setConfirmResetStep] = useState<boolean>(false);

  const effectiveStudyDeck = studyDeck && deckNames.includes(studyDeck) ? studyDeck : '';
  const dueCards = selectDueCards(cards, todayDate, effectiveStudyDeck || undefined);
  const currentCard: Flashcard | null = dueCards[0] ?? null;
  const isCurrentFlipped = currentCard !== null && flippedCardId === currentCard.id;
  const isCurrentHintVisible = currentCard !== null && hintCardId === currentCard.id;
  const currentPreviews = currentCard ? previewReviewIntervals(currentCard, todayDate) : null;

  const effectiveFilterDeck = filterDeck && deckNames.includes(filterDeck) ? filterDeck : '';
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredCards = cards.filter((card) => {
    if (effectiveFilterDeck && card.deck !== effectiveFilterDeck) return false;
    if (filterCategory !== 'all' && card.category !== filterCategory) return false;
    if (filterMastery === 'due') {
      if (card.nextReviewDate > todayDate) return false;
    } else if (filterMastery !== 'all') {
      if (getCardMastery(card) !== filterMastery) return false;
    }
    if (normalizedQuery) {
      const haystack = `${card.deck} ${card.category} ${card.front} ${card.back} ${card.hint} ${card.tag}`.toLowerCase();
      if (!haystack.includes(normalizedQuery)) return false;
    }
    return true;
  });

  const effectiveExportDeck = exportDeck && deckNames.includes(exportDeck) ? exportDeck : '';
  const markdownSheet = formatFlashcardsMarkdown(snapshot.state, todayDate, {
    deck: effectiveExportDeck || undefined,
  });
  const jsonBackup = serializeFlashcardsJson(snapshot.state);

  function handleRateCard(rating: ReviewRating): void {
    if (!currentCard) return;
    const result = flashcardsStore.reviewCard(currentCard.id, rating);
    if (!result.ok) {
      setNotice({ kind: 'error', text: result.error });
      return;
    }
    const updated = result.affectedCard;
    setFlippedCardId(null);
    setHintCardId(null);
    if (updated) {
      const intervalMsg =
        updated.intervalDays === 0 ? '已移至今日队列末尾再练' : `下次复习 ${updated.nextReviewDate}（${updated.intervalDays} 天后）`;
      setNotice({
        kind: 'success',
        text: `已评分「${currentPreviews?.[rating].label ?? rating}」：${intervalMsg}`,
      });
    }
  }

  function handleSaveCard(event: SyntheticEvent<HTMLFormElement>): void {
    event.preventDefault();
    setFormError(null);
    const result = editingId
      ? flashcardsStore.updateCard(editingId, form)
      : flashcardsStore.addCard(form);
    if (!result.ok) {
      setFormError(result.error);
      return;
    }
    setNotice({
      kind: 'success',
      text: editingId ? '闪卡已更新。' : `已新增闪卡到「${form.deck.trim()}」。`,
    });
    setEditingId(null);
    setForm({ ...EMPTY_FORM, deck: form.deck.trim(), category: form.category });
  }

  function handleStartEdit(card: Flashcard): void {
    setEditingId(card.id);
    setForm({
      deck: card.deck,
      category: card.category,
      front: card.front,
      back: card.back,
      hint: card.hint,
      tag: card.tag,
    });
    setFormError(null);
    setPendingDeleteId(null);
  }

  function handleConfirmDelete(id: string): void {
    const result = flashcardsStore.deleteCard(id);
    if (!result.ok) {
      setNotice({ kind: 'error', text: result.error });
      return;
    }
    if (editingId === id) {
      setEditingId(null);
      setForm(EMPTY_FORM);
    }
    setPendingDeleteId(null);
    setNotice({ kind: 'info', text: '已删除该张闪卡。' });
  }

  function handlePreviewBulk(): void {
    const parsed = parseBulkFlashcards(bulkRaw, bulkDeck, bulkCategory, cards.length);
    setBulkPreview(parsed);
    setNotice(null);
  }

  function handleConfirmBulkImport(): void {
    if (!bulkPreview || bulkPreview.valid.length === 0) return;
    const result = flashcardsStore.bulkImportCards(bulkPreview.valid);
    if (!result.ok) {
      setNotice({ kind: 'error', text: result.error });
      return;
    }
    const importedCount = bulkPreview.valid.length;
    setBulkRaw('');
    setBulkPreview(null);
    setNotice({ kind: 'success', text: `已确认导入 ${importedCount} 张闪卡。` });
  }

  async function handleCopyMarkdown(): Promise<void> {
    const copied = await copyTextWithFallback(markdownSheet);
    if (copied) {
      setNotice({ kind: 'success', text: '已复制 Markdown 学习讲义到剪贴板。' });
    } else {
      setShowMarkdownFallback(true);
      setNotice({
        kind: 'info',
        text: '当前环境不支持自动写入剪贴板，已展开只读文本框供全选复制。',
      });
    }
  }

  async function handleCopyJson(): Promise<void> {
    const copied = await copyTextWithFallback(jsonBackup);
    if (copied) {
      setNotice({ kind: 'success', text: '已复制版本化 JSON 备份到剪贴板。' });
    } else {
      setShowJsonFallback(true);
      setNotice({
        kind: 'info',
        text: '当前环境不支持自动写入剪贴板，已展开只读 JSON 文本框供全选复制。',
      });
    }
  }

  function handleDownloadJson(): void {
    if (typeof document === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) {
      setShowJsonFallback(true);
      return;
    }
    const blob = new Blob([jsonBackup], { type: 'application/json;charset=utf-8' });
    const href = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = href;
    link.download = `qishi-flashcards-${todayDate}.json`;
    link.click();
    URL.revokeObjectURL(href);
    setNotice({ kind: 'success', text: `已导出 JSON 备份文件（qishi-flashcards-${todayDate}.json）。` });
  }

  function handleImportFileChange(event: ChangeEvent<HTMLInputElement>): void {
    const file = event.target.files?.[0];
    if (!file) return;
    void file
      .text()
      .then((text) => {
        setImportRaw(text);
        setImportPreview(null);
        setImportError(null);
      })
      .catch(() => {
        setImportError('读取所选文件失败，请重试或直接粘贴 JSON 内容。');
      });
    event.target.value = '';
  }

  function handlePreviewJsonImport(): void {
    const parsed = parseFlashcardsJson(importRaw, todayDate);
    if (!parsed.ok) {
      setImportPreview(null);
      setImportError(parsed.error);
      return;
    }
    setImportError(null);
    setImportPreview(parsed.preview);
  }

  function handleConfirmJsonImport(): void {
    if (!importPreview) return;
    const result = flashcardsStore.replaceWithImportedState(importPreview.state);
    if (!result.ok) {
      setImportError(result.error);
      return;
    }
    const count = importPreview.cardCount;
    setImportRaw('');
    setImportPreview(null);
    setImportError(null);
    setConfirmResetStep(false);
    setNotice({ kind: 'success', text: `已确认覆盖导入 ${count} 张闪卡。` });
  }

  function handleConfirmResetAll(): void {
    const result = flashcardsStore.resetAll();
    if (!result.ok) {
      setNotice({ kind: 'error', text: result.error });
      return;
    }
    setConfirmResetStep(false);
    setEditingId(null);
    setPendingDeleteId(null);
    setFlippedCardId(null);
    setHintCardId(null);
    setBulkPreview(null);
    setImportPreview(null);
    setNotice({ kind: 'info', text: '已清空全部课程闪卡并重置本地记录。' });
  }

  return (
    <main className="fc-page" aria-label="课程闪卡与 SM-2 间隔记忆本">
      <header className="fc-header">
        <div className="fc-header-title">
          <h1>课程闪卡 · SM-2 间隔记忆本</h1>
          <p>离线本地存储 · 北京时间 {todayDate} · 支持概念/公式/词汇/错题分组复习</p>
        </div>
        <div className="fc-header-meta">
          <span className="fc-pill">
            容量 {summary.totalCards} / {MAX_FLASHCARDS}
          </span>
          <span className={summary.dueCount > 0 ? 'fc-pill fc-pill-warning' : 'fc-pill fc-pill-success'}>
            今日待复习 {summary.dueCount} 张
          </span>
          {snapshot.status === 'memory-only' && (
            <span className="fc-pill fc-pill-warning">内存暂存模式</span>
          )}
        </div>
      </header>

      {isCorrupt && (
        <section className="fc-banner fc-banner-error" role="alert" aria-label="损坏数据保护">
          <div className="fc-banner-row">
            <strong>检测到本地闪卡数据损坏，已保护原始备份不被自动覆盖。</strong>
            <div className="fc-actions">
              <button
                type="button"
                className="fc-btn fc-btn-sm"
                onClick={() => setActiveTab('backup')}
              >
                前往导入有效备份
              </button>
              {!confirmResetStep ? (
                <button
                  type="button"
                  className="fc-btn fc-btn-danger fc-btn-sm"
                  onClick={() => setConfirmResetStep(true)}
                >
                  清空并重新初始化
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="fc-btn fc-btn-danger fc-btn-sm"
                    onClick={handleConfirmResetAll}
                  >
                    确认清空损坏数据
                  </button>
                  <button
                    type="button"
                    className="fc-btn fc-btn-sm"
                    onClick={() => setConfirmResetStep(false)}
                  >
                    取消
                  </button>
                </>
              )}
            </div>
          </div>
          {snapshot.corruptReason && <span>原因：{snapshot.corruptReason}</span>}
          {snapshot.rawBackup !== null && (
            <div className="fc-field">
              <label htmlFor="fc-corrupt-backup">原始存储文本（只读备份，可全选复制）</label>
              <textarea
                id="fc-corrupt-backup"
                className="fc-textarea fc-textarea-mono"
                readOnly
                value={snapshot.rawBackup}
              />
            </div>
          )}
        </section>
      )}

      {snapshot.storageError && (
        <output className="fc-banner fc-banner-warning">
          <div className="fc-banner-row">
            <span>{snapshot.storageError}</span>
            <button
              type="button"
              className="fc-btn fc-btn-sm"
              onClick={() => flashcardsStore.dismissStorageError()}
            >
              知道了
            </button>
          </div>
        </output>
      )}

      {notice && (
        <output
          className={`fc-banner ${
            notice.kind === 'error'
              ? 'fc-banner-error'
              : notice.kind === 'success'
                ? 'fc-banner-success'
                : 'fc-banner-info'
          }`}
        >
          <div className="fc-banner-row">
            <span>{notice.text}</span>
            <button type="button" className="fc-btn fc-btn-sm" onClick={() => setNotice(null)}>
              关闭提示
            </button>
          </div>
        </output>
      )}

      <section className="fc-stats-grid" aria-label="记忆概览统计">
        <div className="fc-stat-box">
          <span className="fc-stat-label">今日待复习</span>
          <strong className="fc-stat-value">{summary.dueCount}</strong>
          <span className="fc-stat-sub">
            {summary.overdueCount > 0 ? `含逾期 ${summary.overdueCount} 张` : '无逾期堆积'}
          </span>
        </div>
        <div className="fc-stat-box">
          <span className="fc-stat-label">掌握率</span>
          <strong className="fc-stat-value">{summary.masteryRate}%</strong>
          <span className="fc-stat-sub">
            已掌握 {summary.masteredCount} · 学习中 {summary.learningCount} · 新卡 {summary.newCount}
          </span>
        </div>
        <div className="fc-stat-box">
          <span className="fc-stat-label">回忆保持率</span>
          <strong className="fc-stat-value">{summary.retentionRate}%</strong>
          <span className="fc-stat-sub">
            累计复习 {summary.totalReviews} 次 · 平均 EF {summary.averageEase.toFixed(2)}
          </span>
        </div>
        <div className="fc-stat-box">
          <span className="fc-stat-label">今日已复习</span>
          <strong className="fc-stat-value">{summary.reviewedTodayCount}</strong>
          <span className="fc-stat-sub">共 {summary.decks.length} 个课程卡组</span>
        </div>
      </section>

      <div className="fc-tabs" role="tablist" aria-label="闪卡功能分区">
        <button
          type="button"
          role="tab"
          className="fc-tab"
          aria-selected={activeTab === 'study'}
          onClick={() => setActiveTab('study')}
        >
          今日复习（{summary.dueCount}）
        </button>
        <button
          type="button"
          role="tab"
          className="fc-tab"
          aria-selected={activeTab === 'manage'}
          onClick={() => setActiveTab('manage')}
        >
          卡片管理（{summary.totalCards}）
        </button>
        <button
          type="button"
          role="tab"
          className="fc-tab"
          aria-selected={activeTab === 'bulk'}
          onClick={() => setActiveTab('bulk')}
        >
          批量导入
        </button>
        <button
          type="button"
          role="tab"
          className="fc-tab"
          aria-selected={activeTab === 'backup'}
          onClick={() => setActiveTab('backup')}
        >
          讲义导出与备份
        </button>
      </div>

      {activeTab === 'study' && (
        <section className="fc-panel" role="tabpanel" aria-label="今日间隔复习">
          <div className="fc-section-head">
            <div>
              <h2>SM-2 主动回忆复习</h2>
              <p>先在脑中回想答案再翻面评分，系统按熟悉度系数（EF ≥ 1.3）安排下次复习日期。</p>
            </div>
            <div className="fc-field">
              <label htmlFor="fc-study-deck">复习范围</label>
              <select
                id="fc-study-deck"
                className="fc-select"
                value={effectiveStudyDeck}
                onChange={(event) => {
                  setStudyDeck(event.target.value);
                  setFlippedCardId(null);
                  setHintCardId(null);
                }}
              >
                <option value="">全部卡组（待复习 {summary.dueCount} 张）</option>
                {summary.decks.map((deck) => (
                  <option key={deck.deck} value={deck.deck}>
                    {deck.deck}（待复习 {deck.dueCount}/{deck.totalCards}）
                  </option>
                ))}
              </select>
            </div>
          </div>

          {currentCard && currentPreviews ? (
            <div className="fc-study-stage">
              <div className="fc-study-meta">
                <div className="fc-card-badges">
                  <span className="fc-pill">{currentCard.deck}</span>
                  <span className="fc-pill fc-pill-accent">{currentCard.category}</span>
                  <span className={MASTERY_PILL_CLASS[getCardMastery(currentCard)]}>
                    {MASTERY_LABELS[getCardMastery(currentCard)]}
                  </span>
                  {currentCard.tag && <span className="fc-pill">#{currentCard.tag}</span>}
                </div>
                <span>
                  本队列剩余 {dueCards.length} 张 · 当前间隔 {currentCard.intervalDays} 天 · EF{' '}
                  {currentCard.easeFactor.toFixed(2)}
                </span>
              </div>

              <div className="fc-study-face">
                <span className="fc-study-face-label">正面问题</span>
                <p className="fc-study-question">{currentCard.front}</p>
                {currentCard.hint && (
                  <div className="fc-actions">
                    <button
                      type="button"
                      className="fc-btn fc-btn-sm"
                      onClick={() =>
                        setHintCardId(isCurrentHintVisible ? null : currentCard.id)
                      }
                    >
                      {isCurrentHintVisible ? '隐藏提示' : '查看提示'}
                    </button>
                  </div>
                )}
                {isCurrentHintVisible && currentCard.hint && (
                  <p className="fc-study-hint">提示：{currentCard.hint}</p>
                )}
              </div>

              {!isCurrentFlipped ? (
                <div className="fc-actions">
                  <button
                    type="button"
                    className="fc-btn fc-btn-primary"
                    disabled={isCorrupt}
                    onClick={() => setFlippedCardId(currentCard.id)}
                  >
                    显示答案并评分
                  </button>
                </div>
              ) : (
                <>
                  <div className="fc-study-face">
                    <span className="fc-study-face-label">背面答案</span>
                    <p className="fc-study-answer">{currentCard.back}</p>
                  </div>

                  <div className="fc-rating-grid" aria-label="SM-2 回忆评分">
                    {REVIEW_RATINGS.map((rating) => {
                      const preview = currentPreviews[rating];
                      return (
                        <button
                          key={rating}
                          type="button"
                          className={RATING_CLASS[rating]}
                          disabled={isCorrupt}
                          onClick={() => handleRateCard(rating)}
                        >
                          <strong>{preview.label}</strong>
                          <small>{preview.intervalText}</small>
                          <small>
                            {preview.nextReviewDate} · EF {preview.nextEaseFactor.toFixed(2)}
                          </small>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          ) : (
            <div className="fc-empty">
              <h3>{cards.length === 0 ? '还没有课程闪卡' : '当前范围今日复习已全部完成'}</h3>
              <p>
                {cards.length === 0
                  ? '可以先在「卡片管理」创建单张闪卡，或在「批量导入」一次粘贴多条 Q :: A / TSV。'
                  : summary.nextDueDate
                    ? `下次计划复习日期为 ${summary.nextDueDate}，也可以继续补充新知识点。`
                    : '所有卡片均已安排在后续日期。'}
              </p>
              <div className="fc-actions">
                <button
                  type="button"
                  className="fc-btn fc-btn-primary"
                  onClick={() => setActiveTab('manage')}
                >
                  新建闪卡
                </button>
                <button
                  type="button"
                  className="fc-btn"
                  onClick={() => setActiveTab('bulk')}
                >
                  批量粘贴导入
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {activeTab === 'manage' && (
        <>
          {summary.decks.length > 0 && (
            <section className="fc-panel" aria-label="按课程卡组掌握度">
              <div className="fc-section-head">
                <h2>课程卡组掌握度</h2>
                {effectiveFilterDeck && (
                  <button
                    type="button"
                    className="fc-btn fc-btn-sm"
                    onClick={() => setFilterDeck('')}
                  >
                    查看全部卡组
                  </button>
                )}
              </div>
              <div className="fc-deck-grid">
                {summary.decks.map((deck) => {
                  const selected = effectiveFilterDeck === deck.deck;
                  return (
                    <button
                      key={deck.deck}
                      type="button"
                      className="fc-deck-chip"
                      aria-pressed={selected}
                      onClick={() => setFilterDeck(selected ? '' : deck.deck)}
                    >
                      <div className="fc-deck-chip-head">
                        <strong>{deck.deck}</strong>
                        <span className="fc-pill">待复习 {deck.dueCount}</span>
                      </div>
                      <progress
                        className="fc-progress"
                        max={100}
                        value={deck.masteryRate}
                        aria-label={`${deck.deck} 掌握率 ${deck.masteryRate}%`}
                      />
                      <span className="fc-deck-chip-meta">
                        共 {deck.totalCards} 张 · 新 {deck.newCount} / 学 {deck.learningCount} / 熟{' '}
                        {deck.masteredCount} · 掌握 {deck.masteryRate}%
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          <section className="fc-panel" role="tabpanel" aria-label="新增或编辑闪卡">
            <div className="fc-section-head">
              <h2>{editingId ? '编辑闪卡' : '新建课程闪卡'}</h2>
              {editingId && (
                <button
                  type="button"
                  className="fc-btn fc-btn-sm"
                  onClick={() => {
                    setEditingId(null);
                    setForm(EMPTY_FORM);
                    setFormError(null);
                  }}
                >
                  取消编辑
                </button>
              )}
            </div>

            <form className="fc-form-grid" onSubmit={handleSaveCard}>
              <div className="fc-field">
                <label htmlFor="fc-form-deck">课程 / 卡组</label>
                <input
                  id="fc-form-deck"
                  className="fc-input"
                  list="fc-deck-suggestions"
                  placeholder="例如：线性代数 / 大学英语"
                  value={form.deck}
                  onChange={(event) => setForm({ ...form, deck: event.target.value })}
                />
                <datalist id="fc-deck-suggestions">
                  {deckNames.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </datalist>
              </div>

              <div className="fc-field">
                <label htmlFor="fc-form-category">知识分类</label>
                <select
                  id="fc-form-category"
                  className="fc-select"
                  value={form.category}
                  onChange={(event) =>
                    setForm({ ...form, category: event.target.value as FlashcardCategory })
                  }
                >
                  {FLASHCARD_CATEGORIES.map((category) => (
                    <option key={category} value={category}>
                      {category}
                    </option>
                  ))}
                </select>
              </div>

              <div className="fc-field">
                <label htmlFor="fc-form-tag">标签（可选）</label>
                <input
                  id="fc-form-tag"
                  className="fc-input"
                  placeholder="例如：第三章 / 高频考点"
                  value={form.tag}
                  onChange={(event) => setForm({ ...form, tag: event.target.value })}
                />
              </div>

              <div className="fc-field">
                <label htmlFor="fc-form-hint">记忆提示（可选）</label>
                <input
                  id="fc-form-hint"
                  className="fc-input"
                  placeholder="翻面前可按需展开的线索"
                  value={form.hint}
                  onChange={(event) => setForm({ ...form, hint: event.target.value })}
                />
              </div>

              <div className="fc-field fc-field-full">
                <label htmlFor="fc-form-front">正面问题</label>
                <textarea
                  id="fc-form-front"
                  className="fc-textarea"
                  placeholder="输入要回忆的定义、公式条件、词根或错题题干"
                  value={form.front}
                  onChange={(event) => setForm({ ...form, front: event.target.value })}
                />
              </div>

              <div className="fc-field fc-field-full">
                <label htmlFor="fc-form-back">背面答案</label>
                <textarea
                  id="fc-form-back"
                  className="fc-textarea"
                  placeholder="输入准确解答、推导要点或易错辨析"
                  value={form.back}
                  onChange={(event) => setForm({ ...form, back: event.target.value })}
                />
              </div>

              {formError && (
                <div className="fc-field fc-field-full">
                  <div className="fc-banner fc-banner-error" role="alert">
                    {formError}
                  </div>
                </div>
              )}

              <div className="fc-field fc-field-full">
                <div className="fc-actions">
                  <button type="submit" className="fc-btn fc-btn-primary" disabled={isCorrupt}>
                    {editingId ? '保存修改' : '添加闪卡'}
                  </button>
                  <button
                    type="button"
                    className="fc-btn"
                    onClick={() => {
                      setEditingId(null);
                      setForm(EMPTY_FORM);
                      setFormError(null);
                    }}
                  >
                    清空表单
                  </button>
                </div>
              </div>
            </form>
          </section>

          <section className="fc-panel" aria-label="闪卡列表筛选">
            <div className="fc-section-head">
              <h2>全部闪卡（匹配 {filteredCards.length} / {cards.length}）</h2>
            </div>

            <div className="fc-filter-bar">
              <select
                aria-label="按卡组筛选"
                className="fc-select"
                value={effectiveFilterDeck}
                onChange={(event) => setFilterDeck(event.target.value)}
              >
                <option value="">全部卡组</option>
                {deckNames.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>

              <select
                aria-label="按分类筛选"
                className="fc-select"
                value={filterCategory}
                onChange={(event) => setFilterCategory(event.target.value)}
              >
                <option value="all">全部分类</option>
                {FLASHCARD_CATEGORIES.map((category) => (
                  <option key={category} value={category}>
                    {category}
                  </option>
                ))}
              </select>

              <select
                aria-label="按掌握状态筛选"
                className="fc-select"
                value={filterMastery}
                onChange={(event) => setFilterMastery(event.target.value as MasteryFilter)}
              >
                <option value="all">全部状态</option>
                <option value="due">今日待复习</option>
                <option value="new">新卡</option>
                <option value="learning">学习中</option>
                <option value="mastered">已掌握</option>
              </select>

              <input
                aria-label="搜索闪卡关键词"
                className="fc-input"
                type="search"
                placeholder="搜索问题、答案、标签…"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
              />
            </div>

            {filteredCards.length === 0 ? (
              <div className="fc-empty">
                <h3>暂无符合条件的闪卡</h3>
                <p>可以调整筛选条件，或在上方表单中新建闪卡。</p>
              </div>
            ) : (
              <ul className="fc-card-list">
                {filteredCards.map((card) => {
                  const mastery = getCardMastery(card);
                  const isDue = card.nextReviewDate <= todayDate;
                  const confirmingDelete = pendingDeleteId === card.id;
                  return (
                    <li key={card.id} className="fc-card-item">
                      <div className="fc-card-item-head">
                        <div className="fc-card-badges">
                          <span className="fc-pill">{card.deck}</span>
                          <span className="fc-pill fc-pill-accent">{card.category}</span>
                          <span className={MASTERY_PILL_CLASS[mastery]}>
                            {MASTERY_LABELS[mastery]}
                          </span>
                          {isDue && <span className="fc-pill fc-pill-warning">待复习</span>}
                          {card.tag && <span className="fc-pill">#{card.tag}</span>}
                        </div>

                        <div className="fc-actions">
                          <button
                            type="button"
                            className="fc-btn fc-btn-sm"
                            disabled={isCorrupt}
                            onClick={() => handleStartEdit(card)}
                          >
                            编辑
                          </button>
                          {!confirmingDelete ? (
                            <button
                              type="button"
                              className="fc-btn fc-btn-danger fc-btn-sm"
                              disabled={isCorrupt}
                              onClick={() => setPendingDeleteId(card.id)}
                            >
                              删除
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="fc-btn fc-btn-danger fc-btn-sm"
                                onClick={() => handleConfirmDelete(card.id)}
                              >
                                确认删除
                              </button>
                              <button
                                type="button"
                                className="fc-btn fc-btn-sm"
                                onClick={() => setPendingDeleteId(null)}
                              >
                                取消
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      <p className="fc-card-q">Q：{card.front}</p>
                      <p className="fc-card-a">A：{card.back}</p>
                      {card.hint && <p className="fc-card-a">提示：{card.hint}</p>}

                      <div className="fc-card-foot">
                        <span>
                          下次复习：{card.nextReviewDate} · 间隔 {card.intervalDays} 天 · EF{' '}
                          {card.easeFactor.toFixed(2)}
                        </span>
                        <span>
                          连续 {card.repetitions} 次 · 累计复习 {card.reviewCount} 次 · 重来{' '}
                          {card.lapses} 次
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}

      {activeTab === 'bulk' && (
        <section className="fc-panel" role="tabpanel" aria-label="批量粘贴导入闪卡">
          <div className="fc-section-head">
            <div>
              <h2>批量粘贴导入（解析预览后手动确认）</h2>
              <p>
                每行一条，支持 Tab 分隔（TSV）或 <code>问题 :: 答案</code>，可选第 3 列提示与第 4
                列标签。粘贴后不会自动写入，请先点击「解析并预览」。
              </p>
            </div>
          </div>

          <div className="fc-form-grid">
            <div className="fc-field">
              <label htmlFor="fc-bulk-deck">目标课程 / 卡组</label>
              <input
                id="fc-bulk-deck"
                className="fc-input"
                list="fc-bulk-deck-suggestions"
                placeholder="例如：数据结构"
                value={bulkDeck}
                onChange={(event) => {
                  setBulkDeck(event.target.value);
                  setBulkPreview(null);
                }}
              />
              <datalist id="fc-bulk-deck-suggestions">
                {deckNames.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </datalist>
            </div>

            <div className="fc-field">
              <label htmlFor="fc-bulk-category">默认分类</label>
              <select
                id="fc-bulk-category"
                className="fc-select"
                value={bulkCategory}
                onChange={(event) => {
                  setBulkCategory(event.target.value as FlashcardCategory);
                  setBulkPreview(null);
                }}
              >
                {FLASHCARD_CATEGORIES.map((category) => (
                  <option key={category} value={category}>
                    {category}
                  </option>
                ))}
              </select>
            </div>

            <div className="fc-field fc-field-full">
              <label htmlFor="fc-bulk-input">粘贴文本（TSV 或 Q :: A）</label>
              <textarea
                id="fc-bulk-input"
                className="fc-textarea fc-textarea-mono"
                placeholder={
                  '欧拉公式 :: e^(iπ) + 1 = 0 :: 复变函数 :: 必考\n快速排序平均时间复杂度\tO(n log n)\t分治算法\t排序'
                }
                value={bulkRaw}
                onChange={(event) => {
                  setBulkRaw(event.target.value);
                  setBulkPreview(null);
                }}
              />
            </div>
          </div>

          <div className="fc-actions">
            <button type="button" className="fc-btn fc-btn-primary" onClick={handlePreviewBulk}>
              解析并预览
            </button>
            <button
              type="button"
              className="fc-btn"
              onClick={() => {
                setBulkRaw('');
                setBulkPreview(null);
              }}
            >
              清空输入
            </button>
          </div>

          {bulkPreview && (
            <div className="fc-panel" aria-label="批量解析结果预览">
              <div className="fc-section-head">
                <h3>导入前校验预览</h3>
                <div className="fc-card-badges">
                  <span className="fc-pill fc-pill-success">
                    有效 {bulkPreview.valid.length} 条
                  </span>
                  <span
                    className={
                      bulkPreview.errors.length > 0
                        ? 'fc-pill fc-pill-error'
                        : 'fc-pill'
                    }
                  >
                    错误 {bulkPreview.errors.length} 条
                  </span>
                  {bulkPreview.ignoredBlankLines > 0 && (
                    <span className="fc-pill">已忽略空行 {bulkPreview.ignoredBlankLines}</span>
                  )}
                </div>
              </div>

              {bulkPreview.errors.length > 0 && (
                <div className="fc-banner fc-banner-error" role="alert">
                  <strong>以下行存在格式或容量问题（不会导入）：</strong>
                  <ul className="fc-error-list">
                    {bulkPreview.errors.map((err, idx) => (
                      <li key={`${err.lineNumber}-${idx}`}>{err.message}</li>
                    ))}
                  </ul>
                </div>
              )}

              {bulkPreview.valid.length > 0 ? (
                <>
                  <table className="fc-preview-table">
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>问题</th>
                        <th>答案</th>
                        <th>提示 / 标签</th>
                      </tr>
                    </thead>
                    <tbody>
                      {bulkPreview.valid.map((item, idx) => (
                        <tr key={`${item.front}-${idx}`}>
                          <td>{idx + 1}</td>
                          <td>{item.front}</td>
                          <td>{item.back}</td>
                          <td>
                            {[item.hint, item.tag ? `#${item.tag}` : ''].filter(Boolean).join(' · ') ||
                              '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>

                  <div className="fc-actions">
                    <button
                      type="button"
                      className="fc-btn fc-btn-primary"
                      disabled={isCorrupt}
                      onClick={handleConfirmBulkImport}
                    >
                      确认导入 {bulkPreview.valid.length} 张闪卡
                    </button>
                    <button
                      type="button"
                      className="fc-btn"
                      onClick={() => setBulkPreview(null)}
                    >
                      取消预览
                    </button>
                  </div>
                </>
              ) : (
                <p className="fc-dash-foot">当前没有可导入的有效条目，请根据提示修正后重新解析。</p>
              )}
            </div>
          )}
        </section>
      )}

      {activeTab === 'backup' && (
        <section className="fc-panel" role="tabpanel" aria-label="Markdown 学习讲义与 JSON 备份">
          <div className="fc-section-head">
            <div>
              <h2>Markdown 学习讲义导出</h2>
              <p>导出的讲义不含内部 ID 与本机路径，可直接粘贴到笔记或复习提纲。</p>
            </div>
            <div className="fc-field">
              <label htmlFor="fc-export-deck">导出卡组</label>
              <select
                id="fc-export-deck"
                className="fc-select"
                value={effectiveExportDeck}
                onChange={(event) => setExportDeck(event.target.value)}
              >
                <option value="">全部卡组（{cards.length} 张）</option>
                {summary.decks.map((deck) => (
                  <option key={deck.deck} value={deck.deck}>
                    {deck.deck}（{deck.totalCards} 张）
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="fc-actions">
            <button
              type="button"
              className="fc-btn fc-btn-primary"
              onClick={() => {
                void handleCopyMarkdown();
              }}
            >
              复制 Markdown 学习讲义
            </button>
            <button
              type="button"
              className="fc-btn"
              onClick={() => setShowMarkdownFallback((prev) => !prev)}
            >
              {showMarkdownFallback ? '收起讲义文本框' : '查看 / 手动复制讲义'}
            </button>
          </div>

          {showMarkdownFallback && (
            <div className="fc-field">
              <label htmlFor="fc-markdown-readonly">Markdown 学习讲义（只读，可全选复制）</label>
              <textarea
                id="fc-markdown-readonly"
                className="fc-textarea fc-textarea-mono"
                readOnly
                value={markdownSheet}
              />
            </div>
          )}

          <hr className="fc-divider" />

          <div className="fc-section-head">
            <div>
              <h2>版本化 JSON 备份与导入</h2>
              <p>导入前必须先校验并预览摘要，确认后再覆盖当前本地记录。</p>
            </div>
          </div>

          <div className="fc-actions">
            <button type="button" className="fc-btn" onClick={handleDownloadJson}>
              下载 JSON 备份
            </button>
            <button
              type="button"
              className="fc-btn"
              onClick={() => {
                void handleCopyJson();
              }}
            >
              复制 JSON 备份
            </button>
            <button
              type="button"
              className="fc-btn"
              onClick={() => setShowJsonFallback((prev) => !prev)}
            >
              {showJsonFallback ? '收起 JSON 文本' : '查看 JSON 文本'}
            </button>
          </div>

          {showJsonFallback && (
            <div className="fc-field">
              <label htmlFor="fc-json-readonly">当前版本化 JSON 备份（只读）</label>
              <textarea
                id="fc-json-readonly"
                className="fc-textarea fc-textarea-mono"
                readOnly
                value={jsonBackup}
              />
            </div>
          )}

          <div className="fc-field">
            <label htmlFor="fc-import-file">从本地 JSON 文件载入（仅载入文本，不自动覆盖）</label>
            <input
              id="fc-import-file"
              className="fc-input"
              type="file"
              accept=".json,application/json"
              onChange={handleImportFileChange}
            />
          </div>

          <div className="fc-field">
            <label htmlFor="fc-import-json">或直接粘贴版本化 JSON 备份</label>
            <textarea
              id="fc-import-json"
              className="fc-textarea fc-textarea-mono"
              placeholder='{"format":"qishi-flashcards-backup","schemaVersion":1,"cards":[...]}'
              value={importRaw}
              onChange={(event) => {
                setImportRaw(event.target.value);
                setImportPreview(null);
                setImportError(null);
              }}
            />
          </div>

          {importError && (
            <div className="fc-banner fc-banner-error" role="alert">
              {importError}
            </div>
          )}

          <div className="fc-actions">
            <button type="button" className="fc-btn fc-btn-primary" onClick={handlePreviewJsonImport}>
              校验并预览导入
            </button>
            <button
              type="button"
              className="fc-btn"
              onClick={() => {
                setImportRaw('');
                setImportPreview(null);
                setImportError(null);
              }}
            >
              清空导入区
            </button>
          </div>

          {importPreview && (
            <section className="fc-banner fc-banner-info" aria-label="JSON 导入预览">
              <strong>
                校验通过：共 {importPreview.cardCount} 张闪卡 · {importPreview.deckCount} 个卡组 ·
                今日待复习 {importPreview.summary.dueCount} 张 · 掌握率{' '}
                {importPreview.summary.masteryRate}%
              </strong>
              <span>确认导入后将用上述数据替换当前本地闪卡记录。</span>
              <div className="fc-actions">
                <button
                  type="button"
                  className="fc-btn fc-btn-primary fc-btn-sm"
                  onClick={handleConfirmJsonImport}
                >
                  确认覆盖导入
                </button>
                <button
                  type="button"
                  className="fc-btn fc-btn-sm"
                  onClick={() => setImportPreview(null)}
                >
                  取消
                </button>
              </div>
            </section>
          )}

          <hr className="fc-divider" />

          <div className="fc-section-head">
            <div>
              <h3>危险操作：清空本地闪卡</h3>
              <p>清空前建议先导出 JSON 备份；执行需要二次确认。</p>
            </div>
            <div className="fc-actions">
              {!confirmResetStep ? (
                <button
                  type="button"
                  className="fc-btn fc-btn-danger"
                  disabled={cards.length === 0 && !isCorrupt}
                  onClick={() => setConfirmResetStep(true)}
                >
                  清空全部闪卡
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="fc-btn fc-btn-danger"
                    onClick={handleConfirmResetAll}
                  >
                    确认清空全部闪卡（不可撤销）
                  </button>
                  <button
                    type="button"
                    className="fc-btn"
                    onClick={() => setConfirmResetStep(false)}
                  >
                    取消
                  </button>
                </>
              )}
            </div>
          </div>
        </section>
      )}
    </main>
  );
}
