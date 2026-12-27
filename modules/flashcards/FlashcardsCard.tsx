import { useSyncExternalStore } from 'react';
import { getTodayBeijingDate, summarizeFlashcards } from './model';
import { flashcardsStore } from './store';
import './styles.css';

export function FlashcardsCard() {
  const snapshot = useSyncExternalStore(
    flashcardsStore.subscribe,
    flashcardsStore.getSnapshot,
    flashcardsStore.getServerSnapshot,
  );
  const todayDate = getTodayBeijingDate();
  const summary = summarizeFlashcards(snapshot.state.cards, todayDate);

  const badgeClass =
    snapshot.status === 'corrupt'
      ? 'fc-pill fc-pill-error'
      : summary.dueCount > 0
        ? 'fc-pill fc-pill-warning'
        : summary.totalCards > 0
          ? 'fc-pill fc-pill-success'
          : 'fc-pill';

  const badgeText =
    snapshot.status === 'corrupt'
      ? '数据待恢复'
      : summary.dueCount > 0
        ? `待复习 ${summary.dueCount} 张`
        : summary.totalCards > 0
          ? '今日已清零'
          : '暂未建卡';

  return (
    <section className="fc-dash-card" aria-label="课程闪卡摘要">
      <div className="fc-dash-head">
        <h3>课程闪卡 · SM-2</h3>
        <span className={badgeClass}>{badgeText}</span>
      </div>

      {snapshot.status === 'corrupt' && (
        <div className="fc-banner fc-banner-error" role="alert">
          <span>本地闪卡数据异常，已保留原始备份；请前往「闪卡」页查看并恢复。</span>
        </div>
      )}

      {snapshot.storageError && (
        <output className="fc-banner fc-banner-warning">
          <span>{snapshot.storageError}</span>
        </output>
      )}

      <div className="fc-dash-kpis">
        <div className="fc-dash-kpi">
          <span>今日待复习</span>
          <strong>{summary.dueCount}</strong>
        </div>
        <div className="fc-dash-kpi">
          <span>掌握率</span>
          <strong>{summary.masteryRate}%</strong>
        </div>
        <div className="fc-dash-kpi">
          <span>总卡片 / 卡组</span>
          <strong>
            {summary.totalCards} / {summary.decks.length}
          </strong>
        </div>
      </div>

      <progress
        className="fc-progress"
        max={100}
        value={summary.masteryRate}
        aria-label={`课程闪卡整体掌握率 ${summary.masteryRate}%`}
      />

      {summary.decks.length > 0 ? (
        <ul className="fc-dash-decks">
          {summary.decks.slice(0, 3).map((deck) => (
            <li key={deck.deck} className="fc-dash-deck-row">
              <strong>{deck.deck}</strong>
              <span>
                待复习 {deck.dueCount}/{deck.totalCards} · 掌握 {deck.masteryRate}%
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="fc-dash-foot">
          前往侧边栏「闪卡」新建或批量粘贴课程知识点，按 SM-2 间隔曲线安排复习。
        </p>
      )}

      {summary.totalCards > 0 && (
        <p className="fc-dash-foot">
          今日已复习 {summary.reviewedTodayCount} 张 · 新卡 {summary.newCount} · 学习中{' '}
          {summary.learningCount} · 已掌握 {summary.masteredCount}
          {summary.overdueCount > 0 ? ` · 逾期 ${summary.overdueCount} 张` : ''}
        </p>
      )}
    </section>
  );
}
