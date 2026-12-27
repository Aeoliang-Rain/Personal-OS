export type ReviewPlanSourceLike = 'snapshot' | 'reconstructed';

export interface ReviewFactsLike {
  readonly date?: string;
  readonly scheduledBlocks: number;
  readonly completedBlocks: number;
  readonly addedBlocks: number;
  readonly planSource: ReviewPlanSourceLike;
  readonly capturedAt?: string | null;
  readonly confirmedTasks: number;
  readonly focusSeconds: number;
  readonly missingExecutionData: number;
}

export interface ReviewRecordLike {
  readonly id?: string;
  readonly date: string;
  readonly version: number;
  readonly facts: ReviewFactsLike;
  readonly narrative: string;
  readonly createdAt?: string;
}

export interface ReviewDigestOptions {
  readonly latestPerDayOnly?: boolean;
}

export interface ReviewDigestTotals {
  readonly days: number;
  readonly records: number;
  readonly snapshotDays: number;
  readonly reconstructedDays: number;
  readonly scheduledBlocks: number;
  readonly completedBlocks: number;
  readonly addedBlocks: number;
  readonly confirmedTasks: number;
  readonly focusSeconds: number;
  readonly focusMinutes: number;
  readonly missingExecutionData: number;
}

function nonNegativeInt(value: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

function focusMinutesFromSeconds(seconds: number): number {
  return Math.floor(nonNegativeInt(seconds) / 60);
}

function normalizeNarrative(narrative: string): string {
  const cleaned = typeof narrative === 'string' ? narrative.replace(/\r\n?/g, '\n').trim() : '';
  return cleaned || '仅保存事实统计，暂无文字复盘。';
}

function describePlanSource(facts: ReviewFactsLike): string {
  if (facts.planSource === 'snapshot') {
    const captured = typeof facts.capturedAt === 'string' && facts.capturedAt.trim() ? `（快照时间：${facts.capturedAt.trim()}）` : '';
    return `首次计划快照（snapshot）${captured}`;
  }
  return '当前日程重建（reconstructed）—— 缺少当天首次计划快照，计划统计由当前日程重建';
}

function assertReviewRecord(review: ReviewRecordLike): void {
  if (!review || typeof review !== 'object' || !review.facts || typeof review.facts !== 'object') {
    throw new TypeError('复盘记录缺少必要字段');
  }
  if (typeof review.date !== 'string' || !review.date.trim()) {
    throw new TypeError('复盘记录缺少有效日期');
  }
}

function compareReviewOrder(left: ReviewRecordLike, right: ReviewRecordLike): number {
  const byDate = left.date.localeCompare(right.date);
  if (byDate !== 0) return byDate;
  const byVersion = nonNegativeInt(left.version) - nonNegativeInt(right.version);
  if (byVersion !== 0) return byVersion;
  return (left.createdAt ?? '').localeCompare(right.createdAt ?? '');
}

function isNewerSameDayVersion(candidate: ReviewRecordLike, current: ReviewRecordLike): boolean {
  const candidateVersion = nonNegativeInt(candidate.version);
  const currentVersion = nonNegativeInt(current.version);
  if (candidateVersion !== currentVersion) return candidateVersion > currentVersion;
  return (candidate.createdAt ?? '').localeCompare(current.createdAt ?? '') >= 0;
}

function latestByDate(reviews: readonly ReviewRecordLike[]): ReviewRecordLike[] {
  const byDate = new Map<string, ReviewRecordLike>();
  for (const review of reviews) {
    assertReviewRecord(review);
    const existing = byDate.get(review.date);
    if (!existing || isNewerSameDayVersion(review, existing)) {
      byDate.set(review.date, review);
    }
  }
  return [...byDate.values()].sort(compareReviewOrder);
}

export function selectReviewsForDigest(
  reviews: readonly ReviewRecordLike[],
  options: ReviewDigestOptions = {},
): ReviewRecordLike[] {
  const latestPerDayOnly = options.latestPerDayOnly ?? true;
  if (!Array.isArray(reviews)) throw new TypeError('复盘列表必须为数组');
  if (reviews.length === 0) return [];
  if (latestPerDayOnly) return latestByDate(reviews);
  for (const review of reviews) assertReviewRecord(review);
  return [...reviews].sort(compareReviewOrder);
}

export function computeDigestTotals(
  selectedReviews: readonly ReviewRecordLike[],
  latestDailyReviews: readonly ReviewRecordLike[],
): ReviewDigestTotals {
  let snapshotDays = 0;
  let reconstructedDays = 0;
  let scheduledBlocks = 0;
  let completedBlocks = 0;
  let addedBlocks = 0;
  let confirmedTasks = 0;
  let focusSeconds = 0;
  let missingExecutionData = 0;

  for (const review of latestDailyReviews) {
    const facts = review.facts;
    if (facts.planSource === 'snapshot') snapshotDays += 1;
    else reconstructedDays += 1;
    scheduledBlocks += nonNegativeInt(facts.scheduledBlocks);
    completedBlocks += nonNegativeInt(facts.completedBlocks);
    addedBlocks += nonNegativeInt(facts.addedBlocks);
    confirmedTasks += nonNegativeInt(facts.confirmedTasks);
    focusSeconds += nonNegativeInt(facts.focusSeconds);
    missingExecutionData += nonNegativeInt(facts.missingExecutionData);
  }

  return {
    days: latestDailyReviews.length,
    records: selectedReviews.length,
    snapshotDays,
    reconstructedDays,
    scheduledBlocks,
    completedBlocks,
    addedBlocks,
    confirmedTasks,
    focusSeconds,
    focusMinutes: focusMinutesFromSeconds(focusSeconds),
    missingExecutionData,
  };
}

function formatReviewSectionBody(review: ReviewRecordLike): string[] {
  const { facts } = review;
  const scheduled = nonNegativeInt(facts.scheduledBlocks);
  const completed = nonNegativeInt(facts.completedBlocks);
  const added = nonNegativeInt(facts.addedBlocks);
  const confirmedTasks = nonNegativeInt(facts.confirmedTasks);
  const focusMinutes = focusMinutesFromSeconds(facts.focusSeconds);
  const missing = nonNegativeInt(facts.missingExecutionData);

  const lines: string[] = [
    `- 复盘版本：第 ${nonNegativeInt(review.version)} 版`,
    `- 计划来源：${describePlanSource(facts)}`,
  ];
  if (typeof review.createdAt === 'string' && review.createdAt.trim()) {
    lines.push(`- 生成时间：${review.createdAt.trim()}`);
  }
  lines.push(
    `- 计划时间块：${scheduled} 项`,
    `- 标记完成时间块：${completed} 项`,
    `- 快照后新增时间块：${added} 项`,
    `- 已确认完成任务：${confirmedTasks} 项`,
    `- 实际专注时长：${focusMinutes} 分钟`,
    `- 缺少执行记录：${missing} 项`,
  );
  if (missing > 0) {
    lines.push(
      '',
      `> 注意：有 ${missing} 项已标记完成的日程缺少执行记录，不能据此推断实际投入时长。`,
    );
  }
  lines.push('', '### 复盘正文', '', normalizeNarrative(review.narrative));
  return lines;
}

export function formatReviewMarkdown(review: ReviewRecordLike): string {
  assertReviewRecord(review);
  const lines: string[] = [`# 每日复盘 · ${review.date}`, '', ...formatReviewSectionBody(review)];
  return lines.join('\n');
}

export function formatReviewsDigestMarkdown(
  reviews: readonly ReviewRecordLike[],
  options: ReviewDigestOptions = {},
): string {
  const latestPerDayOnly = options.latestPerDayOnly ?? true;
  const selected = selectReviewsForDigest(reviews, { latestPerDayOnly });
  if (selected.length === 0) {
    return ['# 多日复盘汇总', '', '暂无可导出的每日复盘记录。'].join('\n');
  }

  const latestDaily = latestPerDayOnly ? selected : latestByDate(selected);
  const totals = computeDigestTotals(selected, latestDaily);
  const firstDate = selected[0].date;
  const lastDate = selected[selected.length - 1].date;
  const rangeLabel = firstDate === lastDate ? firstDate : `${firstDate} 至 ${lastDate}`;
  const modeLabel = latestPerDayOnly
    ? '每日仅保留最新版本'
    : '保留全部历史版本（周期合计按每日最新版本去重统计，避免重复计算）';

  const lines: string[] = [
    `# 多日复盘汇总（${rangeLabel}）`,
    '',
    `- 统计范围：${rangeLabel}（共 ${totals.days} 天，${totals.records} 条记录；${modeLabel}）`,
    `- 计划来源分布：首次计划快照（snapshot）${totals.snapshotDays} 天，当前日程重建（reconstructed）${totals.reconstructedDays} 天`,
    '',
    '## 周期合计',
    '',
    `- 计划时间块合计：${totals.scheduledBlocks} 项`,
    `- 标记完成时间块合计：${totals.completedBlocks} 项`,
    `- 快照后新增时间块合计：${totals.addedBlocks} 项`,
    `- 已确认完成任务合计：${totals.confirmedTasks} 项`,
    `- 实际专注时长合计：${totals.focusMinutes} 分钟`,
    `- 缺少执行记录合计：${totals.missingExecutionData} 项`,
  ];

  if (totals.missingExecutionData > 0) {
    lines.push(
      '',
      `> 注意：汇总周期内共有 ${totals.missingExecutionData} 项已标记完成的日程缺少执行记录，不能据此推断实际投入时长。`,
    );
  }

  for (const review of selected) {
    lines.push(
      '',
      '---',
      '',
      `## ${review.date} · 第 ${nonNegativeInt(review.version)} 版`,
      '',
      ...formatReviewSectionBody(review),
    );
  }

  return lines.join('\n');
}
