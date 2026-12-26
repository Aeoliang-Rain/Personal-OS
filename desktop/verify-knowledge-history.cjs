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
        session, isCurrent: () => controls.current, readChatMessages: () => state.chatMessages, onProgress() {},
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

void test('stopping before the catalog returns keeps the user question across revisions without any previous source data', async () => {
  const { send, requests, state, controls } = fixture();
  controls.stopBeforeCatalog = true;
  await send('我的问题还没回答');
  assert.equal(requests.length, 0);
  assert.equal(state.chatMessages[0].knowledgeRevision, undefined);
  assert.equal(state.chatMessages[0].knowledgeStopped, true);
  controls.stopBeforeCatalog = false;
  controls.revision = 'other-directory';
  await send('无关的新问题');
  assert.equal(asked(requests[0]), '无关的新问题');
  assert.deepEqual(requests[0].slice(1, -1), [
    { role: 'user', content: '我的问题还没回答' }, { role: 'assistant', content: '已停止生成。' },
  ]);
  assert.doesNotMatch(JSON.stringify(requests[0]), /test-revision|other-directory/);
});

void test('stopped questions are scoped to the session and profile, independently of the directory revision', async () => {
  const { send, requests, state, controls } = fixture();
  await send('版本一', stop);
  assert.equal(state.chatMessages[0].knowledgeRevision, undefined);
  // A previous app version may already have written a revision on a user message.
  state.chatMessages[0].knowledgeRevision = revision;
  state.chatMessages.push({ ...state.chatMessages[0], knowledgeSession: 'other', text: '其他会话' });
  controls.revision = 'next-version';
  await send('继续');
  assert.deepEqual(prior(requests.at(-1)), ['版本一', '已停止生成。']);
  assert.doesNotMatch(JSON.stringify(requests.at(-1)), /其他会话|test-revision|next-version/);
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
  const { send, requests, state, planningContextStart, controls } = fixture();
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
  const original = structuredClone(state.chatMessages);
  const checks = [];
  controls.check = async input => {
    checks.push(structuredClone(input));
    return { accessRevision: revision, validCitations: [], sourceTitles: [] };
  };
  let pending;
  await send('修改后的问题', () => {
    pending = structuredClone({ history: state.chatMessages, boundary: planningContextStart.current });
  }, target);
  assert.deepEqual(pending, { history: original, boundary: 3 });
  assert.deepEqual(checks, [{ citationIds: [], sources: [] }]);
  assert.doesNotMatch(JSON.stringify(requests[2]), /被替换的回复|old-citation/);
  assert.equal(asked(requests[2]), '修改后的问题');
  assert.deepEqual(prior(requests[2]), [question, answer]);
  assert.deepEqual(state.chatMessages.slice(0, 3), keep);
  assert.equal(state.chatInput, '不要覆盖当前草稿');
  assert.equal(planningContextStart.current, 1);
  await send('下一轮');
  assert.deepEqual(prior(requests[3]), [question, answer, '修改后的问题', answer]);
  assert.doesNotMatch(JSON.stringify(state.chatMessages), /被替换的回复|old-citation/);
});

function citedTurn() {
  const link = { knowledgeSession: session, knowledgeTurnId: 'original-turn' };
  return [
    { ...link, role: 'user', text: '原问题' },
    { ...link, role: 'assistant', text: '原回答。[E1]', knowledgeRevision: revision,
      citations: [{ id: 'E1', citationId: 'original-ref', title: '原资料', page: 1 }] },
  ];
}

for (const { name, fail, notice } of [
  { name: 'network error', fail: () => { throw Error('连接失败'); }, notice: /连接失败/ },
  { name: 'timeout', fail: controller => controller.abort('timeout'), notice: /超时/ },
]) {
  void test(`edit and resend on ${name} keeps the original turn, citations, draft and planning boundary until retry succeeds`, async () => {
    const { state, requests, notices, send, planningContextStart } = fixture(citedTurn());
    const target = state.chatMessages[0];
    planningContextStart.current = 2;
    let pending;
    await send('编辑草稿', controller => {
      pending = structuredClone(state.chatMessages);
      fail(controller);
    }, target);
    assert.deepEqual(pending, citedTurn());
    assert.deepEqual(state.chatMessages, citedTurn());
    assert.equal(planningContextStart.current, 2);
    assert.equal(state.chatInput, '编辑草稿');
    assert.equal(state.chatBusy, false);
    assert.match(notices[0], notice);
    assert.deepEqual(prior(requests[0]), []);
    assert.equal(asked(requests[0]), '编辑草稿');
    state.chatInput = '独立草稿';
    const extra = { role: 'assistant', text: '等待期间到达的消息' };
    await send('编辑草稿', () => { state.chatMessages = [...state.chatMessages, extra]; }, target);
    assert.deepEqual(prior(requests[1]), []);
    assert.deepEqual(state.chatMessages.map(item => item.text), [extra.text, '编辑草稿', answer]);
    assert.equal(state.chatMessages[1].knowledgeTurnId, state.chatMessages[2].knowledgeTurnId);
    assert.notEqual(state.chatMessages[1].knowledgeTurnId, target.knowledgeTurnId);
    assert.ok(state.chatMessages[2].createdAt);
    assert.equal(planningContextStart.current, 0);
    assert.equal(state.chatInput, '独立草稿');
  });
}

void test('stopping a replacement or switching profiles cannot commit a partial edit', async () => {
  for (const switchProfile of [false, true]) {
    const { state, controls, send, planningContextStart } = fixture(citedTurn());
    planningContextStart.current = 2;
    state.chatInput = '独立草稿';
    await send('修改原问题', controller => {
      if (switchProfile) controls.current = false;
      else stop(controller);
    }, state.chatMessages[0]);
    assert.deepEqual(state.chatMessages, citedTurn());
    assert.equal(planningContextStart.current, 2);
    assert.equal(state.chatInput, '独立草稿');
  }
});

void test('a late replacement cannot resurrect a removed target or move the new transcript’s planning boundary', async () => {
  const { state, send, planningContextStart, notices } = fixture(citedTurn());
  const remaining = [{ role: 'user', text: '新消息' }, { role: 'assistant', text: '新回答' }];
  planningContextStart.current = 2;
  await send('编辑草稿', () => { state.chatMessages = structuredClone(remaining); }, state.chatMessages[0]);
  assert.deepEqual(state.chatMessages, remaining);
  assert.equal(planningContextStart.current, 2);
  assert.match(notices[0], /原提问已不存在/);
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

void test('the renderer keeps the full answer locally and sends only the verified excerpt across folder changes', async () => {
  const item = { role: 'user', text: '有效的原问题', knowledgeSession: session, knowledgeTurnId: 'one' };
  const reply = { role: 'assistant', text: '有效的原回复。[E2]', knowledgeSession: session, knowledgeTurnId: 'one',
    knowledgeRevision: 'prior', citations: [{ id: 'E2', citationId: 'local-ref', title: '本机标题', page: 1 }] };
  const { send, requests, controls, state } = fixture([item, reply]);
  const checked = [];
  controls.check = async input => {
    checked.push(structuredClone(input));
    return { accessRevision: revision, validCitations: [{ citationId: 'local-ref', title: '本机标题', text: '原文' }], sourceTitles: [] };
  };
  await send('追问');
  assert.deepEqual(checked, [{ citationIds: ['local-ref'], sources: [] }]);
  assert.deepEqual(prior(requests[0]), [item.text, '上轮引用中仍可核对的原文摘录。\n原文']);
  assert.doesNotMatch(JSON.stringify(requests), /有效的原回复|本机标题|local-ref/);
  assert.doesNotMatch(JSON.stringify(requests[0].slice(1)), /\[E2\]/);
  assert.deepEqual(state.chatMessages.slice(0, 2), [item, reply]);
  assert.equal(state.chatMessages[1].text, '有效的原回复。[E2]');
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
