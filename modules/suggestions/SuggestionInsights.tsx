'use client';
import { useId, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  blockingReasonLabels,
  formatRatePercent,
  formatSuggestionInsightsMarkdown,
  summarizeSuggestionInsights,
} from './insights';
import type { SuggestionCapacityMetric } from './insights';
import type { SuggestionSnapshot } from './types';

export type SuggestionInsightsProps = Readonly<{
  snapshot: SuggestionSnapshot;
  now?: string;
  defaultExpanded?: boolean;
  defaultShowMarkdown?: boolean;
}>;

function capacityBadgeLabel(metric: SuggestionCapacityMetric): string | null {
  if (metric.reached) return '已达上限';
  if (metric.warning) return '接近上限';
  return null;
}

function capacityMeterClass(metric: SuggestionCapacityMetric): string {
  if (metric.reached) return 'suggestion-insights-progress is-reached';
  if (metric.warning) return 'suggestion-insights-progress is-warning';
  return 'suggestion-insights-progress';
}

/** Read-only collapsible analytics and cooldown diagnostic panel for SuggestionCenter. */
export function SuggestionInsights({
  snapshot,
  now,
  defaultExpanded = false,
  defaultShowMarkdown = false,
}: SuggestionInsightsProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [showMarkdown, setShowMarkdown] = useState(defaultShowMarkdown);
  const [copyFeedback, setCopyFeedback] = useState<'idle' | 'copied' | 'fallback'>('idle');
  const panelId = useId();
  const markdownId = useId();

  const insights = useMemo(() => summarizeSuggestionInsights(snapshot, now), [snapshot, now]);
  const markdown = useMemo(() => formatSuggestionInsightsMarkdown(insights), [insights]);

  async function copyMarkdownSummary() {
    if (
      typeof navigator !== 'undefined'
      && navigator.clipboard
      && typeof navigator.clipboard.writeText === 'function'
    ) {
      try {
        await navigator.clipboard.writeText(markdown);
        setCopyFeedback('copied');
        return;
      } catch {
        // Fall through to read-only textarea fallback.
      }
    }
    setCopyFeedback('fallback');
    setShowMarkdown(true);
  }

  const suggestionsBadge = capacityBadgeLabel(insights.capacity.suggestions);
  const ledgerBadge = capacityBadgeLabel(insights.capacity.ledger);

  return (
    <section className="suggestion-insights" aria-label="周期复盘与拦截诊断">
      <div className="suggestion-insights-header">
        <button
          type="button"
          className="suggestion-insights-toggle"
          aria-expanded={expanded}
          aria-controls={panelId}
          onClick={() => setExpanded(current => !current)}
        >
          <span className="suggestion-insights-title-group">
            <strong>周期复盘与冷却诊断</strong>
            <span className="suggestion-insights-summary-pills">
              <span className="suggestion-insights-pill">建议 {insights.totalSuggestions} 条</span>
              <span className="suggestion-insights-pill">冷却中 {insights.activeCooldowns.length}</span>
              <span className="suggestion-insights-pill">稍后队列 {insights.upcomingSnoozed.length}</span>
              {insights.capacity.hasWarning && (
                <span className="suggestion-insights-pill is-warning">容量预警</span>
              )}
            </span>
          </span>
          <span className="suggestion-insights-toggle-hint">{expanded ? '收起诊断' : '展开诊断'}</span>
        </button>
      </div>

      {expanded && (
        <div id={panelId} className="suggestion-insights-body">
          <div className="suggestion-insights-meta">
            <span>统计时间（北京时间）：{insights.evaluatedAtBeijing}</span>
            <span>
              冷却时长：{insights.policy.cooldownMinutes} 分钟 · 去重台账：{insights.totalLedgerEntries} 条
              {insights.deletedLedgerCount > 0 ? `（含已删除 ${insights.deletedLedgerCount} 条）` : ''}
            </span>
          </div>

          {insights.policy.blockingReasons.length > 0 && (
            <div className="suggestion-insights-blockers" aria-label="当前拦截提示">
              <h4>当前拦截说明</h4>
              <ul>
                {insights.policy.blockingReasons.map(reason => (
                  <li key={reason}>{blockingReasonLabels[reason]}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="suggestion-insights-section">
            <h4>状态分布与响应率</h4>
            <div className="suggestion-insights-metrics">
              <div className="suggestion-insights-metric">
                <span>有效行动率</span>
                <strong>{formatRatePercent(insights.rates.actionabilityRate)}</strong>
                <small>已开始处理 + 稍后</small>
              </div>
              <div className="suggestion-insights-metric">
                <span>采纳率</span>
                <strong>{formatRatePercent(insights.rates.acceptanceRate)}</strong>
                <small>已开始处理 {insights.statusCounts.accepted} 条</small>
              </div>
              <div className="suggestion-insights-metric">
                <span>忽略率</span>
                <strong>{formatRatePercent(insights.rates.dismissalRate)}</strong>
                <small>已忽略 {insights.statusCounts.dismissed} 条</small>
              </div>
              <div className="suggestion-insights-metric">
                <span>稍后率</span>
                <strong>{formatRatePercent(insights.rates.snoozeRate)}</strong>
                <small>稍后处理 {insights.statusCounts.snoozed} 条</small>
              </div>
            </div>

            <div className="suggestion-insights-status-strip">
              <span>待处理数：{insights.statusCounts.new}（当前可见 {insights.actionablePendingCount}）</span>
              <span>已开始处理数：{insights.statusCounts.accepted}</span>
              <span>稍后处理数：{insights.statusCounts.snoozed}</span>
              <span>已忽略数：{insights.statusCounts.dismissed}</span>
              <span>已失效数：{insights.statusCounts.expired}</span>
            </div>

            <div className="suggestion-insights-scenarios">
              {insights.scenarioBreakdown.map(row => (
                <div className="suggestion-insights-scenario-row" key={row.type}>
                  <span className="suggestion-insights-scenario-name">
                    <strong>{row.label}</strong>
                    <span className={`suggestion-insights-tag ${row.enabled ? 'is-active' : ''}`}>
                      {row.enabled ? '生效中' : row.scenarioEnabled ? '总开关关闭' : '未开启'}
                    </span>
                  </span>
                  <span className="suggestion-insights-scenario-counts">
                    共 {row.total} 条 · 冷却中 {row.activeCooldownCount} 项
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="suggestion-insights-section">
            <h4>存储容量使用</h4>
            <div className="suggestion-insights-capacity-grid">
              <div className="suggestion-insights-capacity-item">
                <div className="suggestion-insights-capacity-head">
                  <span>建议记录</span>
                  <span className="suggestion-insights-capacity-value">
                    {insights.capacity.suggestions.used} / {insights.capacity.suggestions.limit}（
                    {insights.capacity.suggestions.percent}%）
                    {suggestionsBadge && (
                      <span
                        className={`suggestion-insights-badge ${
                          insights.capacity.suggestions.reached ? 'is-reached' : 'is-warning'
                        }`}
                      >
                        {suggestionsBadge}
                      </span>
                    )}
                  </span>
                </div>
                <progress
                  className={capacityMeterClass(insights.capacity.suggestions)}
                  value={insights.capacity.suggestions.used}
                  max={insights.capacity.suggestions.limit}
                  aria-label="建议记录容量"
                />
              </div>

              <div className="suggestion-insights-capacity-item">
                <div className="suggestion-insights-capacity-head">
                  <span>去重台账</span>
                  <span className="suggestion-insights-capacity-value">
                    {insights.capacity.ledger.used} / {insights.capacity.ledger.limit}（
                    {insights.capacity.ledger.percent}%）
                    {ledgerBadge && (
                      <span
                        className={`suggestion-insights-badge ${
                          insights.capacity.ledger.reached ? 'is-reached' : 'is-warning'
                        }`}
                      >
                        {ledgerBadge}
                      </span>
                    )}
                  </span>
                </div>
                <progress
                  className={capacityMeterClass(insights.capacity.ledger)}
                  value={insights.capacity.ledger.used}
                  max={insights.capacity.ledger.limit}
                  aria-label="去重台账容量"
                />
              </div>
            </div>
          </div>

          <div className="suggestion-insights-section">
            <h4>冷却中主题（{insights.activeCooldowns.length}）</h4>
            <p className="proactive-muted">同主题在冷却期内不会重复生成或恢复建议，避免打扰。</p>
            {insights.activeCooldowns.length === 0 ? (
              <p className="suggestion-insights-empty">当前没有处于冷却期的主题。</p>
            ) : (
              <div className="suggestion-insights-table-wrap">
                <table className="suggestion-insights-table">
                  <thead>
                    <tr>
                      <th scope="col">场景</th>
                      <th scope="col">主题</th>
                      <th scope="col">剩余冷却</th>
                      <th scope="col">可重试时间（北京时间）</th>
                    </tr>
                  </thead>
                  <tbody>
                    {insights.activeCooldowns.map(item => (
                      <tr key={`${item.type}:${item.topicKey}`}>
                        <td>{item.typeLabel}</td>
                        <td>{item.topicLabel}</td>
                        <td>剩余 {item.remainingMinutes} 分钟</td>
                        <td>{item.retryAtBeijing}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="suggestion-insights-section">
            <h4>稍后提醒待唤醒队列（{insights.upcomingSnoozed.length}）</h4>
            {insights.upcomingSnoozed.length === 0 ? (
              <p className="suggestion-insights-empty">当前没有待唤醒的稍后提醒建议。</p>
            ) : (
              <ul className="suggestion-insights-queue">
                {insights.upcomingSnoozed.map((item, index) => (
                  <li className="suggestion-insights-queue-item" key={`${item.type}-${item.snoozedUntil}-${index}`}>
                    <div className="suggestion-insights-queue-main">
                      <span className="suggestion-insights-tag">{item.typeLabel}</span>
                      <strong>{item.title}</strong>
                    </div>
                    <div className="suggestion-insights-queue-meta">
                      <span>计划唤醒：{item.snoozedUntilBeijing}（北京时间）</span>
                      <span>
                        {item.readyToReload
                          ? '已到时，可点击「重新载入」恢复'
                          : item.dueNow
                            ? '已到稍后时间，暂不满足恢复条件'
                            : `距今约 ${item.minutesUntilWakeup} 分钟`}
                      </span>
                      <span>有效至：{item.expiresAtBeijing}</span>
                      {item.blockedByCooldown && item.cooldownRetryAtBeijing && (
                        <span className="suggestion-insights-cooldown-note">
                          {item.cannotResumeBeforeExpiry
                            ? `冷却至 ${item.cooldownRetryAtBeijing}（晚于到期时间，可能无法恢复）`
                            : `需等待冷却结束（${item.cooldownRetryAtBeijing}）`}
                        </span>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="suggestion-insights-footer">
            <div className="proactive-actions">
              <Button type="button" variant="outline" size="sm" onClick={() => void copyMarkdownSummary()}>
                复制建议诊断摘要 (Markdown)
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setShowMarkdown(current => !current)}
              >
                {showMarkdown ? '隐藏摘要文本' : '查看摘要文本'}
              </Button>
            </div>
            {copyFeedback === 'copied' && (
              <div className="suggestion-insights-feedback is-success" aria-live="polite">
                已复制无 ID 诊断摘要到剪贴板。
              </div>
            )}
            {copyFeedback === 'fallback' && (
              <div className="suggestion-insights-feedback is-warning" aria-live="polite">
                当前环境无法直接写入剪贴板，已展开只读文本框供手动复制。
              </div>
            )}
            {showMarkdown && (
              <div className="suggestion-insights-markdown-box">
                <label htmlFor={markdownId}>建议诊断摘要（只读 Markdown）</label>
                <textarea
                  id={markdownId}
                  className="suggestion-insights-textarea"
                  readOnly
                  rows={8}
                  value={markdown}
                />
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
