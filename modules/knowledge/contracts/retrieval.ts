import type { KnowledgeCitationSource } from './citation/citation-types';

/** The host resolves an evidence ID to a local anchor. No filesystem scope is accepted. */
export interface KnowledgeToolRequest {
  name: 'knowledge_catalog' | 'knowledge_search' | 'knowledge_read';
  args: Record<string, unknown>;
  source?: KnowledgeCitationSource;
}

export interface KnowledgeToolResult {
  /** Local only. The main process rechecks this revision before sending tool data. */
  accessRevision: string;
  data: Record<string, unknown>;
  /** The host keeps source locally and substitutes a short per-turn reference. */
  evidence: Array<{ source: KnowledgeCitationSource; text: string; title: string }>;
}
