const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const { load } = require('../tooling/module-dev/load-test-module.cjs');

// Exercise the renderer turn and real knowledge agent, without loading the planner or calendar.
const filename = path.resolve(__dirname, '../modules/assistant/send-turn.ts');
const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const turns = {};
vm.compileFunction(code, ['exports', 'require'], { filename })(turns, name => {
  if (name === '@/lib/ai-schedule') return { shanghaiClock: () => ({ date: '2026-10-21' }) };
  if (name === './chat-message' || name === './agent/knowledge-agent') return load(path.resolve(path.dirname(filename), name + '.ts'));
  return {};
});

const question = '这里有多少资料？';
const answer = '资料库中有一份资料。';
const session = 'test-session';
const revision = 'test-revision';

function fixture(chatMessages = []) {
  const state = { chatMessages, chatInput: '', chatBusy: false };
  const providerRequest = { current: null };
  const requests = [], notices = [];
  const setter = key => update => { state[key] = typeof update === 'function' ? update(state[key]) : update; };
  async function send(text, duringRequest = () => {}) {
    state.chatInput = text;
    await turns.sendAssistantTurn({
      ...state, providerRequest, planningContextStart: { current: 0 },
      setChatMessages: setter('chatMessages'), setChatInput: setter('chatInput'), setChatBusy: setter('chatBusy'),
      setCanCancelProvider() {}, showNotice: value => notices.push(value),
      appendChatMessage: (set, message) => set(current => [...current, message]),
      characterReaction: { startRequest: () => ({ answer() {}, failed() {} }) },
      knowledgeTurn: {
        session, isCurrent: () => true, onProgress() {},
        knowledge: {
          async knowledgeTool() { return { data: { total: 1, searchable: 1 }, evidence: [], accessRevision: revision }; },
        },
        async model(messages) {
          requests.push(structuredClone(messages));
          duringRequest(providerRequest.current);
          return { content: JSON.stringify({ answer, citations: [] }), calls: [] };
        },
      },
    });
  }
  return { state, requests, notices, send };
}

void test('cancel A, complete B, then send C: only the completed B exchange reaches the model', async () => {
  const { send, requests, state, notices } = fixture();
  await send('A：已取消的提问', controller => controller.abort());
  const draft = state.chatInput;
  await send(question);
  await send('C：哪些资料已解析？');
  assert.deepEqual(notices, ['已取消资料问答']);
  assert.equal(requests.length, 3);
  assert.deepEqual(requests[2].slice(1, -1), [
    { role: 'user', content: question }, { role: 'assistant', content: answer },
  ]);
  assert.equal(draft, '');
  assert.equal(state.chatMessages.length, 4);
});

void test('failure and timeout remove only the pending message and keep a draft typed meanwhile', async () => {
  const earlier = { role: 'user', text: question, knowledgeSession: session };
  const reply = { role: 'assistant', text: answer, knowledgeSession: session, knowledgeRevision: revision };
  const other = { role: 'assistant', text: '其他消息' };
  for (const failure of [controller => controller.abort('timeout'), () => { throw Error('连接失败'); }]) {
    const { send, state, notices } = fixture([earlier, reply]);
    await send(question, controller => {
      state.chatInput = '尚未发送的新提问';
      state.chatMessages = [...state.chatMessages, other];
      failure(controller);
    });
    assert.equal(notices.length, 1);
    assert.equal(state.chatInput, '尚未发送的新提问');
    assert.deepEqual(state.chatMessages, [earlier, reply, other]);
  }
});

void test('orphaned history and interrupted or cross-session pairs are never replayed', async () => {
  const user = { role: 'user', text: '孤立问题', knowledgeSession: session };
  const reply = { role: 'assistant', text: '孤立回答', knowledgeSession: session, knowledgeRevision: revision };
  const { send, requests } = fixture([
    user, { ...reply, knowledgeSession: 'other' }, reply, user, { role: 'assistant', text: '普通对话' }, reply, user,
  ]);
  await send(question);
  assert.deepEqual(requests[0].slice(1, -1), []);
});
