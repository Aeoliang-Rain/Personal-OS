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
  const providerRequest = { current: null }, planningContextStart = { current: 0 };
  const controls = { revision, current: true, stopBeforeCatalog: false,
    check: async () => ({ accessRevision: controls.revision, validCitations: [], sourceTitles: [] }) };
  const requests = [], notices = [];
  const setter = key => update => { state[key] = typeof update === 'function' ? update(state[key]) : update; };
  async function send(text, duringRequest = () => {}, edit) {
    if (!edit) state.chatInput = text;
    await turns.sendAssistantTurn({
      ...state, providerRequest, planningContextStart,
      setChatMessages: setter('chatMessages'), setChatInput: setter('chatInput'), setChatBusy: setter('chatBusy'),
      setCanCancelProvider() {}, showNotice: value => notices.push(value),
      appendChatMessage: (set, message) => set(current => [...current, message]),
      characterReaction: { startRequest: () => ({ answer() {}, failed() {} }) },
      knowledgeTurn: {
        session, isCurrent: () => controls.current, onProgress() {},
        edit: edit && { turnId: edit.knowledgeTurnId, text },
        knowledge: {
          checkKnowledgeContext: controls.check,
          async knowledgeTool() {
            if (controls.stopBeforeCatalog) providerRequest.current.abort('stop-generation');
            return { data: { total: 1, searchable: 1 }, evidence: [], accessRevision: controls.revision };
          },
        },
        async model(messages) {
          requests.push(structuredClone(messages));
          duringRequest(providerRequest.current);
          return { content: JSON.stringify({ answer: edit ? '@count' : answer, citations: [] }), calls: [] };
        },
      },
    });
  }
  return { state, requests, notices, send, controls, planningContextStart };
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

const stop = controller => controller.abort('stop-generation');
const prior = request => request.slice(1, -1).map(message => message.content);
const asked = request => JSON.parse(request.at(-1).content).question;

void test('stop generation retains the question immediately for 继续 and across a completed follow-up', async () => {
  const { send, requests, state, notices } = fixture();
  await send('A：讲一下折射定律', controller => {
    state.chatInput = '新草稿';
    stop(controller);
  });
  assert.equal(requests.length, 1);
  assert.equal(state.chatInput, '新草稿');
  assert.deepEqual(state.chatMessages.map(m => m.text), ['A：讲一下折射定律']);
  assert.equal(state.chatMessages[0].knowledgeStopped, true);
  assert.deepEqual(notices, ['已停止生成']);
  await send('继续');
  assert.deepEqual(prior(requests[1]), ['A：讲一下折射定律', '已停止生成。']);
  assert.equal(asked(requests[1]), '继续');
  await send('再举个例子');
  assert.deepEqual(prior(requests[2]).slice(0, 3), ['A：讲一下折射定律', '已停止生成。', '继续']);
});

void test('stopping while the catalog is pending preserves just the question and no tool data', async () => {
  const { send, requests, controls } = fixture();
  controls.stopBeforeCatalog = true;
  await send('等待目录中');
  assert.equal(requests.length, 0);
  controls.stopBeforeCatalog = false;
  await send('继续');
  assert.deepEqual(prior(requests[0]), ['等待目录中', '已停止生成。']);
});

void test('a stopped question never brings back history from a different directory revision or profile', async () => {
  const { send, requests, state, controls } = fixture();
  await send('版本一', stop);
  assert.equal(state.chatMessages[0].knowledgeRevision, revision);
  controls.revision = 'next-version';
  await send('继续');
  assert.deepEqual(prior(requests.at(-1)), []);
  await send('旧档案', controller => { controls.current = false; stop(controller); });
  assert.ok(!state.chatMessages.some(item => item.text === '旧档案'));
});

void test('editing a stopped question removes both its text and stop marker before dispatch', async () => {
  const { send, requests, state } = fixture();
  await send('旧问题 A', stop);
  const original = state.chatMessages[0];
  assert.ok(original);
  await send('修改版 A', undefined, original);
  assert.deepEqual(prior(requests[1]), []);
  assert.equal(asked(requests[1]), '修改版 A');
  assert.deepEqual(state.chatMessages.map(m => m.text), ['修改版 A', answer]);
  await send('继续');
  assert.deepEqual(prior(requests[2]), ['修改版 A', answer]);
});

void test('edit and resend removes exactly one exchange, its citation and saved context despite identical text', async () => {
  const { send, requests, state, planningContextStart } = fixture();
  await send(question);
  const [target, old] = state.chatMessages;
  old.text = '被替换的回复';
  old.citations = [{ citationId: 'old-citation' }];
  const unrelated = { role: 'assistant', text: '普通聊天' };
  state.chatMessages.push(unrelated);
  planningContextStart.current = 3;
  await send(question);
  const keep = state.chatMessages.slice(2);
  state.chatInput = '不要覆盖当前草稿';
  await send('修改后的问题', () => {
    assert.doesNotMatch(JSON.stringify(state.chatMessages), /被替换的回复|old-citation/);
  }, target);
  assert.equal(asked(requests[2]), '修改后的问题');
  assert.deepEqual(prior(requests[2]), [question, answer]);
  assert.deepEqual(state.chatMessages.slice(0, 3), keep);
  assert.equal(state.chatInput, '不要覆盖当前草稿');
  assert.equal(planningContextStart.current, 1);
  await send('下一轮');
  assert.deepEqual(prior(requests[3]), [question, answer, '修改后的问题', answer]);
  assert.doesNotMatch(JSON.stringify(state.chatMessages), /被替换的回复|old-citation/);
});

void test('stale and cross-session edits cannot remove or submit messages', async () => {
  const other = { role: 'user', text: '别的会话', knowledgeSession: 'other', knowledgeTurnId: 'other-turn' };
  const { send, requests, state } = fixture([other]);
  state.chatInput = '保留草稿';
  await send('不许改写', undefined, other);
  await send('不存在', undefined, { knowledgeTurnId: 'missing' });
  assert.equal(requests.length, 0);
  assert.deepEqual(state.chatMessages, [other]);
});

void test('the renderer hands citation IDs to the local check and preserves a still-active answer across folder changes', async () => {
  const item = { role: 'user', text: '有效的原问题', knowledgeSession: session, knowledgeTurnId: 'one' };
  const reply = { role: 'assistant', text: '有效的原回复。[E2]', knowledgeSession: session, knowledgeTurnId: 'one',
    knowledgeRevision: 'prior', citations: [{ id: 'E2', citationId: 'local-ref', title: '本机标题', page: 1 }] };
  const { send, requests, controls } = fixture([item, reply]);
  const checked = [];
  controls.check = async input => {
    checked.push(structuredClone(input));
    return { accessRevision: revision, validCitations: [{ citationId: 'local-ref', title: '本机标题', text: '原文' }], sourceTitles: [] };
  };
  await send('追问');
  assert.deepEqual(checked, [{ citationIds: ['local-ref'], sources: [] }]);
  assert.deepEqual(prior(requests[0]), [item.text, reply.text]);
  assert.doesNotMatch(JSON.stringify(requests), /本机标题|local-ref/);
});

void test('a renamed active duplicate permits the excerpt, not the disabled filename in old prose', async () => {
  const item = { role: 'user', text: '提交什么？', knowledgeSession: session, knowledgeTurnId: 'one' };
  const reply = { role: 'assistant', text: '《停用目录中的文件名》说要提交报告。[E1]', knowledgeSession: session,
    knowledgeTurnId: 'one', knowledgeRevision: 'prior', citations: [{ id: 'E1', citationId: 'ref', title: '停用目录中的文件名', page: 1 }] };
  const { send, requests, controls } = fixture([item, reply]);
  controls.check = async () => ({ accessRevision: revision, validCitations: [
    { citationId: 'ref', title: '当前副本', text: '请提交报告。' },
  ], sourceTitles: [] });
  await send('再说一下');
  const sent = JSON.stringify(requests[0]);
  assert.match(sent, /请提交报告/);
  assert.doesNotMatch(sent, /停用目录中的文件名/);
});
