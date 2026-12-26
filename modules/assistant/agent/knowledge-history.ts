import type { AgentMessage } from '../../../shared/ai-provider/agent-model';
import type { KnowledgeContextResult } from '../../knowledge';

export type KnowledgeHistoryItem = {
  role: 'assistant' | 'user';
  text: string;
  knowledgeRevision?: string;
  knowledgeStopped?: boolean;
  citations?: { citationId: string; title: string }[];
};

type Exchange = { question: KnowledgeHistoryItem; reply?: KnowledgeHistoryItem };

// Bound the local checks as well as the model input to three turns and eight citations per turn.
export function recentExchanges(history: readonly KnowledgeHistoryItem[]) {
  const exchanges: Exchange[] = [];
  for (let i = history.length - 1; i >= 0 && exchanges.length < 3; i--) {
    const item = history[i];
    if (item.role === 'user' && item.knowledgeStopped) {
      exchanges.unshift({ question: item });
      continue;
    }
    const question = history[i - 1];
    if (item.role !== 'assistant' || question?.role !== 'user' || question.knowledgeStopped) continue;
    if (item.citations && item.citations.length > 8) continue;
    exchanges.unshift({ question, reply: item });
    i--;
  }
  const citationIds = [...new Set(exchanges.flatMap(({ reply }) => reply?.citations?.map(item => item.citationId) ?? []))];
  return { exchanges, citationIds };
}

export function verifiedHistory(exchanges: Exchange[], check: KnowledgeContextResult) {
  const live = new Map(check.validCitations.map(item => [item.citationId, item]));
  const messages: AgentMessage[] = [];
  for (const { question, reply } of exchanges) {
    let content: string;
    if (!reply) {
      if (question.knowledgeRevision !== undefined && question.knowledgeRevision !== check.accessRevision) continue;
      content = '已停止生成。';
    } else if (reply.citations?.length) {
      const fragments = reply.citations.flatMap(({ citationId }) => {
        const current = live.get(citationId);
        return current ? [current.text] : [];
      });
      if (!fragments.length) continue;
      // A valid duplicate may have a new filename. Old prose can mention the retired one.
      const intact = fragments.length === reply.citations.length
        && reply.citations.every(({ citationId, title }) => live.get(citationId)?.title === title);
      content = intact ? reply.text : '上次回答的来源有变化。仍可核对的原文如下。\n' + fragments.join('\n');
    } else {
      // Uncited catalog statistics are only valid for the original snapshot.
      if (reply.knowledgeRevision !== check.accessRevision) continue;
      content = reply.text;
    }
    messages.push({ role: 'user', content: question.text.slice(0, 1500) },
      { role: 'assistant', content: content.slice(0, 1500) });
  }
  return messages;
}
