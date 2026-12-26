const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

const config = { endpoint: 'https://api.deepseek.com', apiKey: 'fixture-key', model: 'fixture' };
const messages = [{ role: 'system', content: '只输出业务 JSON' }, { role: 'user', content: '课件讲了什么' }];
const tools = [{ name: 'search', description: '检索', parameters: { type: 'object', properties: {} } }];
const command = { id: 'call_1', type: 'function', function: { name: 'search', arguments: '{"query":"测试"}' } };
const answer = JSON.stringify({ answer: '资料摘要 [E1]', citations: ['E1'] });
const result = (content, tool_calls, finish_reason = 'stop') => ({ choices: [{ finish_reason, message: { content, tool_calls } }] });
const withResults = ({ calls, content }) => [
  ...messages, { role: 'assistant', content, tool_calls: calls },
  ...calls.map(call => ({ role: 'tool', tool_call_id: call.id, content: '{"evidence":["E1"]}' })),
];

// Connect the real TypeScript adapter and Electron handlers with an in-memory provider.
function fixture({ web = false, knowledge } = {}) {
  const handlers = new Map(), sent = [], pending = [], requests = [], cancelled = [];
  const fetch = async (url, options) => {
    assert.equal(url, config.endpoint + '/chat/completions');
    assert.equal(options.headers.Authorization, 'Bearer fixture-key');
    sent.push(JSON.parse(options.body));
    assert.ok(pending.length, 'unexpected extra provider request');
    const next = pending.shift();
    const data = typeof next === 'function' ? await next(options.signal) : next;
    return { ok: true, text: async () => JSON.stringify(data), json: async () => data };
  };
  const electron = {
    net: { fetch }, app: { requestSingleInstanceLock: () => false, quit() {} },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8'), {
    require: name => name === 'electron' ? electron
      : knowledge && name === './knowledge-bridge.cjs' ? { registerKnowledgeBridge: () => knowledge } : require(name),
    __dirname, process, Buffer, URL, AbortController, setTimeout, clearTimeout,
  });
  const event = { sender: {} };
  const desktop = {
    aiChat: async input => {
      requests.push(input);
      // Electron IPC clones values into the receiver's realm.
      return structuredClone(await handlers.get('qishi:ai-chat')(event, structuredClone(input)));
    },
    cancelAiChat: async id => { cancelled.push(id); await handlers.get('qishi:ai-cancel')(event, id); },
  };
  const window = web ? {} : { qishiDesktop: desktop };
  const cache = new Map();
  function load(name) {
    if (cache.has(name)) return cache.get(name);
    const filename = path.resolve(__dirname, '../shared/ai-provider', name + '.ts');
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const target = {};
    cache.set(name, target);
    vm.compileFunction(code, ['require', 'exports', 'window', 'fetch'], { filename })(load, target, window, fetch);
    return target;
  }
  const model = mode => load('./agent-model').createAgentModel(config, mode);
  return { model, pending, sent, requests, cancelled, desktop, requestAiJson: load('./ai-json').requestAiJson };
}

for (const web of [false, true]) {
  const platform = web ? 'browser' : 'desktop';

  void test(platform + ': native calls accept null content, keep paired results and disable tools at the final step', async () => {
    const { model, pending, sent, requests } = fixture({ web });
    const invoke = model('native');
    const { signal } = new AbortController();
    const second = { ...command, id: 'call_2' };
    pending.push(result(null, [command, second], 'tool_calls'), result(answer));
    const first = await invoke(messages, tools, signal);
    assert.equal(first.content, '');
    assert.deepEqual(first.calls, [command, second].map(call => ({ id: call.id, ...call.function })));
    const final = await invoke(withResults(first), [], signal);
    assert.deepEqual(final, { content: answer, calls: [] });
    assert.deepEqual(sent[0].tools, [{ type: 'function', function: tools[0] }]);
    assert.equal(sent[0].response_format, undefined);
    assert.equal(sent[0].thinking.type, 'disabled');
    assert.equal(sent[1].tools, undefined);
    assert.deepEqual(sent[1].messages[2].tool_calls, [command, second]);
    assert.deepEqual(sent[1].messages.slice(3).map(m => [m.role, m.tool_call_id]), [['tool', 'call_1'], ['tool', 'call_2']]);
    if (!web) assert.notEqual(requests[0].requestId, requests[1].requestId);
  });

  void test(platform + ': JSON mode sends no native tools, accepts both wrapped and direct final answers', async () => {
    const { model, pending, sent } = fixture({ web });
    const invoke = model('json');
    const { signal } = new AbortController();
    pending.push(result('{"calls":[{"name":"search","arguments":{"query":"测试"}}]}'),
      result(JSON.stringify({ content: answer })), result(answer));
    const first = await invoke(messages, tools, signal);
    assert.equal(first.calls.length, 1);
    assert.equal(first.calls[0].arguments, command.function.arguments);
    assert.equal(sent[0].tools, undefined);
    assert.equal(sent[0].response_format.type, 'json_object');
    assert.match(sent[0].messages[0].content, /search/);
    assert.deepEqual(await invoke(withResults(first), [], signal), { content: answer, calls: [] });
    const history = JSON.parse(sent[1].messages[1].content);
    assert.equal(history.at(-2).calls[0].id, history.at(-1).tool_call_id);
    assert.equal(history.at(-1).content, '{"evidence":["E1"]}');
    assert.deepEqual(await invoke(messages, tools, signal), { content: answer, calls: [] });
  });
}

void test('reject incomplete or malformed calls before executing anything, without fallback', async () => {
  const { model, pending, sent } = fixture();
  const { signal } = new AbortController();
  const native = model('native'), json = model('json');
  pending.push(result(null, [command], 'length'), result(null, [command, command]),
    result(null, [{ ...command, function: { name: 'search', arguments: '{' } }]),
    result('text', [command]), result('{"calls":[{"name":"search","arguments":[]}]}'),
    result('{"calls":[{"name":"search","arguments":{}}]}'), result('{"calls":[],"content":"answer"}'),
    result('示例 {"calls":[{"name":"search","arguments":{}}]}'), result('{"calls":[]}', undefined, 'length'));
  await assert.rejects(native(messages, tools, signal), /完整/);
  await assert.rejects(native(messages, tools, signal), /编号/);
  await assert.rejects(native(messages, tools, signal), /JSON/);
  await assert.rejects(native(messages, [], signal), /最终答案/);
  await assert.rejects(json(messages, tools, signal), /对象/);
  await assert.rejects(json(messages, [], signal), /最终答案/);
  await assert.rejects(json(messages, tools, signal), /同时/);
  await assert.rejects(json(messages, tools, signal), /完整的 JSON/);
  await assert.rejects(json(messages, tools, signal), /完整的 JSON/);
  await assert.rejects(native(Array(31).fill(messages[0]), tools, signal), /消息数量/);
  assert.equal(sent.length, 9);
});

void test('one abort only cancels the current request, including the result round', async () => {
  const { model, pending, requests, cancelled, sent } = fixture();
  const invoke = model('native');
  const controller = new AbortController();
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  pending.push(result(null, [command], 'tool_calls'), signal => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    started();
  }));
  const first = await invoke(messages, tools, controller.signal);
  const current = invoke(withResults(first), tools, controller.signal);
  await ready;
  controller.abort();
  await assert.rejects(current, { name: 'AbortError' });
  await assert.rejects(invoke(messages, tools, controller.signal), { name: 'AbortError' });
  assert.deepEqual(cancelled, [requests[1].requestId]);
  assert.equal(sent.length, 2);
});

void test('legacy text calls retain JSON options and reject a tool-only response', async () => {
  const { requestAiJson, pending, sent, desktop } = fixture();
  pending.push(result(answer), result(null, [command], 'tool_calls'));
  assert.equal(await requestAiJson(config, 'question', 'system'), answer);
  assert.deepEqual(sent[0].messages, [{ role: 'system', content: 'system' }, { role: 'user', content: 'question' }]);
  assert.equal(sent[0].max_tokens, 4096);
  assert.equal(sent[0].response_format.type, 'json_object');
  assert.equal(sent[0].tools, undefined);
  await assert.rejects(requestAiJson(config, 'question'), /正文/);
  await assert.rejects(desktop.aiChat({ ...config, messages, tools: [{ type: 'custom' }] }), /工具定义/);
  assert.equal(sent.length, 2);
});

for (const mode of ['native', 'json']) {
  void test(mode + ': check access immediately before sending even when tools are closed', async () => {
    let current = 'local-version-one';
    const knowledge = {
      assertAccessRevision(revision) { if (revision !== current) throw Error('资料库已变化，请重新提问。'); },
    };
    const { model, pending, sent } = fixture({ knowledge });
    const invoke = model(mode);
    const { signal } = new AbortController();
    pending.push(result(answer), result(answer));
    await invoke(messages, tools, signal, current);
    const old = current;
    current = 'local-version-two';
    const history = [...messages, { role: 'assistant', content: '停用前取得的原文' }];
    await assert.rejects(invoke(history, [], signal, old), /资料库已变化/);
    assert.equal(sent.length, 1);
    assert.doesNotMatch(JSON.stringify(sent), /停用前|local-version|knowledgeRevision/);
  });

  void test(mode + ': guarded requests never fall back to an unverified browser fetch', async () => {
    const { model, pending, sent } = fixture({ web: true });
    pending.push(result(answer));
    await assert.rejects(model(mode)(messages, tools, new AbortController().signal, 'local-version'), /资料库/);
    assert.equal(sent.length, 0);
  });
}
