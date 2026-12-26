'use client';

import { useState } from 'react';
import { BookOpen, X } from 'lucide-react';
import type { KnowledgeDesktopApi } from '../knowledge';
import type { KnowledgeAnswerCitation } from './agent/knowledge-agent';
import './knowledge-chat.css';

export type KnowledgeSession = {
  mode: 'native' | 'json';
  id: string;
};

type ControlsProps = {
  provider: string;
  busy: boolean;
  value: KnowledgeSession | null;
  onChange: (value: KnowledgeSession | null) => void;
};

export function KnowledgeControls({ provider, busy, value, onChange }: ControlsProps) {
  if (!value) {
    return <button className="knowledge-trigger" type="button" disabled={busy}
      onClick={() => onChange({ mode: 'native', id: crypto.randomUUID() })}>
      <BookOpen size={15} aria-hidden="true" />问资料
    </button>;
  }

  return <div className="knowledge-mode">
    <div className="knowledge-controls">
      <BookOpen size={15} aria-hidden="true" />
      <strong>资料问答</strong>
      <select aria-label="工具调用方式" value={value.mode} disabled={busy}
        onChange={event => onChange({ ...value, mode: event.target.value === 'json' ? 'json' : 'native' })}>
        <option value="native">原生函数调用</option>
        <option value="json">JSON 兼容</option>
      </select>
      <button type="button" aria-label="退出资料问答" disabled={busy} onClick={() => onChange(null)}><X size={15} /></button>
    </div>
    <small>仅问答，不改日程。发送时，{provider} 会收到资料库概览，按需获取标题和原文片段。</small>
  </div>;
}

type CitationProps = {
  api: Pick<KnowledgeDesktopApi, 'getCitation' | 'resolveCitation' | 'openCitation'>;
  sources?: KnowledgeAnswerCitation[];
};

export function AnswerSources({ api, sources }: CitationProps) {
  const [selected, setSelected] = useState('');
  const [excerpt, setExcerpt] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  if (!sources?.length) return null;

  async function inspect(id: string, open = false) {
    setBusy(true);
    setSelected(id);
    setNotice('');
    if (!open) setExcerpt('');
    try {
      const citation = await api.getCitation(id);
      if (!citation) throw Error();
      if (open) {
        const result = await api.openCitation(citation);
        if (!result.opened) throw Error();
        setNotice('已用系统默认应用打开原文件。');
      } else {
        const result = await api.resolveCitation(citation);
        if (!result.valid || !result.fragment) throw Error();
        setExcerpt(result.fragment.text);
      }
    } catch {
      setExcerpt('');
      setNotice('原文已变化或暂时无法访问，请检查来源并重新检索。');
    } finally { setBusy(false); }
  }

  return <div className="answer-sources">
    {sources.map(item => <button type="button" key={item.id} disabled={busy}
      aria-pressed={item.citationId === selected} onClick={() => void inspect(item.citationId)}>
      [{item.id}] {item.title} · 第 {item.page} 页
    </button>)}
    {excerpt && <blockquote>{excerpt}<button type="button" disabled={busy} onClick={() => void inspect(selected, true)}>打开原文件</button></blockquote>}
    {(busy || notice) && <output>{busy ? '正在核对原文…' : notice}</output>}
  </div>;
}
