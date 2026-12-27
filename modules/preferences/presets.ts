import {
  validateCreateMemory,
  validateMemorySnapshot,
} from './memory-validation';
import { MemoryError } from './types';
import type {
  CreateMemoryInput,
  MemoryCategory,
  MemoryPreference,
  MemoryRecord,
  MemorySnapshot,
} from './types';

export type MemorySlotStatus = 'active' | 'paused' | 'missing';
export type MemoryPauseReason =
  | 'global_disabled'
  | 'item_disabled'
  | 'both_disabled'
  | null;
export type PresetDiffAction = 'create' | 'update' | 'unchanged';

export type MemoryPreset = Readonly<{
  id: string;
  name: string;
  tagline: string;
  description: string;
  items: readonly CreateMemoryInput[];
}>;

export type MemorySlotImpact = Readonly<{
  category: MemoryCategory;
  key: MemoryPreference['key'];
  label: string;
  slotTitle: string;
  status: MemorySlotStatus;
  pauseReason: MemoryPauseReason;
  configured: boolean;
  recordEnabled: boolean;
  currentValueText: string | null;
  consumerLabel: string;
  consumerScope: string;
  effectNote: string;
}>;

export type MemoryImpactSummary = Readonly<{
  globalEnabled: boolean;
  totalSlots: 3;
  configuredCount: number;
  activeCount: number;
  pausedCount: number;
  missingCount: number;
  slots: readonly MemorySlotImpact[];
  headline: string;
}>;

export type MemoryPresetItemDiff = Readonly<{
  category: MemoryCategory;
  key: MemoryPreference['key'];
  label: string;
  slotTitle: string;
  action: PresetDiffAction;
  item: CreateMemoryInput;
  existingRecord: MemoryRecord | null;
  currentValueText: string | null;
  nextValueText: string;
  currentEnabled: boolean | null;
  nextEnabled: boolean;
  valueChanged: boolean;
  enabledChanged: boolean;
  pausedByGlobal: boolean;
  summaryText: string;
}>;

export type MemoryPresetDiff = Readonly<{
  presetId: string;
  presetName: string;
  globalEnabled: boolean;
  items: readonly MemoryPresetItemDiff[];
  counts: Readonly<{
    create: number;
    update: number;
    unchanged: number;
  }>;
  hasChanges: boolean;
}>;

type SlotSpec = Readonly<{
  category: MemoryCategory;
  key: MemoryPreference['key'];
  label: string;
  slotTitle: string;
  consumerLabel: string;
  consumerScope: string;
}>;

const DETAIL_LABELS = Object.freeze({
  concise: '简洁',
  standard: '标准',
  detailed: '详细',
});

const SLOT_SPECS: readonly SlotSpec[] = Object.freeze([
  Object.freeze({
    category: 'schedule_preference',
    key: 'preferred_planning_window',
    label: '日程偏好',
    slotTitle: '常用规划时段',
    consumerLabel: '日程规划',
    consumerScope:
      '总开关与此条均启用时，在未指定时段时补充常用规划时段；你的明确时间要求与日程事实优先。',
  }),
  Object.freeze({
    category: 'task_preference',
    key: 'preferred_focus_minutes',
    label: '任务偏好',
    slotTitle: '单次专注时长',
    consumerLabel: '专注参考（规划暂未读取）',
    consumerScope:
      '已保存的单次专注时长参考；当前排期规划暂不读取，也不会改动任务工作量。',
  }),
  Object.freeze({
    category: 'interaction_preference',
    key: 'response_detail',
    label: '交互偏好',
    slotTitle: '回复详略',
    consumerLabel: '助理回复详略',
    consumerScope:
      '总开关与此条均启用时生效，调整对话与规划说明的详略；关闭或缺失时默认使用「标准」。',
  }),
]);

function slotSpecFor(
  category: MemoryCategory,
  key: MemoryPreference['key'],
): SlotSpec {
  const spec = SLOT_SPECS.find(
    (entry) => entry.category === category && entry.key === key,
  );
  if (!spec) {
    throw new MemoryError('INVALID_INPUT', '偏好类别或 key 不受支持');
  }
  return spec;
}

export function formatMemoryPreferenceValue(
  preference: MemoryPreference,
): string {
  switch (preference.category) {
    case 'schedule_preference':
      return `${preference.value.startTime}–${preference.value.endTime} · 北京时间`;
    case 'task_preference':
      return `${preference.value} 分钟`;
    case 'interaction_preference':
      return DETAIL_LABELS[preference.value];
  }
}

function samePreferenceValue(
  a: MemoryPreference,
  b: MemoryPreference,
): boolean {
  if (a.category !== b.category || a.key !== b.key) return false;
  switch (a.category) {
    case 'schedule_preference': {
      const right = b as Extract<
        MemoryPreference,
        { category: 'schedule_preference' }
      >;
      return (
        a.value.startTime === right.value.startTime &&
        a.value.endTime === right.value.endTime &&
        a.value.timeZone === right.value.timeZone
      );
    }
    case 'task_preference':
      return a.value === b.value;
    case 'interaction_preference':
      return a.value === b.value;
  }
}

function freezePresetItem(item: CreateMemoryInput): CreateMemoryInput {
  if (item.category === 'schedule_preference') {
    return Object.freeze({
      ...item,
      value: Object.freeze({ ...item.value }),
    });
  }
  return Object.freeze({ ...item });
}

function createPreset(definition: {
  id: string;
  name: string;
  tagline: string;
  description: string;
  items: readonly CreateMemoryInput[];
}): MemoryPreset {
  const items = Object.freeze(definition.items.map(freezePresetItem));
  return Object.freeze({
    id: definition.id,
    name: definition.name,
    tagline: definition.tagline,
    description: definition.description,
    items,
  });
}

export const MEMORY_PRESETS: readonly MemoryPreset[] = Object.freeze([
  createPreset({
    id: 'morning-focus',
    name: '早起高效',
    tagline: '上午黄金时段攻坚，50 分钟节奏 + 简洁回复',
    description:
      '适合习惯早起或上午精力充沛的同学，将默认规划时段放在清晨至午间，搭配紧凑专注块与精炼说明。',
    items: [
      {
        category: 'schedule_preference',
        key: 'preferred_planning_window',
        value: {
          startTime: '08:00',
          endTime: '11:30',
          timeZone: 'Asia/Shanghai',
        },
        source: 'user_confirmed',
        enabled: true,
      },
      {
        category: 'task_preference',
        key: 'preferred_focus_minutes',
        value: 50,
        source: 'user_confirmed',
        enabled: true,
      },
      {
        category: 'interaction_preference',
        key: 'response_detail',
        value: 'concise',
        source: 'user_confirmed',
        enabled: true,
      },
    ],
  }),
  createPreset({
    id: 'evening-deep',
    name: '晚间深度',
    tagline: '晚间整块推进作业与复习，60 分钟深度 + 详细回复',
    description:
      '适合白天课程较满、习惯晚间安静集中学习的同学，将规划时段放在晚间，搭配深度专注块与完整解释。',
    items: [
      {
        category: 'schedule_preference',
        key: 'preferred_planning_window',
        value: {
          startTime: '19:00',
          endTime: '22:30',
          timeZone: 'Asia/Shanghai',
        },
        source: 'user_confirmed',
        enabled: true,
      },
      {
        category: 'task_preference',
        key: 'preferred_focus_minutes',
        value: 60,
        source: 'user_confirmed',
        enabled: true,
      },
      {
        category: 'interaction_preference',
        key: 'response_detail',
        value: 'detailed',
        source: 'user_confirmed',
        enabled: true,
      },
    ],
  }),
  createPreset({
    id: 'light-fragmented',
    name: '轻松碎片',
    tagline: '午后至傍晚弹性起步，25 分钟番茄块 + 标准回复',
    description:
      '适合课表较零散或状态偏疲劳时使用，以 25 分钟轻专注块降低启动阻力，保留均衡的标准说明。',
    items: [
      {
        category: 'schedule_preference',
        key: 'preferred_planning_window',
        value: {
          startTime: '14:00',
          endTime: '18:00',
          timeZone: 'Asia/Shanghai',
        },
        source: 'user_confirmed',
        enabled: true,
      },
      {
        category: 'task_preference',
        key: 'preferred_focus_minutes',
        value: 25,
        source: 'user_confirmed',
        enabled: true,
      },
      {
        category: 'interaction_preference',
        key: 'response_detail',
        value: 'standard',
        source: 'user_confirmed',
        enabled: true,
      },
    ],
  }),
]);

function pauseReasonLabel(reason: MemoryPauseReason): string {
  switch (reason) {
    case 'global_disabled':
      return 'Memory 总开关已关闭';
    case 'item_disabled':
      return '单条偏好已禁用';
    case 'both_disabled':
      return '总开关与单条偏好均已关闭';
    default:
      return '';
  }
}

export function summarizeMemoryImpact(
  snapshot: MemorySnapshot,
): MemoryImpactSummary {
  const valid = validateMemorySnapshot(snapshot);
  let activeCount = 0;
  let pausedCount = 0;
  let missingCount = 0;

  const slots = Object.freeze(
    SLOT_SPECS.map((spec): MemorySlotImpact => {
      const record = valid.memories.find(
        (item) => item.category === spec.category && item.key === spec.key,
      );
      if (!record) {
        missingCount++;
        return Object.freeze({
          category: spec.category,
          key: spec.key,
          label: spec.label,
          slotTitle: spec.slotTitle,
          status: 'missing',
          pauseReason: null,
          configured: false,
          recordEnabled: false,
          currentValueText: null,
          consumerLabel: spec.consumerLabel,
          consumerScope: spec.consumerScope,
          effectNote: '未配置，使用系统默认行为。',
        });
      }

      const currentValueText = formatMemoryPreferenceValue(record);
      if (valid.enabled && record.enabled) {
        activeCount++;
        return Object.freeze({
          category: spec.category,
          key: spec.key,
          label: spec.label,
          slotTitle: spec.slotTitle,
          status: 'active',
          pauseReason: null,
          configured: true,
          recordEnabled: true,
          currentValueText,
          consumerLabel: spec.consumerLabel,
          consumerScope: spec.consumerScope,
          effectNote:
            spec.key === 'preferred_focus_minutes'
              ? '已启用（仅作专注参考，当前规划暂不读取）。'
              : '生效中。',
        });
      }

      pausedCount++;
      const pauseReason: MemoryPauseReason =
        !valid.enabled && !record.enabled
          ? 'both_disabled'
          : !valid.enabled
            ? 'global_disabled'
            : 'item_disabled';
      return Object.freeze({
        category: spec.category,
        key: spec.key,
        label: spec.label,
        slotTitle: spec.slotTitle,
        status: 'paused',
        pauseReason,
        configured: true,
        recordEnabled: record.enabled,
        currentValueText,
        consumerLabel: spec.consumerLabel,
        consumerScope: spec.consumerScope,
        effectNote: `已暂停（${pauseReasonLabel(pauseReason)}）。`,
      });
    }),
  );

  const configuredCount = activeCount + pausedCount;
  const headline =
    configuredCount === 0
      ? valid.enabled
        ? '总开关已开启 · 尚未保存偏好规则'
        : '总开关已关闭 · 尚未保存偏好规则'
      : !valid.enabled
        ? `总开关已关闭 · ${pausedCount} 条已保存偏好暂停生效`
        : pausedCount === 0
          ? `总开关已开启 · ${activeCount} 条偏好生效中`
          : `总开关已开启 · ${activeCount} 条生效中，${pausedCount} 条已暂停`;

  return Object.freeze({
    globalEnabled: valid.enabled,
    totalSlots: 3,
    configuredCount,
    activeCount,
    pausedCount,
    missingCount,
    slots,
    headline,
  });
}

export function diffPresetAgainstSnapshot(
  preset: MemoryPreset,
  snapshot: MemorySnapshot,
): MemoryPresetDiff {
  if (
    !preset ||
    typeof preset !== 'object' ||
    typeof preset.id !== 'string' ||
    typeof preset.name !== 'string' ||
    !Array.isArray(preset.items)
  ) {
    throw new MemoryError('INVALID_INPUT', '偏好方案模板格式无效');
  }

  const validSnapshot = validateMemorySnapshot(snapshot);
  const validatedItems = preset.items.map((item) => validateCreateMemory(item));
  const seenKeys = new Set(
    validatedItems.map((item) => `${item.category}:${item.key}`),
  );
  if (seenKeys.size !== validatedItems.length) {
    throw new MemoryError('INVALID_INPUT', '偏好方案模板包含重复的偏好槽位');
  }

  let create = 0;
  let update = 0;
  let unchanged = 0;

  const items = Object.freeze(
    validatedItems.map((item): MemoryPresetItemDiff => {
      const spec = slotSpecFor(item.category, item.key);
      const existing =
        validSnapshot.memories.find(
          (record) =>
            record.category === item.category && record.key === item.key,
        ) ?? null;
      const nextEnabled = item.enabled ?? true;
      const nextValueText = formatMemoryPreferenceValue(item);

      if (!existing) {
        create++;
        return Object.freeze({
          category: item.category,
          key: item.key,
          label: spec.label,
          slotTitle: spec.slotTitle,
          action: 'create',
          item,
          existingRecord: null,
          currentValueText: null,
          nextValueText,
          currentEnabled: null,
          nextEnabled,
          valueChanged: true,
          enabledChanged: false,
          pausedByGlobal: !validSnapshot.enabled,
          summaryText: '将新增此条偏好，预填后需核对并确认保存。',
        });
      }

      const currentValueText = formatMemoryPreferenceValue(existing);
      const valueChanged = !samePreferenceValue(existing, item);
      const enabledChanged = existing.enabled !== nextEnabled;
      const pausedByGlobal = !validSnapshot.enabled;

      if (!valueChanged && !enabledChanged) {
        unchanged++;
        return Object.freeze({
          category: item.category,
          key: item.key,
          label: spec.label,
          slotTitle: spec.slotTitle,
          action: 'unchanged',
          item,
          existingRecord: existing,
          currentValueText,
          nextValueText,
          currentEnabled: existing.enabled,
          nextEnabled,
          valueChanged: false,
          enabledChanged: false,
          pausedByGlobal,
          summaryText: pausedByGlobal
            ? '与当前配置一致（总开关已关闭，暂未生效）。'
            : '与当前配置一致，无需更改。',
        });
      }

      update++;
      const summaryText =
        !valueChanged && enabledChanged
          ? existing.enabled
            ? '数值相同，预填确认后将改为禁用状态。'
            : '数值相同但当前已禁用，预填确认后将重新启用。'
          : valueChanged && enabledChanged
            ? existing.enabled
              ? '数值与开关均将变化，预填后需核对并确认保存。'
              : '当前已禁用且数值不同，预填确认后将更新数值并启用。'
            : '将替换当前已保存数值，预填后需核对并确认保存。';

      return Object.freeze({
        category: item.category,
        key: item.key,
        label: spec.label,
        slotTitle: spec.slotTitle,
        action: 'update',
        item,
        existingRecord: existing,
        currentValueText,
        nextValueText,
        currentEnabled: existing.enabled,
        nextEnabled,
        valueChanged,
        enabledChanged,
        pausedByGlobal,
        summaryText,
      });
    }),
  );

  return Object.freeze({
    presetId: preset.id,
    presetName: preset.name,
    globalEnabled: validSnapshot.enabled,
    items,
    counts: Object.freeze({ create, update, unchanged }),
    hasChanges: create + update > 0,
  });
}

export function formatPreferencesMarkdown(snapshot: MemorySnapshot): string {
  const impact = summarizeMemoryImpact(snapshot);
  const lines: string[] = [
    '# 个人偏好摘要',
    '',
    `- Memory 总开关：${impact.globalEnabled ? '已开启' : '已关闭'}（生效 ${impact.activeCount} 条，暂停 ${impact.pausedCount} 条，未配置 ${impact.missingCount} 条）`,
    '',
    '## 偏好明细',
    '',
  ];

  for (const slot of impact.slots) {
    if (slot.status === 'missing') {
      lines.push(`- ${slot.label}（${slot.slotTitle}）：未配置`);
    } else if (slot.status === 'active') {
      lines.push(
        `- ${slot.label}（${slot.slotTitle}）：${slot.currentValueText}（生效中）`,
      );
    } else {
      lines.push(
        `- ${slot.label}（${slot.slotTitle}）：${slot.currentValueText}（已暂停：${pauseReasonLabel(slot.pauseReason)}）`,
      );
    }
    lines.push(`  - 作用范围：${slot.consumerScope}`);
  }

  return lines.join('\n');
}
