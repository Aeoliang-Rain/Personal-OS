import { checkTopicCooldown } from './suggestion-policy';
import { MAX_SUGGESTIONS, MAX_SUGGESTION_LEDGER } from './suggestion-validation';
import {
  displaySuggestionStatus,
  suggestionStatusLabels,
  suggestionTypeLabels,
} from './experience/experience-presentation';
import type {
  Suggestion,
  SuggestionLedgerEntry,
  SuggestionSnapshot,
  SuggestionStatus,
  SuggestionType,
} from './types';

export const SUGGESTION_CAPACITY_WARNING_PERCENT = 80;

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const SUGGESTION_TYPES: readonly SuggestionType[] = Object.freeze([
  'task_risk',
  'daily_planning',
  'goal_review',
]);

export type SuggestionStatusCounts = Readonly<Record<SuggestionStatus, number>>;

export type SuggestionScenarioBreakdown = Readonly<{
  type: SuggestionType;
  label: string;
  enabled: boolean;
  scenarioEnabled: boolean;
  total: number;
  counts: SuggestionStatusCounts;
  activeCooldownCount: number;
}>;

export type SuggestionRates = Readonly<{
  actionabilityRate: number;
  acceptanceRate: number;
  dismissalRate: number;
  snoozeRate: number;
  responseRate: number;
  decidedAcceptanceRate: number;
  decidedCount: number;
}>;

export type SuggestionCapacityMetric = Readonly<{
  used: number;
  limit: number;
  ratio: number;
  percent: number;
  warning: boolean;
  reached: boolean;
}>;

export type SuggestionCapacitySummary = Readonly<{
  suggestions: SuggestionCapacityMetric;
  ledger: SuggestionCapacityMetric;
  warningThresholdPercent: number;
  hasWarning: boolean;
  isFull: boolean;
}>;

export type SuggestionPolicyBlockingReason =
  | 'global_disabled'
  | 'no_scenarios_enabled'
  | 'clock_rollback'
  | 'capacity_full';

export type SuggestionPolicyDiagnostic = Readonly<{
  enabled: boolean;
  cooldownMinutes: number;
  scenarios: Readonly<Record<SuggestionType, boolean>>;
  enabledScenarioLabels: readonly string[];
  clockRollbackDetected: boolean;
  blockingReasons: readonly SuggestionPolicyBlockingReason[];
}>;

export type ActiveTopicCooldown = Readonly<{
  type: SuggestionType;
  typeLabel: string;
  topicKey: string;
  topicLabel: string;
  lastActivityAt: string;
  lastActivityAtBeijing: string;
  retryAt: string;
  retryAtBeijing: string;
  remainingMinutes: number;
  latestStatus: SuggestionStatus;
  latestStatusLabel: string;
  fromDeletedRecord: boolean;
}>;

export type UpcomingSnoozedSuggestion = Readonly<{
  type: SuggestionType;
  typeLabel: string;
  title: string;
  snoozedUntil: string;
  snoozedUntilBeijing: string;
  expiresAt: string;
  expiresAtBeijing: string;
  minutesUntilWakeup: number;
  dueNow: boolean;
  readyToReload: boolean;
  blockedByCooldown: boolean;
  cooldownRetryAt: string | null;
  cooldownRetryAtBeijing: string | null;
  cannotResumeBeforeExpiry: boolean;
}>;

export type SuggestionInsights = Readonly<{
  evaluatedAt: string;
  evaluatedAtBeijing: string;
  totalSuggestions: number;
  totalLedgerEntries: number;
  deletedLedgerCount: number;
  actionablePendingCount: number;
  hiddenPendingCount: number;
  statusCounts: SuggestionStatusCounts;
  scenarioBreakdown: readonly SuggestionScenarioBreakdown[];
  rates: SuggestionRates;
  capacity: SuggestionCapacitySummary;
  policy: SuggestionPolicyDiagnostic;
  activeCooldowns: readonly ActiveTopicCooldown[];
  upcomingSnoozed: readonly UpcomingSnoozedSuggestion[];
}>;

export const blockingReasonLabels: Readonly<Record<SuggestionPolicyBlockingReason, string>> = Object.freeze({
  global_disabled: '主动辅助总开关已关闭，当前不会执行新检查或展示待处理建议。',
  no_scenarios_enabled: '未开启任何主动辅助场景开关，检查将直接跳过。',
  clock_rollback: '当前系统时间早于最近一次记录时间，检查与展示已暂停保护。',
  capacity_full: '建议或去重台账容量已达上限，新建议创建会被拦截。',
});

export function formatBeijingDateTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  const shifted = new Date(ms + BEIJING_OFFSET_MS).toISOString();
  return `${shifted.slice(0, 10)} ${shifted.slice(11, 16)}`;
}

export function formatRatePercent(rate: number): string {
  if (!Number.isFinite(rate)) return '0%';
  const clamped = Math.min(1, Math.max(0, rate));
  const percent = Math.round(clamped * 1000) / 10;
  return `${percent}%`;
}

function safeRate(numerator: number, denominator: number): number {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) return 0;
  const ratio = numerator / denominator;
  if (!Number.isFinite(ratio)) return 0;
  return Math.min(1, Math.max(0, ratio));
}

function sanitizeSingleLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function resolveClock(now?: string): { iso: string; ms: number } {
  if (typeof now === 'string') {
    const parsed = Date.parse(now);
    if (Number.isFinite(parsed)) {
      return { iso: new Date(parsed).toISOString(), ms: parsed };
    }
  }
  const fallbackMs = Date.now();
  return { iso: new Date(fallbackMs).toISOString(), ms: fallbackMs };
}

function emptyCounts(): Record<SuggestionStatus, number> {
  return { new: 0, accepted: 0, dismissed: 0, snoozed: 0, expired: 0 };
}

function buildCapacityMetric(used: number, limit: number): SuggestionCapacityMetric {
  const safeUsed = Number.isFinite(used) && used > 0 ? Math.floor(used) : 0;
  const safeLimit = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 1;
  const ratio = safeRate(safeUsed, safeLimit);
  const percent = Math.round(ratio * 1000) / 10;
  const warning = safeUsed * 100 >= safeLimit * SUGGESTION_CAPACITY_WARNING_PERCENT;
  const reached = safeUsed >= safeLimit;
  return Object.freeze({ used: safeUsed, limit: safeLimit, ratio, percent, warning, reached });
}

function capacityStatusText(metric: SuggestionCapacityMetric): string {
  if (metric.reached) return '已达上限';
  if (metric.warning) return '接近上限警告';
  return '正常';
}

/** Pure, read-only cycle review and cooldown diagnostics over an existing SuggestionSnapshot. */
export function summarizeSuggestionInsights(snapshot: SuggestionSnapshot, now?: string): SuggestionInsights {
  const clock = resolveClock(now);
  const clockRollbackDetected = snapshot.lastMutationAt !== null
    && Number.isFinite(Date.parse(snapshot.lastMutationAt))
    && clock.iso < snapshot.lastMutationAt;

  const statusCounts = emptyCounts();
  const perTypeCounts: Record<SuggestionType, Record<SuggestionStatus, number>> = {
    task_risk: emptyCounts(),
    daily_planning: emptyCounts(),
    goal_review: emptyCounts(),
  };

  let actionablePendingCount = 0;
  let hiddenPendingCount = 0;

  const latestSuggestionByTopic = new Map<string, Suggestion>();
  for (const item of snapshot.suggestions) {
    const effective = displaySuggestionStatus(item, clock.iso);
    statusCounts[effective] += 1;
    perTypeCounts[item.type][effective] += 1;

    if (effective === 'new') {
      const visibleNow = snapshot.policy.enabled
        && snapshot.policy.scenarios[item.type]
        && !clockRollbackDetected;
      if (visibleNow) actionablePendingCount += 1;
      else hiddenPendingCount += 1;
    }

    const topicId = `${item.type}\u0000${item.topicKey}`;
    const existing = latestSuggestionByTopic.get(topicId);
    if (
      !existing
      || item.updatedAt > existing.updatedAt
      || (item.updatedAt === existing.updatedAt && item.createdAt > existing.createdAt)
    ) {
      latestSuggestionByTopic.set(topicId, item);
    }
  }

  let deletedLedgerCount = 0;
  const latestLedgerByTopic = new Map<string, SuggestionLedgerEntry>();
  for (const entry of snapshot.ledger) {
    if (entry.deletedAt !== null) deletedLedgerCount += 1;
    const topicId = `${entry.type}\u0000${entry.topicKey}`;
    const existing = latestLedgerByTopic.get(topicId);
    if (!existing || entry.lastActivityAt > existing.lastActivityAt) {
      latestLedgerByTopic.set(topicId, entry);
    }
  }

  const activeCooldownsMutable: ActiveTopicCooldown[] = [];
  const cooldownCountByType: Record<SuggestionType, number> = {
    task_risk: 0,
    daily_planning: 0,
    goal_review: 0,
  };

  for (const [topicId, entry] of latestLedgerByTopic) {
    const decision = checkTopicCooldown(
      snapshot,
      { type: entry.type, topicKey: entry.topicKey, episodeKey: entry.episodeKey },
      clock.iso,
    );
    if (!decision.allowed && decision.reason === 'cooldown' && decision.retryAt) {
      const retryMs = Date.parse(decision.retryAt);
      const remainingMs = Number.isFinite(retryMs) ? Math.max(0, retryMs - clock.ms) : 0;
      const remainingMinutes = Math.max(1, Math.ceil(remainingMs / 60000));
      const linked = latestSuggestionByTopic.get(topicId);
      const fromDeletedRecord = !linked;
      const topicLabel = linked
        ? sanitizeSingleLine(linked.title)
        : `${suggestionTypeLabels[entry.type]}（已删除记录）`;
      const latestStatus = linked ? displaySuggestionStatus(linked, clock.iso) : entry.status;

      cooldownCountByType[entry.type] += 1;
      activeCooldownsMutable.push(Object.freeze({
        type: entry.type,
        typeLabel: suggestionTypeLabels[entry.type],
        topicKey: entry.topicKey,
        topicLabel,
        lastActivityAt: entry.lastActivityAt,
        lastActivityAtBeijing: formatBeijingDateTime(entry.lastActivityAt),
        retryAt: decision.retryAt,
        retryAtBeijing: formatBeijingDateTime(decision.retryAt),
        remainingMinutes,
        latestStatus,
        latestStatusLabel: suggestionStatusLabels[latestStatus],
        fromDeletedRecord,
      }));
    }
  }

  activeCooldownsMutable.sort(
    (left, right) =>
      left.retryAt.localeCompare(right.retryAt)
      || left.type.localeCompare(right.type)
      || left.topicKey.localeCompare(right.topicKey),
  );

  const upcomingSnoozedMutable: UpcomingSnoozedSuggestion[] = [];
  for (const item of snapshot.suggestions) {
    if (item.status !== 'snoozed' || item.snoozedUntil === null || item.expiresAt <= clock.iso) continue;
    const wakeupMs = Date.parse(item.snoozedUntil);
    const dueNow = item.snoozedUntil <= clock.iso;
    const minutesUntilWakeup = dueNow || !Number.isFinite(wakeupMs)
      ? 0
      : Math.max(1, Math.ceil((wakeupMs - clock.ms) / 60000));
    const probeAt = dueNow ? clock.iso : item.snoozedUntil;
    const cooldownDecision = checkTopicCooldown(
      snapshot,
      { type: item.type, topicKey: item.topicKey, episodeKey: item.episodeKey },
      probeAt,
    );
    const blockedByCooldown = !cooldownDecision.allowed
      && cooldownDecision.reason === 'cooldown'
      && typeof cooldownDecision.retryAt === 'string';
    const cooldownRetryAt = blockedByCooldown && cooldownDecision.retryAt ? cooldownDecision.retryAt : null;
    const cooldownRetryAtBeijing = cooldownRetryAt ? formatBeijingDateTime(cooldownRetryAt) : null;
    const cannotResumeBeforeExpiry = cooldownRetryAt !== null && cooldownRetryAt >= item.expiresAt;
    const readyToReload = dueNow
      && !blockedByCooldown
      && !clockRollbackDetected
      && snapshot.policy.enabled
      && snapshot.policy.scenarios[item.type];

    upcomingSnoozedMutable.push(Object.freeze({
      type: item.type,
      typeLabel: suggestionTypeLabels[item.type],
      title: sanitizeSingleLine(item.title),
      snoozedUntil: item.snoozedUntil,
      snoozedUntilBeijing: formatBeijingDateTime(item.snoozedUntil),
      expiresAt: item.expiresAt,
      expiresAtBeijing: formatBeijingDateTime(item.expiresAt),
      minutesUntilWakeup,
      dueNow,
      readyToReload,
      blockedByCooldown,
      cooldownRetryAt,
      cooldownRetryAtBeijing,
      cannotResumeBeforeExpiry,
    }));
  }

  upcomingSnoozedMutable.sort(
    (left, right) =>
      left.snoozedUntil.localeCompare(right.snoozedUntil)
      || left.expiresAt.localeCompare(right.expiresAt)
      || left.title.localeCompare(right.title),
  );

  const totalSuggestions = snapshot.suggestions.length;
  const decidedCount = statusCounts.accepted + statusCounts.dismissed;
  const rates: SuggestionRates = Object.freeze({
    actionabilityRate: safeRate(statusCounts.accepted + statusCounts.snoozed, totalSuggestions),
    acceptanceRate: safeRate(statusCounts.accepted, totalSuggestions),
    dismissalRate: safeRate(statusCounts.dismissed, totalSuggestions),
    snoozeRate: safeRate(statusCounts.snoozed, totalSuggestions),
    responseRate: safeRate(statusCounts.accepted + statusCounts.dismissed + statusCounts.snoozed, totalSuggestions),
    decidedAcceptanceRate: safeRate(statusCounts.accepted, decidedCount),
    decidedCount,
  });

  const suggestionsCapacity = buildCapacityMetric(totalSuggestions, MAX_SUGGESTIONS);
  const ledgerCapacity = buildCapacityMetric(snapshot.ledger.length, MAX_SUGGESTION_LEDGER);
  const capacity: SuggestionCapacitySummary = Object.freeze({
    suggestions: suggestionsCapacity,
    ledger: ledgerCapacity,
    warningThresholdPercent: SUGGESTION_CAPACITY_WARNING_PERCENT,
    hasWarning: suggestionsCapacity.warning || ledgerCapacity.warning,
    isFull: suggestionsCapacity.reached || ledgerCapacity.reached,
  });

  const enabledScenarioLabels = Object.freeze(
    SUGGESTION_TYPES
      .filter(type => snapshot.policy.scenarios[type])
      .map(type => suggestionTypeLabels[type]),
  );

  const blockingReasonsMutable: SuggestionPolicyBlockingReason[] = [];
  if (!snapshot.policy.enabled) blockingReasonsMutable.push('global_disabled');
  if (!enabledScenarioLabels.length) blockingReasonsMutable.push('no_scenarios_enabled');
  if (clockRollbackDetected) blockingReasonsMutable.push('clock_rollback');
  if (capacity.isFull) blockingReasonsMutable.push('capacity_full');

  const policy: SuggestionPolicyDiagnostic = Object.freeze({
    enabled: snapshot.policy.enabled,
    cooldownMinutes: snapshot.policy.cooldownMinutes,
    scenarios: Object.freeze({
      task_risk: snapshot.policy.scenarios.task_risk,
      daily_planning: snapshot.policy.scenarios.daily_planning,
      goal_review: snapshot.policy.scenarios.goal_review,
    }),
    enabledScenarioLabels,
    clockRollbackDetected,
    blockingReasons: Object.freeze(blockingReasonsMutable),
  });

  const scenarioBreakdown = Object.freeze(
    SUGGESTION_TYPES.map(type => {
      const counts = Object.freeze({ ...perTypeCounts[type] });
      const total = counts.new + counts.accepted + counts.dismissed + counts.snoozed + counts.expired;
      return Object.freeze({
        type,
        label: suggestionTypeLabels[type],
        enabled: snapshot.policy.enabled && snapshot.policy.scenarios[type],
        scenarioEnabled: snapshot.policy.scenarios[type],
        total,
        counts,
        activeCooldownCount: cooldownCountByType[type],
      });
    }),
  );

  return Object.freeze({
    evaluatedAt: clock.iso,
    evaluatedAtBeijing: formatBeijingDateTime(clock.iso),
    totalSuggestions,
    totalLedgerEntries: snapshot.ledger.length,
    deletedLedgerCount,
    actionablePendingCount,
    hiddenPendingCount,
    statusCounts: Object.freeze({ ...statusCounts }),
    scenarioBreakdown,
    rates,
    capacity,
    policy,
    activeCooldowns: Object.freeze(activeCooldownsMutable),
    upcomingSnoozed: Object.freeze(upcomingSnoozedMutable),
  });
}

/** Clean, ID-free and path-free Markdown summary of proactive suggestion insights. */
export function formatSuggestionInsightsMarkdown(insights: SuggestionInsights): string {
  const lines: string[] = [
    '# 主动建议周期复盘与诊断摘要',
    '',
    `- 统计时间（北京时间）：${insights.evaluatedAtBeijing}`,
    `- 主动辅助状态：${insights.policy.enabled ? '已开启' : '已关闭'}（冷却时长 ${insights.policy.cooldownMinutes} 分钟；已开启场景：${insights.policy.enabledScenarioLabels.length ? insights.policy.enabledScenarioLabels.join('、') : '无'}）`,
    `- 建议总数：${insights.totalSuggestions} 条（去重台账 ${insights.totalLedgerEntries} 条，其中已删除记录 ${insights.deletedLedgerCount} 条）`,
    '',
    '## 状态分布与响应指标',
    `- 待处理：${insights.statusCounts.new}（当前可见 ${insights.actionablePendingCount}，策略隐藏 ${insights.hiddenPendingCount}）`,
    `- 已开始处理：${insights.statusCounts.accepted}`,
    `- 稍后处理：${insights.statusCounts.snoozed}`,
    `- 已忽略：${insights.statusCounts.dismissed}`,
    `- 已失效：${insights.statusCounts.expired}`,
    `- 有效行动率（已开始处理 + 稍后处理）：${formatRatePercent(insights.rates.actionabilityRate)}`,
    `- 采纳率（已开始处理）：${formatRatePercent(insights.rates.acceptanceRate)}`,
    `- 忽略率：${formatRatePercent(insights.rates.dismissalRate)}`,
    `- 稍后率：${formatRatePercent(insights.rates.snoozeRate)}`,
    `- 明确决策采纳率（已开始处理 / 已决定 ${insights.rates.decidedCount} 条）：${formatRatePercent(insights.rates.decidedAcceptanceRate)}`,
    '',
    '## 场景分布',
  ];

  for (const row of insights.scenarioBreakdown) {
    lines.push(
      `- ${row.label}（${row.enabled ? '生效中' : row.scenarioEnabled ? '总开关关闭' : '未开启'}）：共 ${row.total} 条（待处理 ${row.counts.new} / 已开始处理 ${row.counts.accepted} / 稍后处理 ${row.counts.snoozed} / 已忽略 ${row.counts.dismissed} / 已失效 ${row.counts.expired}；冷却中主题 ${row.activeCooldownCount}）`,
    );
  }

  lines.push(
    '',
    '## 存储容量',
    `- 建议记录：${insights.capacity.suggestions.used} / ${insights.capacity.suggestions.limit}（${insights.capacity.suggestions.percent}%，${capacityStatusText(insights.capacity.suggestions)}）`,
    `- 去重台账：${insights.capacity.ledger.used} / ${insights.capacity.ledger.limit}（${insights.capacity.ledger.percent}%，${capacityStatusText(insights.capacity.ledger)}）`,
    '',
    '## 冷却与拦截诊断',
  );

  if (insights.policy.blockingReasons.length) {
    for (const reason of insights.policy.blockingReasons) {
      lines.push(`- 拦截提示：${blockingReasonLabels[reason]}`);
    }
  }

  if (insights.activeCooldowns.length) {
    lines.push(`- 冷却中主题（${insights.activeCooldowns.length} 项）：`);
    for (const item of insights.activeCooldowns) {
      lines.push(
        `  - [${item.typeLabel}] ${sanitizeSingleLine(item.topicLabel)} — 剩余 ${item.remainingMinutes} 分钟，可重试时间 ${item.retryAtBeijing}（北京时间）`,
      );
    }
  } else {
    lines.push('- 当前无处于冷却期的主题。');
  }

  lines.push('', '## 稍后提醒待唤醒队列');
  if (insights.upcomingSnoozed.length) {
    for (const item of insights.upcomingSnoozed) {
      const statusNotes: string[] = [];
      if (item.readyToReload) {
        statusNotes.push('已到时，可点击「重新载入」恢复');
      } else if (item.dueNow) {
        statusNotes.push('已到稍后时间，暂不满足恢复条件');
      } else {
        statusNotes.push(`距今 ${item.minutesUntilWakeup} 分钟`);
      }
      if (item.blockedByCooldown && item.cooldownRetryAtBeijing) {
        statusNotes.push(
          item.cannotResumeBeforeExpiry
            ? `冷却至 ${item.cooldownRetryAtBeijing}（晚于到期时间，可能无法恢复）`
            : `受冷却限制至 ${item.cooldownRetryAtBeijing}（北京时间）`,
        );
      }
      lines.push(
        `- [${item.typeLabel}] ${sanitizeSingleLine(item.title)} — 计划唤醒 ${item.snoozedUntilBeijing}（北京时间），${statusNotes.join('；')}，有效至 ${item.expiresAtBeijing}`,
      );
    }
  } else {
    lines.push('- 当前无待唤醒的稍后提醒建议。');
  }

  return lines.join('\n');
}
