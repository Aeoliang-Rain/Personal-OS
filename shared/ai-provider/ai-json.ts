import { readConversationResponse } from './conversation-response';
import { requestChatCompletion } from './chat-transport';
// A narrow adapter over the app's existing desktop AI bridge, not another AI SDK.
export async function requestAiJson(
  config: { endpoint: string; apiKey: string; model: string },
  prompt: string,
  system?: string,
  signal?: AbortSignal,
  knowledgeRevision?: string,
): Promise<string> {
  const messages = [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: prompt }];
  const data = await requestChatCompletion({ ...config, messages, knowledgeRevision, responseFormat: 'json', responseTokens: 4096 }, signal);
  return readConversationResponse(data);
}
