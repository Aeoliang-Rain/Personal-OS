/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

const repoRoot = path.resolve(__dirname, '..');
const cache = new Map();

function resolveModulePath(baseDir, specifier) {
  const candidate = specifier.startsWith('@/')
    ? path.join(repoRoot, specifier.slice(2))
    : path.resolve(baseDir, specifier);
  if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  for (const ext of ['.ts', '.tsx', '.js', '.cjs']) {
    if (fs.existsSync(`${candidate}${ext}`)) return `${candidate}${ext}`;
  }
  for (const entry of ['index.ts', 'index.tsx']) {
    const joined = path.join(candidate, entry);
    if (fs.existsSync(joined)) return joined;
  }
  return candidate;
}

function loadTs(filename) {
  const absolute = path.resolve(filename);
  if (cache.has(absolute)) return cache.get(absolute).exports;
  const loaded = { exports: {} };
  cache.set(absolute, loaded);
  const transpiled = ts.transpileModule(fs.readFileSync(absolute, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  vm.runInThisContext(`(function(exports,require,module){${transpiled}\n})`, { filename: absolute })(
    loaded.exports,
    specifier => {
      if (!specifier.startsWith('.') && !specifier.startsWith('@/')) return require(specifier);
      const target = resolveModulePath(path.dirname(absolute), specifier);
      if (target.endsWith('.css')) {
        throw new Error(`Direct CSS import encountered in Node test loader: ${absolute} -> ${specifier}`);
      }
      if (/\.tsx?$/.test(target)) return loadTs(target);
      return require(target);
    },
    loaded,
  );
  return loaded.exports;
}

const suggestionsIndex = loadTs(path.join(repoRoot, 'modules/suggestions/index.ts'));
const { checkTopicCooldown } = loadTs(path.join(repoRoot, 'modules/suggestions/suggestion-policy.ts'));
const {
  MAX_SUGGESTIONS,
  MAX_SUGGESTION_LEDGER,
  validateSuggestionSnapshot,
} = loadTs(path.join(repoRoot, 'modules/suggestions/suggestion-validation.ts'));
const {
  createSuggestionService,
  emptySuggestionSnapshot,
  summarizeSuggestionInsights,
  formatSuggestionInsightsMarkdown,
} = suggestionsIndex;

function memoryStore(initial = emptySuggestionSnapshot()) {
  let current = initial;
  return {
    read: () => current,
    transact(expected, change) {
      if (current.generation !== expected.generation || current.revision !== expected.revision) {
        throw new Error('VERSION_CONFLICT');
      }
      current = change(current);
      return current;
    },
  };
}

function confirmed(service) {
  const snapshot = service.getSnapshot();
  return {
    userConfirmed: true,
    expectedVersion: { generation: snapshot.generation, revision: snapshot.revision },
  };
}

function version(service) {
  const snapshot = service.getSnapshot();
  return { expectedVersion: { generation: snapshot.generation, revision: snapshot.revision } };
}

function assertAllRatesFinite(rates) {
  for (const key of ['actionabilityRate', 'acceptanceRate', 'dismissalRate', 'snoozeRate', 'responseRate', 'decidedAcceptanceRate']) {
    assert.equal(typeof rates[key], 'number', `${key} should be number`);
    assert.equal(Number.isFinite(rates[key]), true, `${key} should be finite (no NaN/Infinity)`);
    assert.equal(Number.isNaN(rates[key]), false, `${key} must not be NaN`);
    assert.ok(rates[key] >= 0 && rates[key] <= 1, `${key} should be within [0, 1]`);
  }
}

test('empty snapshot yields zero counts, zero-NaN rates, normal capacity, and disabled policy diagnostics', () => {
  const now = '2026-05-01T02:00:00.000Z';
  const insights = summarizeSuggestionInsights(emptySuggestionSnapshot(), now);

  assert.equal(Object.isFrozen(insights), true);
  assert.equal(insights.evaluatedAt, now);
  assert.equal(insights.evaluatedAtBeijing, '2026-05-01 10:00');
  assert.equal(insights.totalSuggestions, 0);
  assert.equal(insights.totalLedgerEntries, 0);
  assert.equal(insights.deletedLedgerCount, 0);
  assert.equal(insights.actionablePendingCount, 0);
  assert.equal(insights.hiddenPendingCount, 0);
  assert.deepEqual(insights.statusCounts, {
    new: 0,
    accepted: 0,
    dismissed: 0,
    snoozed: 0,
    expired: 0,
  });

  assertAllRatesFinite(insights.rates);
  assert.equal(insights.rates.actionabilityRate, 0);
  assert.equal(insights.rates.acceptanceRate, 0);
  assert.equal(insights.rates.dismissalRate, 0);
  assert.equal(insights.rates.snoozeRate, 0);
  assert.equal(insights.rates.responseRate, 0);
  assert.equal(insights.rates.decidedAcceptanceRate, 0);
  assert.equal(insights.rates.decidedCount, 0);

  assert.equal(insights.capacity.suggestions.used, 0);
  assert.equal(insights.capacity.suggestions.limit, MAX_SUGGESTIONS);
  assert.equal(insights.capacity.suggestions.percent, 0);
  assert.equal(insights.capacity.suggestions.warning, false);
  assert.equal(insights.capacity.suggestions.reached, false);
  assert.equal(insights.capacity.ledger.used, 0);
  assert.equal(insights.capacity.ledger.limit, MAX_SUGGESTION_LEDGER);
  assert.equal(insights.capacity.ledger.warning, false);
  assert.equal(insights.capacity.hasWarning, false);
  assert.equal(insights.capacity.isFull, false);

  assert.equal(insights.policy.enabled, false);
  assert.equal(insights.policy.clockRollbackDetected, false);
  assert.ok(insights.policy.blockingReasons.includes('global_disabled'));
  assert.ok(insights.policy.blockingReasons.includes('no_scenarios_enabled'));
  assert.deepEqual(insights.activeCooldowns, []);
  assert.deepEqual(insights.upcomingSnoozed, []);

  const md = formatSuggestionInsightsMarkdown(insights);
  assert.doesNotMatch(md, /NaN|Infinity|undefined|Invalid Date/);
  assert.match(md, /2026-05-01 10:00/);
  assert.match(md, /0 \/ 200/);
  assert.match(md, /0 \/ 1000/);
  assert.match(md, /当前无处于冷却期的主题/);
  assert.match(md, /当前无待唤醒的稍后提醒建议/);
});

test('zero-denominator decided rate and invalid now string never produce NaN or Invalid Date', () => {
  const clock = '2026-05-01T01:00:00.000Z';
  const service = createSuggestionService(memoryStore(), { now: () => clock });
  service.updatePolicy({ enabled: true, scenarios: { task_risk: true, daily_planning: true } }, confirmed(service));
  service.createSuggestion({
    type: 'task_risk',
    topicKey: 'task-risk:zero-denom',
    episodeKey: 'ep-1',
    title: '待核对：高数作业',
    description: '尚未安排时间。',
    expiresAt: '2026-05-02T01:00:00.000Z',
  }, version(service));

  const snapshot = service.getSnapshot();
  const insights = summarizeSuggestionInsights(snapshot, '2026-05-01T02:00:00.000Z');
  assertAllRatesFinite(insights.rates);
  assert.equal(insights.rates.decidedCount, 0);
  assert.equal(insights.rates.decidedAcceptanceRate, 0);
  assert.equal(insights.rates.actionabilityRate, 0);
  assert.equal(insights.actionablePendingCount, 1);
  assert.equal(insights.hiddenPendingCount, 0);

  const fallback = summarizeSuggestionInsights(snapshot, 'not-a-valid-date');
  assertAllRatesFinite(fallback.rates);
  assert.doesNotMatch(fallback.evaluatedAtBeijing, /NaN|Invalid/);
});

test('populated snapshot computes status/scenario breakdowns, effective expiry, rates, and hidden pending counts', () => {
  let clock = '2026-05-01T00:00:00.000Z';
  let seq = 0;
  const service = createSuggestionService(memoryStore(), {
    now: () => clock,
    createId: () => `sug_secret_${++seq}`,
  });
  service.updatePolicy({
    enabled: true,
    cooldownMinutes: 120,
    scenarios: { task_risk: true, daily_planning: true, goal_review: true },
  }, confirmed(service));

  // 1. task_risk -> new (active)
  service.createSuggestion({
    type: 'task_risk',
    topicKey: 'task-risk:t_active',
    episodeKey: 'ep1',
    title: '待核对：数字电路实验',
    description: '截止前尚未排期。',
    expiresAt: '2026-05-03T00:00:00.000Z',
  }, version(service));

  // 2. task_risk -> accepted
  clock = '2026-05-01T00:10:00.000Z';
  const accepted = service.createSuggestion({
    type: 'task_risk',
    topicKey: 'task-risk:t_accept',
    episodeKey: 'ep1',
    title: '待核对：编译原理预习',
    description: '即将截止。',
    expiresAt: '2026-05-03T00:00:00.000Z',
  }, version(service));
  service.updateSuggestionStatus(accepted.id, { status: 'accepted' }, confirmed(service));

  // 3. task_risk -> snoozed (future wake-up)
  clock = '2026-05-01T00:20:00.000Z';
  const snoozed = service.createSuggestion({
    type: 'task_risk',
    topicKey: 'task-risk:t_snooze',
    episodeKey: 'ep1',
    title: '待核对：信号与系统习题',
    description: '稍后处理。',
    expiresAt: '2026-05-03T00:00:00.000Z',
  }, version(service));
  service.updateSuggestionStatus(snoozed.id, {
    status: 'snoozed',
    snoozedUntil: '2026-05-01T06:00:00.000Z',
  }, confirmed(service));

  // 4. daily_planning -> dismissed
  clock = '2026-05-01T00:30:00.000Z';
  const dismissed = service.createSuggestion({
    type: 'daily_planning',
    topicKey: 'daily-planning',
    episodeKey: '2026-05-01',
    title: '今日规划邀请',
    description: '安排今天的重点学习任务。',
    expiresAt: '2026-05-01T16:00:00.000Z',
  }, version(service));
  service.updateSuggestionStatus(dismissed.id, { status: 'dismissed' }, confirmed(service));

  // 5. goal_review -> new in storage, but expiresAt <= now (effectively expired!)
  clock = '2026-05-01T00:40:00.000Z';
  service.createSuggestion({
    type: 'goal_review',
    topicKey: 'goal-review:week1',
    episodeKey: 'ep1',
    title: '本周目标复盘',
    description: '回顾本周进度。',
    expiresAt: '2026-05-01T01:00:00.000Z',
  }, version(service));

  // 6. task_risk -> deleted (remains in ledger only)
  clock = '2026-05-01T00:50:00.000Z';
  const deleted = service.createSuggestion({
    type: 'task_risk',
    topicKey: 'task-risk:deleted_secret_id',
    episodeKey: 'ep1',
    title: '已删除任务提醒',
    description: '测试删除台账保留。',
    expiresAt: '2026-05-03T00:00:00.000Z',
  }, version(service));
  service.deleteSuggestion(deleted.id, confirmed(service));

  const now = '2026-05-01T01:30:00.000Z';
  const snapshot = service.getSnapshot();
  const insights = summarizeSuggestionInsights(snapshot, now);

  assert.equal(insights.totalSuggestions, 5);
  assert.equal(insights.totalLedgerEntries, 6);
  assert.equal(insights.deletedLedgerCount, 1);
  assert.deepEqual(insights.statusCounts, {
    new: 1,
    accepted: 1,
    dismissed: 1,
    snoozed: 1,
    expired: 1,
  });
  assert.equal(insights.actionablePendingCount, 1);
  assert.equal(insights.hiddenPendingCount, 0);

  assertAllRatesFinite(insights.rates);
  // (accepted 1 + snoozed 1) / 5 = 0.4
  assert.equal(insights.rates.actionabilityRate, 0.4);
  // accepted 1 / 5 = 0.2
  assert.equal(insights.rates.acceptanceRate, 0.2);
  // dismissed 1 / 5 = 0.2
  assert.equal(insights.rates.dismissalRate, 0.2);
  // snoozed 1 / 5 = 0.2
  assert.equal(insights.rates.snoozeRate, 0.2);
  // (1 + 1 + 1) / 5 = 0.6
  assert.equal(insights.rates.responseRate, 0.6);
  // accepted 1 / (accepted 1 + dismissed 1) = 0.5
  assert.equal(insights.rates.decidedCount, 2);
  assert.equal(insights.rates.decidedAcceptanceRate, 0.5);

  const byType = Object.fromEntries(insights.scenarioBreakdown.map(row => [row.type, row]));
  assert.equal(byType.task_risk.total, 3);
  assert.equal(byType.task_risk.counts.new, 1);
  assert.equal(byType.task_risk.counts.accepted, 1);
  assert.equal(byType.task_risk.counts.snoozed, 1);
  assert.equal(byType.daily_planning.total, 1);
  assert.equal(byType.daily_planning.counts.dismissed, 1);
  assert.equal(byType.goal_review.total, 1);
  assert.equal(byType.goal_review.counts.expired, 1);

  // Turning off task_risk scenario hides the pending item from actionable count
  clock = '2026-05-01T01:30:00.000Z';
  service.updatePolicy({ scenarios: { task_risk: false } }, confirmed(service));
  const hiddenInsights = summarizeSuggestionInsights(service.getSnapshot(), now);
  assert.equal(hiddenInsights.actionablePendingCount, 0);
  assert.equal(hiddenInsights.hiddenPendingCount, 1);
});

test('storage capacity meter flags warning precisely at >= 80% for suggestions and ledger', () => {
  const baseTime = '2026-05-01T00:00:00.000Z';
  const expiresAt = '2026-05-10T00:00:00.000Z';
  const policy = {
    enabled: true,
    scenarios: { task_risk: true, daily_planning: true, goal_review: false },
    cooldownMinutes: 60,
  };

  function makeSnapshot(suggestionCount, deletedLedgerCount) {
    const suggestions = [];
    const ledger = [];
    for (let i = 0; i < suggestionCount; i++) {
      const id = `s_${i}`;
      suggestions.push({
        id,
        type: 'task_risk',
        topicKey: `task-risk:s_${i}`,
        episodeKey: 'ep1',
        title: `建议 ${i}`,
        description: '合成测试记录',
        status: 'new',
        createdAt: baseTime,
        updatedAt: baseTime,
        expiresAt,
        snoozedUntil: null,
      });
      ledger.push({
        type: 'task_risk',
        topicKey: `task-risk:s_${i}`,
        episodeKey: 'ep1',
        suggestionId: id,
        status: 'new',
        lastActivityAt: baseTime,
        snoozedUntil: null,
        deletedAt: null,
      });
    }
    for (let i = 0; i < deletedLedgerCount; i++) {
      const id = `d_${i}`;
      ledger.push({
        type: 'task_risk',
        topicKey: `task-risk:d_${i}`,
        episodeKey: 'ep1',
        suggestionId: id,
        status: 'dismissed',
        lastActivityAt: baseTime,
        snoozedUntil: null,
        deletedAt: baseTime,
      });
    }
    return validateSuggestionSnapshot({
      schemaVersion: 1,
      generation: 'gen_cap_test',
      revision: 1,
      lastMutationAt: baseTime,
      policy,
      suggestions,
      ledger,
    });
  }

  // 159 / 200 = 79.5% -> no warning
  const s159 = summarizeSuggestionInsights(makeSnapshot(159, 0), '2026-05-01T02:00:00.000Z');
  assert.equal(s159.capacity.suggestions.used, 159);
  assert.equal(s159.capacity.suggestions.percent, 79.5);
  assert.equal(s159.capacity.suggestions.warning, false);
  assert.equal(s159.capacity.hasWarning, false);

  // 160 / 200 = 80% -> warning
  const s160 = summarizeSuggestionInsights(makeSnapshot(160, 0), '2026-05-01T02:00:00.000Z');
  assert.equal(s160.capacity.suggestions.percent, 80);
  assert.equal(s160.capacity.suggestions.warning, true);
  assert.equal(s160.capacity.suggestions.reached, false);
  assert.equal(s160.capacity.hasWarning, true);
  assert.equal(s160.capacity.isFull, false);

  // 200 / 200 = 100% -> reached & blocking reason
  const s200 = summarizeSuggestionInsights(makeSnapshot(200, 0), '2026-05-01T02:00:00.000Z');
  assert.equal(s200.capacity.suggestions.reached, true);
  assert.equal(s200.capacity.isFull, true);
  assert.ok(s200.policy.blockingReasons.includes('capacity_full'));

  // Ledger 799 / 1000 -> no warning; 800 / 1000 -> warning; 1000 / 1000 -> full
  const l799 = summarizeSuggestionInsights(makeSnapshot(0, 799), '2026-05-01T02:00:00.000Z');
  assert.equal(l799.capacity.ledger.warning, false);
  assert.equal(l799.capacity.hasWarning, false);

  const l800 = summarizeSuggestionInsights(makeSnapshot(0, 800), '2026-05-01T02:00:00.000Z');
  assert.equal(l800.capacity.ledger.percent, 80);
  assert.equal(l800.capacity.ledger.warning, true);
  assert.equal(l800.capacity.hasWarning, true);

  const l1000 = summarizeSuggestionInsights(makeSnapshot(0, 1000), '2026-05-01T02:00:00.000Z');
  assert.equal(l1000.capacity.ledger.reached, true);
  assert.equal(l1000.capacity.isFull, true);
  assert.ok(l1000.policy.blockingReasons.includes('capacity_full'));
});

test('active topic cooldown diagnostics reuse checkTopicCooldown, deduplicate episodes, handle midnight Beijing retryAt and clock rollback', () => {
  let clock = '2026-05-01T14:00:00.000Z';
  const service = createSuggestionService(memoryStore(), { now: () => clock });
  service.updatePolicy({
    enabled: true,
    cooldownMinutes: 120,
    scenarios: { task_risk: true, daily_planning: true },
  }, confirmed(service));

  // Topic A: episode 1 at 14:00Z, episode 2 at 16:30Z (after cooldown expired) -> latest activity 16:30Z, retryAt = 18:30Z (2026-05-02 02:30 Beijing)
  service.createSuggestion({
    type: 'task_risk',
    topicKey: 'task-risk:multi_ep_topic',
    episodeKey: 'ep1',
    title: '待核对：数据结构实验（旧）',
    description: '第一周期',
    expiresAt: '2026-05-02T00:00:00.000Z',
  }, version(service));

  // Topic B: activity at 15:00Z -> retryAt = 17:00Z (2026-05-02 01:00 Beijing) -> earlier unlock than Topic A
  clock = '2026-05-01T15:00:00.000Z';
  service.createSuggestion({
    type: 'daily_planning',
    topicKey: 'daily-planning',
    episodeKey: '2026-05-01',
    title: '今日规划邀请',
    description: '今日规划',
    expiresAt: '2026-05-02T00:00:00.000Z',
  }, version(service));

  // Topic C: deleted at 16:15Z -> retryAt = 18:15Z (2026-05-02 02:15 Beijing), still in cooldown without leaking raw topicKey
  clock = '2026-05-01T16:15:00.000Z';
  const deleted = service.createSuggestion({
    type: 'task_risk',
    topicKey: 'task-risk:secret_deleted_42',
    episodeKey: 'ep1',
    title: '私密已删任务',
    description: '即将删除',
    expiresAt: '2026-05-03T00:00:00.000Z',
  }, version(service));
  service.deleteSuggestion(deleted.id, confirmed(service));

  // Topic A episode 2 at 16:30Z
  clock = '2026-05-01T16:30:00.000Z';
  service.createSuggestion({
    type: 'task_risk',
    topicKey: 'task-risk:multi_ep_topic',
    episodeKey: 'ep2',
    title: '待核对：数据结构实验（新）',
    description: '第二周期',
    expiresAt: '2026-05-03T00:00:00.000Z',
  }, version(service));

  const snapshot = service.getSnapshot();
  // Evaluate at 16:45Z (2026-05-02 00:45 Beijing)
  const now = '2026-05-01T16:45:00.000Z';
  const insights = summarizeSuggestionInsights(snapshot, now);

  assert.equal(insights.activeCooldowns.length, 3);
  // Sorted chronologically by retryAt ascending: 17:00Z, 18:15Z, 18:30Z
  assert.deepEqual(
    insights.activeCooldowns.map(item => item.retryAt),
    ['2026-05-01T17:00:00.000Z', '2026-05-01T18:15:00.000Z', '2026-05-01T18:30:00.000Z'],
  );
  assert.deepEqual(
    insights.activeCooldowns.map(item => item.retryAtBeijing),
    ['2026-05-02 01:00', '2026-05-02 02:15', '2026-05-02 02:30'],
  );
  assert.deepEqual(
    insights.activeCooldowns.map(item => item.remainingMinutes),
    [15, 90, 105],
  );

  // Verify parity with checkTopicCooldown directly
  for (const item of insights.activeCooldowns) {
    const decision = checkTopicCooldown(snapshot, {
      type: item.type,
      topicKey: item.topicKey,
      episodeKey: 'diagnostic-probe',
    }, now);
    assert.equal(decision.allowed, false);
    assert.equal(decision.reason, 'cooldown');
    assert.equal(decision.retryAt, item.retryAt);
  }

  // Multi-episode topic uses latest title, deleted topic uses ID-free label
  assert.equal(insights.activeCooldowns[1].fromDeletedRecord, true);
  assert.doesNotMatch(insights.activeCooldowns[1].topicLabel, /secret_deleted_42/);
  assert.equal(insights.activeCooldowns[2].topicLabel, '待核对：数据结构实验（新）');

  // After all cooldowns expire (19:00Z), activeCooldowns is empty
  const afterExpiry = summarizeSuggestionInsights(snapshot, '2026-05-01T19:00:00.000Z');
  assert.deepEqual(afterExpiry.activeCooldowns, []);

  // Clock rollback detection when now < snapshot.lastMutationAt
  const rolledBack = summarizeSuggestionInsights(snapshot, '2026-05-01T16:00:00.000Z');
  assert.equal(rolledBack.policy.clockRollbackDetected, true);
  assert.ok(rolledBack.policy.blockingReasons.includes('clock_rollback'));

  // Zero cooldown produces no active cooldown topics
  clock = '2026-05-01T16:45:00.000Z';
  service.updatePolicy({ cooldownMinutes: 0 }, confirmed(service));
  const zeroCooldown = summarizeSuggestionInsights(service.getSnapshot(), now);
  assert.deepEqual(zeroCooldown.activeCooldowns, []);
});

test('upcoming snoozed wake-up queue sorts chronologically with Beijing times, cooldown blocking, and expiry exclusion', () => {
  const clock = '2026-05-01T01:00:00.000Z';
  const service = createSuggestionService(memoryStore(), { now: () => clock });
  service.updatePolicy({
    enabled: true,
    cooldownMinutes: 180,
    scenarios: { task_risk: true, daily_planning: true },
  }, confirmed(service));

  // Snooze 1: wakes up later (08:00Z = 16:00 Beijing), cooldown ends at 04:00Z -> not blocked
  const later = service.createSuggestion({
    type: 'task_risk',
    topicKey: 'task-risk:snooze_later',
    episodeKey: 'ep1',
    title: '待核对：操作系统作业',
    description: '稍后处理',
    expiresAt: '2026-05-02T01:00:00.000Z',
  }, version(service));
  service.updateSuggestionStatus(later.id, {
    status: 'snoozed',
    snoozedUntil: '2026-05-01T08:00:00.000Z',
  }, confirmed(service));

  // Snooze 2: wakes up sooner (02:30Z = 10:30 Beijing), cooldown ends at 04:00Z -> blockedByCooldown, expires at 03:30Z -> cannotResumeBeforeExpiry
  const sooner = service.createSuggestion({
    type: 'task_risk',
    topicKey: 'task-risk:snooze_sooner',
    episodeKey: 'ep1',
    title: '待核对：概率论测验',
    description: '稍后处理',
    expiresAt: '2026-05-01T03:30:00.000Z',
  }, version(service));
  service.updateSuggestionStatus(sooner.id, {
    status: 'snoozed',
    snoozedUntil: '2026-05-01T02:30:00.000Z',
  }, confirmed(service));

  // Snooze 3: already expired at evaluation time (expiresAt = 01:45Z <= 02:00Z) -> must be excluded!
  const expiredSnooze = service.createSuggestion({
    type: 'task_risk',
    topicKey: 'task-risk:snooze_expired',
    episodeKey: 'ep1',
    title: '待核对：已过期稍后项',
    description: '已过期',
    expiresAt: '2026-05-01T01:45:00.000Z',
  }, version(service));
  service.updateSuggestionStatus(expiredSnooze.id, {
    status: 'snoozed',
    snoozedUntil: '2026-05-01T01:30:00.000Z',
  }, confirmed(service));

  const snapshot = service.getSnapshot();
  const insights = summarizeSuggestionInsights(snapshot, '2026-05-01T02:00:00.000Z');

  assert.equal(insights.upcomingSnoozed.length, 2);
  assert.deepEqual(
    insights.upcomingSnoozed.map(item => item.title),
    ['待核对：概率论测验', '待核对：操作系统作业'],
  );
  assert.deepEqual(
    insights.upcomingSnoozed.map(item => item.snoozedUntilBeijing),
    ['2026-05-01 10:30', '2026-05-01 16:00'],
  );
  assert.equal(insights.upcomingSnoozed[0].minutesUntilWakeup, 30);
  assert.equal(insights.upcomingSnoozed[0].dueNow, false);
  assert.equal(insights.upcomingSnoozed[0].blockedByCooldown, true);
  assert.equal(insights.upcomingSnoozed[0].cooldownRetryAtBeijing, '2026-05-01 12:00');
  assert.equal(insights.upcomingSnoozed[0].cannotResumeBeforeExpiry, true);

  assert.equal(insights.upcomingSnoozed[1].minutesUntilWakeup, 360);
  assert.equal(insights.upcomingSnoozed[1].blockedByCooldown, false);
  assert.equal(insights.upcomingSnoozed[1].cannotResumeBeforeExpiry, false);

  // At 08:30Z (after cooldown and wake-up), `later` is dueNow and readyToReload
  const readyInsights = summarizeSuggestionInsights(snapshot, '2026-05-01T08:30:00.000Z');
  assert.equal(readyInsights.upcomingSnoozed.length, 1);
  assert.equal(readyInsights.upcomingSnoozed[0].title, '待核对：操作系统作业');
  assert.equal(readyInsights.upcomingSnoozed[0].dueNow, true);
  assert.equal(readyInsights.upcomingSnoozed[0].minutesUntilWakeup, 0);
  assert.equal(readyInsights.upcomingSnoozed[0].readyToReload, true);
});

test('formatSuggestionInsightsMarkdown produces clean ID-free, path-free Markdown summary', () => {
  const baseTime = '2026-05-01T01:00:00.000Z';
  const deadline = '2026-05-02T10:00:00.000Z';
  const snapshot = validateSuggestionSnapshot({
    schemaVersion: 1,
    generation: 'gen_PRIVATE_999',
    revision: 4,
    lastMutationAt: baseTime,
    policy: {
      enabled: true,
      scenarios: { task_risk: true, daily_planning: true, goal_review: false },
      cooldownMinutes: 240,
    },
    suggestions: [
      {
        id: 'sug_PRIVATE_111',
        type: 'task_risk',
        topicKey: 'task-risk:task_PRIVATE_222',
        episodeKey: deadline,
        taskId: 'task_PRIVATE_222',
        deadline,
        priority: 'attention',
        dedupeKey: `task-risk:task_PRIVATE_222:${deadline}`,
        taskRiskBasis: {
          source: 'desktop',
          timeZone: 'Asia/Shanghai',
          capturedAt: baseTime,
          calendarRevision: 1,
          taskRevision: 1,
        },
        title: '待核对：计算机网络作业',
        description: '截止前尚未排期。',
        status: 'snoozed',
        createdAt: baseTime,
        updatedAt: baseTime,
        expiresAt: deadline,
        snoozedUntil: '2026-05-01T06:00:00.000Z',
      },
    ],
    ledger: [
      {
        type: 'task_risk',
        topicKey: 'task-risk:task_PRIVATE_222',
        episodeKey: deadline,
        suggestionId: 'sug_PRIVATE_111',
        status: 'snoozed',
        lastActivityAt: baseTime,
        snoozedUntil: '2026-05-01T06:00:00.000Z',
        deletedAt: null,
      },
      {
        type: 'task_risk',
        topicKey: 'task-risk:deleted_PRIVATE_333',
        episodeKey: 'ep_PRIVATE_444',
        suggestionId: 'sug_PRIVATE_555',
        status: 'dismissed',
        lastActivityAt: baseTime,
        snoozedUntil: null,
        deletedAt: baseTime,
      },
    ],
  });

  const insights = summarizeSuggestionInsights(snapshot, '2026-05-01T02:00:00.000Z');
  const markdown = formatSuggestionInsightsMarkdown(insights);

  // Must contain zero raw IDs, keys, or filesystem paths
  for (const forbidden of [
    'gen_PRIVATE_999',
    'sug_PRIVATE_111',
    'task_PRIVATE_222',
    'deleted_PRIVATE_333',
    'ep_PRIVATE_444',
    'sug_PRIVATE_555',
    'task-risk:',
    '/home/',
    'C:\\',
    '.sqlite',
    'modules/suggestions',
    'NaN',
    'Infinity',
    'undefined',
    'Invalid Date',
  ]) {
    assert.equal(markdown.includes(forbidden), false, `Markdown must not leak "${forbidden}"`);
  }

  assert.match(markdown, /^# 主动建议周期复盘与诊断摘要/m);
  assert.match(markdown, /2026-05-01 10:00/);
  assert.match(markdown, /待核对：计算机网络作业/);
  assert.match(markdown, /2026-05-01 13:00/); // cooldown retryAt (05:00Z = 13:00 Beijing)
  assert.match(markdown, /2026-05-01 14:00/); // snoozedUntil (06:00Z = 14:00 Beijing)
});

test('SSR rendering of SuggestionInsights and SuggestionCenter succeeds cleanly with zero CSS imports in TSX', () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const { SuggestionInsights } = loadTs(path.join(repoRoot, 'modules/suggestions/SuggestionInsights.tsx'));
  const { SuggestionCenter } = loadTs(path.join(repoRoot, 'modules/suggestions/SuggestionCenter.tsx'));

  const baseTime = '2026-05-01T01:00:00.000Z';
  const expiresAt = '2026-05-05T01:00:00.000Z';
  const suggestions = [];
  const ledger = [];
  for (let i = 0; i < 160; i++) {
    const id = `ssr_secret_id_${i}`;
    const isSnoozed = i === 0;
    suggestions.push({
      id,
      type: i % 2 === 0 ? 'task_risk' : 'daily_planning',
      topicKey: `task-risk:ssr_secret_topic_${i}`,
      episodeKey: `ep_${i}`,
      title: isSnoozed ? '待核对：数据库课程设计' : `合成建议 ${i}`,
      description: '合成测试描述',
      status: isSnoozed ? 'snoozed' : i % 3 === 0 ? 'accepted' : 'new',
      createdAt: baseTime,
      updatedAt: baseTime,
      expiresAt,
      snoozedUntil: isSnoozed ? '2026-05-01T06:00:00.000Z' : null,
    });
    ledger.push({
      type: i % 2 === 0 ? 'task_risk' : 'daily_planning',
      topicKey: `task-risk:ssr_secret_topic_${i}`,
      episodeKey: `ep_${i}`,
      suggestionId: id,
      status: isSnoozed ? 'snoozed' : i % 3 === 0 ? 'accepted' : 'new',
      lastActivityAt: baseTime,
      snoozedUntil: isSnoozed ? '2026-05-01T06:00:00.000Z' : null,
      deletedAt: null,
    });
  }
  const warningSnapshot = validateSuggestionSnapshot({
    schemaVersion: 1,
    generation: 'ssr_secret_gen',
    revision: 2,
    lastMutationAt: baseTime,
    policy: {
      enabled: true,
      scenarios: { task_risk: true, daily_planning: true, goal_review: false },
      cooldownMinutes: 180,
    },
    suggestions,
    ledger,
  });
  const now = '2026-05-01T02:00:00.000Z';

  // Collapsed by default: zero <article>, zero role="alert", zero <output>
  const collapsedHtml = renderToStaticMarkup(
    React.createElement(SuggestionInsights, { snapshot: warningSnapshot, now }),
  );
  assert.match(collapsedHtml, /aria-expanded="false"/);
  assert.match(collapsedHtml, /周期复盘与冷却诊断/);
  assert.match(collapsedHtml, /容量预警/);
  assert.doesNotMatch(collapsedHtml, /<article\b|role="alert"|<output\b/);
  assert.doesNotMatch(collapsedHtml, /NaN/);

  // Expanded with read-only Markdown fallback preview
  const expandedHtml = renderToStaticMarkup(
    React.createElement(SuggestionInsights, {
      snapshot: warningSnapshot,
      now,
      defaultExpanded: true,
      defaultShowMarkdown: true,
    }),
  );
  assert.match(expandedHtml, /aria-expanded="true"/);
  assert.match(expandedHtml, /<progress[^>]*value="160"[^>]*max="200"/);
  assert.match(expandedHtml, /<progress[^>]*value="160"[^>]*max="1000"/);
  assert.match(expandedHtml, /接近上限/);
  assert.match(expandedHtml, /2026-05-01 12:00/); // cooldown retryAt (04:00Z = 12:00 Beijing)
  assert.match(expandedHtml, /2026-05-01 14:00/); // snoozedUntil (06:00Z = 14:00 Beijing)
  assert.match(expandedHtml, /待核对：数据库课程设计/);
  assert.match(expandedHtml, /复制建议诊断摘要 \(Markdown\)/);
  assert.match(expandedHtml, /<textarea[^>]*readonly=""/i);
  assert.doesNotMatch(expandedHtml, /<article\b|role="alert"|<output\b/);
  assert.doesNotMatch(expandedHtml, /ssr_secret_gen|ssr_secret_id_0|ssr_secret_topic_0|NaN/);

  // SuggestionCenter SSR (both center mode and settingsOnly mode)
  const centerHtml = renderToStaticMarkup(React.createElement(SuggestionCenter, {}));
  assert.match(centerHtml, /aria-label="主动建议中心"/);
  assert.match(centerHtml, /检查最新建议/);
  assert.match(centerHtml, /重新载入/);

  const settingsHtml = renderToStaticMarkup(React.createElement(SuggestionCenter, { settingsOnly: true }));
  assert.match(settingsHtml, /aria-label="主动辅助管理"/);
  assert.match(settingsHtml, /主动辅助授权/);
});

test('static boundaries: zero direct CSS imports in TSX, semantic var(--color-*) tokens only, and pure insights module', () => {
  const suggestionsDir = path.join(repoRoot, 'modules/suggestions');
  for (const name of fs.readdirSync(suggestionsDir)) {
    if (!name.endsWith('.tsx')) continue;
    const source = fs.readFileSync(path.join(suggestionsDir, name), 'utf8');
    assert.doesNotMatch(
      source,
      /(?:import\s+[^'"]*['"][^'"]+\.css['"]|require\s*\(\s*['"][^'"]+\.css['"]\s*\))/,
      `${name} must never import .css directly`,
    );
  }

  const rendererTs = fs.readFileSync(path.join(suggestionsDir, 'renderer.ts'), 'utf8');
  assert.match(rendererTs, /import\s+['"]\.\/suggestion-insights\.css['"]/);
  assert.match(rendererTs, /export\s*\{[^}]*SuggestionInsights[^}]*\}/);

  const css = fs.readFileSync(path.join(suggestionsDir, 'suggestion-insights.css'), 'utf8');
  assert.match(css, /var\(--color-/);
  assert.doesNotMatch(
    css,
    /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(|\boklch\s*\(/,
    'suggestion-insights.css must use only semantic var(--color-*) tokens with zero hardcoded colors',
  );

  const insightsTs = fs.readFileSync(path.join(suggestionsDir, 'insights.ts'), 'utf8');
  assert.match(insightsTs, /checkTopicCooldown/);
  assert.doesNotMatch(
    insightsTs,
    /from\s+['"]node:|from\s+['"]\.\.\/\.\.\/lib\/|setInterval\(|setTimeout\(|localStorage|window\.|document\./,
    'insights.ts must stay pure, read-only, and free of Node/DOM/legacy imports',
  );
});
