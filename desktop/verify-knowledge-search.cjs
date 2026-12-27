const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');

void (async () => {
const runtime = path.resolve(__dirname, '../work/knowledge-search-runtime');
const { buildKnowledgeRuntime } = await import('./knowledge-build.mjs'); await buildKnowledgeRuntime(runtime);
const { KnowledgeManager } = require(path.join(runtime, 'knowledge-core.cjs'));
const defaults = { searchWorkerPath: path.join(runtime, 'knowledge-search-worker.cjs') };

async function fixture(run, extra = {}) {
  const workspace = path.resolve(__dirname, '../work/knowledge-search-tests'); fs.mkdirSync(workspace, { recursive: true });
  const root = fs.mkdtempSync(path.join(workspace, 'fixture-')), source = path.join(root, 'source'), data = path.join(root, 'data');
  fs.mkdirSync(source); fs.mkdirSync(data); const database = path.join(data, 'knowledge.sqlite');
  let calls = 0;
  const options = { ...defaults,
    executeDocument: async file => {
      const text = fs.readFileSync(file.locations[0].path, 'utf8');
      if (text === 'broken document') throw new Error('fixture failure');
      const pages = text.split('\f').map((text, index) => ({ pageNumber: index + 1, text }));
      return { fileHash: file.hash, title: '检索测试资料', parserType: 'txt', pageCount: pages.length, status: 'completed', pages };
    },
    classificationProvider: {
      getProfile: async () => ({ key: 'fixture', model: 'fixture', service: 'local-fixture' }),
      classify: async input => { calls++; return { model: 'fixture', result: { category: 'notes', confidence: 0.8, rationale: 'fixture',
        evidence: [{ pageNumber: input.chunks[0].pageNumber, quote: input.chunks[0].text.slice(0, 30) }] } }; },
    }, ...extra,
  };
  let manager = new KnowledgeManager(database, options);
  const ctx = { root, source, data, database, options, get calls() { return calls; }, get manager() { return manager; },
    restart: async () => { await manager.close(); manager = new KnowledgeManager(database, options); },
    add: async (text = '半导体材料的能带理论。 Semiconductor physics.', name = 'notes.txt', parse = true) => {
      fs.writeFileSync(path.join(source, name), text); const folder = await manager.addFolder(source); await manager.scanFolder(folder.id);
      const file = manager.listFiles().files.find(item => item.filename === name);
      if (parse) { manager.parseFile(file.hash); await manager.whenIdle(); }
      return file;
    },
    search: (query, options = {}) => manager.searchDocuments({ query, ...options }),
  };
  try { await run(ctx); }
  finally { await manager.close(); assert.equal(path.dirname(path.resolve(root)), workspace); fs.rmSync(root, { recursive: true, force: true }); }
}

void test('Chinese trigrams, two-character fallback, English substrings and same-page AND preserve page provenance', () => fixture(async ctx => {
  const file = await ctx.add('半导体材料的能带理论。 Semiconductor physics.\f半导体器件与模拟电路。');
  const full = await ctx.search('半导体'); assert.equal(full.totalPages, 2); assert.equal(full.totalFiles, 1);
  assert.deepEqual(full.hits.map(hit => hit.pageNumber).sort(), [1, 2]); assert(full.hits.every(hit => hit.fileHash === file.hash));
  assert.equal((await ctx.search('能带')).totalPages, 1); assert.equal((await ctx.search('CONDUCTOR')).totalPages, 1);
  assert.equal((await ctx.search('半导体 能带')).hits[0].pageNumber, 1);
  assert.equal((await ctx.search('能带 电路')).totalPages, 0, 'Keywords on different pages are not a hit');
  assert.equal(full.hits[0].parserVersion, 'document-parser-v1'); assert.equal(ctx.calls, 0, 'Search never calls AI');
}));

void test('query operators, quotes, wildcards and HTML are literal data; invalid queries do not become SQL/FTS syntax', () => fixture(async ctx => {
  await ctx.add('literal OR with C++ "quoted" 50%_ <script>alert(1)</script>');
  for (const query of ['OR', 'C++', '"quoted"', '50%_', '<script>']) assert.equal((await ctx.search(query)).totalPages, 1, query);
  assert.equal((await ctx.search('NOT absent')).totalPages, 0);
  const html = await ctx.search('<script>'); assert(html.hits[0].snippet.includes('<script>'));
  for (const query of ['字', 'a', 'x'.repeat(121), '\0test', 'aa bb cc dd ee ff gg hh ii']) await assert.rejects(async () => ctx.search(query));
  for (const invalid of [{ category: 'invalid' }, { offset: -1 }, { limit: 51 }, { folderId: [] }]) await assert.rejects(async () => ctx.search('literal', invalid));
}));

void test('manual category overrides latest completed AI suggestion; unknown differs from unclassified', () => fixture(async ctx => {
  const file = await ctx.add();
  assert.equal((await ctx.search('', { category: 'unclassified' })).totalFiles, 1);
  assert.equal((await ctx.search('', { category: 'unknown' })).totalFiles, 0);
  await ctx.manager.classifyFile(file.hash); await ctx.manager.whenIdle();
  assert.equal((await ctx.search('半导体', { category: 'notes' })).hits[0].categorySource, 'ai');
  await ctx.manager.setFileCategory(file.hash, 'reference');
  assert.equal((await ctx.search('', { category: 'notes' })).totalFiles, 0);
  const manual = (await ctx.search('', { category: 'reference' })).hits[0]; assert.equal(manual.categorySource, 'manual');
  await ctx.manager.setFileCategory(file.hash, 'unknown'); assert.equal((await ctx.search('', { category: 'unknown' })).totalFiles, 1);
  await ctx.manager.clearFileCategory(file.hash); assert.equal((await ctx.search('半导体')).hits[0].category, 'notes');
}));

void test('folder filtering chooses an in-scope duplicate path and does not multiply page hits', () => fixture(async ctx => {
  const file = await ctx.add(), other = path.join(ctx.root, 'backup'); fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'duplicate.txt'), fs.readFileSync(file.path));
  const folder = await ctx.manager.addFolder(other); await ctx.manager.scanFolder(folder.id);
  assert.equal((await ctx.search('半导体')).totalPages, 1);
  const scoped = await ctx.search('半导体', { folderId: folder.id }); assert.equal(scoped.hits[0].path, path.join(other, 'duplicate.txt'));
  assert.equal(scoped.hits[0].locationCount, 2); assert.equal((await ctx.search('半导体', { folderId: 'missing-folder' })).totalFiles, 0);
  fs.unlinkSync(file.path); assert.equal((await ctx.manager.checkDocumentSource(file.hash)).path, path.join(other, 'duplicate.txt'));
  await ctx.manager.removeFolder(folder.id); assert.equal((await ctx.search('半导体')).totalFiles, 1, 'Other indexed location retained until rescan');
}));

void test('stable pagination, empty initial query and limited snippets never expose complete long pages', () => fixture(async ctx => {
  const text = Array.from({ length: 27 }, (_, index) => `page ${index + 1}：${'🙂背景'.repeat(1000)} 半导体 needle ${'尾部'.repeat(1000)}`).join('\f');
  await ctx.add(text);
  assert.equal((await ctx.search('')).totalPages, 0);
  const first = await ctx.search('needle', { limit: 7 }), second = await ctx.search('needle', { limit: 7, offset: 7 });
  assert.equal(first.totalPages, 27); assert.equal(first.totalFiles, 1); assert.equal(first.hits.length, 7);
  assert.equal(new Set([...first.hits, ...second.hits].map(hit => hit.pageNumber)).size, 14);
  for (const hit of first.hits) {
    assert(Array.from(hit.snippet).length <= 240); assert(hit.before && hit.after);
    assert.equal(hit.snippet.slice(hit.highlights[0].start, hit.highlights[0].end), 'needle');
    assert(!('content' in hit) && !('pages' in hit));
  }
  assert.deepEqual(await ctx.search('needle', { limit: 7 }), first);
}));

void test('parse completion updates search atomically; failed and unparsed documents are excluded', () => fixture(async ctx => {
  const a = await ctx.add('unparsed needle', 'pending.txt', false), b = await ctx.add('broken document', 'broken.txt');
  assert.equal((await ctx.search('needle')).totalPages, 0); assert.equal(ctx.manager.getSearchIndexInfo().indexedPages, 0);
  ctx.manager.parseFile(a.hash); await ctx.manager.whenIdle();
  assert.equal((await ctx.search('needle')).totalPages, 1); assert.equal(ctx.manager.getStatus(b.hash).status, 'failed');
  assert.equal(ctx.manager.listFiles().total, 2);
}));

void test('rescan and new parse replace obsolete hash/text/category without copying or writing originals', () => fixture(async ctx => {
  const file = await ctx.add('old needle content'), stat = fs.statSync(path.join(ctx.source, 'notes.txt'));
  await ctx.manager.setFileCategory(file.hash, 'notes'); await ctx.search('needle'); await ctx.manager.rebuildSearchIndex();
  assert.equal(fs.statSync(file.path).mtimeMs, stat.mtimeMs); assert.equal(fs.readFileSync(file.path, 'utf8'), 'old needle content');
  fs.writeFileSync(file.path, 'new semiconductor content'); assert.equal((await ctx.manager.checkDocumentSource(file.hash)).status, 'changed');
  assert.equal((await ctx.search('needle')).totalFiles, 1, 'Snapshot remains until rescan');
  await ctx.manager.scanFolder(ctx.manager.listFolders()[0].id); assert.equal((await ctx.search('needle')).totalPages, 0);
  const next = ctx.manager.listFiles().files[0]; ctx.manager.parseFile(next.hash); await ctx.manager.whenIdle();
  assert.equal((await ctx.search('semiconductor')).hits[0].category, null);
  assert.deepEqual(fs.readdirSync(ctx.data).sort(), ['knowledge.sqlite', 'knowledge.sqlite-shm', 'knowledge.sqlite-wal']);
}));

void test('renames retain hash/page index after rescan; missing/offline paths are explicit', () => fixture(async ctx => {
  const file = await ctx.add(); assert.equal((await ctx.manager.checkDocumentSource(file.hash)).status, 'available');
  fs.renameSync(file.path, path.join(ctx.source, 'renamed.txt'));
  assert.equal((await ctx.manager.checkDocumentSource(file.hash)).status, 'missing');
  await ctx.manager.scanFolder(ctx.manager.listFolders()[0].id);
  assert.equal((await ctx.search('半导体')).hits[0].filename, 'renamed.txt');
  assert.equal((await ctx.manager.checkDocumentSource(file.hash)).status, 'available');
  fs.renameSync(ctx.source, path.join(ctx.root, 'offline'));
  await assert.rejects(ctx.manager.scanFolder(ctx.manager.listFolders()[0].id));
  assert.equal((await ctx.search('半导体')).totalFiles, 1); assert.equal((await ctx.manager.checkDocumentSource(file.hash)).status, 'missing');
}));

void test('redirected directory is not presented as an available original', () => fixture(async ctx => {
  const file = await ctx.add(), moved = path.join(ctx.root, 'moved'); fs.renameSync(ctx.source, moved);
  fs.symlinkSync(moved, ctx.source, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal((await ctx.manager.checkDocumentSource(file.hash)).status, 'redirected');
  fs.unlinkSync(ctx.source);
}));

void test('removing the final folder cascades FTS entries; source text remains untouched', () => fixture(async ctx => {
  const file = await ctx.add(); await ctx.manager.removeFolder(ctx.manager.listFolders()[0].id);
  assert.equal((await ctx.search('半导体')).totalPages, 0); assert.equal(ctx.manager.getSearchIndexInfo().indexedPages, 0);
  assert.equal((await ctx.manager.checkDocumentSource(file.hash)).status, 'not_indexed');
  assert.equal(fs.readFileSync(file.path, 'utf8'), '半导体材料的能带理论。 Semiconductor physics.');
  const db = new DatabaseSync(ctx.database); db.exec("INSERT INTO knowledge_page_search(knowledge_page_search,rank) VALUES('integrity-check',1)");
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []); db.close();
}));

void test('rebuild restores lost postings and is idempotent across restart and VACUUM', () => fixture(async ctx => {
  const file = await ctx.add();
  let db = new DatabaseSync(ctx.database);
  db.exec("INSERT INTO knowledge_page_search(knowledge_page_search,rowid,content) SELECT 'delete',rowid,content FROM knowledge_search_content"); db.close();
  assert.equal((await ctx.search('半导体')).totalPages, 0);
  assert.equal((await ctx.manager.rebuildSearchIndex()).indexedPages, 1);
  const original = await ctx.search('半导体'); await ctx.manager.rebuildSearchIndex(); assert.deepEqual(await ctx.search('半导体'), original);
  await ctx.restart(); assert.deepEqual(await ctx.search('半导体'), original);
  await ctx.manager.close(); db = new DatabaseSync(ctx.database); db.exec('VACUUM'); db.close(); await ctx.restart();
  assert.equal((await ctx.search('半导体')).hits[0].fileHash, file.hash);
}));

void test('schema v3 migration backfills existing pages and preserves classification/review/parser state', () => fixture(async ctx => {
  const file = await ctx.add(); await ctx.manager.setFileCategory(file.hash, 'reference'); await ctx.manager.close();
  const db = new DatabaseSync(ctx.database);
  db.exec(`DROP TRIGGER knowledge_search_insert; DROP TRIGGER knowledge_search_delete; DROP TRIGGER knowledge_search_update;
    DROP TABLE knowledge_page_search; DROP VIEW knowledge_search_content; DROP TABLE knowledge_search_meta; DROP TABLE knowledge_search_pages;
    ALTER TABLE knowledge_documents DROP COLUMN parser_version; PRAGMA user_version=3; PRAGMA journal_mode=DELETE;`); db.close();
  await ctx.restart(); const result = await ctx.search('半导体', { category: 'reference' });
  assert.equal(result.totalFiles, 1); assert.equal(result.hits[0].categorySource, 'manual');
  assert.equal(ctx.manager.getStatus(file.hash).status, 'completed'); assert.equal(ctx.manager.getSearchIndexInfo().indexedPages, 1);
}));

void test('search trigger failure rolls back all parsed pages and postings; retry preserves index', () => fixture(async ctx => {
  const file = await ctx.add('needle page one\fneedle page two', 'notes.txt', false), db = new DatabaseSync(ctx.database);
  db.exec("CREATE TRIGGER fail_index BEFORE INSERT ON knowledge_search_pages WHEN NEW.page_id LIKE '%:2' BEGIN SELECT RAISE(ABORT,'injected search failure'); END;");
  try {
    ctx.manager.parseFile(file.hash); await ctx.manager.whenIdle(); assert.equal(ctx.manager.getStatus(file.hash).status, 'failed');
    assert.equal((await ctx.search('needle')).totalPages, 0); assert.equal(ctx.manager.listFiles().total, 1);
    db.exec('DROP TRIGGER fail_index'); ctx.manager.parseFile(file.hash); await ctx.manager.whenIdle();
    assert.equal((await ctx.search('needle')).totalPages, 2);
  } finally { db.close(); }
}));

void test('failed rebuild rolls back metadata/index changes and preserves parsed text and human category', () => fixture(async ctx => {
  const file = await ctx.add(); await ctx.manager.setFileCategory(file.hash, 'reference');
  const before = await ctx.search('半导体'), info = ctx.manager.getSearchIndexInfo(), db = new DatabaseSync(ctx.database);
  db.exec("CREATE TRIGGER fail_rebuild BEFORE UPDATE ON knowledge_search_meta BEGIN SELECT RAISE(ABORT,'injected rebuild failure'); END;");
  try {
    await assert.rejects(ctx.manager.rebuildSearchIndex()); assert.deepEqual(await ctx.search('半导体'), before); assert.deepEqual(ctx.manager.getSearchIndexInfo(), info);
    db.exec('DROP TRIGGER fail_rebuild'); await ctx.manager.rebuildSearchIndex(); assert.equal(ctx.manager.getClassification(file.hash).review.category, 'reference');
  } finally { db.close(); }
}));

void test('WAL reader snapshot does not block index writes and sees a consistent old snapshot', () => fixture(async ctx => {
  await ctx.add();
  const reader = new Worker(`const {parentPort,workerData}=require('node:worker_threads');const {DatabaseSync}=require('node:sqlite');
    const db=new DatabaseSync(workerData,{readOnly:true});db.exec('BEGIN');parentPort.postMessage(db.prepare('SELECT count(*) AS n FROM knowledge_files').get().n);
    parentPort.once('message',()=>{parentPort.postMessage(db.prepare('SELECT count(*) AS n FROM knowledge_files').get().n);db.exec('COMMIT');db.close();});`,
    { eval: true, workerData: ctx.database });
  try {
    assert.equal(await new Promise(resolve => reader.once('message', resolve)), 1);
    await ctx.manager.removeFolder(ctx.manager.listFolders()[0].id);
    const old = new Promise(resolve => reader.once('message', resolve)); reader.postMessage('finish'); assert.equal(await old, 1);
    assert.equal((await ctx.search('半导体')).totalFiles, 0);
  } finally { await reader.terminate(); }
}));

void test('search timeout, bounded requests and close terminate Workers without affecting documents', () => fixture(async ctx => {
  const file = await ctx.add(), worker = path.join(ctx.data, 'stall.cjs'); fs.writeFileSync(worker, 'setInterval(()=>{},1000);');
  await ctx.manager.close(); ctx.options.searchWorkerPath = worker; ctx.options.searchTimeoutMs = 80; await ctx.restart();
  await assert.rejects(ctx.search('needle'), /超时/); assert.equal(ctx.manager.getStatus(file.hash).status, 'completed');
  const pending = Array.from({ length: 8 }, () => ctx.search('needle')); const settled = Promise.allSettled(pending);
  await assert.rejects(ctx.search('needle'), /请求较多/); await ctx.manager.close();
  assert((await settled).every(item => item.status === 'rejected')); await assert.rejects(ctx.search('needle'), /已关闭/);
}));

void test('Worker crash is isolated and the next session can search existing pages', () => fixture(async ctx => {
  await ctx.add(); const worker = path.join(ctx.data, 'crash.cjs'); fs.writeFileSync(worker, 'throw new Error("fixture crash")');
  await ctx.manager.close(); ctx.options.searchWorkerPath = worker; await ctx.restart(); await assert.rejects(ctx.search('半导体'), /进程/);
  await ctx.manager.close(); ctx.options.searchWorkerPath = defaults.searchWorkerPath; await ctx.restart(); assert.equal((await ctx.search('半导体')).totalPages, 1);
}));

void test('NUL bytes in document text do not truncate pages, search snippets, citations or knowledge_search', async () => {
  const tail = '半导体材料背景填充说明'.repeat(8) + ' 关键能带定理 结论';
  const raw = Buffer.from(`前文摘要\x00${tail}`);
  const verify = async ctx => {
    const file = await ctx.add(raw, 'nul-notes.txt');
    const pageText = ctx.manager.getPageText(file.hash, 1);
    assert.equal(pageText, `前文摘要${tail}`);
    const result = await ctx.search('关键能带定理');
    assert.equal(result.totalPages, 1); assert.equal(result.hits.length, 1);
    const [hit] = result.hits;
    assert(hit.snippet.length > 0, 'Snippet after NUL must not be empty');
    assert(hit.snippet.includes('关键能带定理'));
    assert.equal(hit.snippet.includes('\0'), false);
    assert(hit.source.locator.endOffset > hit.source.locator.startOffset);
    assert(hit.source.locator.endOffset <= Array.from(pageText).length);
    assert.equal(hit.snippet.slice(hit.highlights[0].start, hit.highlights[0].end), '关键能带定理');
    const saved = await ctx.manager.createCitation(hit.source);
    const resolved = await ctx.manager.resolveCitation(saved);
    assert.equal(resolved.valid, true); assert.equal(resolved.fragment.text, hit.snippet);
    const toolResult = await ctx.manager.knowledgeTool({ name: 'knowledge_search', args: { queries: ['关键能带定理'] } });
    assert.equal(toolResult.data.count, 1); assert.equal(toolResult.evidence.length, 1);
    assert(toolResult.evidence[0].text.includes('关键能带定理'));
  };
  await fixture(verify);
  await fixture(verify, { executeDocument: undefined, parserWorkerPath: path.join(runtime, 'knowledge-parser-worker.cjs') });
});

function searchWithScope(database, options, scope) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(defaults.searchWorkerPath, { workerData: { filename: database, options, scope } });
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      void worker.terminate().then(() => (error ? reject(error) : resolve(result)), reject);
    };
    worker.once('message', packet => {
      if (packet.result) finish(null, packet.result);
      else finish(new Error(packet.error?.message ?? 'search worker failed'));
    });
    worker.once('error', error => finish(error));
    worker.once('exit', () => finish(new Error('search worker exited unexpectedly')));
  });
}

void test('scoped and unscoped search never leak disabled or out-of-scope duplicate paths or location counts', () => fixture(async ctx => {
  const pausedDir = path.join(ctx.root, 'a-paused');
  const activeDir = path.join(ctx.root, 'b-active');
  fs.mkdirSync(pausedDir);
  fs.mkdirSync(activeDir);
  const content = '量子霍尔效应与能带拓扑结构。';
  const pausedPath = path.join(pausedDir, 'secret-paused.txt');
  const activePath = path.join(activeDir, 'public-active.txt');
  fs.writeFileSync(pausedPath, content);
  fs.writeFileSync(activePath, content);
  const pausedFolder = await ctx.manager.addFolder(pausedDir);
  const activeFolder = await ctx.manager.addFolder(activeDir);
  await ctx.manager.scanFolder(pausedFolder.id);
  await ctx.manager.scanFolder(activeFolder.id);
  const file = ctx.manager.listFiles().files[0];
  ctx.manager.parseFile(file.hash);
  await ctx.manager.whenIdle();

  const narrowWhileEnabled = await searchWithScope(ctx.database, { query: '量子霍尔' }, { folderIds: [activeFolder.id] });
  assert.equal(narrowWhileEnabled.totalPages, 1);
  assert.equal(narrowWhileEnabled.hits[0].filename, 'public-active.txt');
  assert.equal(narrowWhileEnabled.hits[0].path, activePath);
  assert.equal(narrowWhileEnabled.hits[0].locationCount, 1);
  assert.equal((await searchWithScope(ctx.database, { query: '量子霍尔', folderId: pausedFolder.id }, { folderIds: [activeFolder.id] })).totalPages, 0);

  await ctx.manager.setFolderEnabled(pausedFolder.id, false);
  const scoped = await searchWithScope(ctx.database, { query: '量子霍尔' }, { folderIds: [activeFolder.id] });
  assert.equal(scoped.totalPages, 1);
  assert.equal(scoped.hits[0].filename, 'public-active.txt');
  assert.equal(scoped.hits[0].path, activePath);
  assert.equal(scoped.hits[0].locationCount, 1);
  assert.doesNotMatch(JSON.stringify(scoped), /secret-paused/);

  const unscoped = await ctx.search('量子霍尔');
  assert.equal(unscoped.totalPages, 1);
  assert.equal(unscoped.hits[0].filename, 'public-active.txt');
  assert.equal(unscoped.hits[0].path, activePath);
  assert.equal(unscoped.hits[0].locationCount, 1);
  assert.doesNotMatch(JSON.stringify(unscoped), /secret-paused/);

  assert.equal((await searchWithScope(ctx.database, { query: '量子霍尔' }, { folderIds: [pausedFolder.id] })).totalPages, 0);
  assert.deepEqual(await ctx.manager.checkDocumentSource(file.hash), { fileHash: file.hash, status: 'available', path: activePath });
  assert.deepEqual(await ctx.manager.checkDocumentSource(file.hash, pausedFolder.id), { fileHash: file.hash, status: 'not_indexed', path: null });
  assert.deepEqual(await ctx.manager.checkDocumentSource(file.hash, activeFolder.id), { fileHash: file.hash, status: 'available', path: activePath });

  fs.unlinkSync(activePath);
  assert.deepEqual(await ctx.manager.checkDocumentSource(file.hash), { fileHash: file.hash, status: 'missing', path: activePath });
}));

void test('pausing a folder excludes its files from search and checkDocumentSource to match citation validation', () => fixture(async ctx => {
  const file = await ctx.add('超导材料与约瑟夫森结。', 'paused-only.txt');
  const folder = ctx.manager.listFolders()[0];
  const beforeHit = (await ctx.search('超导材料')).hits[0];
  assert.equal(beforeHit.fileHash, file.hash);
  assert.deepEqual(await ctx.manager.checkDocumentSource(file.hash), { fileHash: file.hash, status: 'available', path: file.path });

  await ctx.manager.setFolderEnabled(folder.id, false);
  assert.equal((await ctx.search('超导材料')).totalPages, 0);
  assert.equal((await ctx.search('超导材料', { folderId: folder.id })).totalPages, 0);
  assert.equal((await ctx.search('', { folderId: folder.id })).totalPages, 0);
  assert.deepEqual(await ctx.manager.checkDocumentSource(file.hash), { fileHash: file.hash, status: 'not_indexed', path: null });
  assert.deepEqual(await ctx.manager.checkDocumentSource(file.hash, folder.id), { fileHash: file.hash, status: 'not_indexed', path: null });
  await assert.rejects(ctx.manager.createCitation(beforeHit.source));

  await ctx.manager.setFolderEnabled(folder.id, true);
  const afterHit = (await ctx.search('超导材料')).hits[0];
  assert.equal(afterHit.fileHash, file.hash);
  assert.deepEqual(await ctx.manager.checkDocumentSource(file.hash), { fileHash: file.hash, status: 'available', path: file.path });
  const citation = await ctx.manager.createCitation(afterHit.source);
  assert.equal((await ctx.manager.validateCitation(citation)).valid, true);
}));

void test('blank pages are excluded from filtered searches so every hit produces a valid CitationSource', () => fixture(async ctx => {
  await ctx.add('', 'blank-only.txt');
  const mixed = await ctx.add('\f第二页有效正文。\f', 'mixed-blank.txt');
  const folder = ctx.manager.listFolders()[0];

  const byFolder = await ctx.search('', { folderId: folder.id });
  assert.equal(byFolder.totalFiles, 1);
  assert.equal(byFolder.totalPages, 1);
  assert.equal(byFolder.hits.length, 1);
  assert.equal(byFolder.hits[0].fileHash, mixed.hash);
  assert.equal(byFolder.hits[0].pageNumber, 2);
  assert.equal(byFolder.hits[0].snippet, '第二页有效正文。');
  assert(byFolder.hits[0].source.locator.endOffset > byFolder.hits[0].source.locator.startOffset);

  const byCategory = await ctx.search('', { category: 'unclassified' });
  assert.equal(byCategory.totalFiles, 1);
  assert.equal(byCategory.totalPages, 1);
  assert.equal(byCategory.hits.length, 1);

  for (const hit of [...byFolder.hits, ...byCategory.hits]) {
    const citation = await ctx.manager.createCitation(hit.source);
    assert.equal((await ctx.manager.validateCitation(citation)).valid, true);
  }
}));

void test('KnowledgeSearch resets stale removed folder selection and active requests without querying deleted folders', () => fixture(async ctx => {
  const vm = require('node:vm');
  const ts = require('typescript');
  const folderADir = path.join(ctx.root, 'alpha-dir'), folderBDir = path.join(ctx.root, 'beta-dir');
  fs.mkdirSync(folderADir); fs.mkdirSync(folderBDir);
  const pagesA = Array.from({ length: 22 }, (_, idx) => `Alpha 第${idx + 1}页 半导体材料 能带理论`).join('\f');
  fs.writeFileSync(path.join(folderADir, 'alpha.txt'), pagesA);
  fs.writeFileSync(path.join(folderBDir, 'beta.txt'), 'Beta 课件 半导体材料 光学性质');
  const folderA = await ctx.manager.addFolder(folderADir), folderB = await ctx.manager.addFolder(folderBDir);
  await ctx.manager.scanFolder(folderA.id); await ctx.manager.scanFolder(folderB.id);
  for (const file of ctx.manager.listFiles().files) ctx.manager.parseFile(file.hash);
  await ctx.manager.whenIdle();

  const instances = new Map(), timers = new Map(), inflight = new Set();
  let current = null, dirty = false, idCounter = 0, timerId = 0;
  const Fragment = Symbol('Fragment');
  const react = {
    Fragment,
    useState(initial) {
      const slot = current, index = slot.cursor++;
      if (!(index in slot.states)) slot.states[index] = typeof initial === 'function' ? initial() : initial;
      return [slot.states[index], next => {
        const value = typeof next === 'function' ? next(slot.states[index]) : next;
        if (!Object.is(value, slot.states[index])) { slot.states[index] = value; dirty = true; }
      }];
    },
    useRef(initial) {
      const slot = current, index = slot.cursor++;
      if (!(index in slot.refs)) slot.refs[index] = { current: initial };
      return slot.refs[index];
    },
    useId() {
      const slot = current, index = slot.cursor++;
      if (!(index in slot.ids)) slot.ids[index] = `s${++idCounter}`;
      return slot.ids[index];
    },
    useEffect(fn, deps) {
      const slot = current, index = slot.cursor++;
      slot.pendingEffects.push({ index, fn, deps });
    },
  };
  const jsxRuntime = { Fragment, jsx: (type, props, key) => ({ type, props: props || {}, key }), jsxs: (type, props, key) => ({ type, props: props || {}, key }) };
  const fakeSetTimeout = fn => { const id = ++timerId; timers.set(id, fn); return id; };
  const fakeClearTimeout = id => { timers.delete(id); };
  const fakeSetInterval = () => ++timerId;
  const fakeClearInterval = () => {};

  const stubs = {
    react,
    'react/jsx-runtime': jsxRuntime,
    '@/components/ui/button': { Button: 'button' },
    './KnowledgeCitationSource': { KnowledgeCitationSourceButton: () => null },
  };
  const modCache = new Map();
  function loadComponent(target) {
    if (modCache.has(target)) return modCache.get(target).exports;
    const mod = { exports: {} }; modCache.set(target, mod);
    const output = ts.transpileModule(fs.readFileSync(target, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
      fileName: target,
    }).outputText;
    vm.runInThisContext(`(function(exports,require,module,setTimeout,clearTimeout,setInterval,clearInterval){${output}\n})`, { filename: target })(
      mod.exports,
      specifier => {
        if (Object.hasOwn(stubs, specifier)) return stubs[specifier];
        if (!specifier.startsWith('.')) return require(specifier);
        const base = path.resolve(path.dirname(target), specifier);
        for (const candidate of [base, `${base}.tsx`, `${base}.ts`]) {
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return loadComponent(candidate);
        }
        throw new Error(`Cannot resolve ${specifier} from ${target}`);
      },
      mod, fakeSetTimeout, fakeClearTimeout, fakeSetInterval, fakeClearInterval,
    );
    return mod.exports;
  }

  const { KnowledgeSearch } = loadComponent(path.resolve(__dirname, '../modules/knowledge/components/KnowledgeSearch.tsx'));
  const searchCalls = [];
  const track = fn => (...args) => {
    const promise = Promise.resolve().then(() => fn(...args));
    inflight.add(promise);
    void promise.finally(() => inflight.delete(promise));
    return promise;
  };
  const api = {
    getSearchIndexInfo: track(() => ctx.manager.getSearchIndexInfo()),
    searchDocuments: track(query => { searchCalls.push(query); return ctx.manager.searchDocuments(query); }),
    rebuildSearchIndex: track(() => ctx.manager.rebuildSearchIndex()),
    checkDocumentSource: track((hash, folderId) => ctx.manager.checkDocumentSource(hash, folderId)),
  };

  function depsChanged(prev, next) {
    if (!prev || !next || prev.length !== next.length) return true;
    for (let i = 0; i < prev.length; i++) if (!Object.is(prev[i], next[i])) return true;
    return false;
  }
  function renderNode(node, pathKey, seen) {
    if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') return node;
    if (Array.isArray(node)) return node.map((child, idx) => renderNode(child, `${pathKey}[${idx}]`, seen));
    if (typeof node.type === 'function') {
      const key = `${pathKey}:${node.type.name || 'fn'}:${node.key ?? ''}`;
      seen.add(key);
      let slot = instances.get(key);
      if (!slot) { slot = { states: [], refs: [], ids: [], effects: [], pendingEffects: [], cursor: 0 }; instances.set(key, slot); }
      slot.cursor = 0; slot.pendingEffects = [];
      const prev = current; current = slot;
      let rendered;
      try { rendered = node.type(node.props); } finally { current = prev; }
      return renderNode(rendered, key, seen);
    }
    if (node.props && 'children' in node.props) {
      return { ...node, props: { ...node.props, children: renderNode(node.props.children, `${pathKey}/${String(node.type)}`, seen) } };
    }
    return node;
  }
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const findAll = (node, predicate, acc = []) => {
    if (!node || typeof node !== 'object') return acc;
    if (Array.isArray(node)) { for (const item of node) findAll(item, predicate, acc); return acc; }
    if (predicate(node)) acc.push(node);
    if (node.props && 'children' in node.props) findAll(node.props.children, predicate, acc);
    return acc;
  };
  const textOf = node => {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join('');
    return node.props && 'children' in node.props ? textOf(node.props.children) : '';
  };

  function mountSearch(initialProps) {
    instances.clear(); timers.clear();
    let props = initialProps, tree = null;
    function render(nextProps = props) {
      props = nextProps;
      for (let pass = 0; pass < 10; pass++) {
        dirty = false;
        const seen = new Set();
        tree = renderNode({ type: KnowledgeSearch, props, key: 'root' }, 'root', seen);
        for (const [key, slot] of instances) {
          if (!seen.has(key)) { for (const eff of slot.effects) if (eff?.cleanup) eff.cleanup(); instances.delete(key); }
        }
        for (const key of seen) {
          const slot = instances.get(key);
          if (!slot) continue;
          for (const pending of slot.pendingEffects) {
            const prev = slot.effects[pending.index];
            if (!prev || depsChanged(prev.deps, pending.deps)) {
              if (prev?.cleanup) prev.cleanup();
              const cleanup = pending.fn();
              slot.effects[pending.index] = { deps: pending.deps, cleanup: typeof cleanup === 'function' ? cleanup : null };
            }
          }
        }
        if (!dirty) break;
      }
      return tree;
    }
    async function settle(runTimers = true) {
      for (let round = 0; round < 12; round++) {
        while (inflight.size) { await Promise.allSettled(inflight); await tick(); }
        await tick();
        if (dirty) render();
        if (runTimers && timers.size) {
          const batch = Array.from(timers.entries()); timers.clear();
          for (const [, fn] of batch) fn();
          while (inflight.size) { await Promise.allSettled(inflight); await tick(); }
          await tick();
          if (dirty) render();
        } else if (!dirty && !inflight.size) break;
      }
      return tree;
    }
    const folderSelect = () => findAll(tree, el => el.type === 'select' && String(el.props.id).endsWith('-folder'))[0];
    const queryInput = () => findAll(tree, el => el.type === 'input' && String(el.props.id).endsWith('-query'))[0];
    const form = () => findAll(tree, el => el.type === 'form')[0];
    const button = label => findAll(tree, el => el.type === 'button' && textOf(el) === label)[0];
    const optionValues = () => findAll(folderSelect(), el => el.type === 'option').map(el => el.props.value);
    const cleanup = () => { for (const slot of instances.values()) for (const eff of slot.effects) if (eff?.cleanup) eff.cleanup(); instances.clear(); timers.clear(); };
    render(initialProps);
    return { render, settle, folderSelect, queryInput, form, button, optionValues, cleanup, get tree() { return tree; } };
  }

  // Case 1: Empty query + folder-only selection; pausing keeps option aligned, removing clears selection & disables submit.
  let view = mountSearch({ api, folders: ctx.manager.listFolders(), revision: 0 });
  try {
    await view.settle(true);
    view.folderSelect().props.onChange({ target: { value: folderA.id } });
    view.render();
    assert.equal(view.folderSelect().props.value, folderA.id);
    assert.equal(view.button('搜索正文').props.disabled, false);

    // Paused folder stays listed in <option> with （已暂停）, so UI and value stay aligned.
    await ctx.manager.setFolderEnabled(folderA.id, false);
    view.render({ api, folders: ctx.manager.listFolders(), revision: 1 });
    await view.settle(true);
    assert.deepEqual(view.optionValues(), ['', folderA.id, folderB.id]);
    assert.equal(view.folderSelect().props.value, folderA.id);
    await ctx.manager.setFolderEnabled(folderA.id, true);
    view.render({ api, folders: ctx.manager.listFolders(), revision: 2 });
    await view.settle(true);

    // Active paginated search on Folder A before removing Folder A.
    view.queryInput().props.onChange({ target: { value: '半导体材料' } });
    view.render();
    view.form().props.onSubmit({ preventDefault() {} });
    await view.settle(true);
    assert.equal(searchCalls.length, 1);
    assert.equal(searchCalls[0].folderId, folderA.id);
    assert.ok(view.button('下一组结果'), 'Folder A search should have pagination');
    assert.match(textOf(view.tree), /找到 22 个命中页/);

    // Remove Folder A: select must reset to "", stale hits/pagination must clear, and refresh must never query deleted Folder A.
    searchCalls.length = 0;
    await ctx.manager.removeFolder(folderA.id);
    view.render({ api, folders: ctx.manager.listFolders(), revision: 3 });
    assert.deepEqual(view.optionValues(), ['', folderB.id]);
    assert.equal(view.folderSelect().props.value, '', 'removed folder must reset select value to match 全部目录');
    assert.equal(view.button('下一组结果'), undefined, 'stale pagination for removed folder must clear immediately');
    await view.settle(true);
    assert.equal(searchCalls.length, 0, 'revision refresh after folder removal must not query deleted folderId');

    view.button('刷新检索').props.onClick();
    await view.settle(true);
    assert.equal(searchCalls.length, 0, 'manual refresh must not query deleted folderId');

    // Submitting now with "全部目录" visible must query folderId: '' and find Folder B's hit!
    view.form().props.onSubmit({ preventDefault() {} });
    await view.settle(true);
    assert.equal(searchCalls.length, 1);
    assert.equal(searchCalls[0].folderId, '', 'submitting after folder removal must query all folders');
    assert.match(textOf(view.tree), /beta\.txt/);

    // Case 2: Empty query + folder-only selection on Folder B, then remove Folder B:
    // active all-folders request still refreshes on revision 4, while submit disables and blocks empty submit.
    view.queryInput().props.onChange({ target: { value: '' } });
    view.folderSelect().props.onChange({ target: { value: folderB.id } });
    view.render();
    assert.equal(view.button('搜索正文').props.disabled, false);

    searchCalls.length = 0;
    await ctx.manager.removeFolder(folderB.id);
    view.render({ api, folders: ctx.manager.listFolders(), revision: 4 });
    assert.equal(view.folderSelect().props.value, '');
    assert.equal(view.button('搜索正文').props.disabled, true, 'empty query + removed folder must disable submit button');
    await view.settle(true);
    assert.equal(searchCalls.length, 1, 'existing all-folders request still refreshes on revision bump');
    assert.equal(searchCalls[0].folderId, '');

    searchCalls.length = 0;
    view.form().props.onSubmit({ preventDefault() {} });
    await view.settle(true);
    assert.equal(searchCalls.length, 0, 'form submit with empty query and removed folder must not call searchDocuments');

    // Case 3: Pure helper contract checks and unaffected selected folder retention when another folder is removed.
    const folderC = await ctx.manager.addFolder(folderADir), folderD = await ctx.manager.addFolder(folderBDir);
    await ctx.manager.scanFolder(folderC.id); await ctx.manager.scanFolder(folderD.id);
    for (const file of ctx.manager.listFiles().files) ctx.manager.parseFile(file.hash);
    await ctx.manager.whenIdle();
    view.cleanup();
    view = mountSearch({ api, folders: ctx.manager.listFolders(), revision: 0 });
    await view.settle(true);
    view.folderSelect().props.onChange({ target: { value: folderD.id } });
    view.queryInput().props.onChange({ target: { value: '半导体材料' } });
    view.render();
    view.form().props.onSubmit({ preventDefault() {} });
    await view.settle(true);
    searchCalls.length = 0;
    await ctx.manager.removeFolder(folderC.id);
    view.render({ api, folders: ctx.manager.listFolders(), revision: 1 });
    assert.equal(view.folderSelect().props.value, folderD.id, 'removing unrelated folder must preserve selected folder');
    await view.settle(true);
    assert.equal(searchCalls.length, 1);
    assert.equal(searchCalls[0].folderId, folderD.id);

    const helper = loadComponent(path.resolve(__dirname, '../modules/knowledge/components/folder-selection.ts'));
    assert.equal(helper.resolveSearchFolderId([{ id: 'a' }, { id: 'b' }], 'a'), 'a');
    assert.equal(helper.resolveSearchFolderId([{ id: 'b' }], 'a'), '');
    assert.equal(helper.resolveSearchRequest([{ id: 'b' }], { query: 'x', folderId: 'a' }), null);
    const allReq = { query: 'x', folderId: '' };
    assert.equal(helper.resolveSearchRequest([{ id: 'b' }], allReq), allReq);
    assert.equal(helper.canSubmitKnowledgeSearch('   ', 'all', ''), false);
    assert.equal(helper.canSubmitKnowledgeSearch('   ', 'all', 'b'), true);
    assert.equal(helper.canSubmitKnowledgeSearch('   ', 'note', ''), true);
    assert.equal(helper.canSubmitKnowledgeSearch('半导体', 'all', ''), true);
  } finally {
    view.cleanup();
  }
}));
})().catch(error => { console.error(error); process.exitCode = 1; });
