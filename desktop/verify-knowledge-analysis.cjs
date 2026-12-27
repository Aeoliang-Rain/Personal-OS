const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const http = require('node:http');
const events = require('node:events');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const ts = require('typescript');

void (async () => {
const runtime = path.resolve(__dirname, '../work/knowledge-analysis-runtime');
const { buildKnowledgeRuntime } = await import('./knowledge-build.mjs'); await buildKnowledgeRuntime(runtime);
function loader() {
  const modules = new Map();
  function load(relative) {
    const filename = path.resolve(__dirname, '../lib/knowledge', relative);
    if (modules.has(filename)) return modules.get(filename).exports;
    const loaded = { exports: {} }; modules.set(filename, loaded);
    const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
    vm.runInThisContext(`(function(exports,require,module){${source}\n})`, { filename })(loaded.exports, name => name.startsWith('.')
      ? path.extname(name) ? require(path.resolve(path.dirname(filename),name)) : load(path.relative(path.resolve(__dirname, '../lib/knowledge'), path.resolve(path.dirname(filename), `${name}.ts`))) : require(name), loaded);
    return loaded.exports;
  }
  return load;
}
const result = (input, changes = {}) => ({ category: 'lecture_slide', confidence: 0.9, courseName: '星光场与磁性物理', subject: '物理', title: '课程资料', language: 'zh',
  hasAssignment: false, hasSolution: false, hasExercises: false, assignmentCandidatePages: [], evidence: [{ pageNumber: input.chunks[0].pageNumber, quote: input.chunks[0].text.slice(0, 20) }], ...changes });
async function fixture(run, extra = {}) {
  const load = loader(), { KnowledgeManager } = load('knowledge-manager.ts');
  const workspace = path.resolve(__dirname, '../work/knowledge-analysis-tests'); fs.mkdirSync(workspace, { recursive: true });
  const root = fs.mkdtempSync(path.join(workspace, 'fixture-')), source = path.join(root, 'source'), data = path.join(root, 'data'); fs.mkdirSync(source); fs.mkdirSync(data);
  const database = path.join(data, 'knowledge.sqlite'), calls = [], courses = [{ id: 'semiconductor', name: '半导体物理', teacher: 'not transmitted', privateSchedule: 'private' }];
  let response = input => ({ result: result(input), model: 'fixture-resolved' }), identity = { key: 'fixture', model: 'fixture-model', service: 'local-test' };
  const options = { searchWorkerPath: path.join(runtime, 'knowledge-search-worker.cjs'), getCourses: async () => courses,
    documentAnalyzer: { getIdentity: async () => ({ ...identity }), analyzeDocument: async (input, profile, signal) => { calls.push({ input, profile, signal }); return response(input, profile, signal); } },
    executeDocument: async file => { const pages = fs.readFileSync(file.locations[0].path, 'utf8').split('\f').map((text, index) => ({ pageNumber: index + 1, text }));
      return { fileHash: file.hash, title: 'Parsed title', parserType: 'txt', status: 'completed', pageCount: pages.length, pages }; }, ...extra };
  let manager = new KnowledgeManager(database, options);
  const ctx = { root, source, data, database, load, calls, courses, options, get manager() { return manager; },
    respond: callback => { response = callback; }, identify: next => { identity = next; },
    async restart() { await manager.close(); manager = new KnowledgeManager(database, options); },
    async add(text = '磁畴结构与能带理论，课程课堂讲解。', name = 'notes.txt', parse = true) {
      const target = path.join(source, name); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, text);
      const folder = await manager.addFolder(source); await manager.scanFolder(folder.id);
      const file = manager.listFiles().files.find(file => file.filename === path.basename(name));
      if (parse) { manager.parseFile(file.hash); await manager.whenIdle(); } return { file, folder };
    },
    async analyze(hash, force = false) { await manager.analyzeFile(hash, force); await manager.whenIdle(); return manager.getDocumentProfile(hash); },
    sql(run) { const db = new DatabaseSync(database); try { return run(db); } finally { db.close(); } },
  };
  try { await run(ctx); }
  finally { await manager.close(); assert.equal(path.dirname(path.resolve(root)), workspace); fs.rmSync(root, { recursive: true, force: true }); }
}
const tick = () => new Promise(resolve => setImmediate(resolve));
async function until(check) { for (let i = 0; i < 1000; i++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 2)); } assert.fail('condition timed out'); }

void test('all ten categories are validated and deterministic hints never override AI classification', () => fixture(async ctx => {
  const categories = ctx.load('analysis/analysis-types.ts').DOCUMENT_CATEGORIES;
  for (const category of categories) {
    ctx.respond(input => ({ result: result(input, { category }), model: 'fixture' }));
    const { file } = await ctx.add(`课堂资料 ${category} 磁畴结构`, `Homework-${category}.txt`);
    const view = await ctx.analyze(file.hash); assert.equal(view.category, category); assert.equal(view.classificationSource, 'ai');
    assert(ctx.calls.at(-1).input.hints.categories.includes('assignment')); assert.equal(view.analysis.status, 'completed');
  }
}));

void test('scan/parse/read do not call AI; same key cache survives model changes and restart, force is explicit', () => fixture(async ctx => {
  const { file, folder } = await ctx.add(); ctx.manager.listFiles(); ctx.manager.getDocumentProfile(file.hash); await ctx.manager.scanFolder(folder.id); assert.equal(ctx.calls.length, 0);
  await Promise.all([ctx.manager.analyzeFile(file.hash), ctx.manager.analyzeFile(file.hash)]); await ctx.manager.whenIdle(); assert.equal(ctx.calls.length, 1);
  ctx.identify({ key: 'new', model: 'another-model', service: 'another-host' }); await ctx.analyze(file.hash); assert.equal(ctx.calls.length, 1);
  await ctx.restart(); await ctx.analyze(file.hash); assert.equal(ctx.calls.length, 1); await ctx.analyze(file.hash, true); assert.equal(ctx.calls.length, 2);
}));

void test('existing course match is read-only and normalizes AI name spelling', () => fixture(async ctx => {
  const before = JSON.stringify(ctx.courses); ctx.respond(input => ({ result: result(input, { courseName: '半导体 物理' }), model: 'fixture' }));
  const { file } = await ctx.add(); const view = await ctx.analyze(file.hash);
  assert.deepEqual(view.course, { courseName: '半导体物理', courseId: 'semiconductor', source: 'existing' }); assert.equal(JSON.stringify(ctx.courses), before);
  assert(!JSON.stringify(ctx.calls).includes('privateSchedule'));
}));

void test('course strategy supports folder, filename, content and AI, with ambiguity kept unassociated', () => fixture(async ctx => {
  const { associateCourse } = ctx.load('analysis/course-association.ts');
  const hints = { categories: [], folderNames: ['星光场与磁性物理'], filenameCourse: '半导体物理', contentCourses: [] };
  assert.equal(associateCourse('notes.txt', hints, 'AI课程', []).source, 'folder');
  assert.equal(associateCourse('notes.txt', { ...hints, folderNames: [] }, 'AI课程', []).source, 'filename');
  assert.equal(associateCourse('notes.txt', { ...hints, folderNames: [], filenameCourse: null, contentCourses: ['内容课程'] }, 'AI课程', []).source, 'content');
  assert.equal(associateCourse('notes.txt', { ...hints, folderNames: [], filenameCourse: null }, 'AI课程', []).source, 'ai');
  assert.equal(associateCourse('AB课程 CD课程', { ...hints, folderNames: [] }, null, [{ id: '1', name: 'AB课程' }, { id: '2', name: 'CD课程' }]).courseName, null);
  const { file } = await ctx.add('课堂文字', '半导体物理/lecture.txt'); assert.equal((await ctx.analyze(file.hash)).course.courseId, 'semiconductor');
}));

void test('initial/expanded sampling is bounded, includes ends and contents, excludes full paths and unrelated courses', () => fixture(async ctx => {
  const pages = Array.from({ length: 80 }, (_, i) => `${i === 4 ? '目录' : '章节'} ${i + 1}：` + '磁畴理论 '.repeat(1000));
  const { file } = await ctx.add(pages.join('\f')); ctx.respond(input => ({ result: result(input, { category: input.stage === 'initial' ? 'unknown' : 'lecture_slide', confidence: input.stage === 'initial' ? 0.3 : 0.9 }), model: 'fixture' }));
  const view = await ctx.analyze(file.hash); assert.equal(ctx.calls.length, 2); assert.equal(view.analysis.passes, 2);
  const [a, b] = ctx.calls.map(call => call.input); assert(a.sampledPages.includes(1) && a.sampledPages.includes(80) && a.sampledPages.includes(5));
  assert(a.sampledPages.length <= 8 && a.sampledCharacters <= 9600); assert(b.sampledPages.length <= 12 && b.sampledCharacters <= 14400);
  assert(!JSON.stringify(a).includes(ctx.root)); assert(!JSON.stringify(a).includes('private')); assert.deepEqual(a.knownCourses, []);
}));

void test('confident result has one pass and no evidence-free guessed assignment pages', () => fixture(async ctx => {
  const { file } = await ctx.add(Array.from({ length: 30 }, (_, i) => `page ${i} 磁畴`).join('\f'));
  const view = await ctx.analyze(file.hash); assert.equal(ctx.calls.length, 1); assert.equal(view.analysis.passes, 1);
  assert.deepEqual(view.analysis.profile.assignmentCandidatePages, []);
}));

void test('assignment/solution/exercises flags and seen candidate pages are saved as hints only', () => fixture(async ctx => {
  const { file } = await ctx.add('课件\f作业与习题及答案'); ctx.respond(input => ({ result: result(input, { category: 'assignment', hasAssignment: true, hasExercises: true, hasSolution: true, assignmentCandidatePages: [2] }), model: 'fixture' }));
  const profile = (await ctx.analyze(file.hash)).analysis.profile;
  assert(profile.hasAssignment && profile.hasExercises && profile.hasSolution); assert.deepEqual(profile.assignmentCandidatePages, [2]);
  assert.deepEqual(fs.readdirSync(ctx.source), ['notes.txt']); assert.deepEqual(fs.readdirSync(ctx.data).sort(), ['knowledge.sqlite', 'knowledge.sqlite-shm', 'knowledge.sqlite-wal']);
}));

void test('untrusted result fields, unsampled pages and invented quotes are rejected', () => fixture(async ctx => {
  const { file } = await ctx.add();
  for (const bad of [{ confidence: 2 }, { category: 'unbounded-new-kind' }, { hasAssignment: 'true' }, { hasAssignment: true, assignmentCandidatePages: [999] },
    { evidence: [{ pageNumber: 1, quote: 'not actually submitted' }] }, { extra: 'unexpected' }, { courseName: 'x'.repeat(161) }]) {
    ctx.respond(input => ({ result: result(input, bad), model: 'fixture' })); assert.equal((await ctx.analyze(file.hash, true)).analysis.status, 'failed');
  }
}));

void test('manual overrides and legacy manual categories survive AI force, rescan and restart', () => fixture(async ctx => {
  const { file, folder } = await ctx.add(); await ctx.manager.setFileCategory(file.hash, 'reference'); await ctx.analyze(file.hash);
  assert.equal(ctx.manager.getDocumentProfile(file.hash).category, 'reference');
  await ctx.manager.setProfileOverride(file.hash, { category: 'solution', courseName: '半导体物理' }); await ctx.analyze(file.hash, true); await ctx.manager.scanFolder(folder.id); await ctx.restart(); await ctx.manager.listKnowledgeCourses();
  const view = ctx.manager.getDocumentProfile(file.hash); assert.equal(view.category, 'solution'); assert.equal(view.classificationSource, 'user'); assert.equal(view.course.source, 'user');
  assert.equal((await ctx.manager.searchDocuments({ query: '磁畴', category: 'solution' })).totalFiles, 1);
  await ctx.manager.clearProfileOverride(file.hash); assert.equal(ctx.manager.getDocumentProfile(file.hash).category, 'reference');
}));

void test('hash changes create a fresh profile and do not transfer old user override', () => fixture(async ctx => {
  const { file, folder } = await ctx.add(); await ctx.analyze(file.hash); await ctx.manager.setProfileOverride(file.hash, { category: 'note', courseName: '自定义课程' });
  fs.writeFileSync(file.path, '新的课程 磁畴'); await ctx.manager.scanFolder(folder.id); const next = ctx.manager.listFiles().files[0];
  ctx.manager.parseFile(next.hash); await ctx.manager.whenIdle(); const view = await ctx.analyze(next.hash);
  assert.notEqual(next.hash, file.hash); assert.equal(ctx.calls.length, 2); assert.equal(view.override, null);
}));

void test('parser business version refreshes parse cache and analysis cache; old citation invalidates', () => fixture(async ctx => {
  const { file } = await ctx.add(); await ctx.analyze(file.hash); const citation = await ctx.manager.createCitation((await ctx.manager.searchDocuments({ query: '磁畴' })).hits[0].source);
  const types = ctx.load('../../modules/knowledge/contracts/parser/document-types.ts'), old = types.CURRENT_PARSER_VERSION; types.CURRENT_PARSER_VERSION = 'document-parser-v2';
  try {
    await assert.rejects(ctx.manager.analyzeFile(file.hash), /重新解析/); ctx.manager.parseFile(file.hash); await ctx.manager.whenIdle();
    assert.equal(ctx.manager.getStatus(file.hash).parserVersion, 'document-parser-v2'); assert.equal((await ctx.analyze(file.hash)).analysis.parserVersion, 'document-parser-v2');
    assert.equal(ctx.calls.length, 2); assert.equal((await ctx.manager.validateCitation(citation)).status, 'invalid_parser_version');
  } finally { types.CURRENT_PARSER_VERSION = old; }
}));

void test('analysis business version changes invalidate only the matching cached result', () => fixture(async ctx => {
  const { file } = await ctx.add(); await ctx.analyze(file.hash); const types = ctx.load('../../modules/knowledge/contracts/analysis/analysis-types.ts'), old = types.ANALYSIS_VERSION; types.ANALYSIS_VERSION = 'knowledge-profile-v2';
  try { assert.equal((await ctx.analyze(file.hash)).analysis.analysisVersion, 'knowledge-profile-v2'); assert.equal(ctx.calls.length, 2); }
  finally { types.ANALYSIS_VERSION = old; }
  ctx.sql(db => assert.equal(db.prepare('SELECT count(*) AS n FROM knowledge_document_profiles').get().n, 2));
}));

void test('analysis failure does not affect index, local search, parsing or citation resolution', () => fixture(async ctx => {
  const { file } = await ctx.add(), citation = await ctx.manager.createCitation((await ctx.manager.searchDocuments({ query: '磁畴' })).hits[0].source);
  ctx.respond(() => { throw new Error('private provider detail must not escape'); }); const view = await ctx.analyze(file.hash);
  assert.equal(view.analysis.status, 'failed'); assert(!view.analysis.errorMessage.includes('private'));
  assert.equal(ctx.manager.listFiles().total, 1); assert.equal(ctx.manager.getStatus(file.hash).status, 'completed'); assert.equal((await ctx.manager.searchDocuments({ query: '磁畴' })).totalFiles, 1);
  assert.equal((await ctx.manager.resolveCitation(citation)).valid, true);
}));

void test('batch is explicit, directory scoped and bounded; one failing file does not stop later jobs', () => fixture(async ctx => {
  for (let i = 0; i < 6; i++) await ctx.add(`文件${i} 磁畴`, `notes-${i}.txt`);
  assert.equal(ctx.calls.length, 0); let index = 0; ctx.respond(input => { if (++index === 1) throw new Error('fixture failure'); return { result: result(input), model: 'fixture' }; });
  const folder = ctx.manager.listFolders()[0]; const batch = await ctx.manager.analyzeUnanalyzed({ folderId: folder.id, limit: 3 }); await ctx.manager.whenIdle();
  assert.equal(batch.queued, 3); assert.equal(batch.remaining, 3); assert.equal(ctx.calls.length, 3);
  assert.equal(ctx.manager.listFiles().files.filter(file => file.profile.analysis?.status === 'completed').length, 2);
  await assert.rejects(ctx.manager.analyzeUnanalyzed({ limit: 51 }));
}));

void test('source-first folder removal and move reuse analysis and overrides without another request', () => fixture(async ctx => {
  const { file, folder } = await ctx.add(); await ctx.analyze(file.hash); await ctx.manager.setProfileOverride(file.hash, { category: 'note', courseName: '人工课程' });
  const destination = path.join(ctx.root, 'destination'); fs.mkdirSync(destination); fs.renameSync(file.path, path.join(destination, 'moved.txt'));
  await ctx.manager.removeFolder(folder.id); assert.equal(ctx.manager.listFiles().total, 0); await ctx.restart();
  const next = await ctx.manager.addFolder(destination); await ctx.manager.scanFolder(next.id); const view = await ctx.analyze(file.hash);
  assert.equal(ctx.calls.length, 1); assert.equal(view.category, 'note'); assert.equal(view.course.courseName, '人工课程');
}));

void test('late result cannot publish after parser content changes or file is removed', () => fixture(async ctx => {
  const { file, folder } = await ctx.add(); let release; ctx.respond(input => new Promise(resolve => { release = () => resolve({ result: result(input), model: 'fixture' }); }));
  await ctx.manager.analyzeFile(file.hash); await until(() => !!release);
  ctx.sql(db => db.prepare("UPDATE knowledge_documents SET updated_at='newer' WHERE file_hash=?").run(file.hash)); release(); await ctx.manager.whenIdle();
  assert.equal(ctx.manager.getDocumentProfile(file.hash).analysis.status, 'failed');
  release = null; await ctx.manager.analyzeFile(file.hash); await until(() => !!release); await ctx.manager.removeFolder(folder.id); release(); await ctx.manager.whenIdle();
  assert.equal(ctx.manager.listFiles().total, 0); assert.notEqual(ctx.manager.getDocumentProfile(file.hash).analysis.status, 'completed');
}));

void test('timeout, close and restart never replay a network job or overwrite user data', () => fixture(async ctx => {
  const { file } = await ctx.add(); ctx.respond(() => new Promise(() => {}));
  assert.equal((await ctx.analyze(file.hash)).analysis.errorCode, 'TIMEOUT');
  await ctx.manager.analyzeFile(file.hash); await tick(); await ctx.manager.close(); await ctx.restart();
  const count = ctx.calls.length; await tick(); assert.equal(ctx.calls.length, count); assert.equal(ctx.manager.getDocumentProfile(file.hash).analysis.status, 'failed');
}, { analysisTimeoutMs: 40 }));

void test('SQLite profile completion failure is isolated and can be retried', () => fixture(async ctx => {
  const { file } = await ctx.add(); ctx.sql(db => db.exec("CREATE TRIGGER fail_profile BEFORE UPDATE ON knowledge_document_profiles WHEN NEW.status='completed' BEGIN SELECT RAISE(ABORT,'fixture failure'); END"));
  assert.equal((await ctx.analyze(file.hash)).analysis.status, 'failed'); assert.equal(ctx.manager.getStatus(file.hash).status, 'completed');
  ctx.sql(db => db.exec('DROP TRIGGER fail_profile')); assert.equal((await ctx.analyze(file.hash)).analysis.status, 'completed');
}));

void test('v5 migration preserves citation, legacy classification, pages and source bytes; new metadata has no full-text copy', () => fixture(async ctx => {
  const { file } = await ctx.add(), bytes = fs.readFileSync(file.path), stat = fs.statSync(file.path);
  const citation = await ctx.manager.createCitation((await ctx.manager.searchDocuments({ query: '磁畴' })).hits[0].source); await ctx.manager.setFileCategory(file.hash, 'reference'); await ctx.manager.close();
  ctx.sql(db => db.exec('DROP TABLE knowledge_document_profile_overrides; DROP TABLE knowledge_document_profiles; PRAGMA user_version=5'));
  await ctx.restart(); await ctx.analyze(file.hash); assert.equal((await ctx.manager.resolveCitation(citation)).valid, true); assert.equal(ctx.manager.getDocumentProfile(file.hash).category, 'reference');
  ctx.sql(db => { assert.equal(db.prepare('PRAGMA user_version').get().user_version, 8); assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    assert(!db.prepare('PRAGMA table_info(knowledge_document_profiles)').all().some(column => ['content', 'text', 'chunks'].includes(column.name))); });
  assert.deepEqual(fs.readFileSync(file.path), bytes); assert.equal(fs.statSync(file.path).mtimeMs, stat.mtimeMs);
}));

void test('HTTP adapter uses configured model, minimal JSON, no redirects, bounded response and sanitized HTTP errors', async () => {
  const { createDocumentAnalyzer } = loader()('analysis/document-analyzer.ts'); const requests = []; let status = 200, huge = false;
  const server = http.createServer(async (request, response) => { let raw = ''; for await (const chunk of request) raw += chunk; const body = JSON.parse(raw); requests.push({ body, headers: request.headers });
    response.writeHead(status); response.end(status !== 200 ? 'private service response' : huge ? 'x'.repeat(140000) : JSON.stringify({ model: 'local-model', choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(result(JSON.parse(body.messages[1].content))) } }] })); });
  server.listen(0, '127.0.0.1'); await events.once(server, 'listening');
  try {
    const config = { endpoint: `http://127.0.0.1:${server.address().port}/v1`, model: 'configurable-local-model', apiKey: 'fixture-secret' };
    const adapter = createDocumentAnalyzer(async () => config), identity = await adapter.getIdentity();
    const input = { title: '课程', filename: 'notes.txt', chunks: [{ pageNumber: 1, text: '课程内容' }], totalPages: 1, sampledPages: [1] };
    assert.equal((await adapter.analyzeDocument(input, identity, new AbortController().signal)).model, 'local-model');
    assert.equal(requests[0].body.model, config.model); assert.equal(requests[0].headers.authorization, 'Bearer fixture-secret');
    status = 503; await assert.rejects(adapter.analyzeDocument(input, identity, new AbortController().signal), error => error.code === 'HTTP_503' && !error.message.includes('private'));
    status = 200; huge = true; await assert.rejects(adapter.analyzeDocument(input, identity, new AbortController().signal), /大小限制/);
    config.model = 'changed'; await assert.rejects(adapter.analyzeDocument(input, identity, new AbortController().signal), /配置已改变/);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

void test('repeated timetable sessions collapse to one course; unavailable course catalog cannot break library analysis', () => fixture(async ctx => {
  ctx.courses.push({ id: 'semiconductor-2', name: '半导体物理' });
  assert.equal((await ctx.manager.listKnowledgeCourses()).length, 1);
  const { file } = await ctx.add('半导体物理 磁畴'); assert.equal((await ctx.analyze(file.hash)).course.courseName, '半导体物理');
  const normalizer = ctx.load('analysis/course-association.ts').normalizeCourses;
  assert.equal(normalizer([{ id: 'b', name: '半导体物理' }, { id: 'a', name: '半导体 物理' }]).length, 1);
  ctx.options.getCourses = async () => { throw new Error('catalog offline'); }; await ctx.restart();
  assert.deepEqual(await ctx.manager.listKnowledgeCourses(), []); assert.equal(ctx.manager.listFiles().total, 1);
  assert.equal((await ctx.analyze(file.hash, true)).analysis.status, 'completed');
}));

void test('empty/unparsed documents and malformed requests cannot call an analyzer', () => fixture(async ctx => {
  const { file } = await ctx.add('not yet parsed', 'unparsed.txt', false); await assert.rejects(ctx.manager.analyzeFile(file.hash), /解析/);
  const empty = await ctx.add('  \n  ', 'empty.txt'); await assert.rejects(ctx.manager.analyzeFile(empty.file.hash), /没有可分析/);
  await assert.rejects(ctx.manager.analyzeFile('not-a-hash')); await assert.rejects(ctx.manager.analyzeFile(file.hash, 'force'));
  assert.equal(ctx.calls.length, 0);
}));

void test('manual unassociation stays explicit; clearing override restores inferred association', () => fixture(async ctx => {
  const { file } = await ctx.add(); await ctx.analyze(file.hash);
  await ctx.manager.setProfileOverride(file.hash, { category: null, courseName: '' }); assert.equal(ctx.manager.getDocumentProfile(file.hash).course.courseName, null);
  await ctx.analyze(file.hash, true); assert.equal(ctx.manager.getDocumentProfile(file.hash).course.source, 'user');
  await ctx.manager.clearProfileOverride(file.hash); assert.equal(ctx.manager.getDocumentProfile(file.hash).course.courseName, '星光场与磁性物理');
}));

void test('analysis queue is serial and bounded; closing cancels active and waiting jobs', () => fixture(async ctx => {
  // Build the file set with one scan, keeping this a queue test rather than repeated hashing.
  for (let i = 0; i < 66; i++) fs.writeFileSync(path.join(ctx.source, `file-${i}.txt`), `queue fixture ${i}`);
  const folder = await ctx.manager.addFolder(ctx.source); await ctx.manager.scanFolder(folder.id);
  const files = ctx.manager.listFiles().files; for (const file of files) ctx.manager.parseFile(file.hash); await ctx.manager.whenIdle();
  ctx.respond(() => new Promise(() => {}));
  const admissions = files.map(file => ctx.manager.analyzeFile(file.hash)); const admitted = await Promise.allSettled(admissions);
  assert(admitted.some(item => item.status === 'rejected' && /队列已满/.test(item.reason.message)));
  await until(() => ctx.calls.length === 1); assert.equal(ctx.calls.length, 1);
  await ctx.manager.close(); await ctx.restart(); assert.equal(ctx.calls.length, 1);
  assert(ctx.manager.listFiles().files.filter(file => file.profile.analysis).every(file => file.profile.analysis.status === 'failed'));
}));

void test('unique long course title stems reconcile folder aliases locally, with ambiguity and short names left unresolved', () => fixture(async ctx => {
  const { associateCourse, similarCourseTitle } = ctx.load('analysis/course-association.ts');
  const hints = { categories: [], folderNames: ['星光场与磁性材料'], filenameCourse: null, contentCourses: [] };
  const courses = [{ id: 'magnetism', name: '星光场与磁性物理' }];
  assert.deepEqual(associateCourse('2.2.pdf', hints, '星光场与磁性材料', courses), { courseName: '星光场与磁性物理', courseId: 'magnetism', source: 'existing', match: 'title_stem' });
  assert.equal(similarCourseTitle('半导体材料', '半导体物理'), false); assert.equal(similarCourseTitle('Physics I', 'Physics II'), false);
  assert.equal(associateCourse('notes.pdf', hints, null, [...courses, { id: 'other', name: '星光场与磁性基础' }]).courseName, null);
  const { file } = await ctx.add('磁畴结构', '星光场与磁性材料/lecture.txt'); ctx.courses.push(...courses); const view = await ctx.analyze(file.hash);
  assert.equal(view.course.courseId, 'magnetism'); assert(ctx.calls[0].input.knownCourses.includes('星光场与磁性物理'));
  const count = ctx.calls.length; await ctx.manager.listKnowledgeCourses(); assert.equal(ctx.manager.getDocumentProfile(file.hash).course.courseId, 'magnetism'); assert.equal(ctx.calls.length, count);
}));

void test('short normalized course names do not trigger false content matches in metadataHints or associateCourse', () => fixture(async ctx => {
  const { associateCourse, metadataHints } = ctx.load('analysis/course-association.ts');
  const folder = { id: 'folder-1', path: path.join(ctx.root, '课程资料'), name: '课程资料', enabled: true, createdAt: '', updatedAt: '' };
  const file = { id: 'f1', hash: 'h1', path: path.join(folder.path, 'notes.txt'), filename: 'notes.txt', extension: 'txt', size: 32,
    sourceFolderId: folder.id, createdAt: '', modifiedAt: '', indexedAt: '',
    locations: [{ path: path.join(folder.path, 'notes.txt'), filename: 'notes.txt', extension: 'txt', size: 32, sourceFolderId: folder.id, createdAt: '', modifiedAt: '' }] };
  const shortCourses = [{ id: 'cpp', name: 'C++' }, { id: 'r', name: 'R' }, { id: 'cs', name: 'C#' }];
  const unrelated = 'Chapter 1: force and motion, cos(x)';

  const multiHints = metadataHints(file, [folder], unrelated, shortCourses);
  assert.deepEqual(multiHints.contentCourses, []);
  assert.deepEqual(associateCourse(file.filename, multiHints, null, shortCourses), { courseName: null, courseId: null, source: 'none' });

  for (const single of shortCourses) {
    const hints = metadataHints(file, [folder], unrelated, [single]);
    assert.deepEqual(hints.contentCourses, [], single.name);
    assert.deepEqual(associateCourse(file.filename, hints, null, [single]), { courseName: null, courseId: null, source: 'none' }, single.name);
  }

  assert.deepEqual(
    associateCourse(file.filename, { categories: [], folderNames: [], filenameCourse: null, contentCourses: ['C++'] }, null, shortCourses),
    { courseName: null, courseId: null, source: 'none' },
  );

  const mixedCourses = [...shortCourses, { id: 'semiconductor', name: '半导体物理' }];
  const validHints = metadataHints(file, [folder], 'Chapter 1: 半导体物理基础', mixedCourses);
  assert.deepEqual(validHints.contentCourses, ['半导体物理']);
  assert.deepEqual(associateCourse(file.filename, validHints, null, mixedCourses), { courseName: '半导体物理', courseId: 'semiconductor', source: 'existing' });

  ctx.courses.splice(0, ctx.courses.length, { id: 'cpp', name: 'C++' });
  ctx.respond(input => ({ result: result(input, { courseName: null }), model: 'fixture' }));
  const added = await ctx.add(unrelated, 'notes.txt');
  const view = await ctx.analyze(added.file.hash);
  assert.deepEqual(ctx.calls.at(-1).input.hints.contentCourses, []);
  assert.deepEqual(ctx.calls.at(-1).input.knownCourses, []);
  assert.deepEqual(view.course, { courseName: null, courseId: null, source: 'none' });
}));

void test('KnowledgeSettings resets stale analysis folder selection on pause, remove, and refresh', () => fixture(async ctx => {
  const folderADir = path.join(ctx.root, 'alpha-folder'), folderBDir = path.join(ctx.root, 'beta-folder');
  fs.mkdirSync(folderADir); fs.mkdirSync(folderBDir);
  fs.writeFileSync(path.join(folderADir, 'a.txt'), '磁畴理论 课程资料 Alpha');
  fs.writeFileSync(path.join(folderBDir, 'b.txt'), '磁畴理论 课程资料 Beta');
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
      if (!(index in slot.ids)) slot.ids[index] = `r${++idCounter}`;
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

  const searchPropsLog = [];
  const stubs = {
    react,
    'react/jsx-runtime': jsxRuntime,
    '@/components/ui/button': { Button: 'button' },
    './KnowledgeExplorer': { KnowledgeExplorer: () => null },
    './KnowledgeClassification': { KnowledgeClassification: () => null },
    './KnowledgeDocumentProfile': { KnowledgeDocumentProfile: () => null },
    './KnowledgeAssignmentSections': { KnowledgeAssignmentSections: () => null },
    './KnowledgeSearch': { KnowledgeSearch: props => { searchPropsLog.push(props); return { type: 'KnowledgeSearch', props }; } },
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
        if (specifier.endsWith('.css')) return {};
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

  const { KnowledgeSettings } = loadComponent(path.resolve(__dirname, '../modules/knowledge/components/KnowledgeSettings.tsx'));
  const analyzeCalls = [];
  const track = fn => (...args) => {
    const promise = Promise.resolve().then(() => fn(...args));
    inflight.add(promise);
    void promise.finally(() => inflight.delete(promise));
    return promise;
  };
  const api = {
    listKnowledgeCourses: track(() => ctx.manager.listKnowledgeCourses()),
    listFolders: track(() => ctx.manager.listFolders()),
    searchFiles: track((query, opts) => ctx.manager.searchFiles(query, opts)),
    getClassifierInfo: track(async () => ({ configured: true, service: 'local', model: 'fixture' })),
    getAnalyzerInfo: track(async () => ({ configured: true, service: 'local', model: 'fixture' })),
    setFolderEnabled: track((id, enabled) => ctx.manager.setFolderEnabled(id, enabled)),
    removeFolder: track(id => ctx.manager.removeFolder(id)),
    scanFolder: track(id => ctx.manager.scanFolder(id)),
    analyzeUnanalyzed: track(opts => { analyzeCalls.push(opts); return ctx.manager.analyzeUnanalyzed(opts); }),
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
  let tree = null;
  function render() {
    for (let pass = 0; pass < 10; pass++) {
      dirty = false;
      const seen = new Set();
      tree = renderNode({ type: KnowledgeSettings, props: { api }, key: 'root' }, 'root', seen);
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
  const analysisSelect = () => findAll(tree, el => el.type === 'select' && String(el.props.id).endsWith('-analysis-folder'))[0];
  const optionValues = select => findAll(select, el => el.type === 'option').map(el => el.props.value);
  const findButton = label => findAll(tree, el => el.type === 'button' && textOf(el) === label)[0];
  const folderActionButton = (folderPath, label) => {
    const article = findAll(tree, el => el.type === 'article' && textOf(el).includes(folderPath))[0];
    assert.ok(article, `missing folder article for ${folderPath}`);
    return findAll(article, el => el.type === 'button' && textOf(el) === label)[0];
  };

  try {
    render();
    const details = findAll(tree, el => el.type === 'details' && el.props.className === 'knowledge-advanced')[0];
    details.props.onToggle({ currentTarget: { open: true } });
    await settle(true);

    assert.deepEqual(optionValues(analysisSelect()), ['', folderA.id, folderB.id]);
    assert.equal(analysisSelect().props.value, '');
    assert.equal(findButton('分析当前目录（最多20）').props.disabled, true);

    // 1. Select Folder A, then pause Folder A: select value and button state must reset cleanly.
    analysisSelect().props.onChange({ target: { value: folderA.id } });
    render();
    assert.equal(analysisSelect().props.value, folderA.id);
    assert.equal(findButton('分析当前目录（最多20）').props.disabled, false);

    folderActionButton(folderADir, '暂停').props.onClick();
    await settle(true);
    assert.deepEqual(optionValues(analysisSelect()), ['', folderB.id]);
    assert.equal(analysisSelect().props.value, '', 'paused folder must clear select value to match 请选择目录');
    assert.equal(findButton('分析当前目录（最多20）').props.disabled, true, 'analyze-folder button must disable after pausing selected folder');
    findButton('分析当前目录（最多20）').props.onClick();
    await settle(true);
    assert.equal(analyzeCalls.length, 0, 'paused folder must not be submitted to analyzeUnanalyzed');

    // Resuming Folder A restores it to options without resurrecting the cleared selection.
    folderActionButton(folderADir, '恢复').props.onClick();
    await settle(true);
    assert.deepEqual(optionValues(analysisSelect()), ['', folderA.id, folderB.id]);
    assert.equal(analysisSelect().props.value, '', 'resuming paused folder must not resurrect stale selection');
    assert.equal(findButton('分析当前目录（最多20）').props.disabled, true);

    // 2. Select Folder A again, then remove Folder A: must reset immediately (before 150ms refresh) and after refresh.
    analysisSelect().props.onChange({ target: { value: folderA.id } });
    render();
    assert.equal(analysisSelect().props.value, folderA.id);
    assert.equal(findButton('分析当前目录（最多20）').props.disabled, false);

    folderActionButton(folderADir, '移除索引').props.onClick();
    await settle(false);
    assert.deepEqual(optionValues(analysisSelect()), ['', folderB.id], 'removed folder must disappear before debounce refresh');
    assert.equal(analysisSelect().props.value, '', 'removed folder must reset select immediately');
    assert.equal(findButton('分析当前目录（最多20）').props.disabled, true, 'button must disable immediately after folder removal');
    assert.equal(searchPropsLog.at(-1).folders.some(item => item.id === folderA.id), false, 'KnowledgeSearch must receive updated folders immediately on removal');

    await settle(true);
    findButton('分析当前目录（最多20）').props.onClick();
    await settle(true);
    assert.equal(analyzeCalls.length, 0, 'removed folder must never be submitted to analyzeUnanalyzed');

    // 3. Select valid enabled Folder B: submitting must pass folderB.id to analyzeUnanalyzed.
    analysisSelect().props.onChange({ target: { value: folderB.id } });
    render();
    assert.equal(analysisSelect().props.value, folderB.id);
    assert.equal(findButton('分析当前目录（最多20）').props.disabled, false);
    findButton('分析当前目录（最多20）').props.onClick();
    await settle(true);
    await ctx.manager.whenIdle();
    assert.deepEqual(analyzeCalls, [{ folderId: folderB.id, limit: 20 }]);

    // 4. Remove Folder B externally (outside KnowledgeSettings) and refresh: must reset cleanly.
    analyzeCalls.length = 0;
    await ctx.manager.removeFolder(folderB.id);
    findButton('刷新列表').props.onClick();
    await settle(true);
    assert.deepEqual(optionValues(analysisSelect()), ['']);
    assert.equal(analysisSelect().props.value, '', 'externally removed folder must clear select on refresh');
    assert.equal(findButton('分析当前目录（最多20）').props.disabled, true);
    findButton('分析当前目录（最多20）').props.onClick();
    await settle(true);
    assert.equal(analyzeCalls.length, 0);

    // Pure helper contract checks for folder-selection.ts.
    const helper = loadComponent(path.resolve(__dirname, '../modules/knowledge/components/folder-selection.ts'));
    assert.equal(helper.resolveAnalysisFolderId([{ id: 'a', enabled: true }, { id: 'b', enabled: false }], 'a'), 'a');
    assert.equal(helper.resolveAnalysisFolderId([{ id: 'a', enabled: true }, { id: 'b', enabled: false }], 'b'), '');
    assert.equal(helper.resolveAnalysisFolderId([{ id: 'a', enabled: true }], 'missing'), '');
    assert.equal(helper.resolveAnalysisFolderId([], ''), '');
  } finally {
    for (const slot of instances.values()) for (const eff of slot.effects) if (eff?.cleanup) eff.cleanup();
    instances.clear(); timers.clear();
  }
}));

void test('paused folders block AI analysis upload and dual-copy omits paused folder metadata', () => fixture(async ctx => {
  const pausedRoot = path.join(ctx.root, 'a-paused', '私密暂停课程');
  const activeRoot = path.join(ctx.root, 'b-active', '半导体物理');
  fs.mkdirSync(pausedRoot, { recursive: true }); fs.mkdirSync(activeRoot, { recursive: true });
  fs.writeFileSync(path.join(pausedRoot, 'only-paused.txt'), '私密笔记内容，暂停后禁止上传 AI。');
  fs.writeFileSync(path.join(pausedRoot, 'secret-private-copy.txt'), '磁畴结构与能带理论，双份内容测试。');
  fs.writeFileSync(path.join(activeRoot, 'public-lecture.txt'), '磁畴结构与能带理论，双份内容测试。');
  const pausedFolder = await ctx.manager.addFolder(path.join(ctx.root, 'a-paused'));
  await ctx.manager.scanFolder(pausedFolder.id);
  const activeFolder = await ctx.manager.addFolder(path.join(ctx.root, 'b-active'));
  await ctx.manager.scanFolder(activeFolder.id);
  const onlyPaused = ctx.manager.listFiles({ folderId: pausedFolder.id }).files.find(file => file.locations.some(loc => loc.filename === 'only-paused.txt'));
  const dual = ctx.manager.listFiles({ folderId: activeFolder.id }).files.find(file => file.locations.some(loc => loc.filename === 'public-lecture.txt'));
  assert(onlyPaused && dual);
  ctx.manager.parseFile(onlyPaused.hash); ctx.manager.parseFile(dual.hash); await ctx.manager.whenIdle();
  await ctx.manager.setFolderEnabled(pausedFolder.id, false);
  await assert.rejects(ctx.manager.analyzeFile(onlyPaused.hash), /解析/);
  const batch = await ctx.manager.analyzeUnanalyzed({ folderId: pausedFolder.id });
  assert.equal(batch.queued, 0); assert.equal(batch.remaining, 0);
  assert.equal(ctx.calls.length, 0);
  // Dual-copy active fallback succeeds without leaking paused folder name, path, or filename.
  const view = await ctx.analyze(dual.hash);
  assert.equal(view.analysis.status, 'completed'); assert.equal(ctx.calls.length, 1);
  const sent = ctx.calls[0].input;
  assert.equal(sent.filename, 'public-lecture.txt');
  assert(sent.hints.folderNames.includes('半导体物理'));
  assert(!JSON.stringify(sent).includes('私密暂停课程'));
  assert(!JSON.stringify(sent).includes('a-paused'));
  assert(!JSON.stringify(sent).includes('secret-private-copy'));
  // Pausing a folder while an AI request is in flight blocks publishing the completed profile.
  await ctx.manager.setFolderEnabled(pausedFolder.id, true);
  let release; ctx.respond(input => new Promise(resolve => { release = () => resolve({ result: result(input), model: 'fixture' }); }));
  await ctx.manager.analyzeFile(onlyPaused.hash); await until(() => !!release);
  await ctx.manager.setFolderEnabled(pausedFolder.id, false);
  release(); await ctx.manager.whenIdle();
  assert.notEqual(ctx.manager.getDocumentProfile(onlyPaused.hash).analysis.status, 'completed');
}));

async function reparse(ctx, hash) {
  ctx.sql(db => db.prepare("UPDATE knowledge_documents SET status='failed' WHERE file_hash=?").run(hash));
  ctx.manager.parseFile(hash);
  await until(() => ctx.manager.getStatus(hash)?.status === 'completed');
}

void test('re-parsed document with same parser version invalidates stale profile cache while unchanged stamp still hits cache', () => {
  const parsedText = new Map();
  return fixture(async ctx => {
    ctx.respond(input => input.chunks[0].text.includes('课后作业')
      ? { result: result(input, { category: 'assignment', confidence: 0.92, title: '第一周线性代数课后作业', hasAssignment: true }), model: 'fixture' }
      : { result: result(input, { category: 'unknown', confidence: 0.3, title: '模糊文档' }), model: 'fixture' });
    const { file } = await ctx.add('raw placeholder bytes', 'scan.txt', false);
    parsedText.set(file.hash, '模糊文本内容');
    ctx.manager.parseFile(file.hash); await ctx.manager.whenIdle();
    const view1 = await ctx.analyze(file.hash, false);
    assert.equal(ctx.calls.length, 1); assert.equal(view1.category, 'unknown');
    await ctx.analyze(file.hash, false); assert.equal(ctx.calls.length, 1);
    const beforeDoc = ctx.sql(db => db.prepare('SELECT parser_version,attempt_id,updated_at FROM knowledge_documents WHERE file_hash=?').get(file.hash));
    const beforeProfile = ctx.sql(db => db.prepare('SELECT attempt_id,source_stamp FROM knowledge_document_profiles WHERE file_hash=?').get(file.hash));
    assert.equal(beforeProfile.source_stamp, `${beforeDoc.attempt_id}:${beforeDoc.updated_at}`);

    parsedText.set(file.hash, '第一周线性代数课后作业：完成第1-5题');
    await reparse(ctx, file.hash);
    const afterDoc = ctx.sql(db => db.prepare('SELECT parser_version,attempt_id,updated_at FROM knowledge_documents WHERE file_hash=?').get(file.hash));
    assert.equal(afterDoc.parser_version, beforeDoc.parser_version);
    assert.notEqual(afterDoc.attempt_id, beforeDoc.attempt_id);

    const view2 = await ctx.analyze(file.hash, false);
    assert.equal(ctx.calls.length, 2);
    assert(ctx.calls[1].input.chunks[0].text.includes('第一周线性代数课后作业'));
    assert.equal(view2.analysis.status, 'completed'); assert.equal(view2.category, 'assignment'); assert.equal(view2.analysis.profile.hasAssignment, true);
    const afterProfile = ctx.sql(db => db.prepare('SELECT attempt_id,source_stamp FROM knowledge_document_profiles WHERE file_hash=?').get(file.hash));
    assert.notEqual(afterProfile.attempt_id, beforeProfile.attempt_id);
    assert.equal(afterProfile.source_stamp, `${afterDoc.attempt_id}:${afterDoc.updated_at}`);

    await ctx.analyze(file.hash, false); assert.equal(ctx.calls.length, 2);
  }, {
    executeDocument: async file => ({
      fileHash: file.hash, title: 'Parsed title', parserType: 'txt', status: 'completed', pageCount: 1,
      pages: [{ pageNumber: 1, text: parsedText.get(file.hash) ?? fs.readFileSync(file.locations[0].path, 'utf8') }],
    }),
  });
});

void test('analyzeUnanalyzed picks up re-parsed documents whose source_stamp changed while skipping unchanged profiles', () => {
  const parsedText = new Map();
  return fixture(async ctx => {
    ctx.respond(input => input.chunks[0].text.includes('课后作业')
      ? { result: result(input, { category: 'assignment', confidence: 0.9, title: '微积分作业', hasAssignment: true }), model: 'fixture' }
      : { result: result(input, { category: 'unknown', confidence: 0.3, title: '初版文本' }), model: 'fixture' });
    const unchanged = (await ctx.add('file A raw', 'unchanged.txt', false)).file;
    const reparsed = (await ctx.add('file B raw', 'reparsed.txt', false)).file;
    parsedText.set(unchanged.hash, '普通模糊文本 A');
    parsedText.set(reparsed.hash, '普通模糊文本 B');
    ctx.manager.parseFile(unchanged.hash); ctx.manager.parseFile(reparsed.hash); await ctx.manager.whenIdle();

    const first = await ctx.manager.analyzeUnanalyzed(); await ctx.manager.whenIdle();
    assert.equal(first.queued, 2); assert.equal(first.remaining, 0); assert.equal(ctx.calls.length, 2);
    const noop = await ctx.manager.analyzeUnanalyzed();
    assert.equal(noop.queued, 0); assert.equal(noop.remaining, 0); assert.equal(ctx.calls.length, 2);

    parsedText.set(reparsed.hash, '第二周微积分课后作业：完成第1-3题');
    await reparse(ctx, reparsed.hash);

    const second = await ctx.manager.analyzeUnanalyzed();
    assert.equal(second.queued, 1); assert.equal(second.remaining, 0); assert.equal(second.skipped, 0);
    await ctx.manager.whenIdle();
    assert.equal(ctx.calls.length, 3);
    assert(ctx.calls[2].input.chunks[0].text.includes('第二周微积分课后作业'));
    assert.equal(ctx.manager.getDocumentProfile(reparsed.hash).category, 'assignment');
    assert.equal(ctx.manager.getDocumentProfile(unchanged.hash).category, 'unknown');

    const after = await ctx.manager.analyzeUnanalyzed();
    assert.equal(after.queued, 0); assert.equal(after.remaining, 0); assert.equal(ctx.calls.length, 3);
  }, {
    executeDocument: async file => ({
      fileHash: file.hash, title: 'Parsed title', parserType: 'txt', status: 'completed', pageCount: 1,
      pages: [{ pageNumber: 1, text: parsedText.get(file.hash) ?? fs.readFileSync(file.locations[0].path, 'utf8') }],
    }),
  });
});

void test('in-flight processing attempt with stale stamp cannot overwrite or fail a newly re-scheduled job', () => {
  const parsedText = new Map();
  return fixture(async ctx => {
    const { file } = await ctx.add('inflight raw', 'inflight.txt', false);
    parsedText.set(file.hash, '旧解析内容');
    ctx.manager.parseFile(file.hash); await ctx.manager.whenIdle();

    let release1 = null;
    ctx.respond(input => {
      if (ctx.calls.length === 1) {
        return new Promise(resolve => { release1 = () => resolve({ result: result(input, { category: 'unknown', title: '旧结果' }), model: 'fixture' }); });
      }
      return { result: result(input, { category: 'assignment', title: '新结果', hasAssignment: true }), model: 'fixture' };
    });

    await ctx.manager.analyzeFile(file.hash, false);
    await until(() => !!release1);
    const inFlight = ctx.sql(db => db.prepare('SELECT status,attempt_id,source_stamp FROM knowledge_document_profiles WHERE file_hash=?').get(file.hash));
    assert.equal(inFlight.status, 'processing');

    parsedText.set(file.hash, '新解析作业内容：完成第1-5题');
    await reparse(ctx, file.hash);
    const scheduled = await ctx.manager.analyzeFile(file.hash, false);
    assert.equal(scheduled.status, 'pending');
    const queuedRow = ctx.sql(db => db.prepare('SELECT status,attempt_id,source_stamp FROM knowledge_document_profiles WHERE file_hash=?').get(file.hash));
    assert.equal(queuedRow.status, 'pending');
    assert.notEqual(queuedRow.attempt_id, inFlight.attempt_id);
    assert.notEqual(queuedRow.source_stamp, inFlight.source_stamp);

    const deduped = await ctx.manager.analyzeFile(file.hash, false);
    assert.equal(deduped.status, 'pending');
    assert.equal(ctx.sql(db => db.prepare('SELECT attempt_id FROM knowledge_document_profiles WHERE file_hash=?').get(file.hash)).attempt_id, queuedRow.attempt_id);

    release1();
    await ctx.manager.whenIdle();
    assert.equal(ctx.calls.length, 2);
    assert(ctx.calls[1].input.chunks[0].text.includes('新解析作业内容'));
    const view1 = ctx.manager.getDocumentProfile(file.hash);
    assert.equal(view1.analysis.status, 'completed'); assert.equal(view1.category, 'assignment'); assert.equal(view1.analysis.profile.title, '新结果');

    let reject3 = null;
    ctx.respond(input => {
      if (ctx.calls.length === 3) {
        return new Promise((_, reject) => { reject3 = () => reject(new Error('stale network failure')); });
      }
      return { result: result(input, { category: 'solution', title: '答案结果', hasSolution: true }), model: 'fixture' };
    });
    parsedText.set(file.hash, '第三版内容');
    await reparse(ctx, file.hash);
    await ctx.manager.analyzeFile(file.hash, false);
    await until(() => !!reject3);

    parsedText.set(file.hash, '第四版参考答案内容');
    await reparse(ctx, file.hash);
    const scheduled2 = await ctx.manager.analyzeFile(file.hash, false);
    assert.equal(scheduled2.status, 'pending');

    reject3();
    await ctx.manager.whenIdle();
    assert.equal(ctx.calls.length, 4);
    assert(ctx.calls[3].input.chunks[0].text.includes('第四版参考答案内容'));
    const view2 = ctx.manager.getDocumentProfile(file.hash);
    assert.equal(view2.analysis.status, 'completed'); assert.equal(view2.category, 'solution'); assert.equal(view2.analysis.profile.title, '答案结果');
  }, {
    executeDocument: async file => ({
      fileHash: file.hash, title: 'Parsed title', parserType: 'txt', status: 'completed', pageCount: 1,
      pages: [{ pageNumber: 1, text: parsedText.get(file.hash) ?? fs.readFileSync(file.locations[0].path, 'utf8') }],
    }),
  });
});

void test('queue capacity allows in-place re-schedule of already-pending stale job while enforcing QUEUE_FULL for non-pending stale rows', () => {
  const parsedText = new Map();
  return fixture(async ctx => {
    fs.writeFileSync(path.join(ctx.source, 'cached.txt'), 'cached fixture');
    fs.writeFileSync(path.join(ctx.source, 'completed-stale.txt'), 'completed stale fixture');
    fs.writeFileSync(path.join(ctx.source, 'blocker.txt'), 'blocker fixture');
    for (let i = 0; i < 64; i++) fs.writeFileSync(path.join(ctx.source, `q-${i}.txt`), `queued fixture ${i}`);
    const folder = await ctx.manager.addFolder(ctx.source); await ctx.manager.scanFolder(folder.id);
    const byName = new Map(ctx.manager.listFiles({ limit: 100 }).files.map(file => [file.filename, file]));
    for (const file of byName.values()) ctx.manager.parseFile(file.hash);
    await ctx.manager.whenIdle();

    const cached = byName.get('cached.txt');
    const completedStale = byName.get('completed-stale.txt');
    const blocker = byName.get('blocker.txt');
    const queued = Array.from({ length: 64 }, (_, i) => byName.get(`q-${i}.txt`));

    await ctx.analyze(cached.hash, false);
    await ctx.analyze(completedStale.hash, false);
    assert.equal(ctx.calls.length, 2);

    ctx.respond(() => new Promise(() => {}));
    await ctx.manager.analyzeFile(blocker.hash, false);
    await until(() => ctx.calls.length === 3);
    await Promise.all(queued.map(file => ctx.manager.analyzeFile(file.hash, false)));

    assert.equal((await ctx.manager.analyzeFile(cached.hash, false)).status, 'completed');

    parsedText.set(completedStale.hash, 'completed stale reparsed');
    await reparse(ctx, completedStale.hash);
    await assert.rejects(ctx.manager.analyzeFile(completedStale.hash, false), /队列已满/);

    parsedText.set(blocker.hash, 'blocker reparsed');
    await reparse(ctx, blocker.hash);
    await assert.rejects(ctx.manager.analyzeFile(blocker.hash, false), /队列已满/);

    const beforePending = ctx.sql(db => db.prepare('SELECT attempt_id,source_stamp FROM knowledge_document_profiles WHERE file_hash=?').get(queued[0].hash));
    parsedText.set(queued[0].hash, 'queued zero reparsed');
    await reparse(ctx, queued[0].hash);
    const updatedPending = await ctx.manager.analyzeFile(queued[0].hash, false);
    assert.equal(updatedPending.status, 'pending');
    const afterPending = ctx.sql(db => db.prepare('SELECT attempt_id,source_stamp FROM knowledge_document_profiles WHERE file_hash=?').get(queued[0].hash));
    assert.notEqual(afterPending.attempt_id, beforePending.attempt_id);
    assert.notEqual(afterPending.source_stamp, beforePending.source_stamp);
  }, {
    executeDocument: async file => ({
      fileHash: file.hash, title: 'Parsed title', parserType: 'txt', status: 'completed', pageCount: 1,
      pages: [{ pageNumber: 1, text: parsedText.get(file.hash) ?? fs.readFileSync(file.locations[0].path, 'utf8') }],
    }),
  });
});
})().catch(error => { console.error(error); process.exitCode = 1; });
