const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const ts = require('typescript');
const { zipSync, strToU8 } = require('fflate');
const { pdfFixture, docxFixture, pptxFixture, officeZip } = require('./knowledge-parser-fixtures.cjs');

const tsModules = new Map();
function loadTs(filename) {
  if (tsModules.has(filename)) return tsModules.get(filename).exports;
  const loadedModule = { exports: {} };
  tsModules.set(filename, loadedModule);
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  } }).outputText;
  vm.runInThisContext(`(function(exports, require, module) {\n${source}\n})`, { filename })(loadedModule.exports, (name) => {
    if (!name.startsWith('.')) return require(name);
    const resolved = path.resolve(path.dirname(filename), name);
    if (/\.tsx?$/.test(resolved)) return loadTs(resolved);
    return path.extname(resolved) ? require(resolved) : loadTs(`${resolved}.ts`);
  }, loadedModule);
  return loadedModule.exports;
}
function rawOfficeZip(entries) {
  return Buffer.from(zipSync(Object.fromEntries(Object.entries(entries).map(([name, value]) => [name, typeof value === 'string' ? strToU8(value) : new Uint8Array(value)]))));
}
function encodeUtf16Le(text) { return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]); }
function encodeUtf16Be(text) {
  const body = Buffer.from(text, 'utf16le'); body.swap16();
  return Buffer.concat([Buffer.from([0xfe, 0xff]), body]);
}
function encodeUtf8Bom(text) { return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]); }

void (async () => {
const runtime = path.resolve(__dirname, '../work/knowledge-parser-runtime');
const { buildKnowledgeRuntime } = await import('./knowledge-build.mjs');
await buildKnowledgeRuntime(runtime);
const { KnowledgeManager } = require(path.join(runtime, 'knowledge-core.cjs'));
const runtimeOptions = { parserWorkerPath: path.join(runtime, 'knowledge-parser-worker.cjs') };

async function fixture(run, executeDocument) {
  const workspace = path.resolve(__dirname, '../work/knowledge-parser-tests'); fs.mkdirSync(workspace, { recursive: true });
  const root = fs.mkdtempSync(path.join(workspace, 'fixture-')), source = path.join(root, 'source'), data = path.join(root, 'data');
  fs.mkdirSync(source); fs.mkdirSync(data);
  const filename = path.join(data, 'knowledge.sqlite');
  const manager = new KnowledgeManager(filename, { ...runtimeOptions, executeDocument });
  const add = async (name, content) => {
    fs.writeFileSync(path.join(source, name), content);
    const folder = await manager.addFolder(source); await manager.scanFolder(folder.id);
    return manager.listFiles().files.find(file => file.filename === name);
  };
  try { await run({ manager, source, data, filename, add }); }
  finally { await manager.close(); assert.equal(path.dirname(root), workspace); fs.rmSync(root, { recursive: true, force: true }); }
}
async function parsed(manager, file) {
  const status = manager.parseFile(file.hash); assert.equal(status.status, 'pending');
  await manager.whenIdle(); return manager.getDocumentContent(file.hash);
}
void test('PDF real page count, metadata title and page text are persisted without source writes/copies', () => fixture(async ({ manager, add, source, data }) => {
  const bytes = pdfFixture(), file = await add('course.pdf', bytes), stat = fs.statSync(file.path);
  const content = await parsed(manager, file);
  assert.equal(content.status, 'completed', JSON.stringify(manager.getStatus(file.hash)));
  assert.equal(content.title, 'Parser fixture title'); assert.equal(content.pageCount, 2);
  assert.match(manager.getPageText(file.hash, 1), /First page text/); assert.match(manager.getPageText(file.hash, 2), /Second page text/);
  assert.equal(manager.getPageText(file.hash, 3), null);
  assert.deepEqual(fs.readFileSync(file.path), bytes); assert.equal(fs.statSync(file.path).mtimeMs, stat.mtimeMs);
  assert.deepEqual(fs.readdirSync(source), ['course.pdf']); assert.deepEqual(fs.readdirSync(data).sort(), ['knowledge.sqlite', 'knowledge.sqlite-shm', 'knowledge.sqlite-wal']);
}));
void test('DOCX title, paragraphs, entities, tabs, line breaks and table text', () => fixture(async ({ manager, add }) => {
  const file = await add('notes.docx', docxFixture()), content = await parsed(manager, file);
  assert.equal(content.status, 'completed', JSON.stringify(manager.getStatus(file.hash)));
  assert.equal(content.title, '半导体笔记'); assert.equal(content.pageCount, 1);
  assert.equal(content.pages[0].text, '第一段：半导体 & 电路\n第二段\t重点\n换行\n表格文字');
}));
void test('PPTX preserves presentation order instead of slide filename order', () => fixture(async ({ manager, add }) => {
  const file = await add('slides.pptx', pptxFixture()), content = await parsed(manager, file);
  assert.equal(content.status, 'completed', JSON.stringify(manager.getStatus(file.hash)));
  assert.equal(content.pageCount, 2); assert.equal(content.pages[0].text, '第一张：能带理论'); assert.equal(content.pages[1].text, '第二张：总结');
}));
void test('TXT and MD preserve Unicode text; UTF-16 BOM is supported', () => fixture(async ({ manager, add }) => {
  for (const [name, bytes, expected, type] of [
    ['notes.txt', Buffer.from('中文\r\n正文'), '中文\r\n正文', 'txt'],
    ['notes.md', Buffer.from('# 标题\n**内容**'), '# 标题\n**内容**', 'markdown'],
    ['utf16.txt', Buffer.concat([Buffer.from([255, 254]), Buffer.from('Unicode 文本', 'utf16le')]), 'Unicode 文本', 'txt'],
  ]) {
    const file = await add(name, bytes), content = await parsed(manager, file);
    assert.equal(content.status, 'completed'); assert.equal(content.parserType, type); assert.equal(content.pages[0].text, expected);
  }
}));
void test('same hash dedupes completed and concurrent requests; DB pages are generated once', () => fixture(async ({ manager, add, source, filename }) => {
  const file = await add('course.pdf', pdfFixture()); fs.writeFileSync(path.join(source, 'duplicate.pdf'), pdfFixture());
  await manager.scanFolder(manager.listFolders()[0].id); assert.equal(manager.listFiles().total, 1);
  manager.parseFile(file.hash); const second = manager.parseFile(file.hash); assert(['pending', 'processing'].includes(second.status));
  await manager.whenIdle(); const before = manager.getDocumentContent(file.hash); assert.equal(manager.parseFile(file.hash).status, 'completed');
  await manager.whenIdle(); assert.deepEqual(manager.getDocumentContent(file.hash), before);
  const db = new DatabaseSync(filename, { readOnly: true });
  try { assert.equal(db.prepare('SELECT COUNT(*) AS count FROM knowledge_documents').get().count, 1); assert.equal(db.prepare('SELECT COUNT(*) AS count FROM knowledge_document_pages').get().count, 2); }
  finally { db.close(); }
}));
void test('password-encrypted PDF and malformed Office files fail without removing index', () => fixture(async ({ manager, add }) => {
  const encrypted = await add('encrypted.pdf', pdfFixture(['secret page'], true)); await parsed(manager, encrypted);
  assert.equal(manager.getStatus(encrypted.hash).status, 'failed'); assert.equal(manager.getStatus(encrypted.hash).errorCode, 'ENCRYPTED_PDF');
  for (const name of ['bad.pdf', 'bad.docx', 'bad.pptx']) {
    const file = await add(name, Buffer.from(`broken-${name}`)); await parsed(manager, file);
    assert.equal(manager.getStatus(file.hash).status, 'failed'); assert.equal(manager.getDocumentContent(file.hash).pages.length, 0);
  }
  assert.equal(manager.listFiles().total, 4);
}));
void test('changed source hash is rejected; rescan removes old derived pages and permits new parse', () => fixture(async ({ manager, add }) => {
  const file = await add('notes.txt', 'first'); fs.writeFileSync(file.path, 'other'); await parsed(manager, file);
  assert.equal(manager.getStatus(file.hash).errorCode, 'SOURCE_CHANGED'); assert.equal(manager.listFiles().total, 1);
  await manager.scanFolder(manager.listFolders()[0].id); assert.equal(manager.getStatus(file.hash), null);
  const next = manager.listFiles().files[0]; assert.equal((await parsed(manager, next)).pages[0].text, 'other');
}));
void test('duplicate path fallback, rename cache reuse, index removal cascades extracted text', () => fixture(async ({ manager, add, source, filename }) => {
  const file = await add('a.txt', 'same'); fs.writeFileSync(path.join(source, 'b.txt'), 'same'); await manager.scanFolder(manager.listFolders()[0].id);
  fs.unlinkSync(file.path); const content = await parsed(manager, file); assert.equal(content.status, 'completed');
  fs.renameSync(path.join(source, 'b.txt'), path.join(source, 'renamed.txt')); await manager.scanFolder(manager.listFolders()[0].id);
  assert.equal(manager.getStatus(file.hash).status, 'completed');
  await manager.removeFolder(manager.listFolders()[0].id); assert.equal(manager.getDocumentContent(file.hash), null);
  assert.equal(fs.readFileSync(path.join(source, 'renamed.txt'), 'utf8'), 'same');
  const db = new DatabaseSync(filename, { readOnly: true });
  try { assert.equal(db.prepare('SELECT COUNT(*) AS count FROM knowledge_document_pages').get().count, 0); assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0); }
  finally { db.close(); }
}));
void test('page persistence is atomic; DB write failure marks job failed and retry succeeds', () => fixture(async ({ manager, add, filename }) => {
  const file = await add('course.pdf', pdfFixture()), db = new DatabaseSync(filename);
  try {
    db.exec("CREATE TRIGGER fail_page BEFORE INSERT ON knowledge_document_pages WHEN NEW.page_number=2 BEGIN SELECT RAISE(ABORT,'injected page failure'); END;");
    await parsed(manager, file); assert.equal(manager.getStatus(file.hash).status, 'failed');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM knowledge_document_pages').get().count, 0); assert.equal(manager.listFiles().total, 1);
    db.exec('DROP TRIGGER fail_page'); assert.equal((await parsed(manager, file)).status, 'completed');
  } finally { db.close(); }
}));
void test('queue exposes processing, serializes jobs, discards late results after index removal', async () => {
  let release; const wait = new Promise(resolve => { release = resolve; }); let running = 0, max = 0;
  await fixture(async ({ manager, add }) => {
    const file = await add('notes.txt', 'notes'); manager.parseFile(file.hash); await new Promise(resolve => setImmediate(resolve));
    assert.equal(manager.getStatus(file.hash).status, 'processing');
    const other = await add('other.txt', 'other'); manager.parseFile(other.hash); assert.equal(manager.getStatus(other.hash).status, 'pending');
    await manager.removeFolder(manager.listFolders()[0].id); release(); await manager.whenIdle();
    assert.equal(manager.getStatus(file.hash), null); assert.equal(manager.listFiles().total, 0); assert.equal(max, 1);
  }, async file => {
    running++; max = Math.max(max, running); await wait; running--;
    return { fileHash: file.hash, title: 'test', parserType: 'txt', status: 'completed', pageCount: 1, pages: [{ pageNumber: 1, text: 'text' }] };
  });
});
void test('v1 migration, completed cache restart, interrupted processing recovery', () => fixture(async ({ manager, add, filename }) => {
  const file = await add('notes.txt', 'notes'); await manager.close();
  let db = new DatabaseSync(filename); db.exec('DROP TABLE knowledge_document_pages; DROP TABLE knowledge_documents; PRAGMA user_version=1;'); db.close();
  let reopened = new KnowledgeManager(filename, runtimeOptions);
  try {
    assert.equal(reopened.listFiles().total, 1); await parsed(reopened, file);
  } finally { await reopened.close(); }
  db = new DatabaseSync(filename); assert.equal(db.prepare('PRAGMA user_version').get().user_version, 8);
  db.exec("DELETE FROM knowledge_document_pages; UPDATE knowledge_documents SET status='processing',page_count=0;"); db.close();
  reopened = new KnowledgeManager(filename, runtimeOptions);
  try { await reopened.whenIdle(); assert.equal(reopened.getStatus(file.hash).status, 'completed'); }
  finally { await reopened.close(); }
  reopened = new KnowledgeManager(filename, runtimeOptions);
  try { const before = reopened.getDocumentContent(file.hash); assert.equal(reopened.parseFile(file.hash).status, 'completed'); assert.deepEqual(reopened.getDocumentContent(file.hash), before); }
  finally { await reopened.close(); }
}));
void test('Office XML declarations and invalid query inputs fail without partial data', () => fixture(async ({ manager, add }) => {
  const file = await add('entity.docx', officeZip({ 'word/document.xml': '<!DOCTYPE test [<!ENTITY e "text">]><w:document xmlns:w="test"><w:p>&e;</w:p></w:document>' }));
  await parsed(manager, file); assert.equal(manager.getStatus(file.hash).status, 'failed'); assert.equal(manager.listFiles().total, 1);
  assert.throws(() => manager.parseFile('invalid'), /hash/); assert.throws(() => manager.getPageText(file.hash, 0), /页码/);
}));
void test('close cancels an active Worker, persists pending status and recovers on restart', () => fixture(async ({ manager, add, filename, data }) => {
  const file = await add('notes.txt', 'notes'); await manager.close();
  const workerPath = path.join(data, 'waiting-worker.cjs'); fs.writeFileSync(workerPath, 'setInterval(() => {}, 1000);');
  const interrupted = new KnowledgeManager(filename, { parserWorkerPath: workerPath });
  interrupted.parseFile(file.hash); await new Promise(resolve => setImmediate(resolve));
  assert.equal(interrupted.getStatus(file.hash).status, 'processing');
  const started = Date.now(); await interrupted.close(); assert(Date.now() - started < 5000);
  const db = new DatabaseSync(filename, { readOnly: true });
  try { assert.equal(db.prepare('SELECT status FROM knowledge_documents').get().status, 'pending'); }
  finally { db.close(); }
  const resumed = new KnowledgeManager(filename, runtimeOptions);
  try { await resumed.whenIdle(); assert.equal(resumed.getStatus(file.hash).status, 'completed'); }
  finally { await resumed.close(); }
}));
void test('Worker failure and invalid results never produce pages or remove indexed files', async () => {
  await fixture(async ({ manager, add, filename, data }) => {
    const file = await add('notes.txt', 'notes'); await manager.close();
    const workerPath = path.join(data, 'broken-worker.cjs'); fs.writeFileSync(workerPath, 'throw new Error("test worker crash");');
    const broken = new KnowledgeManager(filename, { parserWorkerPath: workerPath });
    try {
      await parsed(broken, file); assert.equal(broken.getStatus(file.hash).errorCode, 'WORKER_FAILED'); assert.equal(broken.listFiles().total, 1);
    } finally { await broken.close(); }
  });
  await fixture(async ({ manager, add }) => {
    const file = await add('notes.txt', 'notes'); await parsed(manager, file);
    assert.equal(manager.getStatus(file.hash).errorCode, 'INVALID_RESULT'); assert.equal(manager.getDocumentContent(file.hash).pages.length, 0);
  }, async file => ({ fileHash: file.hash, parserType: 'txt', title: 'bad result', status: 'completed', pageCount: 2, pages: [{ pageNumber: 1, text: 'partial' }] }));
});
void test('PDF text extraction runs from shipped assets without installed parser dependencies', () => fixture(async ({ manager, add, filename }) => {
  const file = await add('portable.pdf', pdfFixture(['portable PDF text'])); await manager.close();
  const standalone = fs.mkdtempSync(path.join(os.tmpdir(), 'qishi-parser-runtime-'));
  fs.copyFileSync(path.join(runtime, 'knowledge-parser-worker.cjs'), path.join(standalone, 'knowledge-parser-worker.cjs'));
  fs.cpSync(path.join(runtime, 'pdfjs'), path.join(standalone, 'pdfjs'), { recursive: true });
  const portable = new KnowledgeManager(filename, { parserWorkerPath: path.join(standalone, 'knowledge-parser-worker.cjs') });
  try { const content = await parsed(portable, file); assert.equal(content.status, 'completed'); assert.match(content.pages[0].text, /portable PDF text/); }
  finally {
    await portable.close(); assert.equal(path.dirname(standalone), path.resolve(os.tmpdir()));
    assert(path.basename(standalone).startsWith('qishi-parser-runtime-')); fs.rmSync(standalone, { recursive: true, force: true });
  }
}));
void test('DOCX and PPTX decode valid UTF-16LE, UTF-16BE and UTF-8 BOM XML entries', () => fixture(async ({ manager, add }) => {
  const coreXml = '<?xml version="1.0" encoding="UTF-16"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>半导体讲义</dc:title></cp:coreProperties>';
  const docxBodyXml = '<?xml version="1.0" encoding="UTF-16"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>第一段：能带理论 &amp; 电子 📘</w:t></w:r></w:p><w:p><w:r><w:t>第二段：习题</w:t></w:r></w:p></w:body></w:document>';
  const pptCoreXml = '<?xml version="1.0" encoding="UTF-16"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>量子力学课件</dc:title></cp:coreProperties>';
  const presXml = '<?xml version="1.0" encoding="UTF-16"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="257" r:id="rId2"/><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>';
  const relsXml = '<?xml version="1.0" encoding="UTF-16"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="slides/slide1.xml"/><Relationship Id="rId2" Target="slides/slide2.xml"/></Relationships>';
  const slideXml = text => `<?xml version="1.0" encoding="UTF-16"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;

  for (const [name, encode] of [
    ['utf16le.docx', encodeUtf16Le],
    ['utf16be.docx', encodeUtf16Be],
    ['utf8-bom.docx', encodeUtf8Bom],
  ]) {
    const zip = rawOfficeZip({ 'docProps/core.xml': encode(coreXml), 'word/document.xml': encode(docxBodyXml) });
    const file = await add(name, zip), content = await parsed(manager, file);
    assert.equal(content.status, 'completed', JSON.stringify(manager.getStatus(file.hash)));
    assert.equal(content.title, '半导体讲义');
    assert.equal(content.pageCount, 1);
    assert.equal(content.pages[0].text, '第一段：能带理论 & 电子 📘\n第二段：习题');
  }

  for (const [name, encode] of [
    ['utf16le.pptx', encodeUtf16Le],
    ['utf16be.pptx', encodeUtf16Be],
  ]) {
    const zip = rawOfficeZip({
      'docProps/core.xml': encode(pptCoreXml),
      'ppt/presentation.xml': encode(presXml),
      'ppt/_rels/presentation.xml.rels': encode(relsXml),
      'ppt/slides/slide1.xml': encode(slideXml('第二页：总结')),
      'ppt/slides/slide2.xml': encode(slideXml('第一页：波函数 📘')),
    });
    const file = await add(name, zip), content = await parsed(manager, file);
    assert.equal(content.status, 'completed', JSON.stringify(manager.getStatus(file.hash)));
    assert.equal(content.title, '量子力学课件');
    assert.equal(content.pageCount, 2);
    assert.equal(content.pages[0].text, '第一页：波函数 📘');
    assert.equal(content.pages[1].text, '第二页：总结');
  }
}));
void test('malformed UTF-8, odd-length UTF-16 and invalid OOXML XML throw DocumentParserError instead of TypeError', () => fixture(async ({ manager, add }) => {
  const { parseDocx } = loadTs(path.join(__dirname, '../modules/knowledge/main/parser/docx-parser.ts'));
  const { parsePptx } = loadTs(path.join(__dirname, '../modules/knowledge/main/parser/pptx-parser.ts'));
  const { DocumentParserError } = loadTs(path.join(__dirname, '../modules/knowledge/contracts/parser/document-types.ts'));

  const validDocXml = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>ok</w:t></w:r></w:p></w:body></w:document>';
  const badUtf8DocXml = Buffer.concat([Buffer.from('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>'), Buffer.from([0x80, 0xff]), Buffer.from('</w:t></w:r></w:p></w:body></w:document>')]);
  const badUtf8CoreXml = Buffer.concat([Buffer.from('<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>'), Buffer.from([0xe4, 0xb8]), Buffer.from('</dc:title></cp:coreProperties>')]);
  const pptBase = {
    'ppt/presentation.xml': '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="slides/slide1.xml"/></Relationships>',
  };

  const expectEncodingError = error => error instanceof DocumentParserError && !(error instanceof TypeError)
    && error.code === 'INVALID_DOCUMENT' && error.message === 'Office 文档 XML 编码无效';
  const expectInvalidDocument = error => error instanceof DocumentParserError && !(error instanceof TypeError)
    && error.code === 'INVALID_DOCUMENT';

  const badUtf8Docx = rawOfficeZip({ 'word/document.xml': badUtf8DocXml });
  const badCoreDocx = rawOfficeZip({ 'docProps/core.xml': badUtf8CoreXml, 'word/document.xml': validDocXml });
  const badUtf8Pptx = rawOfficeZip({ ...pptBase, 'ppt/slides/slide1.xml': Buffer.concat([Buffer.from('<p:sld>'), Buffer.from([0xff, 0x80]), Buffer.from('</p:sld>')]) });
  const oddUtf16LeDocx = rawOfficeZip({ 'word/document.xml': Buffer.from([0xff, 0xfe, 0x3c]) });
  const oddUtf16BePptx = rawOfficeZip({ ...pptBase, 'ppt/slides/slide1.xml': Buffer.from([0xfe, 0xff, 0x00, 0x3c, 0x00]) });
  const loneSurrogateLeDocx = rawOfficeZip({ 'word/document.xml': Buffer.from([0xff, 0xfe, 0x00, 0xd8]) });
  const loneSurrogateBeDocx = rawOfficeZip({ 'word/document.xml': Buffer.from([0xfe, 0xff, 0xd8, 0x00]) });
  const utf32LeDocx = rawOfficeZip({ 'word/document.xml': Buffer.from([0xff, 0xfe, 0x00, 0x00, 0x3c, 0x00, 0x00, 0x00]) });
  const bomOnlyUtf16Docx = rawOfficeZip({ 'word/document.xml': Buffer.from([0xff, 0xfe]) });

  await assert.rejects(() => parseDocx(badUtf8Docx, 'fallback'), expectEncodingError);
  await assert.rejects(() => parseDocx(badCoreDocx, 'fallback'), expectEncodingError);
  await assert.rejects(() => parsePptx(badUtf8Pptx, 'fallback'), expectEncodingError);
  await assert.rejects(() => parseDocx(oddUtf16LeDocx, 'fallback'), expectEncodingError);
  await assert.rejects(() => parsePptx(oddUtf16BePptx, 'fallback'), expectEncodingError);
  await assert.rejects(() => parseDocx(loneSurrogateLeDocx, 'fallback'), expectEncodingError);
  await assert.rejects(() => parseDocx(loneSurrogateBeDocx, 'fallback'), expectEncodingError);
  await assert.rejects(() => parseDocx(utf32LeDocx, 'fallback'), expectEncodingError);
  await assert.rejects(() => parseDocx(bomOnlyUtf16Docx, 'fallback'), expectInvalidDocument);

  const badDocxFile = await add('bad-utf8.docx', badUtf8Docx); await parsed(manager, badDocxFile);
  assert.equal(manager.getStatus(badDocxFile.hash).status, 'failed');
  assert.equal(manager.getStatus(badDocxFile.hash).errorCode, 'INVALID_DOCUMENT');
  assert.equal(manager.getStatus(badDocxFile.hash).errorMessage, 'Office 文档 XML 编码无效');
  assert.equal(manager.getDocumentContent(badDocxFile.hash).pages.length, 0);

  const oddPptxFile = await add('odd-utf16.pptx', oddUtf16BePptx); await parsed(manager, oddPptxFile);
  assert.equal(manager.getStatus(oddPptxFile.hash).status, 'failed');
  assert.equal(manager.getStatus(oddPptxFile.hash).errorCode, 'INVALID_DOCUMENT');
  assert.equal(manager.getStatus(oddPptxFile.hash).errorMessage, 'Office 文档 XML 编码无效');
  assert.equal(manager.getDocumentContent(oddPptxFile.hash).pages.length, 0);
}));
})().catch(error => { console.error(error); process.exitCode = 1; });
