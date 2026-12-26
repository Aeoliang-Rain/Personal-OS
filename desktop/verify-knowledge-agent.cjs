const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { runKnowledgeAgent } = load(path.resolve(__dirname, '../modules/assistant/agent/knowledge-agent.ts'));

function fragment(pageNumber) {
  return {
    title: '课程报告.pdf', text: '报告应包含结果分析。',
    source: {
      fileHash: 'private-hash', documentId: 'private-document', parserVersion: 'v1', pageNumber,
      contentFingerprint: 'private-fingerprint', locator: { kind: 'page', startOffset: 0, endOffset: 11, offsetUnit: 'unicode-codepoint' },
    },
  };
}
const accessRevision = 'private-revision';
const catalog = { accessRevision, data: { total: 1, searchable: 1, courses: [{ name: '物理', count: 1 }], path: '/private/never-send' }, evidence: [] };
const call = (id, name, args) => ({ id, name, arguments: JSON.stringify(args) });
const search = (id, keyword = '报告') => call(id, 'knowledge_search', { queries: [keyword] });
const invoke = (...calls) => ({ content: '', calls });
const answer = (text, ...citations) => ({ content: JSON.stringify({ answer: text, citations }), calls: [] });

function mock(replies, retrieve = () => ({ data: { count: 1 }, evidence: [fragment(2)] })) {
  const calls = [], created = [], progress = [], turns = [], revisions = [];
  const controller = new AbortController();
  const options = {
    question: '报告要求是什么？', history: [], signal: controller.signal,
    onProgress: label => progress.push(label),
    knowledge: {
      async knowledgeTool(request) {
        calls.push(structuredClone(request));
        if (calls.length === 1) return catalog;
        return { accessRevision, ...await Promise.resolve(retrieve(request)) };
      },
      async createCitation(source) {
        created.push(source);
        return { citationId: 'citation-' + source.pageNumber };
      },
    },
    async model(messages, tools, signal, revision) {
      revisions.push(revision);
      assert.equal(signal, controller.signal);
      assert.doesNotMatch(JSON.stringify(messages), /private-|\/private\/|fileHash|contentFingerprint|documentId|folderId/);
      turns.push(structuredClone({ messages, tools }));
      const next = replies[turns.length - 1];
      assert.ok(next, 'unexpected model call');
      return typeof next === 'function' ? next() : next;
    },
  };
  return { calls, created, progress, turns, revisions, controller, options, run: () => runKnowledgeAgent(options) };
}

void test('overview → batched catalog and search → evidence context → validated citations', async () => {
  const fixture = mock([
    invoke(call('a', 'knowledge_catalog', { course: '物理', limit: 2 }), search('b')),
    invoke(call('c', 'knowledge_read', { evidenceId: 'E1', direction: 'after', maxCharacters: 300 })),
    answer('应包含结果分析。[E1] 附上数据。[E2] 结论见报告。[E1]', 'E1', 'E2'),
  ], request => {
    if (request.name === 'knowledge_catalog') return catalog;
    if (request.name === 'knowledge_read') return { data: { count: 2 }, evidence: [fragment(2), fragment(3)] };
    return { data: { count: 1 }, evidence: [fragment(2)] };
  });
  const result = await fixture.run();
  assert.deepEqual(fixture.turns[0].tools.map(t => t.name), ['knowledge_catalog', 'knowledge_search', 'knowledge_read']);
  assert.ok(fixture.turns[0].tools.every(t => t.parameters.additionalProperties === false));
  assert.match(fixture.turns[0].messages.at(-1).content, /物理/);
  assert.deepEqual(fixture.calls[0], { name: 'knowledge_catalog', args: {} });
  assert.deepEqual(fixture.turns[1].messages.slice(-2).map(m => m.tool_call_id), ['a', 'b']);
  assert.deepEqual(fixture.calls[3], { name: 'knowledge_read', args: { direction: 'after', maxCharacters: 300 }, source: fragment(2).source });
  assert.deepEqual(JSON.parse(fixture.turns[2].messages.at(-1).content).evidence.map(item => item.id), ['E1', 'E2']);
  assert.deepEqual(structuredClone(result.citations), [2, 3].map(page => ({
    id: 'E' + (page - 1), page, citationId: 'citation-' + page, title: '课程报告.pdf',
  })));
  assert.deepEqual(fixture.created, [fragment(2).source, fragment(3).source]);
  assert.ok(fixture.progress.includes('核对引用来源'));
});

void test('a direct answer uses only the overview; no mandatory search', async () => {
  const fixture = mock([answer('资料库中有一份资料。')]);
  fixture.options.question = '这里有多少资料？';
  assert.equal((await fixture.run()).text, '资料库中有一份资料。');
  assert.equal(fixture.calls.length, 1);
  assert.equal(fixture.created.length, 0);
});

void test('a single library needs no selection; empty and unparsed content have distinct guidance', async () => {
  const empty = mock([]);
  empty.options.knowledge.knowledgeTool = async () => ({ accessRevision, data: { total: 0, searchable: 0 }, evidence: [] });
  assert.match((await empty.run()).text, /添加资料/);
  assert.equal(empty.turns.length, 0);
  const unparsed = mock([invoke(search('a')), answer('后天截止。')]);
  unparsed.options.knowledge.knowledgeTool = async request => ({
    accessRevision, data: request.name === 'knowledge_catalog' ? { total: 2, searchable: 0 } : { count: 0 }, evidence: [],
  });
  assert.match((await unparsed.run()).text, /先解析资料/);
});

void test('invalid names, extra fields, invented anchors and parameters never reach the bridge', async () => {
  const fixture = mock([
    invoke(call('a', 'unknown', {}), call('b', 'knowledge_catalog', { path: '/forbidden' }),
      call('c', 'knowledge_read', { evidenceId: 'E7' }), call('d', 'knowledge_search', { queries: ['甲'] })),
    invoke(call('e', 'knowledge_search', { queries: ['提交'], topK: 9 }), search('f')),
    answer('应包含结果分析。[E1]', 'E1'),
  ]);
  await fixture.run();
  assert.deepEqual(fixture.calls.map(item => item.name), ['knowledge_catalog', 'knowledge_search']);
  assert.ok(fixture.turns[1].messages.slice(-4).every(m => JSON.parse(m.content).error));
});

void test('invalid or stale evidence cannot create a partial set of citations', async () => {
  for (const invalid of [
    answer('错误。[E1][E8]', 'E1', 'E8'), answer('未标注。', 'E1'), answer('[E1]'),
    answer('[E1]', 'E1', 'E1'), answer('[E1,E2]'), answer('[E01]', 'E01'),
  ]) {
    const fixture = mock([invoke(search('a')), invalid]);
    await assert.rejects(fixture.run(), /引用/);
    assert.equal(fixture.created.length, 0);
  }
  const stale = mock([invoke(search('s')), answer('结果分析。[E1]', 'E1')]);
  stale.options.knowledge.createCitation = async () => { throw new Error('/private/path'); };
  await assert.rejects(stale.run(), /引用来源已变化/);
});

void test('empty or failed reads do not pass through unsupported answers or native paths', async () => {
  for (const retrieve of [() => ({ data: { count: 0 }, evidence: [] }), () => { throw new Error('/private/path'); }]) {
    const fixture = mock([invoke(search('a')), answer('报告明天截止。')], retrieve);
    const result = await fixture.run();
    assert.match(result.text, /没有找到|未能核对/);
    assert.doesNotMatch(result.text, /明天|private/);
    assert.equal(fixture.created.length, 0);
  }
});

void test('identical calls are deduplicated, rounds and tool calls are bounded', async () => {
  const fixture = mock([1, 2, 3, 4].map(i => invoke(search('a' + i, '  报告  '))).concat(answer('结果分析。[E1]', 'E1')));
  await fixture.run();
  assert.equal(fixture.calls.length, 2);
  assert.equal(fixture.turns.length, 5);
  assert.equal(fixture.turns[4].tools.length, 0);
  assert.deepEqual(fixture.revisions, Array(5).fill(accessRevision));
  const batch = i => invoke(...[0, 1, 2, 3].map(j => search(String(i + j), '关键词' + (i + j))));
  const many = mock([batch(1), batch(5), answer('报告。[E1]', 'E1')]);
  await many.run();
  assert.equal(many.calls.length, 9);
  assert.equal(many.turns.at(-1).tools.length, 0);
});

void test('the evidence cap stops extra reads and already issued calls retain matching replies', async () => {
  let page = 0;
  const fixture = mock([
    invoke(...[1, 2, 3, 4].map(i => search('c' + i, '试题' + i))),
    answer('参见报告。[E24]', 'E24'),
  ], () => ({ data: { count: 8 }, evidence: Array.from({ length: 8 }, () => fragment(++page)) }));
  const result = await fixture.run();
  assert.equal(fixture.calls.length, 4);
  assert.equal(fixture.turns[1].tools.length, 0);
  const last = fixture.turns[1].messages.find(m => m.tool_call_id === 'c4');
  assert.match(JSON.parse(last.content).error, /上限/);
  assert.equal(result.citations[0].page, 24);
});

void test('repeated call IDs in a batch fail before executing any of its requests', async () => {
  const fixture = mock([invoke(search('same'), search('same', '报告结论'))]);
  await assert.rejects(fixture.run(), /调用超出范围/);
  assert.equal(fixture.calls.length, 1);
});

void test('combined input budget keeps complete tool exchanges and omits intermediate prose', async () => {
  const bulk = i => ({ ...invoke(...[0, 1, 2, 3].map(j => search(String(i + j), '词组' + (i + j)))), content: '不发送'.repeat(10000) });
  const fixture = mock([bulk(1), bulk(5), answer('报告中的说明。[E1]', 'E1')], () => ({
    data: { count: 8 }, evidence: Array.from({ length: 8 }, (_, i) => ({ ...fragment(i + 1), text: '甲'.repeat(240) })),
  }));
  fixture.options.history = Array.from({ length: 9 }, () => ({ role: 'user', text: '乙'.repeat(2300) }));
  for (let i = 0; i < 4; i++) fixture.options.history.push(
    { role: 'user', text: String(i) + '乙'.repeat(2300) },
    { role: 'assistant', text: '丙'.repeat(2300), knowledgeRevision: accessRevision },
  );
  await fixture.run();
  const history = fixture.turns[0].messages.slice(1, -1);
  assert.equal(history.length, 6);
  assert.equal(history[0].content[0], '1');
  assert.ok(history.every(message => message.content.length === 1500));
  let cost = 0;
  for (const turn of fixture.turns) {
    const json = JSON.stringify(turn);
    cost += json.length;
    assert.ok(json.length <= 32000);
    assert.doesNotMatch(json, /不发送/);
    assert.deepEqual(turn.messages.flatMap(m => m.tool_calls?.map(c => c.id) ?? []),
      turn.messages.filter(m => m.role === 'tool').map(m => m.tool_call_id));
  }
  assert.ok(cost <= 96000);
  assert.equal(fixture.turns.at(-1).tools.length, 0);
});

void test('cancellation prevents new work before startup, during model calls and during desktop reads', async () => {
  const early = mock([]);
  early.controller.abort();
  await assert.rejects(early.run(), { name: 'AbortError' });
  assert.equal(early.calls.length, 0);
  const hang = () => new Promise(() => {});
  for (const atModel of [true, false]) {
    const fixture = mock([atModel ? hang : invoke(search('s'), search('t', '第二次'))], hang);
    const pending = fixture.run();
    await new Promise(resolve => setImmediate(resolve));
    fixture.controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(fixture.calls.length, atModel ? 1 : 2);
    assert.equal(fixture.created.length, 0);
  }
});

void test('no search or catalog alone cannot substantiate an invented assignment deadline', async () => {
  for (const prefix of [[], [invoke(call('a', 'knowledge_catalog', { course: '物理' }))]]) {
    const fixture = mock([...prefix, answer('作业周五晚上九点截止。')], () => catalog);
    fixture.options.question = '物理作业什么时候截止？';
    const result = await fixture.run();
    assert.doesNotMatch(result.text, /周五|九点/);
    assert.match(result.text, /AI 生成.*未查到出处/);
    assert.match(fixture.turns[0].messages[0].content, /AI 生成.*未查到出处/);
    assert.equal(result.citations.length, 0);
    assert.equal(fixture.created.length, 0);
    assert.ok(fixture.calls.every(item => item.name === 'knowledge_catalog'));
  }
});

void test('overview counts are computed locally and never include extra model claims', async () => {
  const fixture = mock([answer('共有九份资料，作业明天截止。')]);
  fixture.options.question = '这里有多少资料？';
  assert.equal((await fixture.run()).text, '资料库中有一份资料。');
  assert.equal(fixture.calls.length, 1);
});

void test('history includes only current completed exchanges and the revision stays local on every round', async () => {
  const fixture = mock([invoke(search('a')), answer('包含结果分析。[E1]', 'E1')]);
  fixture.options.history = [
    { role: 'user', text: '旧提问' }, { role: 'assistant', text: '停用目录的原文', knowledgeRevision: 'old' },
    { role: 'user', text: '未标记提问' }, { role: 'assistant', text: '旧版回答' },
    { role: 'user', text: '本次提问' }, { role: 'assistant', text: '当前目录内容', knowledgeRevision: accessRevision },
  ];
  const result = await fixture.run();
  assert.deepEqual(fixture.turns[0].messages.slice(1, -1).map(m => m.content), ['本次提问', '当前目录内容']);
  assert.deepEqual(fixture.revisions, [accessRevision, accessRevision]);
  assert.equal(result.knowledgeRevision, accessRevision);
});

void test('missing and changed revisions stop a turn before sending unverified data', async () => {
  const missing = mock([answer('无依据')]);
  missing.options.knowledge.knowledgeTool = async () => ({ ...catalog, accessRevision: undefined });
  await assert.rejects(missing.run(), /资料库已变化/);
  assert.equal(missing.turns.length, 0);
  const stale = mock([invoke(search('a')), answer('不应收到这次请求')], () => ({
    accessRevision: 'other', data: { count: 1 }, evidence: [fragment(2)],
  }));
  await assert.rejects(stale.run(), /资料库已变化/);
  assert.equal(stale.turns.length, 1);
});

void test('catalog replies use local course and title data without treating it as body evidence', async () => {
  const overview = mock([answer('@catalog')]);
  overview.options.question = '资料库里有哪些课程？';
  assert.match((await overview.run()).text, /物理（1 份）/);
  const listing = () => ({ data: { total: 1, searchable: 1, documents: [{ title: '课程报告.pdf' }] }, evidence: [] });
  for (const [selector, expected] of [['@catalog', /课程报告\.pdf/], ['@count', /^匹配到一份资料。$/]]) {
    const fixture = mock([invoke(call('c', 'knowledge_catalog', { course: '物理' })), answer(selector)], listing);
    fixture.options.question = '列一下物理资料。';
    assert.match((await fixture.run()).text, expected);
    assert.equal(fixture.created.length, 0);
  }
});
