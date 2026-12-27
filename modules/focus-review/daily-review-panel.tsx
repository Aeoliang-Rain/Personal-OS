'use client';

import { useEffect, useRef, useState } from 'react';
import { requestAiJson } from '../../shared/ai-provider/ai-json';
import type { DailyReviewFacts, DailyReviewRecord } from '@/lib/personal-os-model';
import { Button } from '@/components/ui/button';
import { formatReviewMarkdown, formatReviewsDigestMarkdown } from './review-export';

type Facts = DailyReviewFacts;
type Review = DailyReviewRecord;
type DesktopReview = Pick<NonNullable<Window['qishiDesktop']>, 'previewDailyReview' | 'generateDailyReview' | 'listDailyReviews'>;

interface ExportPreviewState {
  title: string;
  markdown: string;
  clipboardFailed: boolean;
}

function selectCurrentReview(reviews: readonly Review[], date: string): Review | null {
  let matched: Review | null = null;
  for (const review of reviews) {
    if (review.date !== date) continue;
    if (!matched || review.version > matched.version) matched = review;
  }
  return matched ?? reviews[0] ?? null;
}

export function DailyReviewPanel({
  today,
  desktop,
  ai,
}: {
  today: string;
  desktop?: DesktopReview;
  ai?: { endpoint: string; apiKey: string; model: string };
}) {
  const [date, setDate] = useState(today);
  const [facts, setFacts] = useState<Facts | null>(null);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [latestPerDayOnly, setLatestPerDayOnly] = useState(true);
  const [exportPreview, setExportPreview] = useState<ExportPreviewState | null>(null);
  const previewTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!desktop) return;
    void desktop
      .listDailyReviews()
      .then(setReviews)
      .catch((error: unknown) => setMessage(error instanceof Error ? error.message : '读取复盘失败'));
  }, [desktop]);

  const currentReview = selectCurrentReview(reviews, date);

  const exportMarkdown = async (title: string, markdown: string) => {
    let copied = false;
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(markdown);
        copied = true;
      } catch {
        copied = false;
      }
    }
    setExportPreview({ title, markdown, clipboardFailed: !copied });
    setMessage(
      copied
        ? `已复制「${title}」到剪贴板，也可在下方只读预览区核对。`
        : `剪贴板写入失败或不可用，请在下方只读预览区手动复制「${title}」。`,
    );
  };

  const generate = async () => {
    if (!desktop || busy) return;
    setBusy(true);
    setMessage('');
    try {
      const snapshot = await desktop.previewDailyReview(date);
      setFacts(snapshot);
      let narrative = `计划时间块 ${snapshot.scheduledBlocks} 项，已标记完成 ${snapshot.completedBlocks} 项；有记录的专注时长 ${Math.floor(snapshot.focusSeconds / 60)} 分钟。`;
      if (snapshot.missingExecutionData) {
        narrative += ` ${snapshot.missingExecutionData} 项已标记完成的日程缺少执行记录，不能据此推断实际投入。`;
      }
      if (snapshot.planSource === 'reconstructed') {
        narrative += ' 这一天缺少原始计划快照，计划数根据当前日程重建。';
      }
      if (ai?.endpoint) {
        try {
          const raw = await requestAiJson(
            ai,
            `你是个人日程复盘助理。只根据以下事实输出 JSON：{"narrative":"不超过180字的今日复盘"}。不要推断未记录的活动，不要虚构完成时间或原因。数据：${JSON.stringify(snapshot)}`,
          );
          const parsed: unknown = JSON.parse(raw);
          const text = (parsed as { narrative?: unknown })?.narrative;
          if (typeof text === 'string' && text.trim() && text.length <= 300) narrative = text.trim();
        } catch {
          setMessage('AI 暂不可用，已使用本地事实摘要。');
        }
      }
      const review = await desktop.generateDailyReview(date, narrative);
      setReviews((current) => [review, ...current]);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '复盘生成失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="daily-review-panel" aria-label="每日复盘">
      <div className="daily-review-heading">
        <div>
          <small>Personal OS · 执行事实</small>
          <h2>每日复盘</h2>
          <p>统计来自已保存的任务、日程和专注记录。缺少执行记录的安排会单独标明。</p>
        </div>
        <label>
          复盘日期{' '}
          <input
            aria-label="复盘日期"
            type="date"
            value={date}
            max={today}
            onChange={(event) => setDate(event.target.value)}
          />
        </label>
      </div>

      <div className="daily-review-actions">
        <Button type="button" onClick={() => void generate()} disabled={!desktop || busy}>
          {busy ? '正在生成…' : '生成今日复盘'}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={!currentReview}
          onClick={() => {
            if (!currentReview) return;
            void exportMarkdown(
              `${currentReview.date} 第 ${currentReview.version} 版复盘`,
              formatReviewMarkdown(currentReview),
            );
          }}
        >
          导出当前复盘 Markdown
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={reviews.length === 0}
          onClick={() =>
            void exportMarkdown('多日复盘汇总', formatReviewsDigestMarkdown(reviews, { latestPerDayOnly }))
          }
        >
          导出多日复盘汇总
        </Button>
        <label className="daily-review-export-option">
          <input
            type="checkbox"
            checked={latestPerDayOnly}
            onChange={(event) => setLatestPerDayOnly(event.target.checked)}
          />
          汇总仅保留每日最新版本
        </label>
      </div>

      {!desktop && <p>桌面版启用 SQLite 后可生成复盘。</p>}
      {message && <output>{message}</output>}

      {exportPreview && (
        <div className="daily-review-export-preview" aria-label="Markdown 导出预览区">
          <header>
            <strong>{exportPreview.title} · Markdown 预览</strong>
            <div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  previewTextareaRef.current?.focus();
                  previewTextareaRef.current?.select();
                }}
              >
                全选内容
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void exportMarkdown(exportPreview.title, exportPreview.markdown)}
              >
                重新复制
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setExportPreview(null)}>
                关闭预览
              </Button>
            </div>
          </header>
          {exportPreview.clipboardFailed && (
            <small>剪贴板写入未成功，请点击「全选内容」后手动复制下方只读 Markdown 文本。</small>
          )}
          <textarea
            ref={previewTextareaRef}
            readOnly
            aria-label="Markdown 导出预览"
            value={exportPreview.markdown}
          />
        </div>
      )}

      {facts && (
        <div className="daily-review-stats">
          <div>
            <b>{facts.scheduledBlocks}</b>
            <span>计划时间块</span>
          </div>
          <div>
            <b>{facts.completedBlocks}</b>
            <span>标记完成</span>
          </div>
          <div>
            <b>{Math.floor(facts.focusSeconds / 60)}</b>
            <span>已记录专注分钟</span>
          </div>
          <div>
            <b>{facts.missingExecutionData}</b>
            <span>缺少执行记录</span>
          </div>
        </div>
      )}

      {facts && (
        <p>
          {facts.planSource === 'snapshot'
            ? '计划统计依据当天首次打开时保存的快照。'
            : '缺少当天计划快照，计划统计由当前记录重建。'}
          {facts.addedBlocks > 0 ? ` 快照后新增 ${facts.addedBlocks} 项。` : ''}
        </p>
      )}

      <div className="daily-review-history">
        {reviews.map((review) => (
          <article key={review.id}>
            <header>
              <small>
                {review.date} · 第 {review.version} 版
              </small>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-label={`导出 ${review.date} 第 ${review.version} 版 Markdown`}
                onClick={() =>
                  void exportMarkdown(
                    `${review.date} 第 ${review.version} 版复盘`,
                    formatReviewMarkdown(review),
                  )
                }
              >
                导出 Markdown
              </Button>
            </header>
            <p>{review.narrative || '仅保存事实统计'}</p>
            <span>
              专注 {Math.floor(review.facts.focusSeconds / 60)} 分钟 · 已标记完成 {review.facts.completedBlocks}/
              {review.facts.scheduledBlocks} 项
            </span>
          </article>
        ))}
      </div>
    </section>
  );
}
