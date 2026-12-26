import type { AgentMessage } from '../../../shared/ai-provider/agent-model';
import type { KnowledgeContextResult } from '../../knowledge';

type HistoryQuestion = { role: 'user'; text: string; knowledgeStopped?: boolean };
type HistoryReply = {
  role: 'assistant';
  text: string;
  knowledgeRevision?: string;
  citations?: { citationId: string; title: string }[];
};
export type KnowledgeHistoryItem = HistoryQuestion | HistoryReply;

type Exchange = { question: HistoryQuestion; reply?: HistoryReply };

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

const unavailable = '上次回答已省略，需要时请按当前资料重新核对。';

export function verifiedHistory(exchanges: Exchange[], check: KnowledgeContextResult) {
  const live = new Map(check.validCitations.map(item => [item.citationId, item]));
  const messages: AgentMessage[] = [];
  for (const { question, reply } of exchanges) {
    // The user's own words belong to the conversation. Only the reply depends on sources.
    let content = unavailable;
    if (!reply) {
      content = '已停止生成。';
    } else if (reply.citations?.length) {
      const fragments = reply.citations.flatMap(({ citationId }) => {
        const current = live.get(citationId);
        return current ? [current.text] : [];
      });
      // A valid duplicate may have a new filename. Old prose can mention the retired one.
      const intact = fragments.length === reply.citations.length
        && reply.citations.every(({ citationId, title }) => live.get(citationId)?.title === title);
      if (intact) content = reply.text;
      else if (fragments.length) content = '上次回答的来源有变化。仍可核对的原文如下。\n' + fragments.join('\n');
    } else if (reply.knowledgeRevision === check.accessRevision) {
      // Uncited catalog statistics are only valid for the original snapshot.
      content = reply.text;
    }
    messages.push({ role: 'user', content: question.text.slice(0, 1500) },
      { role: 'assistant', content: content.slice(0, 1500) });
  }
  return messages;
}
