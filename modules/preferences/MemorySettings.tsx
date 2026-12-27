'use client';

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type SubmitEvent,
} from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { createMemoryClient, type MemoryDesktopApi } from './memory-client';
import { validateCreateMemory } from './memory-validation';
import {
  MEMORY_PRESETS,
  diffPresetAgainstSnapshot,
  formatMemoryPreferenceValue,
  formatPreferencesMarkdown,
  summarizeMemoryImpact,
  type MemoryPreset,
  type MemoryPresetItemDiff,
  type MemorySlotStatus,
  type PresetDiffAction,
} from './presets';
import type {
  CreateMemoryInput,
  MemoryCategory,
  MemoryRecord,
  MemorySnapshot,
  MemoryVersion,
} from './types';

const categories: Record<MemoryCategory, string> = {
  schedule_preference: '日程偏好',
  task_preference: '任务偏好',
  interaction_preference: '交互偏好',
};
const details = { concise: '简洁', standard: '标准', detailed: '详细' };
type Editor = {
  record: MemoryRecord | null;
  category: MemoryCategory;
  version: MemoryVersion;
  startTime: string;
  endTime: string;
  minutes: string;
  detail: 'concise' | 'standard' | 'detailed';
  enabled: boolean;
  presetName?: string;
};
type Confirmation =
  | {
      kind: 'delete' | 'disable' | 'enable';
      record: MemoryRecord;
      version: MemoryVersion;
    }
  | { kind: 'global'; enabled: boolean; version: MemoryVersion };

const panelCardStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  minWidth: 0,
  padding: '13px 14px',
  borderRadius: 13,
  border: '1px solid var(--color-border)',
  background: 'var(--color-surface)',
};

const panelHeaderStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'flex-start',
  justifyContent: 'space-between',
  flexWrap: 'wrap',
  gap: 8,
  minWidth: 0,
};

const badgeBaseStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  padding: '2px 8px',
  borderRadius: 999,
  fontSize: 11,
  fontWeight: 550,
  whiteSpace: 'nowrap',
};

const impactGridStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
  gap: 8,
  minWidth: 0,
};

const slotCardStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 5,
  minWidth: 0,
  padding: '10px 11px',
  borderRadius: 11,
  border: '1px solid var(--color-border)',
  background: 'var(--color-surface-alt)',
  overflowWrap: 'anywhere',
};

const presetTabsStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(165px, 1fr))',
  gap: 8,
  minWidth: 0,
};

const diffListStyle: CSSProperties = {
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'grid',
  gap: 8,
  minWidth: 0,
};

const diffRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  flexWrap: 'wrap',
  gap: 10,
  minWidth: 0,
  padding: '10px 12px',
  borderRadius: 11,
  border: '1px solid var(--color-border)',
  background: 'var(--color-surface-alt)',
};

const fallbackTextareaStyle: CSSProperties = {
  width: '100%',
  minHeight: 140,
  padding: '9px 10px',
  borderRadius: 9,
  border: '1px solid var(--color-input-border)',
  background: 'var(--color-input-bg)',
  color: 'var(--color-text)',
  fontSize: 12,
  lineHeight: 1.55,
  fontFamily: 'var(--font-mono)',
  resize: 'vertical',
};

function slotStatusBadge(status: MemorySlotStatus): {
  label: string;
  style: CSSProperties;
} {
  switch (status) {
    case 'active':
      return {
        label: '生效中',
        style: {
          ...badgeBaseStyle,
          background: 'var(--color-success-bg)',
          color: 'var(--color-success-text)',
        },
      };
    case 'paused':
      return {
        label: '已暂停',
        style: {
          ...badgeBaseStyle,
          background: 'var(--color-warning-bg)',
          color: 'var(--color-warning-text)',
        },
      };
    case 'missing':
      return {
        label: '未配置',
        style: {
          ...badgeBaseStyle,
          background: 'var(--color-surface)',
          color: 'var(--color-text-secondary)',
          border: '1px solid var(--color-border)',
        },
      };
  }
}

function diffActionBadge(action: PresetDiffAction): {
  label: string;
  style: CSSProperties;
} {
  switch (action) {
    case 'create':
      return {
        label: '新增',
        style: {
          ...badgeBaseStyle,
          background: 'var(--color-info-bg)',
          color: 'var(--color-info-text)',
        },
      };
    case 'update':
      return {
        label: '更新',
        style: {
          ...badgeBaseStyle,
          background: 'var(--color-warning-bg)',
          color: 'var(--color-warning-text)',
        },
      };
    case 'unchanged':
      return {
        label: '已一致',
        style: {
          ...badgeBaseStyle,
          background: 'var(--color-surface)',
          color: 'var(--color-text-secondary)',
          border: '1px solid var(--color-border)',
        },
      };
  }
}

function version(snapshot: MemorySnapshot): MemoryVersion {
  return { generation: snapshot.generation, revision: snapshot.revision };
}
function displayValue(record: MemoryRecord): string {
  return formatMemoryPreferenceValue(record);
}
function draft(
  snapshot: MemorySnapshot,
  record: MemoryRecord | null = null,
): Editor {
  return {
    record,
    category: record?.category ?? 'schedule_preference',
    version: version(snapshot),
    startTime:
      record?.category === 'schedule_preference'
        ? record.value.startTime
        : '19:00',
    endTime:
      record?.category === 'schedule_preference'
        ? record.value.endTime
        : '21:00',
    minutes:
      record?.category === 'task_preference' ? String(record.value) : '45',
    detail:
      record?.category === 'interaction_preference' ? record.value : 'standard',
    enabled: record?.enabled ?? true,
  };
}
function input(editor: Editor): CreateMemoryInput {
  const common = { source: 'user_confirmed' as const, enabled: editor.enabled };
  switch (editor.category) {
    case 'schedule_preference':
      return validateCreateMemory({
        ...common,
        category: editor.category,
        key: 'preferred_planning_window',
        value: {
          startTime: editor.startTime,
          endTime: editor.endTime,
          timeZone: 'Asia/Shanghai',
        },
      });
    case 'task_preference':
      return validateCreateMemory({
        ...common,
        category: editor.category,
        key: 'preferred_focus_minutes',
        value: Number(editor.minutes),
      });
    case 'interaction_preference':
      return validateCreateMemory({
        ...common,
        category: editor.category,
        key: 'response_detail',
        value: editor.detail,
      });
  }
}
function message(error: unknown): string {
  return error instanceof Error ? error.message : '偏好操作失败，请重试。';
}

type MemoryClient = ReturnType<typeof createMemoryClient>;

export function MemorySettings({ api }: { api?: MemoryDesktopApi }) {
  const client = useMemo(() => (api ? createMemoryClient(api) : null), [api]);
  const [ownerClient, setOwnerClient] = useState<MemoryClient | null>(client);
  const [snapshot, setSnapshot] = useState<MemorySnapshot | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [selectedPresetId, setSelectedPresetId] = useState<string>(
    MEMORY_PRESETS[0].id,
  );
  const [markdownFallback, setMarkdownFallback] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  if (ownerClient !== client) {
    setOwnerClient(client);
    setSnapshot(null);
    setEditor(null);
    setConfirmation(null);
    setMarkdownFallback(null);
    setError('');
    setNotice('');
    setBusy(false);
  }
  const mounted = useRef(false);
  const activeClient = useRef<MemoryClient | null>(null);
  const clientGeneration = useRef(0);
  const requestEpoch = useRef(0);
  const activeAction = useRef(0);
  const actionSequence = useRef(0);
  const copySequence = useRef(0);
  const editorRef = useRef<HTMLFormElement>(null);
  const confirmationRef = useRef<HTMLFieldSetElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const editing = Boolean(editor || confirmation);

  const selectedPreset = useMemo(
    () =>
      MEMORY_PRESETS.find((preset) => preset.id === selectedPresetId) ??
      MEMORY_PRESETS[0],
    [selectedPresetId],
  );
  const impact = useMemo(
    () => (snapshot ? summarizeMemoryImpact(snapshot) : null),
    [snapshot],
  );
  const presetDiff = useMemo(
    () =>
      snapshot ? diffPresetAgainstSnapshot(selectedPreset, snapshot) : null,
    [selectedPreset, snapshot],
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      activeClient.current = null;
      clientGeneration.current += 1;
      requestEpoch.current += 1;
      activeAction.current = 0;
    };
  }, []);

  useEffect(() => {
    const panel = confirmationRef.current ?? editorRef.current;
    panel?.scrollIntoView?.({ block: 'nearest' });
    panel?.focus?.({ preventScroll: true });
  }, [editing]);
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [error]);

  useEffect(() => {
    const generation = ++clientGeneration.current;
    const epoch = ++requestEpoch.current;
    activeClient.current = client;
    activeAction.current = 0;
    if (!client) return;
    let active = true;
    void client
      .getSnapshot()
      .then((data) => {
        if (
          active &&
          mounted.current &&
          activeClient.current === client &&
          generation === clientGeneration.current &&
          epoch === requestEpoch.current
        ) {
          setSnapshot(data);
          setError('');
        }
      })
      .catch((cause) => {
        if (
          active &&
          mounted.current &&
          activeClient.current === client &&
          generation === clientGeneration.current &&
          epoch === requestEpoch.current
        ) {
          setError(message(cause));
        }
      });
    return () => {
      active = false;
      if (activeClient.current === client) activeClient.current = null;
      clientGeneration.current += 1;
      requestEpoch.current += 1;
      activeAction.current = 0;
    };
  }, [client]);

  async function run(
    operation: () => Promise<MemorySnapshot>,
    success: string,
  ) {
    if (
      !client ||
      !mounted.current ||
      activeClient.current !== client ||
      activeAction.current !== 0
    ) {
      return;
    }
    const generation = clientGeneration.current;
    const epoch = ++requestEpoch.current;
    const actionId = ++actionSequence.current;
    activeAction.current = actionId;
    setBusy(true);
    setError('');
    setNotice('');
    const isCurrent = () =>
      mounted.current &&
      activeClient.current === client &&
      generation === clientGeneration.current &&
      epoch === requestEpoch.current &&
      activeAction.current === actionId;
    try {
      const data = await operation();
      if (!isCurrent()) return;
      setSnapshot(data);
      setEditor(null);
      setConfirmation(null);
      setMarkdownFallback(null);
      setNotice(success);
    } catch (cause) {
      if (!isCurrent()) return;
      setError(message(cause));
    } finally {
      if (activeAction.current === actionId) {
        activeAction.current = 0;
        if (
          mounted.current &&
          activeClient.current === client &&
          generation === clientGeneration.current
        ) {
          setBusy(false);
        }
      }
    }
  }

  function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !client ||
      !editor ||
      !mounted.current ||
      activeClient.current !== client ||
      activeAction.current !== 0
    ) {
      return;
    }
    let data: CreateMemoryInput;
    try {
      data = input(editor);
    } catch (cause) {
      setError(message(cause));
      return;
    }
    const options = {
      userConfirmed: true as const,
      expectedVersion: editor.version,
    };
    const record = editor.record;
    const operation = record
      ? () =>
          client.updateMemory(
            record.id,
            {
              source: 'user_confirmed',
              value: data.value,
              enabled: data.enabled,
            },
            options,
          )
      : () => client.createMemory(data, options);
    void run(
      operation,
      snapshot?.enabled ? '偏好已保存。' : '偏好已保存，Memory 总开关仍关闭。',
    );
  }

  function confirm() {
    if (
      !client ||
      !confirmation ||
      !mounted.current ||
      activeClient.current !== client ||
      activeAction.current !== 0
    ) {
      return;
    }
    const options = {
      userConfirmed: true as const,
      expectedVersion: confirmation.version,
    };
    switch (confirmation.kind) {
      case 'global':
        void run(
          () => client.setMemoryEnabled(confirmation.enabled, options),
          confirmation.enabled
            ? 'Memory 已开启。'
            : 'Memory 已关闭，记录已保留。',
        );
        break;
      case 'delete':
        void run(
          () => client.deleteMemory(confirmation.record.id, options),
          '偏好已删除。',
        );
        break;
      case 'disable':
        void run(
          () => client.disableMemory(confirmation.record.id, options),
          '此偏好已禁用，记录仍可查看。',
        );
        break;
      case 'enable':
        void run(
          () =>
            client.updateMemory(
              confirmation.record.id,
              { source: 'user_confirmed', enabled: true },
              options,
            ),
          '此偏好已启用。',
        );
        break;
    }
  }

  function prefillFromPreset(
    preset: MemoryPreset,
    diffItem: MemoryPresetItemDiff,
  ) {
    if (
      !client ||
      !snapshot ||
      busy ||
      editing ||
      !mounted.current ||
      activeClient.current !== client ||
      activeAction.current !== 0
    ) {
      return;
    }
    const base = draft(snapshot, diffItem.existingRecord);
    const next: Editor = {
      ...base,
      category: diffItem.category,
      enabled: diffItem.nextEnabled,
      presetName: preset.name,
    };
    switch (diffItem.item.category) {
      case 'schedule_preference':
        next.startTime = diffItem.item.value.startTime;
        next.endTime = diffItem.item.value.endTime;
        break;
      case 'task_preference':
        next.minutes = String(diffItem.item.value);
        break;
      case 'interaction_preference':
        next.detail = diffItem.item.value;
        break;
    }
    setError('');
    setNotice('');
    setEditor(next);
  }

  async function copyMarkdown() {
    if (
      !client ||
      !snapshot ||
      !mounted.current ||
      activeClient.current !== client
    ) {
      return;
    }
    const generation = clientGeneration.current;
    const epoch = requestEpoch.current;
    const copyId = ++copySequence.current;
    const markdown = formatPreferencesMarkdown(snapshot);
    const isStillCurrent = () =>
      mounted.current &&
      activeClient.current === client &&
      generation === clientGeneration.current &&
      epoch === requestEpoch.current &&
      copyId === copySequence.current;
    setError('');
    try {
      const clipboard =
        typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
      if (clipboard && typeof clipboard.writeText === 'function') {
        await clipboard.writeText(markdown);
        if (!isStillCurrent()) return;
        setMarkdownFallback(null);
        setNotice('偏好摘要（Markdown）已复制到剪贴板。');
        return;
      }
    } catch {
      // Fall back to a read-only textarea when clipboard access is unavailable.
    }
    if (!isStillCurrent()) return;
    setMarkdownFallback(markdown);
    setNotice('剪贴板不可用，已展开 Markdown 摘要供手动复制。');
  }

  return (
    <section
      className="memory-settings"
      aria-label="偏好记忆管理"
      aria-busy={busy}
    >
      <header>
        <div>
          <h2>偏好记忆 · Memory</h2>
          <p>
            只保存你确认的偏好，可随时修改、删除或关闭。当前规划只参考已启用的常用时段。
          </p>
          <p>你的当前要求和日程、任务信息优先；安排仍需你确认保存。</p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!client || busy}
          onClick={() =>
            client &&
            void run(() => client.getSnapshot(), '偏好列表已重新载入。')
          }
        >
          重新载入
        </Button>
      </header>
      {!client && (
        <p className="memory-empty">
          请在支持偏好管理的桌面应用中使用。浏览器预览不保存偏好。
        </p>
      )}
      {client && !snapshot && !error && (
        <p className="memory-empty">正在读取本地偏好…</p>
      )}
      {snapshot && (
        <>
          <div className="memory-global">
            <span>
              <strong>Memory 总开关</strong>
              <small>
                {snapshot.enabled
                  ? '已开启 · 规划可参考你确认保存的常用时段'
                  : '已关闭 · 规划不参考偏好，已保存的记录保留'}
              </small>
            </span>
            <Switch
              aria-label="Memory 总开关"
              checked={snapshot.enabled}
              disabled={busy || editing}
              onCheckedChange={(enabled) => {
                setNotice('');
                setError('');
                setConfirmation({
                  kind: 'global',
                  enabled,
                  version: version(snapshot),
                });
              }}
            />
          </div>

          {impact && (
            <section aria-label="生效影响总览" style={panelCardStyle}>
              <div style={panelHeaderStyle}>
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                    minWidth: 0,
                  }}
                >
                  <h3>生效影响总览</h3>
                  <small
                    style={{
                      fontSize: 11,
                      color: 'var(--color-text-secondary)',
                    }}
                  >
                    {impact.headline} · 生效 {impact.activeCount} / 暂停{' '}
                    {impact.pausedCount} / 未配置 {impact.missingCount}
                  </small>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void copyMarkdown()}
                >
                  复制偏好摘要 (Markdown)
                </Button>
              </div>
              <div style={impactGridStyle}>
                {impact.slots.map((slot) => {
                  const badge = slotStatusBadge(slot.status);
                  return (
                    <div key={slot.key} style={slotCardStyle}>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                        }}
                      >
                        <strong style={{ fontSize: 12, fontWeight: 600 }}>
                          {slot.slotTitle}
                        </strong>
                        <span style={badge.style}>{badge.label}</span>
                      </div>
                      <span
                        style={{
                          fontSize: 13,
                          fontWeight: 550,
                          color: slot.currentValueText
                            ? 'var(--color-text)'
                            : 'var(--color-text-secondary)',
                        }}
                      >
                        {slot.currentValueText ?? '未设置'}
                      </span>
                      <small
                        style={{
                          fontSize: 11,
                          lineHeight: 1.5,
                          color: 'var(--color-text-secondary)',
                        }}
                      >
                        {slot.consumerLabel} · {slot.effectNote}
                      </small>
                      <small
                        style={{
                          fontSize: 10,
                          lineHeight: 1.5,
                          color: 'var(--color-text-secondary)',
                        }}
                      >
                        {slot.consumerScope}
                      </small>
                    </div>
                  );
                })}
              </div>
              {markdownFallback !== null && (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                    paddingTop: 6,
                    borderTop: '1px solid var(--color-border)',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      flexWrap: 'wrap',
                    }}
                  >
                    <small
                      style={{
                        fontSize: 11,
                        color: 'var(--color-text-secondary)',
                      }}
                    >
                      请手动全选复制以下不含内部标识的 Markdown 摘要：
                    </small>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setMarkdownFallback(null)}
                    >
                      收起摘要
                    </Button>
                  </div>
                  <textarea
                    aria-label="偏好摘要 Markdown"
                    readOnly
                    value={markdownFallback}
                    rows={8}
                    style={fallbackTextareaStyle}
                  />
                </div>
              )}
            </section>
          )}

          <div className="memory-list-heading">
            <h3>
              已确认的偏好 <span>{snapshot.memories.length}</span>
            </h3>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy || editing || snapshot.memories.length === 3}
              onClick={() => {
                const next = draft(snapshot);
                const available = (
                  Object.keys(categories) as MemoryCategory[]
                ).find(
                  (category) =>
                    !snapshot.memories.some(
                      (record) => record.category === category,
                    ),
                );
                if (available) next.category = available;
                setError('');
                setNotice('');
                setEditor(next);
              }}
            >
              添加偏好
            </Button>
          </div>
          {!snapshot.memories.length && (
            <p className="memory-empty">
              还没有已保存的偏好。你可以手动添加，并在核对后确认保存。
            </p>
          )}
          <div className="memory-list">
            {snapshot.memories.map((record) => (
              <article
                className="memory-item"
                aria-label={categories[record.category]}
                key={record.id}
              >
                <div className="memory-item-heading">
                  <h4>{categories[record.category]}</h4>
                  <span
                    className={
                      record.enabled ? 'memory-state' : 'memory-state disabled'
                    }
                  >
                    {record.enabled ? '已启用' : '已禁用'}
                  </span>
                </div>
                <code>{record.key}</code>
                <p className="memory-value">{displayValue(record)}</p>
                <small className="memory-usage">
                  {record.category === 'schedule_preference'
                    ? '总开关与此条偏好均启用时，可补充未指定的规划时段。'
                    : '已保存；当前规划暂不使用此类偏好。'}
                </small>
                <dl>
                  <div>
                    <dt>来源</dt>
                    <dd>用户确认 · {record.source}</dd>
                  </div>
                  <div>
                    <dt>更新时间</dt>
                    <dd>
                      <time dateTime={record.updatedAt}>
                        {new Date(record.updatedAt).toLocaleString('zh-CN', {
                          timeZone: 'Asia/Shanghai',
                          hour12: false,
                        })}
                      </time>
                    </dd>
                  </div>
                </dl>
                <div className="memory-item-actions">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy || editing}
                    onClick={() => {
                      setError('');
                      setNotice('');
                      setEditor(draft(snapshot, record));
                    }}
                  >
                    编辑
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy || editing}
                    onClick={() => {
                      setError('');
                      setNotice('');
                      setConfirmation({
                        kind: record.enabled ? 'disable' : 'enable',
                        record,
                        version: version(snapshot),
                      });
                    }}
                  >
                    {record.enabled ? '禁用' : '启用'}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={busy || editing}
                    onClick={() => {
                      setError('');
                      setNotice('');
                      setConfirmation({
                        kind: 'delete',
                        record,
                        version: version(snapshot),
                      });
                    }}
                  >
                    删除
                  </Button>
                </div>
              </article>
            ))}
          </div>

          {presetDiff && (
            <section aria-label="方案模板预填" style={panelCardStyle}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <h3>方案模板预填</h3>
                <p
                  style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}
                >
                  选择模板预览与当前偏好的差异，逐项预填到编辑表单；不会自动保存，每项仍需你核对并确认。
                </p>
              </div>
              <fieldset
                aria-label="选择偏好方案模板"
                style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}
              >
                <div style={presetTabsStyle}>
                  {MEMORY_PRESETS.map((preset) => {
                    const selected = preset.id === selectedPreset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setSelectedPresetId(preset.id)}
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'flex-start',
                          gap: 4,
                          textAlign: 'left',
                          minWidth: 0,
                          padding: '9px 11px',
                          borderRadius: 11,
                          border: selected
                            ? '1px solid var(--color-primary-text)'
                            : '1px solid var(--color-border)',
                          background: selected
                            ? 'var(--color-selected)'
                            : 'var(--color-surface-alt)',
                          color: 'var(--color-text)',
                          cursor: 'pointer',
                        }}
                      >
                        <strong
                          style={{
                            fontSize: 12,
                            fontWeight: 650,
                            color: selected
                              ? 'var(--color-primary-text)'
                              : 'var(--color-text)',
                          }}
                        >
                          {preset.name}
                        </strong>
                        <small
                          style={{
                            fontSize: 11,
                            lineHeight: 1.45,
                            color: 'var(--color-text-secondary)',
                          }}
                        >
                          {preset.tagline}
                        </small>
                      </button>
                    );
                  })}
                </div>
              </fieldset>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <p style={{ fontSize: 12, color: 'var(--color-text)' }}>
                  {selectedPreset.description}
                </p>
                <small
                  style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}
                >
                  差异预览：新增 {presetDiff.counts.create} 项 · 更新{' '}
                  {presetDiff.counts.update} 项 · 已一致{' '}
                  {presetDiff.counts.unchanged} 项
                  {!snapshot.enabled &&
                    '（总开关当前关闭，预填保存后将保持关闭）'}
                </small>
              </div>
              <ul style={diffListStyle}>
                {presetDiff.items.map((item) => {
                  const badge = diffActionBadge(item.action);
                  return (
                    <li key={item.key} style={diffRowStyle}>
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 3,
                          flex: '1 1 240px',
                          minWidth: 0,
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                            flexWrap: 'wrap',
                          }}
                        >
                          <strong style={{ fontSize: 12, fontWeight: 600 }}>
                            {item.label} · {item.slotTitle}
                          </strong>
                          <span style={badge.style}>{badge.label}</span>
                        </div>
                        <span
                          style={{ fontSize: 12, color: 'var(--color-text)' }}
                        >
                          {item.action === 'create'
                            ? `当前：未配置 → 模板：${item.nextValueText}`
                            : item.action === 'update'
                              ? `当前：${item.currentValueText}${item.currentEnabled === false ? '（已禁用）' : ''} → 模板：${item.nextValueText}${item.nextEnabled ? '（启用）' : '（禁用）'}`
                              : `当前与模板一致：${item.nextValueText}`}
                        </span>
                        <small
                          style={{
                            fontSize: 11,
                            color: 'var(--color-text-secondary)',
                          }}
                        >
                          {item.summaryText}
                        </small>
                      </div>
                      {item.action === 'unchanged' ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled
                          aria-label={`${item.label}与「${selectedPreset.name}」已一致`}
                        >
                          已一致
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={busy || editing}
                          aria-label={`将「${selectedPreset.name}」的${item.label}预填到表单`}
                          onClick={() =>
                            prefillFromPreset(selectedPreset, item)
                          }
                        >
                          预填到表单
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {editor && (
            <form
              className="memory-editor"
              aria-label="偏好编辑"
              ref={editorRef}
              tabIndex={-1}
              noValidate
              onSubmit={save}
            >
              <h3>{editor.record ? '编辑偏好' : '添加偏好'}</h3>
              {editor.record ? (
                <p>
                  {categories[editor.category]} ·{' '}
                  <code>{editor.record.key}</code>
                </p>
              ) : (
                <div className="memory-form-control">
                  <label htmlFor="memory-category">分类</label>
                  <select
                    id="memory-category"
                    value={editor.category}
                    disabled={busy}
                    onChange={(event) =>
                      setEditor({
                        ...editor,
                        category: event.target.value as MemoryCategory,
                        presetName: undefined,
                      })
                    }
                  >
                    {(Object.keys(categories) as MemoryCategory[])
                      .filter(
                        (category) =>
                          !snapshot.memories.some(
                            (record) => record.category === category,
                          ),
                      )
                      .map((category) => (
                        <option key={category} value={category}>
                          {categories[category]}
                        </option>
                      ))}
                  </select>
                </div>
              )}
              {editor.category === 'schedule_preference' && (
                <>
                  <div className="memory-fields">
                    <label htmlFor="memory-start">
                      开始时间
                      <Input
                        id="memory-start"
                        inputMode="numeric"
                        maxLength={5}
                        placeholder="19:00"
                        disabled={busy}
                        value={editor.startTime}
                        onChange={(event) =>
                          setEditor({
                            ...editor,
                            startTime: event.target.value,
                          })
                        }
                      />
                    </label>
                    <label htmlFor="memory-end">
                      结束时间
                      <Input
                        id="memory-end"
                        inputMode="numeric"
                        maxLength={5}
                        placeholder="21:00"
                        disabled={busy}
                        value={editor.endTime}
                        onChange={(event) =>
                          setEditor({ ...editor, endTime: event.target.value })
                        }
                      />
                    </label>
                  </div>
                  <small>
                    北京时间，格式 HH:mm；结束时间可填
                    24:00。偏好不代表这段时间一定空闲。
                  </small>
                </>
              )}
              {editor.category === 'task_preference' && (
                <>
                  <label htmlFor="memory-minutes">
                    单次专注时长（分钟）
                    <Input
                      id="memory-minutes"
                      type="number"
                      min={1}
                      max={1440}
                      step={1}
                      disabled={busy}
                      value={editor.minutes}
                      onChange={(event) =>
                        setEditor({ ...editor, minutes: event.target.value })
                      }
                    />
                  </label>
                  <small>
                    保存你的单次专注偏好。当前规划暂不使用，也不会改动任务工作量。
                  </small>
                </>
              )}
              {editor.category === 'interaction_preference' && (
                <div className="memory-form-control">
                  <label htmlFor="memory-detail">回复详略</label>
                  <select
                    id="memory-detail"
                    disabled={busy}
                    value={editor.detail}
                    onChange={(event) =>
                      setEditor({
                        ...editor,
                        detail: event.target.value as Editor['detail'],
                      })
                    }
                  >
                    {Object.entries(details).map(([key, label]) => (
                      <option value={key} key={key}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <label className="memory-editor-enabled">
                <input
                  type="checkbox"
                  checked={editor.enabled}
                  disabled={busy}
                  onChange={(event) =>
                    setEditor({ ...editor, enabled: event.target.checked })
                  }
                />
                启用此条偏好
              </label>
              <p className="memory-save-note">
                {editor.presetName
                  ? editor.record
                    ? `已按模板「${editor.presetName}」预填，尚未保存。原值：${displayValue(editor.record)}${editor.record.enabled ? '' : '（已禁用）'}。核对后确认保存，才会替换。`
                    : `已按模板「${editor.presetName}」预填，尚未保存。核对并确认后，才会保存这条偏好。`
                  : editor.record
                    ? `原值：${displayValue(editor.record)}。核对后确认保存，才会替换。`
                    : '表单中的示例值尚未保存。核对并确认后，才会保存这条偏好。'}
                {!snapshot.enabled && ' 总开关将保持关闭。'}
              </p>
              <div className="memory-editor-actions">
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setEditor(null);
                    setError('');
                  }}
                >
                  取消编辑
                </Button>
                <Button type="submit" disabled={busy}>
                  {busy ? '正在保存…' : '确认保存偏好'}
                </Button>
              </div>
            </form>
          )}
          {confirmation && (
            <fieldset
              className="memory-confirm"
              aria-label="偏好操作确认"
              ref={confirmationRef}
              tabIndex={-1}
            >
              <legend>
                {confirmation.kind === 'global'
                  ? confirmation.enabled
                    ? '确认开启 Memory？'
                    : '确认关闭 Memory？'
                  : confirmation.kind === 'delete'
                    ? '确认删除这条偏好？'
                    : confirmation.kind === 'disable'
                      ? '确认禁用这条偏好？'
                      : '确认启用这条偏好？'}
              </legend>
              <p>
                {confirmation.kind === 'global'
                  ? confirmation.enabled
                    ? '开启后，规划可参考你确认保存且已启用的常用时段。你的当前要求优先，安排仍需确认。'
                    : '规划停止参考偏好，已有记录保留，可继续查看和修改。依赖偏好的未确认草案需要重新规划。'
                  : `${categories[confirmation.record.category]}：${displayValue(confirmation.record)}。${confirmation.kind === 'delete' ? '删除后不能撤销，不会删除聊天或已执行的安排。' : '只改变此条偏好的启用状态，保留记录。'}`}
              </p>
              <div className="memory-editor-actions">
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setConfirmation(null);
                    setError('');
                  }}
                >
                  取消操作
                </Button>
                <Button type="button" disabled={busy} onClick={confirm}>
                  {busy
                    ? '正在保存…'
                    : confirmation.kind === 'delete'
                      ? '确认删除'
                      : confirmation.kind === 'disable'
                        ? '确认禁用'
                        : confirmation.kind === 'enable'
                          ? '确认启用'
                          : confirmation.kind === 'global' &&
                              confirmation.enabled
                            ? '确认开启'
                            : '确认关闭'}
                </Button>
              </div>
            </fieldset>
          )}
        </>
      )}
      {error && (
        <p className="memory-error" role="alert" ref={errorRef}>
          {error}
        </p>
      )}
      {notice && (
        <output className="memory-notice" aria-live="polite">
          {notice}
        </output>
      )}
      {editing && (
        <small className="memory-footnote">
          重新载入会放弃未保存编辑，并显示最新数据供你核对。
        </small>
      )}
      <small className="memory-footnote">
        保存在本机；整库备份也包含偏好。兼容日程 JSON 不包含 Memory。
      </small>
    </section>
  );
}
