const assert = require('node:assert/strict');
const crypto = require('node:crypto');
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
    if (path.extname(resolved)) return require(resolved);
    return fs.existsSync(`${resolved}.ts`) ? loadTs(`${resolved}.ts`) : loadTs(path.join(resolved, 'index.ts'));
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
void test('DOCX deduplicates AlternateContent fallback and nested text-box paragraphs', () => fixture(async ({ manager, add }) => {
  const docx = officeZip({
    'word/document.xml': [
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"',
      ' xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"',
      ' xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"',
      ' xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"',
      ' xmlns:v="urn:schemas-microsoft-com:vml"><w:body>',
      '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>正文段落</w:t></w:r><w:r><mc:AlternateContent>',
      '<mc:Choice Requires="wps"><w:drawing><wps:wsp><wps:txbx><w:txbxContent>',
      '<w:p><w:r><w:t>文本框内容</w:t></w:r></w:p><w:p><w:r><w:t>文本框第二段</w:t></w:r></w:p>',
      '</w:txbxContent></wps:txbx></wps:wsp></w:drawing></mc:Choice>',
      '<mc:Fallback><w:pict><v:shape><v:textbox><w:txbxContent>',
      '<w:p><w:r><w:t>文本框内容</w:t></w:r></w:p><w:p><w:r><w:t>文本框第二段</w:t></w:r></w:p>',
      '</w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback>',
      '</mc:AlternateContent></w:r></w:p>',
      '<w:p><w:r><w:t>行内：</w:t></w:r><mc:AlternateContent>',
      '<mc:Choice Requires="w14"><w:r><w:t>新版公式</w:t></w:r></mc:Choice>',
      '<mc:Fallback><w:r><w:t>旧版公式</w:t></w:r></mc:Fallback>',
      '</mc:AlternateContent></w:p>',
      '<w:p><w:r><w:t>仅回退宿主</w:t></w:r><w:r><mc:AlternateContent><mc:Fallback><w:pict><v:shape><v:textbox><w:txbxContent>',
      '<w:p><w:r><w:t>仅回退文本框</w:t></w:r></w:p>',
      '</w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>',
      '<w:p><w:r><w:t>图表宿主</w:t></w:r><w:r><w:drawing><a:txBody><a:p><a:r><a:t>嵌套图形段</a:t></a:r></a:p></a:txBody></w:drawing></w:r></w:p>',
      '</w:body></w:document>',
    ].join(''),
  });
  const file = await add('textbox.docx', docx), content = await parsed(manager, file);
  assert.equal(content.status, 'completed', JSON.stringify(manager.getStatus(file.hash)));
  assert.equal(content.title, '正文段落');
  assert.equal(content.pages[0].text, '正文段落\n文本框内容\n文本框第二段\n行内：新版公式\n仅回退宿主\n仅回退文本框\n图表宿主\n嵌套图形段');
  assert.equal(content.pages[0].text.split('文本框内容').length - 1, 1);
}));
void test('PPTX deduplicates AlternateContent Choice/Fallback and preserves Fallback-only slides', () => fixture(async ({ manager, add }) => {
  const slideXml = body => `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><p:cSld><p:spTree>${body}</p:spTree></p:cSld></p:sld>`;
  const pptx = officeZip({
    'ppt/presentation.xml': '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/><p:sldId id="258" r:id="rId3"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="slides/slide1.xml"/><Relationship Id="rId2" Target="slides/slide2.xml"/><Relationship Id="rId3" Target="slides/slide3.xml"/></Relationships>',
    'ppt/slides/slide1.xml': slideXml([
      '<mc:AlternateContent>',
      '<mc:Choice Requires="p14"><p:sp><p:txBody><a:p><a:r><a:t>首选图形文本</a:t></a:r></a:p></p:txBody></p:sp></mc:Choice>',
      '<mc:Fallback><p:sp><p:txBody><a:p><a:r><a:t>首选图形文本</a:t></a:r></a:p></p:txBody></p:sp></mc:Fallback>',
      '</mc:AlternateContent>',
      '<p:sp><p:txBody><a:p><a:r><a:t>前缀：</a:t></a:r><mc:AlternateContent>',
      '<mc:Choice Requires="a14"><a:r><a:t>行内首选</a:t></a:r></mc:Choice>',
      '<mc:Fallback><a:r><a:t>行内回退</a:t></a:r></mc:Fallback>',
      '</mc:AlternateContent></a:p></p:txBody></p:sp>',
      '<mc:AlternateContent>',
      '<mc:Choice Requires="p16"><p:sp><p:txBody><a:p><a:r><a:t>版本二</a:t></a:r></a:p></p:txBody></p:sp></mc:Choice>',
      '<mc:Choice Requires="p14"><p:sp><p:txBody><a:p><a:r><a:t>版本一</a:t></a:r></a:p></p:txBody></p:sp></mc:Choice>',
      '<mc:Fallback><p:sp><p:txBody><a:p><a:r><a:t>旧版回退</a:t></a:r></a:p></p:txBody></p:sp></mc:Fallback>',
      '</mc:AlternateContent>',
    ].join('')),
    'ppt/slides/slide2.xml': slideXml('<mc:AlternateContent><mc:Fallback><p:sp><p:txBody><a:p><a:r><a:t>仅回退幻灯片</a:t></a:r></a:p></p:txBody></p:sp></mc:Fallback></mc:AlternateContent>'),
    'ppt/slides/slide3.xml': slideXml('<p:sp><p:txBody><a:p><a:r><a:t>行内：</a:t></a:r><mc:AlternateContent><mc:Fallback><a:r><a:t>仅回退行内</a:t></a:r></mc:Fallback></mc:AlternateContent></a:p></p:txBody></p:sp>'),
  });
  const file = await add('alt.pptx', pptx), content = await parsed(manager, file);
  assert.equal(content.status, 'completed', JSON.stringify(manager.getStatus(file.hash)));
  assert.equal(content.pageCount, 3);
  assert.equal(content.pages[0].text, '首选图形文本\n前缀：行内首选\n版本二');
  assert.equal(content.pages[0].text.split('首选图形文本').length - 1, 1);
  assert.equal(content.pages[1].text, '仅回退幻灯片');
  assert.equal(content.pages[2].text, '行内：仅回退行内');
}));
function pptxTargetZip(target, text, targetMode) {
  const modeAttr = targetMode === undefined ? '' : ` TargetMode="${targetMode}"`;
  const slide = `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
  return officeZip({
    'ppt/presentation.xml': '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="${target}"${modeAttr}/></Relationships>`,
    'ppt/slides/slide1.xml': slide,
    'secret.xml': slide,
  });
}
void test('PPTX normalizes backslash and root-relative dot targets while rejecting path traversals', () => fixture(async ({ manager, add }) => {
  for (const [name, target, text, targetMode] of [
    ['win-backslash.pptx', 'slides\\slide1.xml', '反斜杠路径幻灯片', undefined],
    ['root-dot.pptx', '/ppt/./slides/slide1.xml', '根目录点段幻灯片', undefined],
    ['root-dotdot.pptx', '/ppt/slides/../slides/slide1.xml', '根目录回退归一化幻灯片', undefined],
    ['win-root-backslash.pptx', '\\ppt\\slides\\slide1.xml', '根目录反斜杠幻灯片', undefined],
    ['internal-mode.pptx', 'slides/slide1.xml', '内部关系幻灯片', 'Internal'],
  ]) {
    const file = await add(name, pptxTargetZip(target, text, targetMode)), content = await parsed(manager, file);
    assert.equal(content.status, 'completed', `${name}: ${JSON.stringify(manager.getStatus(file.hash))}`);
    assert.equal(content.pageCount, 1);
    assert.equal(content.pages[0].text, text);
  }
  for (const [name, target] of [
    ['root-traversal.pptx', '/ppt/slides/../../secret.xml'],
    ['win-traversal.pptx', '..\\..\\secret.xml'],
    ['root-escape-reenter.pptx', '/ppt/slides/../../../ppt/slides/slide1.xml'],
    ['double-slash.pptx', '//ppt/slides/slide1.xml'],
  ]) {
    const file = await add(name, pptxTargetZip(target, `blocked-${name}`));
    await parsed(manager, file);
    const status = manager.getStatus(file.hash);
    assert.equal(status.status, 'failed', `${name}: expected failure`);
    assert.equal(status.errorCode, 'INVALID_DOCUMENT', `${name}: ${JSON.stringify(status)}`);
    assert.match(status.errorMessage, /幻灯片路径无效/);
    assert.equal(manager.getDocumentContent(file.hash).pages.length, 0);
  }
}));
void test('PPTX rejects External TargetMode case-insensitively', () => fixture(async ({ manager, add }) => {
  for (const [name, targetMode] of [
    ['external-exact.pptx', 'External'],
    ['external-lower.pptx', 'external'],
    ['external-upper.pptx', 'EXTERNAL'],
    ['external-padded.pptx', ' External '],
  ]) {
    const file = await add(name, pptxTargetZip('slides/slide1.xml', `external-${name}`, targetMode));
    await parsed(manager, file);
    const status = manager.getStatus(file.hash);
    assert.equal(status.status, 'failed', `${name}: expected failure`);
    assert.equal(status.errorCode, 'INVALID_DOCUMENT', `${name}: ${JSON.stringify(status)}`);
    assert.match(status.errorMessage, /幻灯片关系无效/);
    assert.equal(manager.getDocumentContent(file.hash).pages.length, 0);
  }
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
void test('queued file retained by metadata fails cleanly when removed before drain and re-parses after re-add', async () => {
  let release; const wait = new Promise(resolve => { release = resolve; }); let executed = 0;
  await fixture(async ({ manager, add, source }) => {
    const first = await add('notes.txt', 'notes');
    const other = await add('other.txt', 'other');
    await manager.setProfileOverride(other.hash, { category: 'note', courseName: null });
    manager.parseFile(first.hash); await new Promise(resolve => setImmediate(resolve));
    assert.equal(manager.getStatus(first.hash).status, 'processing');
    manager.parseFile(other.hash); assert.equal(manager.getStatus(other.hash).status, 'pending');
    await manager.removeFolder(manager.listFolders()[0].id); release(); await manager.whenIdle();
    assert.equal(executed, 1); assert.equal(manager.getStatus(first.hash), null);
    const orphaned = manager.getStatus(other.hash);
    assert.equal(orphaned.status, 'failed');
    assert.equal(orphaned.errorCode, 'NOT_INDEXED');
    assert.equal(orphaned.errorMessage, '文件已不在资料索引中');
    const folder = await manager.addFolder(source); await manager.scanFolder(folder.id);
    assert.equal(manager.parseFile(other.hash).status, 'pending');
    await manager.whenIdle();
    assert.equal(manager.getStatus(other.hash).status, 'completed');
    assert.equal(manager.getDocumentContent(other.hash).pages[0].text, 'text:other.txt');
    assert.equal(executed, 2);
  }, async file => {
    executed++;
    if (file.filename === 'notes.txt') await wait;
    return { fileHash: file.hash, title: file.filename, parserType: 'txt', status: 'completed', pageCount: 1, pages: [{ pageNumber: 1, text: `text:${file.filename}` }] };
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
void test('NUL bytes in parsed text and custom executor outputs are stripped before SQLite persistence', async () => {
  const suffix = '补充正文段落内容'.repeat(12) + '关键半导体定理';
  await fixture(async ({ manager, add }) => {
    const utf8 = await add('nul-utf8.txt', Buffer.from(`前文\x00${suffix}`));
    const utf8Content = await parsed(manager, utf8);
    assert.equal(utf8Content.status, 'completed');
    assert.equal(manager.getPageText(utf8.hash, 1), `前文${suffix}`);
    assert.equal(manager.getPageText(utf8.hash, 1).includes('\0'), false);

    const utf16 = await add('nul-utf16.txt', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`编码前文\0${suffix}`, 'utf16le')]));
    const utf16Content = await parsed(manager, utf16);
    assert.equal(utf16Content.status, 'completed');
    assert.equal(manager.getPageText(utf16.hash, 1), `编码前文${suffix}`);

    const pdfBytes = Buffer.from(pdfFixture([`Prefix\0${'pad '.repeat(10)}PdfKeyword`]));
    const titleOffset = pdfBytes.indexOf('Parser fixture title');
    pdfBytes.write('Parser\0fixture title', titleOffset, 'latin1');
    const pdf = await add('nul.pdf', pdfBytes);
    const pdfContent = await parsed(manager, pdf);
    assert.equal(pdfContent.status, 'completed');
    assert.equal(pdfContent.title, 'Parserfixture title');
    const pdfText = manager.getPageText(pdf.hash, 1);
    assert.match(pdfText, /Prefix/); assert.match(pdfText, /PdfKeyword/);
    assert.equal(pdfText.includes('\0'), false);
  });
  await fixture(async ({ manager, add }) => {
    const file = await add('custom-nul.txt', 'placeholder');
    const content = await parsed(manager, file);
    assert.equal(content.status, 'completed');
    assert.equal(content.title, '解析标题补充名称');
    assert.equal(manager.getStatus(file.hash).title, '解析标题补充名称');
    assert.equal(manager.getPageText(file.hash, 1), `定制前文${suffix}`);
  }, async file => ({
    fileHash: file.hash, title: '解析标题\0补充名称', parserType: 'txt', status: 'completed',
    pageCount: 1, pages: [{ pageNumber: 1, text: `定制前文\0${suffix}` }],
  }));
});
void test('paused folders block parsing with zero disk reads and dual-copy falls back to active folder without leaking paused copy', async () => {
  const executed = [];
  await fixture(async ({ manager, source }) => {
    const root = path.dirname(source);
    const pausedDir = path.join(root, 'a-paused'), activeDir = path.join(root, 'b-active');
    fs.mkdirSync(pausedDir); fs.mkdirSync(activeDir);
    fs.writeFileSync(path.join(pausedDir, 'only-paused.txt'), 'secret paused body');
    fs.writeFileSync(path.join(pausedDir, 'secret-title.txt'), 'shared dual body');
    fs.writeFileSync(path.join(activeDir, 'public-title.txt'), 'shared dual body');
    const pausedFolder = await manager.addFolder(pausedDir); await manager.scanFolder(pausedFolder.id);
    const activeFolder = await manager.addFolder(activeDir); await manager.scanFolder(activeFolder.id);
    const onlyPaused = manager.listFiles({ folderId: pausedFolder.id }).files.find(file => file.locations.some(loc => loc.filename === 'only-paused.txt'));
    const shared = manager.listFiles({ folderId: activeFolder.id }).files.find(file => file.locations.some(loc => loc.filename === 'public-title.txt'));
    assert(onlyPaused && shared);
    await manager.setFolderEnabled(pausedFolder.id, false);
    assert.throws(() => manager.parseFile(onlyPaused.hash), error => error.code === 'NOT_INDEXED');
    await manager.whenIdle();
    assert.equal(executed.length, 0);
    assert.equal(manager.getStatus(onlyPaused.hash), null);
    assert.equal(manager.getDocumentContent(onlyPaused.hash), null);
    const content = await parsed(manager, shared);
    assert.equal(content.status, 'completed');
    assert.equal(executed.length, 1);
    assert.equal(executed[0].filename, 'public-title.txt');
    assert.deepEqual(executed[0].locations.map(item => item.rootPath), [activeFolder.path]);
    assert.equal(executed[0].locations[0].path, path.join(activeFolder.path, 'public-title.txt'));
    assert(!JSON.stringify(executed[0]).includes('a-paused'));
    assert(!JSON.stringify(executed[0]).includes('secret-title'));
  }, async file => {
    executed.push(file);
    const text = fs.readFileSync(file.locations[0].path, 'utf8');
    return { fileHash: file.hash, title: file.filename.replace(/\.[^.]+$/, ''), parserType: 'txt', status: 'completed', pageCount: 1, pages: [{ pageNumber: 1, text }] };
  });
  // Verify real worker path on dual-copy fallback never leaks paused filename as fallback title.
  await fixture(async ({ manager, source }) => {
    const root = path.dirname(source);
    const pausedDir = path.join(root, 'a-paused'), activeDir = path.join(root, 'b-active');
    fs.mkdirSync(pausedDir); fs.mkdirSync(activeDir);
    fs.writeFileSync(path.join(pausedDir, 'secret-title.txt'), 'real worker dual copy');
    fs.writeFileSync(path.join(activeDir, 'public-title.txt'), 'real worker dual copy');
    const pausedFolder = await manager.addFolder(pausedDir); await manager.scanFolder(pausedFolder.id);
    const activeFolder = await manager.addFolder(activeDir); await manager.scanFolder(activeFolder.id);
    const shared = manager.listFiles({ folderId: activeFolder.id }).files[0];
    await manager.setFolderEnabled(pausedFolder.id, false);
    const content = await parsed(manager, shared);
    assert.equal(content.status, 'completed');
    assert.equal(content.title, 'public-title');
    assert.equal(content.pages[0].text, 'real worker dual copy');
  });
});
void test('pausing a folder mid-parse prevents committing pages and skips queued jobs without stranding status', async () => {
  let release; const wait = new Promise(resolve => { release = resolve; });
  const executed = [];
  await fixture(async ({ manager, add, filename }) => {
    const first = await add('first.txt', 'first body'), second = await add('second.txt', 'second body');
    const folder = manager.listFolders()[0];
    manager.parseFile(first.hash); await new Promise(resolve => setImmediate(resolve));
    assert.equal(manager.getStatus(first.hash).status, 'processing');
    manager.parseFile(second.hash); assert.equal(manager.getStatus(second.hash).status, 'pending');
    await manager.setFolderEnabled(folder.id, false);
    release(); await manager.whenIdle();
    assert.deepEqual(executed, [first.hash]);
    assert.equal(manager.getStatus(first.hash).status, 'failed');
    assert.equal(manager.getStatus(first.hash).errorCode, 'NOT_INDEXED');
    assert.equal(manager.getDocumentContent(first.hash).pages.length, 0);
    assert.equal(manager.getStatus(second.hash).status, 'failed');
    assert.equal(manager.getStatus(second.hash).errorCode, 'NOT_INDEXED');
    const db = new DatabaseSync(filename, { readOnly: true });
    try { assert.equal(db.prepare('SELECT COUNT(*) AS count FROM knowledge_document_pages').get().count, 0); }
    finally { db.close(); }
    await manager.setFolderEnabled(folder.id, true);
    assert.equal((await parsed(manager, first)).status, 'completed');
    assert.equal((await parsed(manager, second)).status, 'completed');
  }, async file => {
    executed.push(file.hash);
    if (executed.length === 1) await wait;
    return { fileHash: file.hash, title: file.filename, parserType: 'txt', status: 'completed', pageCount: 1, pages: [{ pageNumber: 1, text: 'parsed' }] };
  });
});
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
void test('rescheduling failed or outdated document updates parserType and title cleanly', async () => {
  let attempt = 0;
  await fixture(async ({ manager, add, source }) => {
    const file = await add('old.txt', 'same content for reparse');
    await parsed(manager, file);
    const firstFailed = manager.getStatus(file.hash);
    assert.equal(firstFailed.status, 'failed');
    assert.equal(firstFailed.parserType, 'txt');
    assert.equal(firstFailed.title, 'old');

    fs.renameSync(path.join(source, 'old.txt'), path.join(source, 'new_notes.md'));
    await manager.scanFolder(manager.listFolders()[0].id);
    const updatedFile = manager.listFiles().files[0];
    assert.equal(updatedFile.hash, file.hash);
    assert.equal(updatedFile.filename, 'new_notes.md');
    assert.equal(updatedFile.extension, 'md');

    const retryPending = manager.parseFile(file.hash);
    assert.equal(retryPending.status, 'pending');
    assert.equal(retryPending.parserType, 'markdown');
    assert.equal(retryPending.title, 'new_notes');
    await manager.whenIdle();
    const secondFailed = manager.getStatus(file.hash);
    assert.equal(secondFailed.status, 'failed');
    assert.equal(secondFailed.parserType, 'markdown');
    assert.equal(secondFailed.title, 'new_notes');

    const completed = await parsed(manager, updatedFile);
    assert.equal(completed.status, 'completed');
    assert.equal(completed.parserType, 'markdown');
    assert.equal(completed.title, 'new_notes');
  }, async file => {
    attempt++;
    if (attempt <= 2) throw new Error(`transient parse failure #${attempt}`);
    return {
      fileHash: file.hash,
      title: 'new_notes',
      parserType: 'markdown',
      status: 'completed',
      pageCount: 1,
      pages: [{ pageNumber: 1, text: 'same content for reparse' }],
    };
  });

  await fixture(async ({ manager, add, source, filename }) => {
    const file = await add('old.txt', '# Markdown heading\nbody');
    const initial = await parsed(manager, file);
    assert.equal(initial.status, 'completed');
    assert.equal(initial.parserType, 'txt');
    assert.equal(initial.title, 'old');

    const db = new DatabaseSync(filename);
    try {
      db.prepare("UPDATE knowledge_documents SET parser_version='document-parser-v0' WHERE file_hash=?").run(file.hash);
    } finally { db.close(); }

    fs.renameSync(path.join(source, 'old.txt'), path.join(source, 'new_notes.md'));
    await manager.scanFolder(manager.listFolders()[0].id);

    const reparsing = manager.parseFile(file.hash);
    assert.equal(reparsing.status, 'pending');
    assert.equal(reparsing.parserType, 'markdown');
    assert.equal(reparsing.title, 'new_notes');
    await manager.whenIdle();
    const finalContent = manager.getDocumentContent(file.hash);
    assert.equal(finalContent.status, 'completed');
    assert.equal(finalContent.parserType, 'markdown');
    assert.equal(finalContent.title, 'new_notes');
  });
});
void test('dotfile .txt and .md preserve non-empty title in parseDocument and ParserQueue.enqueueParse', () => fixture(async ({ source, data }) => {
  const { parseDocument } = loadTs(path.resolve(__dirname, '../lib/knowledge/parser/document-parser.ts'));
  const { ParserQueue } = loadTs(path.resolve(__dirname, '../lib/knowledge/parser/parser-queue.ts'));
  const { KnowledgeDatabase } = loadTs(path.resolve(__dirname, '../lib/knowledge/knowledge-database.ts'));
  const resolvedSource = fs.realpathSync(source);
  const db = new KnowledgeDatabase(path.join(data, 'dotfile.sqlite'));
  try {
    const folder = db.addFolder(resolvedSource);
    const now = new Date().toISOString();
    const cases = [
      ['.txt', 'txt', 'txt', 'dotfile text content'],
      ['.md', 'md', 'markdown', '# dotfile markdown content'],
    ];
    for (const [name, ext, expectedType, body] of cases) {
      const bytes = Buffer.from(body, 'utf8');
      const filePath = path.join(resolvedSource, name);
      fs.writeFileSync(filePath, bytes);
      const resolvedFile = fs.realpathSync(filePath);
      const hash = crypto.createHash('sha256').update(bytes).digest('hex');
      const parserFile = {
        hash,
        filename: name,
        extension: ext,
        locations: [{ path: resolvedFile, rootPath: resolvedSource, extension: ext }],
      };

      const direct = await parseDocument(parserFile);
      assert.equal(direct.status, 'completed');
      assert.equal(direct.parserType, expectedType);
      assert.equal(direct.title, name);
      assert.equal(direct.pages[0].text, body);

      db.replaceFolderSnapshot(folder.id, [{
        path: resolvedFile,
        filename: name,
        extension: ext,
        size: bytes.length,
        hash,
        createdAt: now,
        modifiedAt: now,
        sourceFolderId: folder.id,
      }], now);
      const queue = new ParserQueue(db.documents, targetHash => (targetHash === hash ? parserFile : null), target => parseDocument(target));
      try {
        const scheduled = queue.enqueueParse(hash);
        assert.equal(scheduled.status, 'pending');
        assert.equal(scheduled.parserType, expectedType);
        assert.equal(scheduled.title, name);
        await queue.whenIdle();
        assert.equal(queue.getStatus(hash).status, 'completed');
        assert.equal(queue.getStatus(hash).title, name);
        assert.equal(db.documents.getDocumentContent(hash).title, name);
      } finally { await queue.close(); }
    }

    const longDotName = `.${'x'.repeat(1050)}`;
    const longHash = crypto.createHash('sha256').update('long-dotfile').digest('hex');
    const longPath = path.join(resolvedSource, 'long-dotfile-backing.txt');
    fs.writeFileSync(longPath, 'long-dotfile');
    db.replaceFolderSnapshot(folder.id, [{
      path: longPath,
      filename: longDotName,
      extension: 'txt',
      size: 12,
      hash: longHash,
      createdAt: now,
      modifiedAt: now,
      sourceFolderId: folder.id,
    }], now);
    const longFile = {
      hash: longHash,
      filename: longDotName,
      extension: 'txt',
      locations: [{ path: longPath, rootPath: resolvedSource, extension: 'txt' }],
    };
    const longDirect = await parseDocument(longFile);
    assert.equal(longDirect.title, longDotName.slice(0, 1000));
    assert.equal(longDirect.title.length, 1000);
    const longQueue = new ParserQueue(db.documents, targetHash => (targetHash === longHash ? longFile : null), target => parseDocument(target));
    try {
      const scheduled = longQueue.enqueueParse(longHash);
      assert.equal(scheduled.title, longDotName.slice(0, 1000));
      assert.equal(scheduled.title.length, 1000);
      await longQueue.whenIdle();
      assert.equal(db.documents.getDocumentContent(longHash).title, longDotName.slice(0, 1000));
    } finally { await longQueue.close(); }
  } finally { db.close(); }
}));
})().catch(error => { console.error(error); process.exitCode = 1; });
