import { SuggestionError } from '../types';
import type { Suggestion, SuggestionService, SuggestionSnapshot, SuggestionUserWriteOptions } from '../types';
import { checkScenarioPolicy, checkTopicCooldown } from '../suggestion-policy';
import { validateSuggestionId, validateSuggestionPolicyUpdate, validateSuggestionTimestamp, validateSuggestionWriteOptions } from '../suggestion-validation';
import { detectTaskRisks } from '../task-risk/task-risk-detector';
import { getDailyPlanningDay, validateDailyPlanningContext } from '../daily-planning/daily-planning-validation';
import { DailyPlanningError } from '../daily-planning/types';
import type { ProactiveFactReader, ProactivePlanningDraft } from './experience-types';

function version(snapshot: SuggestionSnapshot) { return { generation: snapshot.generation, revision: snapshot.revision }; }
function key(item: Suggestion) { return { type: item.type, topicKey: item.topicKey, episodeKey: item.episodeKey }; }
function hasRevalidationBasis(item: Suggestion): boolean {
  if (item.type === 'task_risk') return Boolean(item.taskId && item.taskRiskBasis);
  if (item.type === 'daily_planning') return Boolean(item.localDate && item.dailyPlanningBasis);
  return false;
}
/** User commands manage Suggestion metadata or prepare editable input; never invoke Planner. */
export function createProactiveExperience(service: SuggestionService, readFacts: ProactiveFactReader,
  hasPendingProposal: () => boolean, now: () => string = () => new Date().toISOString()) {
  function current(options: SuggestionUserWriteOptions): SuggestionSnapshot {
    const checked = validateSuggestionWriteOptions(options, true), snapshot = service.getSnapshot();
    if (snapshot.generation !== checked.expectedVersion.generation || snapshot.revision !== checked.expectedVersion.revision) {
      throw new SuggestionError('VERSION_CONFLICT', '建议或授权已变化，请重新载入后核对。');
    }
    return snapshot;
  }
  function eligible(snapshot: SuggestionSnapshot, id: string, clock: string): Suggestion {
    validateSuggestionId(id);
    const item = snapshot.suggestions.find(record => record.id === id);
    if (!item) throw new SuggestionError('NOT_FOUND', '建议已不存在，请重新载入。');
    if (!checkScenarioPolicy(snapshot.policy, key(item)).allowed) throw new SuggestionError('POLICY_DISABLED', '请先开启主动辅助及对应场景；尚未读取业务数据。');
    if (snapshot.lastMutationAt !== null && clock < snapshot.lastMutationAt) throw new SuggestionError('CLOCK_ROLLBACK', '请核对系统时间后重新载入。');
    if (item.expiresAt <= clock || !['new', 'snoozed'].includes(item.status)) throw new SuggestionError('INVALID_TRANSITION', '此建议当前不可开始处理，请重新载入。');
    return item;
  }
  function draft(item: Suggestion, snapshot: SuggestionSnapshot, clock: string): ProactivePlanningDraft {
    if (item.type === 'goal_review') throw new SuggestionError('INVALID_INPUT', '目标复盘暂未提供规划交接，请手动核对。');
    if (item.type === 'task_risk' && (!item.taskId || !item.taskRiskBasis)) throw new SuggestionError('INVALID_INPUT', '旧建议缺少可靠任务依据，不能直接进入规划。');
    if (item.type === 'daily_planning' && (!item.localDate || !item.dailyPlanningBasis)) throw new SuggestionError('INVALID_INPUT', '旧邀请缺少日期依据，请手动核对。');
    const facts = readFacts(item, clock);
    if (item.type === 'task_risk') {
      const detection = detectTaskRisks(facts.tasks, { policy: snapshot.policy, now: clock });
      if (detection.status !== 'ready') throw new SuggestionError('INVALID_INPUT', '任务信息尚未可靠核对，请重新载入或手动规划。');
      const candidate = detection.suggestions.find(value => value.taskId === item.taskId && value.deadline === item.deadline);
      if (!candidate) throw new SuggestionError('INVALID_TRANSITION', '任务已完成、已安排或截止已变化；此建议已不适用。');
      const task = facts.tasks!.tasks.find(value => value.id === item.taskId)!;
      return Object.freeze({ taskId: task.id, prompt: `帮我安排这项任务：${task.title}。截止时间：${new Date(item.deadline!).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}。请先核对日程；缺少日期、时段或时长时请向我确认。` });
    }
    const day = getDailyPlanningDay(clock);
    if (day.localDate !== item.localDate) throw new SuggestionError('INVALID_TRANSITION', '邀请日期已结束，请重新载入。');
    let basis: ReturnType<typeof validateDailyPlanningContext>['basis'];
    try { ({ basis } = validateDailyPlanningContext(facts, day)); }
    catch (error) {
      if (error instanceof DailyPlanningError) throw new SuggestionError('INVALID_INPUT', error.message);
      throw error;
    }
    if (!Number(basis.unfinishedTaskCount) && !Number(basis.todayEventCount)) throw new SuggestionError('INVALID_TRANSITION', '当前已没有这条邀请的事实依据，请重新载入。');
    return Object.freeze({ taskId: null, prompt: '帮我规划今天的一项安排。请先核对已有日程和待办，让我确认目标、时段与时长，再生成待确认方案。' });
  }
  return Object.freeze({
    getSnapshot: () => service.getSnapshot(),
    updatePolicy: (input: Parameters<SuggestionService['updatePolicy']>[0], options: SuggestionUserWriteOptions) => {
      const patch = validateSuggestionPolicyUpdate(input);
      // Goal Review is not an authorized UI scene in this phase.
      if (patch.scenarios && Object.hasOwn(patch.scenarios, 'goal_review')) throw new SuggestionError('INVALID_INPUT', '目标复盘暂不可授权。');
      if (Object.hasOwn(patch, 'cooldownMinutes')) throw new SuggestionError('INVALID_INPUT', '此入口不修改冷却规则。');
      service.updatePolicy(patch, options); return service.getSnapshot();
    },
    ignore: (id: string, options: SuggestionUserWriteOptions) => { service.updateSuggestionStatus(id, { status: 'dismissed' }, options); return service.getSnapshot(); },
    snooze: (id: string, until: string, options: SuggestionUserWriteOptions) => {
      service.updateSuggestionStatus(id, { status: 'snoozed', snoozedUntil: until }, options); return service.getSnapshot();
    },
    refresh: (options: SuggestionUserWriteOptions) => {
      let snapshot = current(options); validateSuggestionTimestamp(now());
      service.expireSuggestions({ expectedVersion: version(snapshot) }); snapshot = service.getSnapshot();
      for (const record of snapshot.suggestions.filter(item => item.status === 'snoozed')) {
        const clock = validateSuggestionTimestamp(now());
        if (snapshot.lastMutationAt !== null && clock < snapshot.lastMutationAt) {
          throw new SuggestionError('CLOCK_ROLLBACK', '请核对系统时间后重新载入。');
        }
        if (record.expiresAt <= clock) {
          service.updateSuggestionStatus(record.id, { status: 'expired' }, { expectedVersion: version(snapshot) });
          snapshot = service.getSnapshot(); continue;
        }
        if (!checkScenarioPolicy(snapshot.policy, key(record)).allowed || !record.snoozedUntil || record.snoozedUntil > clock
          || !checkTopicCooldown(snapshot, key(record), clock).allowed || !hasRevalidationBasis(record)) continue;
        try { draft(record, snapshot, clock); } // Revalidate before returning a deferred suggestion to the visible list.
        catch (error) {
          if (error instanceof SuggestionError && error.code === 'INVALID_INPUT') continue;
          if (!(error instanceof SuggestionError) || error.code !== 'INVALID_TRANSITION') throw error;
          service.updateSuggestionStatus(record.id, { status: 'expired' }, { expectedVersion: version(snapshot) });
          snapshot = service.getSnapshot(); continue;
        }
        const writeClock = validateSuggestionTimestamp(now());
        if (snapshot.lastMutationAt !== null && writeClock < snapshot.lastMutationAt) {
          throw new SuggestionError('CLOCK_ROLLBACK', '请核对系统时间后重新载入。');
        }
        if (record.expiresAt <= writeClock) {
          service.updateSuggestionStatus(record.id, { status: 'expired' }, { expectedVersion: version(snapshot) });
          snapshot = service.getSnapshot(); continue;
        }
        try {
          service.updateSuggestionStatus(record.id, { status: 'new' }, { expectedVersion: version(snapshot) });
        } catch (error) {
          if (!(error instanceof SuggestionError) || error.code !== 'INVALID_TRANSITION'
            || record.expiresAt > validateSuggestionTimestamp(now())) throw error;
          service.updateSuggestionStatus(record.id, { status: 'expired' }, { expectedVersion: version(snapshot) });
        }
        snapshot = service.getSnapshot();
      }
      return snapshot;
    },
    preparePlanning: (id: string, options: SuggestionUserWriteOptions) => {
      let snapshot = current(options); const clock = validateSuggestionTimestamp(now()), item = eligible(snapshot, id, clock);
      if (hasPendingProposal()) throw new SuggestionError('INVALID_TRANSITION', '请先确认或取消已有方案，再开始处理建议。');
      if (item.status === 'snoozed') {
        if (!item.snoozedUntil || item.snoozedUntil > clock || !checkTopicCooldown(snapshot, key(item), clock).allowed) throw new SuggestionError('COOLDOWN_ACTIVE', '稍后时间或冷却尚未结束，请先等待并重新载入。');
        throw new SuggestionError('INVALID_TRANSITION', '请先重新载入，核对恢复后的建议。');
      }
      let prepared: ProactivePlanningDraft;
      try { prepared = draft(item, snapshot, clock); }
      catch (error) {
        if (error instanceof SuggestionError && error.code === 'INVALID_TRANSITION') service.updateSuggestionStatus(item.id, { status: 'expired' }, options);
        throw error;
      }
      service.updateSuggestionStatus(item.id, { status: 'accepted' }, options); snapshot = service.getSnapshot();
      return Object.freeze({ snapshot, draft: prepared });
    },
  });
}
