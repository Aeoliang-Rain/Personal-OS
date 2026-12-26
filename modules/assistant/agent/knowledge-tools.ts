import type { AgentCall, AgentTool } from '../../../shared/ai-provider/agent-model';
import type { KnowledgeCitationSource, KnowledgeToolRequest } from '../../knowledge';

type Field = { description?: string } & (
  | { type: 'string'; enum?: string[]; pattern?: string; minLength?: number; maxLength?: number }
  | { type: 'integer'; minimum: number; maximum: number }
  | { type: 'array'; minItems: number; maxItems: number; items: Field }
);

const filter = {
  course: { type: 'string', description: '概览中的完整课程名', minLength: 1, maxLength: 100 },
  category: { type: 'string', enum: ['course_material', 'lecture_slide', 'note', 'assignment', 'solution', 'reference', 'exam', 'textbook', 'other', 'unknown'] },
} satisfies Record<string, Field>;

type Name = KnowledgeToolRequest['name'];
const definitions: Record<Name, { label: string; description: string; properties: Record<string, Field>; required: string[] }> = {
  knowledge_catalog: {
    label: '查看资料库概览',
    description: '按课程、分类或标题查看资料库。空参数仅统计课程和分类，列文件请指定 limit 或筛选条件。',
    properties: {
      ...filter,
      keyword: { type: 'string', minLength: 1, maxLength: 100, description: '标题或文件名中包含的关键词' },
      limit: { type: 'integer', minimum: 1, maximum: 10 },
    },
    required: [],
  },
  knowledge_search: {
    label: '检索资料正文',
    description: '在资料库的正文中检索，返回可引用的短摘录。可尝试同义词或去掉筛选条件。',
    properties: {
      ...filter,
      queries: {
        type: 'array', minItems: 1, maxItems: 3, items: { type: 'string', minLength: 2, maxLength: 120 },
        description: '每条查询含 1 至 8 个空格分隔的关键词，每个词至少两个字符。不同查询可使用同义词。',
      },
      topK: { type: 'integer', minimum: 1, maximum: 8 },
    },
    required: ['queries'],
  },
  knowledge_read: {
    label: '核对摘录上下文',
    description: '根据本轮已有的证据编号，向前、向后或向两侧补读同页原文。',
    properties: {
      evidenceId: { type: 'string', pattern: '^E[1-9][0-9]*$', description: '例如 E1' },
      direction: { type: 'string', enum: ['before', 'around', 'after'] },
      maxCharacters: { type: 'integer', minimum: 1, maximum: 1200 },
    },
    required: ['evidenceId'],
  },
};

export const knowledgeTools: AgentTool[] = Object.entries(definitions).map(([name, tool]) => ({
  name, description: tool.description,
  parameters: { type: 'object', properties: tool.properties, required: tool.required, additionalProperties: false },
}));

function valid(field: Field, value: unknown): boolean {
  if (field.type === 'integer') return typeof value === 'number' && Number.isInteger(value)
    && value >= field.minimum && value <= field.maximum;
  if (field.type === 'array') return Array.isArray(value) && value.length >= field.minItems
    && value.length <= field.maxItems && value.every(item => valid(field.items, item));
  return typeof value === 'string' && value.trim().length >= (field.minLength ?? 1)
    && value.length <= (field.maxLength ?? 100) && (!field.enum || field.enum.includes(value))
    && (!field.pattern || new RegExp(field.pattern).test(value));
}

/** Model input supplies filters, never the native document locator. */
export function prepareTool(call: AgentCall, sourceFor: (id: string) => KnowledgeCitationSource | undefined) {
  if (!Object.hasOwn(definitions, call.name)) throw new Error('工具不可用，请使用已列出的工具。');
  const name = call.name as Name;
  const tool = definitions[name];
  let raw: unknown;
  try { raw = JSON.parse(call.arguments); } catch { throw new Error('工具参数必须是 JSON 对象。'); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)
      || Object.keys(raw).some(key => !Object.hasOwn(tool.properties, key))
      || tool.required.some(key => !Object.hasOwn(raw, key))) throw new Error('请按工具定义提供参数，不要添加额外字段。');
  const args: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(tool.properties)) {
    if (!Object.hasOwn(raw, key)) continue;
    const value = (raw as Record<string, unknown>)[key];
    if (!valid(field, value)) throw new Error(`请核对参数 ${key} 的类型和范围。`);
    args[key] = typeof value === 'string' ? value.trim() : value;
  }
  if (name === 'knowledge_search') {
    args.queries = [...new Set((args.queries as string[]).map(query => {
      const terms = query.trim().split(/\s+/);
      if (terms.length > 8 || terms.some(term => Array.from(term).length < 2)) throw new Error('每条查询最多 8 个词，每个词至少两个字符。');
      return terms.join(' ');
    }))];
  }
  const key = JSON.stringify({ name, args });
  const request: KnowledgeToolRequest = { name, args };
  if (name === 'knowledge_read') {
    const source = sourceFor(args.evidenceId as string);
    if (!source) throw new Error('只能补读本轮已返回的证据编号。');
    request.source = source;
    delete args.evidenceId;
  }
  return { key, request, label: tool.label };
}
