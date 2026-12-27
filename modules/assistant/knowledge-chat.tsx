'use client';

import { useState, type KeyboardEvent } from 'react';
import { BookOpen, Pencil, X } from 'lucide-react';
import type { KnowledgeDesktopApi } from '../knowledge';
import type { KnowledgeAnswerCitation } from './agent/knowledge-agent';
import './knowledge-chat.css';

export type KnowledgeSession = {
  mode: 'native' | 'json';
  id: string;
};

// The module instance belongs to this renderer. Never retain credentials or session IDs.
const protocolChoices = new Map<string, KnowledgeSession['mode']>();

type ControlsProps = {
  endpoint: string;
  model: string;
  provider: string;
  busy: boolean;
  value: KnowledgeSession | null;
  onChange: (value: KnowledgeSession | null) => void;
};

export function KnowledgeControls({ provider, endpoint, model, busy, value, onChange }: ControlsProps) {
  const connection = JSON.stringify([endpoint, model]);
  if (!value) {
    return <button className="knowledge-trigger" type="button" disabled={busy}
      onClick={() => onChange({ mode: protocolChoices.get(connection) ?? 'native', id: crypto.randomUUID() })}>
      <BookOpen size={15} aria-hidden="true" />问资料
    </button>;
  }

  return <div className="knowledge-mode">
    <div className="knowledge-controls">
      <BookOpen size={15} aria-hidden="true" />
      <strong>资料问答</strong>
      <select aria-label="工具调用方式" value={value.mode} disabled={busy}
        onChange={event => {
          const mode = event.target.value === 'json' ? 'json' : 'native';
          protocolChoices.set(connection, mode);
          onChange({ ...value, mode });
        }}>
        <option value="native">原生函数调用</option>
        <option value="json">JSON 兼容</option>
      </select>
      <button type="button" aria-label="退出资料问答" disabled={busy} onClick={() => onChange(null)}><X size={15} /></button>
    </div>
    <small>仅问答，不改日程。发送时，{provider} 会收到资料库概览，按需获取标题和原文片段。</small>
  </div>;
}

type KnowledgeQuestionProps = {
  text: string;
  busy: boolean;
  onResend: (text: string) => void;
};

function focusQuestionEditor(editor: HTMLTextAreaElement | null) {
  editor?.focus();
}

export function KnowledgeQuestion({ text, busy, onResend }: KnowledgeQuestionProps) {
  const [draft, setDraft] = useState<string | null>(null);
  if (draft === null) return <>
    <p>{text}</p>
    <button type="button" className="knowledge-edit" disabled={busy} onClick={() => setDraft(text)}>
      <Pencil size={12} aria-hidden="true" />编辑
    </button>
  </>;

  const question = draft.trim();
  const tooLong = question.length > 6000;
  const canSend = !busy && !!question && !tooLong;

  function cancelOnEscape(event: KeyboardEvent) {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    if (!busy) setDraft(null);
  }

  return <div className="knowledge-editor">
    <textarea ref={focusQuestionEditor} aria-label="编辑提问" aria-invalid={tooLong} rows={3}
      value={draft} readOnly={busy} onKeyDown={cancelOnEscape} onChange={event => setDraft(event.target.value)} />
    {tooLong && <small role="alert">请将问题缩短到 6000 个字符以内。</small>}
    <div className="knowledge-editor-actions">
      <button type="button" disabled={busy} onKeyDown={cancelOnEscape} onClick={() => setDraft(null)}>取消编辑</button>
      <button type="button" onKeyDown={cancelOnEscape} disabled={!canSend} onClick={() => {
        if (!canSend) return;
        // The replacement gets a new turn key on success. Keep this editor for retries.
        onResend(question);
      }}>重新发送</button>
    </div>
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
