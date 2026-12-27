const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { after, before, test } = require('node:test');
const vm = require('node:vm');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-tools-'));
const runtime = path.join(root, 'runtime');
const database = path.join(root, 'knowledge.sqlite');
const page = '🙂前文\n'.repeat(180) + '半导体 能带 同义词' + '🙂后文\n'.repeat(240);
let manager, folderId, otherId;

before(async () => {
  const { buildKnowledgeRuntime } = await import('./knowledge-build.mjs');
  await buildKnowledgeRuntime(runtime);
  const { KnowledgeManager } = require(path.join(runtime, 'knowledge-core.cjs'));
  manager = new KnowledgeManager(database, {
    searchWorkerPath: path.join(runtime, 'knowledge-search-worker.cjs'),
    executeDocument: async file => {
      const pages = fs.readFileSync(file.locations[0].path, 'utf8').split('\f')
        .map((text, i) => ({ pageNumber: i + 1, text }));
      return { fileHash: file.hash, title: file.filename === 'z.txt' ? '固体物理讲义' : file.filename,
        parserType: 'txt', pageCount: pages.length, status: 'completed', pages };
    },
  });
  async function index(name, contents) {
    const dir = path.join(root, name);
    fs.mkdirSync(dir);
    for (const [file, text] of Object.entries(contents)) fs.writeFileSync(path.join(dir, file), text);
    const { id } = await manager.addFolder(dir);
    await manager.scanFolder(id);
    for (const file of manager.listFiles({ folderId: id }).files) {
      manager.parseFile(file.hash);
      const physics = file.filename === 'z.txt';
      await manager.setProfileOverride(file.hash, { courseName: physics ? '物理' : name, category: physics ? 'lecture_slide' : 'note' });
    }
    await manager.whenIdle();
    return id;
  }
  folderId = await index('数学', { 'a.txt': '能带 方程', 'b.txt': '方程 导数', 'z.txt': page + '\f第二页 电磁场' });
  otherId = await index('地理', { 'a2.txt': '方程 比例尺' });
  fs.copyFileSync(path.join(root, '数学', 'a.txt'), path.join(root, '地理', 'a.txt'));
  await manager.scanFolder(otherId);
  const paused = await index('已停用', { '000-private.txt': '方程 单独资料' });
  await manager.setFolderEnabled(paused, false);
});

after(async () => {
  await manager?.close();
  fs.rmSync(root, { recursive: true, force: true });
});

function tool(name, args, source) {
  return manager.knowledgeTool({ name, args, source });
}

void test('catalog counts files once across enabled directories and excludes disabled metadata', async () => {
  const summary = await tool('knowledge_catalog', {});
  assert.equal(summary.data.total, 4);
  assert.equal(summary.data.searchable, 4);
  assert.deepEqual(Object.fromEntries(summary.data.courses.map(item => [item.name, item.count])), { 数学: 2, 地理: 1, 物理: 1 });
  assert.equal(summary.data.documents, undefined);
  assert.deepEqual(summary.evidence, []);
  const catalog = await tool('knowledge_catalog', { keyword: '固体', category: 'lecture_slide' });
  assert.deepEqual(catalog.data.documents, [{ title: '固体物理讲义', course: '物理', category: 'lecture_slide', searchable: true }]);
  assert.equal((await tool('knowledge_catalog', { keyword: 'a.txt' })).data.total, 1);
  assert.equal((await tool('knowledge_catalog', { limit: 1 })).data.documents.length, 1);
  assert.doesNotMatch(JSON.stringify([summary, catalog]), /已停用|private|[a-f0-9]{64}|[\\/]/);
});

void test('course and category filtering precede topK, multi-query results interleave and deduplicate', async () => {
  const global = await tool('knowledge_search', { queries: ['方程'], topK: 2 });
  assert.equal(global.evidence.length, 2);
  assert.deepEqual(global.evidence.map(item => item.text), ['能带 方程', '方程 比例尺']);
  const all = await tool('knowledge_search', { queries: ['方程'] });
  assert.equal(all.evidence.length, 3);
  const filtered = await tool('knowledge_search', { queries: ['能带'], course: '物理', category: 'lecture_slide', topK: 1 });
  assert.equal(filtered.data.count, 1);
  assert.match(filtered.evidence[0].text, /半导体/);
  assert.equal(filtered.evidence[0].title, 'z.txt');
  assert.deepEqual(
    (await manager.checkKnowledgeContext({ citationIds: [], sources: [filtered.evidence[0].source] })).sourceTitles,
    [filtered.evidence[0].title],
  );
  assert.equal((await tool('knowledge_search', { queries: ['能带'], course: '物理', topK: 1 })).evidence[0].title, 'z.txt');
  assert.equal((await tool('knowledge_search', { queries: ['能带'], category: 'lecture_slide', topK: 1 })).evidence[0].title, 'z.txt');
  const result = await tool('knowledge_search', { queries: ['半导体', '同义词', '电磁场'] });
  assert.deepEqual(result.evidence.map(item => item.source.pageNumber), [1, 2]);
  const mixed = await tool('knowledge_search', { queries: ['方程', '电磁场'], topK: 2 });
  assert.equal(mixed.data.count, 2);
  assert.match(mixed.evidence[1].text, /电磁场/);
  assert.deepEqual((await tool('knowledge_search', { queries: ['单独资料'] })).evidence, []);
  assert.deepEqual((await tool('knowledge_search', { queries: ['半导体'], category: 'exam' })).evidence, []);
});

void test('read returns bounded, independently verifiable Unicode windows, without writing citations', async () => {
  const { source } = (await tool('knowledge_search', { queries: ['半导体'] })).evidence[0];
  const chars = Array.from(page);
  for (const direction of ['before', 'after', 'around']) {
    const { evidence, data } = await tool('knowledge_read', { direction, maxCharacters: 503 }, source);
    assert.equal(evidence.length, 3);
    assert.equal(data.before && data.after, true);
    const text = evidence.map(item => item.text).join('');
    assert.equal(Array.from(text).length, 503);
    if (direction === 'around') assert.match(text, /半导体/);
    if (direction === 'before') assert.equal(evidence.at(-1).source.locator.endOffset, source.locator.startOffset);
    if (direction === 'after') assert.equal(evidence[0].source.locator.startOffset, source.locator.endOffset);
    for (const item of evidence) {
      const { startOffset, endOffset } = item.source.locator;
      assert.equal(item.text, chars.slice(startOffset, endOffset).join(''));
      assert(endOffset - startOffset <= 240);
    }
  }
  const db = new DatabaseSync(database, { readOnly: true });
  try { assert.equal(db.prepare('SELECT count(*) AS n FROM knowledge_citations').get().n, 0); }
  finally { db.close(); }
  const { evidence } = await tool('knowledge_read', { maxCharacters: 1200 }, source);
  assert.equal(evidence.length, 5);
  for (const item of evidence) {
    const saved = await manager.createCitation(item.source);
    assert.equal((await manager.resolveCitation(saved)).fragment.text, item.text);
  }
  const end = (await tool('knowledge_search', { queries: ['电磁场'] })).evidence[0].source;
  assert.deepEqual((await tool('knowledge_read', { direction: 'after' }, end)).evidence, []);
});

void test('unknown tools, arbitrary scope overrides, bad arguments and mismatched evidence are rejected', async () => {
  const { source } = (await tool('knowledge_search', { queries: ['半导体'] })).evidence[0];
  await assert.rejects(manager.knowledgeTool({ name: 'knowledge_read', args: {}, source, folderId: otherId }));
  await assert.rejects(tool('knowledge_read', {}, { ...source, contentFingerprint: '0'.repeat(64) }));
  await assert.rejects(tool('knowledge_read', { maxCharacters: 1201 }, source));
  await assert.rejects(tool('knowledge_read', { direction: 'previous_page' }, source));
  await assert.rejects(tool('knowledge_read', {}));
  await assert.rejects(tool('knowledge_catalog', { path: root }));
  await assert.rejects(tool('knowledge_catalog', { category: 'fake' }));
  await assert.rejects(tool('unknown', {}));
  for (const args of [{ queries: [] }, { queries: [''] }, { queries: ['字'] }, { queries: ['aa', 'bb', 'cc', 'dd'] },
    { queries: ['能带'], topK: 9 }, { queries: ['能带'], folderId: otherId }]) await assert.rejects(tool('knowledge_search', args));
});

void test('disabling a folder revokes prior catalog, search and read results even after re-enabling', async () => {
  const catalog = await tool('knowledge_catalog', { limit: 8 });
  const search = await tool('knowledge_search', { queries: ['比例尺'] });
  const read = await tool('knowledge_read', {}, search.evidence[0].source);
  assert.match(JSON.stringify(catalog.data), /地理/);
  assert.match(read.evidence[0].text, /比例尺/);
  const prior = [catalog, search, read];
  for (const result of prior) {
    assert.equal(typeof result.accessRevision, 'string');
    assert.equal(result.accessRevision, catalog.accessRevision);
    assert.equal('accessRevision' in result.data, false);
    manager.assertAccessRevision(result.accessRevision);
  }
  const checkRevoked = () => {
    for (const result of prior) {
      assert.throws(() => manager.assertAccessRevision(result.accessRevision), /资料库已变化，请重新提问。/);
    }
  };
  let remaining;
  await manager.setFolderEnabled(otherId, false);
  try {
    remaining = await tool('knowledge_catalog', { limit: 8 });
    assert.equal(remaining.data.total, 3);
    assert.doesNotMatch(JSON.stringify(remaining.data), /地理|a2\.txt|已停用|private/);
    assert.equal((await tool('knowledge_search', { queries: ['比例尺'] })).data.count, 0);
    assert.equal((await tool('knowledge_search', { queries: ['半导体'] })).data.count, 1);
    await assert.rejects(tool('knowledge_read', {}, search.evidence[0].source), /失效/);
    assert.notEqual(remaining.accessRevision, catalog.accessRevision);
    checkRevoked();
    manager.assertAccessRevision(remaining.accessRevision);
  } finally {
    await manager.setFolderEnabled(otherId, true);
  }
  checkRevoked();
  const restored = await tool('knowledge_search', { queries: ['比例尺'] });
  assert.equal(restored.data.count, 1);
  manager.assertAccessRevision(restored.accessRevision);
  assert.throws(() => manager.assertAccessRevision(remaining.accessRevision), /资料库已变化/);
});

void test('a context check filters individual citations and excerpts against one live snapshot', async () => {
  const keep = (await tool('knowledge_search', { queries: ['导数'] })).evidence[0].source;
  const pause = (await tool('knowledge_search', { queries: ['比例尺'] })).evidence[0].source;
  const first = await manager.createCitation(keep);
  const second = await manager.createCitation(pause);
  const input = {
    citationIds: ['bad-id', second.citationId, 'citation_' + '1'.repeat(36), first.citationId],
    sources: [pause, { ...keep, contentFingerprint: '0'.repeat(64) }, keep, null],
  };
  const db = new DatabaseSync(database, { readOnly: true });
  const count = () => db.prepare('SELECT count(*) AS n FROM knowledge_citations').get().n;
  try {
    const before = count();
    const all = await manager.checkKnowledgeContext(input);
    assert.deepEqual(all.validCitations, [
      { citationId: second.citationId, title: 'a2.txt', text: '方程 比例尺' }, { citationId: first.citationId, title: 'b.txt', text: '方程 导数' },
    ]);
    assert.deepEqual(all.sourceTitles, ['a2.txt', null, 'b.txt', null]);
    await manager.setFolderEnabled(otherId, false);
    const filtered = await manager.checkKnowledgeContext(input);
    const { accessRevision } = await tool('knowledge_catalog', {});
    assert.notEqual(accessRevision, all.accessRevision);
    assert.deepEqual(filtered, { accessRevision, validCitations: [{ citationId: first.citationId, title: 'b.txt', text: '方程 导数' }], sourceTitles: [null, null, 'b.txt', null] });
    manager.assertAccessRevision(filtered.accessRevision);
    const full = await manager.checkKnowledgeContext({ citationIds: Array(24).fill(first.citationId), sources: Array(24).fill(keep) });
    assert.equal(full.validCitations.length, 1);
    assert.deepEqual(full.sourceTitles, Array(24).fill('b.txt'));
    assert.equal(count(), before);
  } finally {
    db.close();
    await manager.setFolderEnabled(otherId, true);
  }
});

void test('context uses a live duplicate title, detects edits without rescanning and rejects removed copies', async () => {
  const source = (await tool('knowledge_search', { queries: ['比例尺'] })).evidence[0].source;
  const { citationId } = await manager.createCitation(source);
  const dir = path.join(root, 'backup');
  const original = path.join(root, '地理', 'a2.txt');
  const copy = path.join(dir, '备用.txt');
  fs.mkdirSync(dir);
  fs.copyFileSync(original, copy);
  const { id } = await manager.addFolder(dir);
  await manager.scanFolder(id);
  await manager.setFolderEnabled(otherId, false);
  const check = () => manager.checkKnowledgeContext({ citationIds: [citationId], sources: [source] });
  try {
    const live = await check();
    assert.deepEqual(live.validCitations, [{ citationId, title: '备用.txt', text: '方程 比例尺' }]);
    assert.deepEqual(live.sourceTitles, ['备用.txt']);
    fs.writeFileSync(copy, '方程 等高线');
    const changed = await check();
    assert.deepEqual(changed, { accessRevision: live.accessRevision, validCitations: [], sourceTitles: [null] });
    fs.copyFileSync(original, copy);
    fs.renameSync(copy, path.join(dir, 'a'.repeat(64) + '.txt'));
    await manager.scanFolder(id);
    assert.deepEqual((await check()).sourceTitles, ['未命名资料']);
    await manager.removeFolder(id);
    const removed = await check();
    assert.deepEqual(removed.validCitations, []);
    assert.deepEqual(removed.sourceTitles, [null]);
  } finally {
    await manager.setFolderEnabled(otherId, true);
    if (manager.listFolders().some(item => item.id === id)) await manager.removeFolder(id);
  }
});

void test('context checks are bounded and unavailable through model tools', async () => {
  const empty = { citationIds: [], sources: [] };
  const { accessRevision } = await tool('knowledge_catalog', {});
  assert.deepEqual(await manager.checkKnowledgeContext(empty), { accessRevision, validCitations: [], sourceTitles: [] });
  for (const request of [null, {}, { ...empty, folderId }, { ...empty, sources: 'invalid' },
    { ...empty, citationIds: Array(25).fill('invalid') }, { ...empty, sources: Array(25).fill(null) }]) {
    await assert.rejects(manager.checkKnowledgeContext(request));
  }
  await assert.rejects(tool('checkKnowledgeContext', empty));
  const handlers = new Map();
  const { registerKnowledgeBridge } = require('./knowledge-bridge.cjs');
  const bridge = registerKnowledgeBridge({ handle: (name, handler) => handlers.set(name, handler) });
  let api;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'preload.cjs'), 'utf8'), { require: () => ({
    contextBridge: { exposeInMainWorld: (_name, value) => { api = value; } }, ipcRenderer: { invoke: (...args) => args },
  }) });
  assert.deepEqual(api.knowledge.checkKnowledgeContext(empty), ['qishi:knowledge:check-context', empty]);
  assert.ok(handlers.has('qishi:knowledge:check-context'));
  await bridge.close();
});

void test('folder writes rotate the tool revision and a reopened database rejects old results', async () => {
  const { KnowledgeManager } = require(path.join(runtime, 'knowledge-core.cjs'));
  const filename = path.join(root, 'lifecycle.sqlite');
  const dir = path.join(root, 'lifecycle');
  fs.mkdirSync(dir);
  const first = new KnowledgeManager(filename);
  const revision = async () => (await first.knowledgeTool({ name: 'knowledge_catalog', args: {} })).accessRevision;
  let last;
  try {
    const empty = await revision();
    const { id } = await first.addFolder(dir);
    const added = await revision();
    await first.scanFolder(id);
    const scanned = await revision();
    await first.removeFolder(id);
    last = await revision();
    await assert.rejects(first.removeFolder(id));
    for (const stale of [empty, added, scanned, undefined, null, '', 1]) {
      assert.throws(() => first.assertAccessRevision(stale), /资料库已变化/);
    }
    assert.equal(new Set([empty, added, scanned, last]).size, 4);
    first.assertAccessRevision(last);
  } finally {
    await first.close();
  }
  assert.throws(() => first.assertAccessRevision(last), /资料库已变化/);
  const reopened = new KnowledgeManager(filename);
  try {
    assert.throws(() => reopened.assertAccessRevision(last), /资料库已变化/);
    const current = await reopened.knowledgeTool({ name: 'knowledge_catalog', args: {} });
    reopened.assertAccessRevision(current.accessRevision);
  } finally {
    await reopened.close();
  }
});

void test('a live duplicate remains usable, an offline or disabled copy cannot replace a stale source', async () => {
  const { source } = (await tool('knowledge_search', { queries: ['半导体'] })).evidence[0];
  const original = path.join(root, '数学', 'z.txt');
  const other = path.join(root, '地理');
  const offline = path.join(root, 'offline');
  fs.copyFileSync(original, path.join(other, 'backup.txt'));
  await manager.scanFolder(otherId);
  assert.equal((await tool('knowledge_catalog', {})).data.total, 4);
  fs.writeFileSync(original, '已修改');
  const backup = await tool('knowledge_search', { queries: ['半导体'] });
  assert.equal(backup.evidence.length, 1);
  assert.equal(backup.evidence[0].title, 'backup.txt');
  const filteredBackup = await tool('knowledge_search', { queries: ['半导体'], course: '物理', category: 'lecture_slide' });
  assert.equal(filteredBackup.evidence.length, 1);
  assert.equal(filteredBackup.evidence[0].title, 'backup.txt');
  assert.deepEqual(
    (await manager.checkKnowledgeContext({ citationIds: [], sources: [filteredBackup.evidence[0].source] })).sourceTitles,
    ['backup.txt'],
  );
  await manager.createCitation(source);
  fs.renameSync(other, offline);
  assert.equal((await tool('knowledge_catalog', {})).data.total, 3);
  assert.equal((await tool('knowledge_search', { queries: ['比例尺'] })).data.count, 0);
  await assert.rejects(tool('knowledge_read', {}, source), /失效/);
  fs.renameSync(offline, other);
  await manager.setFolderEnabled(otherId, false);
  await assert.rejects(tool('knowledge_read', {}, source), /失效/);
  await assert.rejects(tool('knowledge_search', { queries: ['半导体'] }), /失效/);
  const partial = await tool('knowledge_search', { queries: ['半导体', '导数'] });
  assert.deepEqual(partial.evidence.map(item => item.text), ['方程 导数']);
  await assert.rejects(manager.createCitation(source));
  fs.copyFileSync(path.join(other, 'backup.txt'), original);
  await manager.setFolderEnabled(folderId, false);
  await assert.rejects(manager.createCitation(source));
  await assert.rejects(tool('knowledge_read', {}, source));
  assert.equal((await tool('knowledge_catalog', {})).data.total, 0);
  assert.equal((await tool('knowledge_search', { queries: ['半导体'] })).data.count, 0);
  await manager.removeFolder(folderId);
  assert.equal((await tool('knowledge_catalog', {})).data.total, 0);
});
