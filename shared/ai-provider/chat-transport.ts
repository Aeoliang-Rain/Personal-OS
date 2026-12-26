export type AiConfig = { endpoint: string; apiKey: string; model: string };
type FunctionCall = { id: string; type: 'function'; function: { name: string; arguments: string } };
type ChatRequest = AiConfig & {
  requestId?: string;
  /** IPC only. Never include this value in the provider payload. */
  knowledgeRevision?: string;
  messages: Array<{ role: string; content: string; tool_calls?: FunctionCall[]; tool_call_id?: string }>;
  tools?: Array<{ type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } }>;
  responseFormat?: 'json';
  responseTokens?: number;
};
export class KnowledgeContextChangedError extends Error {
  constructor() { super('资料库已变化，请重新提问。'); }
}
type Completion<Content> = {
  knowledgeRefreshRequired?: boolean;
  choices?: { finish_reason?: string; message?: { content?: Content; tool_calls?: unknown } }[];
};

// Existing text-only callers never have to handle a tool-only response.
export type AiChat = {
  (request: ChatRequest & { tools?: never }): Promise<Completion<string>>;
  (request: ChatRequest): Promise<Completion<string | null>>;
};

/** One request per ID. A single turn may reuse the same signal across requests. */
export async function requestChatCompletion(input: ChatRequest, signal?: AbortSignal): Promise<Completion<string | null>> {
  signal?.throwIfAborted();
  const bridge = window.qishiDesktop;
  if (bridge) {
    const requestId = crypto.randomUUID();
    const cancel = () => { void bridge.cancelAiChat?.(requestId).catch(() => {}); };
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      const data = await bridge.aiChat({ ...input, requestId });
      signal?.throwIfAborted();
      if (input.knowledgeRevision !== undefined && data.knowledgeRefreshRequired === true && !data.choices) {
        throw new KnowledgeContextChangedError();
      }
      return data;
    } catch (error) {
      // The desktop bridge reports both user cancellation and timeouts as an abort.
      signal?.throwIfAborted();
      throw error;
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
  }

  if (input.knowledgeRevision !== undefined) throw new Error('无法核对资料库状态，请使用桌面端。');
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.addEventListener('abort', cancel, { once: true });
  const timeout = setTimeout(cancel, 180_000);
  try {
    const base = input.endpoint.replace(/\/+$/, '');
    const response = await fetch(base.endsWith('/chat/completions') ? base : `${base}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(input.apiKey ? { Authorization: `Bearer ${input.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: input.model,
        messages: input.messages,
        max_tokens: 4096,
        ...(input.responseFormat === 'json' ? { response_format: { type: 'json_object' } } : {}),
        ...(input.tools?.length ? { tools: input.tools } : {}),
        ...(input.tools && new URL(base).hostname === 'api.deepseek.com' ? { thinking: { type: 'disabled' } } : {}),
      }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`AI 接口 ${response.status}`);
    const data = await response.json() as Completion<string | null>;
    controller.signal.throwIfAborted();
    return data;
  } finally {
    signal?.removeEventListener('abort', cancel);
    clearTimeout(timeout);
  }
}
