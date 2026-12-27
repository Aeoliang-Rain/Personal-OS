import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Copy, Dices, LoaderCircle, Plus, Shuffle, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { errorCode } from './client';
import type { ToolsCommand, ToolsModel, ToolsSnapshot } from './contracts';
import type { usePickerSession } from './picker-session';
import { confirmPickerReset } from './confirm-reset';
import { drawMultiple, formatShuffleResult, shuffleOptions, splitIntoGroups, type ShuffleMode } from './picker-shuffle';
import { isPickerControlsDisabled, reconcilePendingTitle, resolveEditingTitle, type PendingTitle } from './picker-title-draft';
import { pickRandomItem } from './service';

type Props = {
  model: ToolsModel;
  session: ReturnType<typeof usePickerSession>;
  onNotice?: (message: string) => void;
  onDirty?: (dirty: boolean) => void;
};
type EphemeralExtrasResult =
  | { pickerId: string; mode: 'order' | 'multi'; items: string[]; text: string }
  | { pickerId: string; mode: 'groups'; groups: string[][]; text: string };
type CopyState = { pickerId: string; text: string; status: 'copied' | 'fallback' };

export function PickerManager({ model, session, onNotice, onDirty }: Props) {
  const lists = model.values.picker;
  const active = lists.find(item => item.id === session.activeId);
  const [title, setTitle] = useState('');
  const [option, setOption] = useState('');
  const [pendingTitle, setPendingTitle] = useState<PendingTitle | null>(null);
  const [rolling, setRolling] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [extrasOpen, setExtrasOpen] = useState(false);
  const [extrasMode, setExtrasMode] = useState<ShuffleMode>('order');
  const [drawCount, setDrawCount] = useState(2);
  const [groupCount, setGroupCount] = useState(2);
  const [extrasResult, setExtrasResult] = useState<EphemeralExtrasResult | null>(null);
  const [copyState, setCopyState] = useState<CopyState | null>(null);
  const drawCountId = useId();
  const groupCountId = useId();
  const attempted = useRef<PendingTitle | null>(null);
  const locked = useRef(false);
  const timer = useRef<number | undefined>(undefined);

  const activePendingTitle = reconcilePendingTitle(pendingTitle, lists);
  if (pendingTitle && !activePendingTitle) {
    setPendingTitle(null);
  }

  useEffect(() => () => window.clearInterval(timer.current), []);
  useEffect(() => {
    onDirty?.(Boolean(title || option || activePendingTitle || busy));
    return () => onDirty?.(false);
  }, [activePendingTitle, busy, onDirty, option, title]);

  async function commit(
    command: ToolsCommand,
    after?: (value: ToolsSnapshot) => void,
    basis?: ToolsSnapshot,
    onError?: (cause: unknown) => void,
  ) {
    if (locked.current || !model.ready) return;
    locked.current = true;
    setBusy(true);
    setError('');
    try {
      const next = await model.send(command, basis);
      after?.(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存失败，请重试');
      onError?.(cause);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  function rename(draft: PendingTitle, retry = false) {
    if (locked.current) return;
    const valid = reconcilePendingTitle(draft, lists);
    if (!valid) {
      setPendingTitle(value => value === draft ? null : value);
      return;
    }
    attempted.current = valid;
    void commit(
      { type: 'renamePicker', id: valid.id, title: valid.value },
      () => setPendingTitle(value => value === valid ? null : value),
      (retry ? model.snapshot : valid.basis) ?? undefined,
      cause => {
        const code = errorCode(cause);
        setPendingTitle(value => value === valid ? reconcilePendingTitle(value, lists, code) : value);
      },
    );
  }

  function discardPendingTitle() {
    attempted.current = null;
    setPendingTitle(null);
    setError('');
  }

  const submitRename = useEffectEvent(rename);
  useEffect(() => {
    if (!activePendingTitle || busy || attempted.current === activePendingTitle) return;
    const delay = window.setTimeout(() => submitRename(activePendingTitle), 220);
    return () => window.clearTimeout(delay);
  }, [activePendingTitle, busy]);

  function draw() {
    if (!active || active.options.length < 2 || timer.current !== undefined) return;
    setRolling(true);
    session.setResult('');
    let ticks = 0;
    timer.current = window.setInterval(() => {
      session.setResult(pickRandomItem(active.options));
      if (++ticks === 9) {
        window.clearInterval(timer.current);
        timer.current = undefined;
        setRolling(false);
      }
    }, 90);
  }

  const editingTitle = resolveEditingTitle(activePendingTitle, active);
  const disabled = isPickerControlsDisabled(busy, model.ready, activePendingTitle, lists);
  const optionCount = active?.options.length ?? 0;
  const effectiveDrawCount = optionCount > 0 ? Math.min(Math.max(drawCount, 1), optionCount) : 1;
  const effectiveGroupCount = optionCount >= 2 ? Math.min(Math.max(groupCount, 2), optionCount) : 2;
  const visibleExtras = extrasResult && active && extrasResult.pickerId === active.id ? extrasResult : null;
  const activeCopyStatus = visibleExtras && copyState && copyState.pickerId === visibleExtras.pickerId && copyState.text === visibleExtras.text
    ? copyState.status
    : null;
  const canRunExtras = Boolean(active) && (extrasMode === 'multi' ? optionCount >= 1 : optionCount >= 2);

  function runExtras() {
    if (!active || !canRunExtras) return;
    setCopyState(null);
    if (extrasMode === 'order') {
      const items = shuffleOptions(active.options);
      setExtrasResult({
        pickerId: active.id,
        mode: 'order',
        items,
        text: formatShuffleResult('order', active.title, items),
      });
      return;
    }
    if (extrasMode === 'multi') {
      const items = drawMultiple(active.options, effectiveDrawCount);
      setExtrasResult({
        pickerId: active.id,
        mode: 'multi',
        items,
        text: formatShuffleResult('multi', active.title, items),
      });
      return;
    }
    const groups = splitIntoGroups(active.options, effectiveGroupCount);
    setExtrasResult({
      pickerId: active.id,
      mode: 'groups',
      groups,
      text: formatShuffleResult('groups', active.title, groups),
    });
  }

  async function copyExtrasResult() {
    if (!visibleExtras) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(visibleExtras.text);
      setCopyState({ pickerId: visibleExtras.pickerId, text: visibleExtras.text, status: 'copied' });
      onNotice?.('抽取结果已复制');
    } catch {
      setCopyState({ pickerId: visibleExtras.pickerId, text: visibleExtras.text, status: 'fallback' });
    }
  }
  const addOption = () => {
    if (active && option.trim() && !active.options.includes(option.trim())) {
      void commit({ type: 'addOption', id: active.id, option }, () => setOption(''));
    }
  };

  return (
    <DialogContent className="qishi-dialog picker-dialog">
      <DialogHeader>
        <div className="detail-icon picker"><Dices /></div>
        <DialogTitle>随机抽取</DialogTitle>
        <DialogDescription>为午饭、晚饭、奶茶或任何选择分别建立自己的候选项目。</DialogDescription>
      </DialogHeader>
      {error && <p role="alert">{error}</p>}
      {error && activePendingTitle && (
        <div className="picker-title-actions">
          <Button type="button" variant="outline" disabled={busy}
            onMouseDown={event => event.preventDefault()}
            onClick={() => rename(activePendingTitle, true)}>重试保存项目名称</Button>
          <Button type="button" variant="ghost" disabled={busy}
            onMouseDown={event => event.preventDefault()}
            onClick={discardPendingTitle}>放弃名称修改</Button>
        </div>
      )}
      <div className="picker-list-tabs">
        {lists.map(list => <button key={list.id} className={active?.id === list.id ? 'active' : ''} disabled={disabled}
          onClick={() => session.select(list.id)}>{list.title}</button>)}
      </div>
      {active ? <>
        <div className="picker-project-edit">
          <Input aria-label="项目名称" maxLength={500} value={editingTitle} disabled={busy || !model.ready}
            onChange={event => setPendingTitle({ id: active.id, value: event.target.value,
              basis: activePendingTitle?.id === active.id ? activePendingTitle.basis : model.snapshot })}
            onBlur={() => { if (activePendingTitle && attempted.current !== activePendingTitle) rename(activePendingTitle); }}
            onKeyDown={event => {
              if (event.key === 'Enter' && activePendingTitle && attempted.current !== activePendingTitle) rename(activePendingTitle);
            }} />
          <Button aria-label="删除当前项目" variant="destructive" disabled={disabled} onClick={() =>
            void commit({ type: 'deletePicker', id: active.id }, next => {
              session.select(next.values.picker[0]?.id ?? '');
              onNotice?.('随机项目已删除');
            })}><Trash2 />删除项目</Button>
        </div>
        <div className={`picker-result ${rolling ? 'rolling' : ''}`}>
          <span>{session.result || '准备好了吗？'}</span>
          <small>{rolling ? '正在打乱选项…' : session.result ? '今天就决定是它' : active.options.length >= 2 ? '点击下方按钮开始' : '至少添加两个候选项'}</small>
        </div>
        <div className="picker-options">
          {active.options.map((item, index) => <span key={`${item}:${index}`}>{item}
            <button aria-label={`删除${item}`} disabled={disabled}
              onClick={() => void commit({ type: 'removeOption', id: active.id, option: item })}><X /></button></span>)}
        </div>
        <div className="picker-add">
          <Input value={option} onChange={event => setOption(event.target.value)} onKeyDown={event => {
            if (event.key === 'Enter') { event.preventDefault(); if (!disabled) addOption(); }
          }} placeholder="添加一个候选项" />
          <Button variant="outline" disabled={disabled} onClick={addOption}><Plus />添加</Button>
        </div>
        <section className="picker-extras" aria-label="顺序抽签与分组">
          <button
            type="button"
            className="picker-extras-toggle"
            aria-expanded={extrasOpen}
            onClick={() => setExtrasOpen(open => !open)}
          >
            <span><Shuffle />顺序抽签 / 多选抽取 / 随机分组</span>
            {extrasOpen ? <ChevronUp /> : <ChevronDown />}
          </button>
          {extrasOpen && (
            <div className="picker-extras-body">
              <fieldset className="picker-extras-modes" aria-label="高级抽取模式">
                <button type="button" className={extrasMode === 'order' ? 'active' : ''} onClick={() => setExtrasMode('order')}>顺序抽签</button>
                <button type="button" className={extrasMode === 'multi' ? 'active' : ''} onClick={() => setExtrasMode('multi')}>多选抽取</button>
                <button type="button" className={extrasMode === 'groups' ? 'active' : ''} onClick={() => setExtrasMode('groups')}>随机分组</button>
              </fieldset>
              <div className="picker-extras-controls">
                {extrasMode === 'multi' && (
                  <label htmlFor={drawCountId} className="picker-extras-count">
                    <span>抽取数量</span>
                    <Input
                      id={drawCountId}
                      type="number"
                      aria-label="抽取数量"
                      min={1}
                      max={Math.max(1, optionCount)}
                      value={effectiveDrawCount}
                      disabled={optionCount < 1}
                      onChange={event => {
                        const next = Number.parseInt(event.target.value, 10);
                        if (!Number.isNaN(next)) setDrawCount(next);
                      }}
                    />
                  </label>
                )}
                {extrasMode === 'groups' && (
                  <label htmlFor={groupCountId} className="picker-extras-count">
                    <span>分组数量</span>
                    <Input
                      id={groupCountId}
                      type="number"
                      aria-label="分组数量"
                      min={2}
                      max={Math.max(2, optionCount)}
                      value={effectiveGroupCount}
                      disabled={optionCount < 2}
                      onChange={event => {
                        const next = Number.parseInt(event.target.value, 10);
                        if (!Number.isNaN(next)) setGroupCount(next);
                      }}
                    />
                  </label>
                )}
                {extrasMode === 'order' && (
                  <small className="picker-extras-hint">
                    {optionCount >= 2 ? `将当前 ${optionCount} 个候选项随机排定顺序（不改写原列表）` : '至少需要 2 个候选项'}
                  </small>
                )}
                <Button type="button" variant="outline" size="sm" disabled={!canRunExtras} onClick={runExtras}>
                  <Shuffle />
                  {extrasMode === 'order' ? '生成顺序' : extrasMode === 'multi' ? `抽取 ${effectiveDrawCount} 项` : `分成 ${effectiveGroupCount} 组`}
                </Button>
              </div>
              {extrasMode !== 'order' && !canRunExtras && (
                <small className="picker-extras-hint">
                  {extrasMode === 'groups' ? '至少需要 2 个候选项才能分组' : '请先添加至少 1 个候选项'}
                </small>
              )}
              {visibleExtras && (
                <div className="picker-extras-output">
                  {visibleExtras.mode === 'groups' ? (
                    <ul className="picker-extras-groups">
                      {visibleExtras.groups.map((group, index) => (
                        <li key={`group-${index}`}>
                          <strong>第 {index + 1} 组</strong>
                          <span>{group.join('、')}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <ol className="picker-extras-order">
                      {visibleExtras.items.map((item, index) => (
                        <li key={`${item}:${index}`}>{item}</li>
                      ))}
                    </ol>
                  )}
                  <div className="picker-extras-actions">
                    <Button type="button" variant="outline" size="sm" onClick={() => void copyExtrasResult()}>
                      <Copy />复制结果
                    </Button>
                    {activeCopyStatus === 'copied' && <small className="picker-extras-status">已复制到剪贴板</small>}
                  </div>
                  {activeCopyStatus === 'fallback' && (
                    <div className="picker-extras-fallback">
                      <small>剪贴板不可用，可直接全选复制下方结果：</small>
                      <textarea
                        readOnly
                        aria-label="可手动复制的抽取结果"
                        value={visibleExtras.text}
                        rows={Math.min(6, Math.max(2, visibleExtras.text.split('\n').length))}
                        onFocus={event => event.currentTarget.select()}
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </section>
      </> : <div className="mini-empty picker-empty"><Dices /><p>还没有随机项目</p><small>在下方输入名称，创建第一个项目。</small></div>}
      <div className="picker-new-list">
        <Input value={title} maxLength={500} onChange={event => setTitle(event.target.value)} placeholder="新项目，例如：周末去哪玩" />
        <Button variant="outline" disabled={disabled} onClick={() => {
          if (!title.trim()) return;
          void commit({ type: 'createPicker', title }, next => {
            session.select(next.values.picker.at(-1)?.id ?? '');
            setTitle('');
          });
        }}><Plus />新建项目</Button>
      </div>
      <DialogFooter>
        <Button variant="outline" disabled={disabled} onClick={() =>
          confirmPickerReset(lists.length, message => window.confirm(message), () => {
            void commit({ type: 'resetPickers' }, () => session.select('lunch'), model.snapshot ?? undefined);
          })}>恢复示例</Button>
        <Button onClick={draw} disabled={disabled || rolling || !active || active.options.length < 2}>
          {rolling ? <LoaderCircle className="spin" /> : <Dices />}{rolling ? '抽取中' : active ? `抽取“${active.title}”` : '开始抽取'}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
