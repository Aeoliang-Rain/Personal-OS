'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createProactiveClient } from './experience/experience-client';
import { suggestionTypeLabels } from './experience/experience-presentation';
import { selectHomeSuggestions } from './experience/home-preview';
import type { ProactiveDesktopApi, ProactivePlanningDraft } from './experience/experience-types';
import type { SuggestionSnapshot } from './types';

type ProactiveClient = ReturnType<typeof createProactiveClient>;

export function SuggestionPreview({ api, refreshKey, canStart, beforePrepare, onPrepare, onOpenCenter }: {
  api?: ProactiveDesktopApi; refreshKey: string | null; canStart: boolean;
  beforePrepare: () => Promise<void>; onPrepare: (draft: ProactivePlanningDraft) => void; onOpenCenter: () => void;
}) {
  const client = useMemo(() => api ? createProactiveClient(api) : null, [api]);
  const [ownerClient, setOwnerClient] = useState(client);
  const [snapshot, setSnapshot] = useState<SuggestionSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (ownerClient !== client) {
    setOwnerClient(client);
    setSnapshot(null);
    setError('');
    setBusy(false);
  }
  const mounted = useRef(false);
  const allowed = useRef(canStart);
  const activeClient = useRef<ProactiveClient | null>(null);
  const clientGeneration = useRef(0);
  const syncedClientGeneration = useRef(0);
  const epoch = useRef(0);
  const activeAction = useRef(0);
  const actionSequence = useRef(0);
  const pendingRefresh = useRef(false);
  const reader = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      activeClient.current = null;
      clientGeneration.current += 1;
      epoch.current += 1;
      activeAction.current = 0;
      pendingRefresh.current = false;
    };
  }, []);

  useEffect(() => { allowed.current = canStart; }, [canStart]);

  useEffect(() => {
    const generation = ++clientGeneration.current;
    activeClient.current = client;
    epoch.current += 1;
    activeAction.current = 0;
    pendingRefresh.current = false;
    if (!client) {
      reader.current = async () => {};
      return;
    }
    let active = true;
    const read = async () => {
      if (!active || activeClient.current !== client || generation !== clientGeneration.current) return;
      if (activeAction.current !== 0) {
        pendingRefresh.current = true;
        return;
      }
      const ticket = ++epoch.current;
      try {
        const result = await client.getSnapshot();
        if (active && mounted.current && activeClient.current === client && generation === clientGeneration.current && ticket === epoch.current) {
          setSnapshot(result.snapshot);
          setError('');
        }
      } catch {
        if (active && mounted.current && activeClient.current === client && generation === clientGeneration.current && ticket === epoch.current) {
          setSnapshot(null);
          setError('建议暂不可用，请重新载入或查看建议中心。');
        }
      }
    };
    reader.current = read;
    const focus = () => { void read(); };
    window.addEventListener('focus', focus);
    void read();
    return () => {
      active = false;
      if (activeClient.current === client) activeClient.current = null;
      reader.current = async () => {};
      window.removeEventListener('focus', focus);
    };
  }, [client]);

  useEffect(() => {
    if (syncedClientGeneration.current !== clientGeneration.current) {
      syncedClientGeneration.current = clientGeneration.current;
      return;
    }
    if (!client) return;
    void reader.current();
  }, [client, refreshKey]);

  async function prepare(id: string) {
    if (!client || activeClient.current !== client || !snapshot || activeAction.current !== 0 || !allowed.current) return;
    const generation = clientGeneration.current;
    const actionId = ++actionSequence.current;
    activeAction.current = actionId;
    epoch.current += 1;
    setBusy(true);
    setError('');
    const isCurrent = () => mounted.current && activeClient.current === client
      && generation === clientGeneration.current && activeAction.current === actionId;
    try {
      await beforePrepare();
      if (!isCurrent() || !allowed.current) return;
      const result = await client.preparePlanning(id, { userConfirmed: true,
        expectedVersion: { generation: snapshot.generation, revision: snapshot.revision } });
      if (!isCurrent()) return;
      setSnapshot(result.snapshot);
      if (result.draft) onPrepare(result.draft);
    } catch (cause) {
      if (!isCurrent()) return;
      setError(cause instanceof Error ? cause.message : '建议暂不可处理，请重新载入。');
      // Reflect changed permission / expired metadata without retrying the user's command.
      try {
        const latest = await client.getSnapshot();
        if (isCurrent()) setSnapshot(latest.snapshot);
      } catch {
        if (isCurrent()) setSnapshot(null);
      }
    } finally {
      if (activeAction.current === actionId) {
        activeAction.current = 0;
        if (mounted.current && activeClient.current === client && generation === clientGeneration.current) {
          setBusy(false);
          if (pendingRefresh.current) {
            pendingRefresh.current = false;
            void reader.current();
          }
        }
      }
    }
  }

  const preview = snapshot ? selectHomeSuggestions(snapshot, new Date().toISOString()) : { items: [], total: 0 };
  if (!client || (snapshot && (!snapshot.policy.enabled || (!snapshot.policy.scenarios.task_risk && !snapshot.policy.scenarios.daily_planning)))
    || (!preview.items.length && !error)) return null;
  return <section className="ai-suggestion-preview" aria-labelledby="ai-suggestion-title" aria-busy={busy}>
    <header><h3 id="ai-suggestion-title">待处理建议</h3><button type="button" disabled={busy} onClick={onOpenCenter}>查看建议中心<span aria-hidden="true"> →</span></button></header>
    {preview.items.length > 0 && <p className="ai-suggestion-hint">点击填入规划请求，核对后自行发送。</p>}
    <ul>{preview.items.map(item => <li key={item.id}>
      <div className="ai-suggestion-summary"><span className="ai-suggestion-type">{suggestionTypeLabels[item.type]}</span><h4>{item.title}</h4><p>{item.description}</p></div>
      <button className="ai-suggestion-start" type="button" disabled={busy || !canStart} onClick={() => void prepare(item.id)}>填入规划请求<span aria-hidden="true"> →</span></button>
    </li>)}</ul>
    {preview.total > preview.items.length && <p className="ai-suggestion-hint">另有 {preview.total - preview.items.length} 条，可在建议中心查看。</p>}
    {!canStart && preview.items.length > 0 && <p className="ai-suggestion-hint">请先处理输入草稿或已有方案，并等待保存完成。</p>}
    {error && <div className="ai-suggestion-error"><p role="alert">{error}</p><button type="button" disabled={busy} onClick={() => void reader.current()}>重新载入建议</button></div>}
  </section>;
}
