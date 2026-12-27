const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');

void (async () => {
  const runtime = path.resolve(__dirname, '../work/knowledge-explorer-runtime');
  const { buildKnowledgeRuntime } = await import('./knowledge-build.mjs'); await buildKnowledgeRuntime(runtime);
  const { KnowledgeManager } = require(path.join(runtime, 'knowledge-core.cjs'));
  async function fixture(run) {
    const workspace = path.resolve(__dirname, '../work/knowledge-explorer-tests'); fs.mkdirSync(workspace, { recursive: true });
    const root = fs.mkdtempSync(path.join(workspace, 'fixture-')), source = path.join(root, '大学课程资料'), data = path.join(root, 'data'); fs.mkdirSync(source); fs.mkdirSync(data);
    const database = path.join(data, 'knowledge.sqlite'); let parses = 0, aiCalls = 0;
    const forbidden = () => { aiCalls++; throw new Error('No AI'); };
    const options = { searchWorkerPath: path.join(runtime, 'knowledge-search-worker.cjs'), getCourses: async () => [{ id: 'magnetism', name: '星光场与磁性物理' }, { id: 'semiconductor', name: '半导体物理' }],
      documentAnalyzer: { getIdentity: forbidden, analyzeDocument: forbidden }, classificationProvider: { getProfile: forbidden, classify: forbidden },
      executeDocument: async file => { parses++; const body = fs.readFileSync(file.locations[0].path, 'utf8'); if (body === 'broken') throw new Error('bad document');
        const pages = body.split('\f').map((text,index) => ({ pageNumber: index+1, text })); return { fileHash: file.hash, title: file.filename, status: 'completed', parserType: { pdf:'pdf',pptx:'pptx',docx:'docx',txt:'txt',md:'markdown' }[file.extension], pageCount: pages.length, pages }; } };
    let manager = new KnowledgeManager(database, options), folder;
    const ctx = { source, data, database, get manager() { return manager; }, get parses() { return parses; }, get folder() { return folder; },
      write(name, body = name) { const target = path.join(source,name); fs.mkdirSync(path.dirname(target), { recursive:true }); fs.writeFileSync(target,body); return target; },
      async scan(recognize = false, scanRoot = source) { folder = await manager.addFolder(scanRoot); await manager.listKnowledgeCourses(); await manager.scanFolder(folder.id,{recognize}); await manager.whenIdle(); },
      browse(extra = {}) { return manager.browseExplorer({folderId:folder.id,...extra}); },
      sql(run) { const db = new DatabaseSync(database); try { return run(db); } finally { db.close(); } },
      async restart() { await manager.close(); manager = new KnowledgeManager(database,options); await manager.listKnowledgeCourses(); },
    };
    try { await run(ctx); assert.equal(aiCalls,0); }
    finally { await manager.close(); assert.equal(path.dirname(path.resolve(root)),workspace); fs.rmSync(root,{recursive:true,force:true}); }
  }
  void test('recursive snapshot includes empty/nested folders and all regular formats, with unsupported preview status', () => fixture(async ctx => {
    fs.mkdirSync(path.join(ctx.source,'空目录')); for (const extension of ['pdf','ppt','pptx','doc','docx','txt','md','zip','png']) ctx.write(`星光场与磁性材料/课件/demo.${extension}`,extension);
    await ctx.scan(); const dirs = ctx.manager.listExplorerDirectories(ctx.folder.id); assert(dirs.some(node=>node.name==='空目录')); assert(dirs.some(node=>node.name==='课件'));
    const all = ctx.browse({query:'demo'}); assert.equal(all.total,9); assert.equal(all.summary.files,9); assert.equal(all.summary.unsupported,4);
    assert.equal(all.entries.find(node=>node.extension==='ppt').category,'lecture_slide'); assert.equal(ctx.parses,0);
  }));
  void test('physical directory browsing, parent navigation and global recursive filename search use indexed locations', () => fixture(async ctx => {
    ctx.write('课程/课件/a.pdf'); ctx.write('课程/笔记/b.md'); await ctx.scan();
    const root = ctx.browse(); assert.deepEqual(root.entries.map(node=>node.name),['课程']);
    const course = ctx.browse({directoryKey:root.entries[0].key}); assert.deepEqual(course.entries.map(node=>node.name),['笔记','课件']);
    const found = ctx.browse({query:'a.pdf'}); assert.equal(found.entries[0].name,'a.pdf'); assert.equal(found.total,1);
    assert.equal(ctx.manager.listExplorerDirectories(ctx.folder.id).find(node=>node.key===course.entries[0].parentKey).name,'课程');
  }));
  void test('all six sorts, direction, pagination, literal search and invalid browse inputs', () => fixture(async ctx => {
    for(let index=0;index<31;index++) ctx.write(`课件/file-${index}.txt`,'x'.repeat(index+1)); ctx.write('课件/100%_literal.txt','literal'); await ctx.scan();
    for(const sort of ['name','extension','course','size','modifiedAt','status']) assert.equal(ctx.browse({query:'file-',sort,limit:10}).entries.length,10);
    const a=ctx.browse({query:'file-',limit:10}),b=ctx.browse({query:'file-',limit:10,offset:10}); assert(!a.entries.some(node=>b.entries.some(other=>node.key===other.key)));
    assert.equal(ctx.browse({query:'file-',sort:'size',direction:'desc'}).entries[0].size,31); assert.equal(ctx.browse({query:'%_'}).total,1);
    assert.equal(ctx.browse({query:"' OR 1=1 --"}).total,0); assert.throws(()=>ctx.browse({sort:'injection'})); assert.throws(()=>ctx.browse({limit:101}));
  }));
  void test('local classification covers expected categories and K.2.5 course matching, with ambiguity left pending', () => fixture(async ctx => {
    for(const name of ['课件/slides.ppt','笔记/课堂笔记.md','作业/homework.doc','答案/solution.txt','参考/reference.pdf','试卷/exam.pdf','教材/textbook.pdf','其他/unknown.bin']) ctx.write(`星光场与磁性材料/${name}`);
    await ctx.scan(); const all=ctx.browse({query:'星光场与磁性材料'}); assert.deepEqual(new Set(all.entries.map(node=>node.category)),new Set(['lecture_slide','note','assignment','solution','reference','exam','textbook','other']));
    assert(all.entries.every(node=>node.course.courseName==='星光场与磁性物理')); assert.equal(all.entries[0].course.match,'title_stem');
    ctx.write('半导体物理与星光场与磁性物理/unknown.bin','ambiguous'); await ctx.scan(); assert.equal(ctx.browse({query:'ambiguous'}).total,0);
    const uncertain=ctx.browse({query:'unknown.bin'}).entries.find(node=>node.path.includes('物理与星光场')); assert.equal(uncertain.course.courseName,null);
    ctx.write('unsure.bin','no course'); await ctx.scan(); assert.equal(ctx.browse({query:'unsure.bin'}).entries[0].course.courseName,null);
  }));
  void test('classification includes the selected root name but excludes ancestors outside that root', () => fixture(async ctx => {
    for (const [directory,category] of [['课件','lecture_slide'],['笔记','note'],['作业','assignment'],['答案','solution'],['参考资料','reference'],['试卷','exam'],['教材','textbook'],['ppt','lecture_slide']]) {
      const target=ctx.write(`${directory}/reading.pdf`,'neutral content'); await ctx.scan(false,path.dirname(target));
      const entry=ctx.browse().entries[0]; assert.equal(entry.category,category,directory); assert.equal(entry.categorySource,'rule');
    }
    const target=ctx.write('答案归档/课件/reading.pdf','neutral content'); await ctx.scan(false,path.dirname(target));
    assert.equal(ctx.browse().entries[0].category,'lecture_slide');
    assert.equal(ctx.parses,0);
  }));
  void test('generic category folders are not treated as course names, while a named course root is reused', () => fixture(async ctx => {
    for (const directory of ['课件','讲义','笔记','作业','答案','参考资料','参考','试卷','教材','其他','homework','lectures','textbooks']) {
      const target=ctx.write(`${directory}/reading.pdf`,'neutral content'); await ctx.scan(false,path.dirname(target));
      assert.equal(ctx.browse().entries[0].course.courseName,null,directory);
    }
    const target=ctx.write('半导体物理/reading.pdf','neutral content'); await ctx.scan(false,path.dirname(target));
    assert.equal(ctx.browse().entries[0].course.courseId,'semiconductor'); assert.equal(ctx.parses,0);
  }));
  void test('manual K.2.5 overrides dominate rules, support course unassociation and virtual category filters', () => fixture(async ctx => {
    ctx.write('星光场与磁性材料/课件/lecture.pdf','Homework\n1. Explain'); await ctx.scan(true); const entry=ctx.browse({query:'lecture'}).entries[0];
    await ctx.manager.setProfileOverride(entry.hash,{category:'note',courseName:'半导体物理'}); let next=ctx.browse({course:'半导体物理',category:'note'}); assert.equal(next.total,1); assert.equal(next.entries[0].categorySource,'user');
    await ctx.manager.setProfileOverride(entry.hash,{category:'note',courseName:''}); next=ctx.browse({course:'待确认'}); assert.equal(next.total,1);
  }));
  void test('current K.2.5 cached profile is displayed without AI; obsolete parser cache is ignored', () => fixture(async ctx => {
    ctx.write('reading.pdf','text'); await ctx.scan(true); const entry=ctx.browse({query:'reading.pdf'}).entries[0],now=new Date().toISOString();
    const row={id:'prior-profile',file_hash:entry.hash,parser_version:'document-parser-v1',analysis_version:'knowledge-profile-v1',category:'textbook',confidence:.9,course_name:'半导体物理',title:'Reading',language:'zh',has_assignment:0,has_exercises:0,has_solution:0,candidate_pages_json:'[]',evidence_json:'[]',status:'completed',provider_key:'cached',model:'prior',service:'offline-cache',attempt_id:'prior',source_stamp:'prior',hints_json:'{}',sampled_pages_json:'[1]',sampled_characters:4,partial:0,created_at:now,updated_at:now};
    ctx.sql(db=>db.prepare(`INSERT INTO knowledge_document_profiles(${Object.keys(row).join(',')}) VALUES(${Object.keys(row).map(()=>'?').join(',')})`).run(...Object.values(row)));
    let next=ctx.browse({query:'reading.pdf'}).entries[0]; assert.equal(next.category,'textbook'); assert.equal(next.categorySource,'ai'); assert.equal(next.course.courseName,'半导体物理');
    ctx.sql(db=>db.prepare("UPDATE knowledge_documents SET parser_version='old'").run()); next=ctx.browse({query:'reading.pdf'}).entries[0]; assert.equal(next.category,'other'); assert.equal(next.course.courseName,null);
  }));
  void test('scan with local recognition automatically parses and detects assignments, with no AI dependency', () => fixture(async ctx => {
    ctx.write('星光场与磁性材料/课件/2.2 磁畴.pdf','介绍\fHomework\f1. Explain\fAnswers'); await ctx.scan(true);
    const result=ctx.browse({course:'星光场与磁性物理',category:'assignment'}); assert.equal(result.total,1); const entry=result.entries[0]; assert.equal(entry.hasAssignment,false); assert(entry.assignmentLocations.some(section=>section.status==='candidate')); assert.equal(entry.status,'ready');
    const file=ctx.manager.getExplorerFile(ctx.folder.id,entry.key); assert.deepEqual(file.assignmentSections.map(section=>[section.sectionType,section.pageStart,section.pageEnd]),[['assignment',2,3],['solution',4,4]]);
    await ctx.manager.reviewAssignmentSection(file.assignmentSections[0].id,'confirmed'); assert.equal(ctx.browse({query:'2.2 磁畴.pdf'}).entries[0].hasAssignment,true);
    assert.equal(result.groups[0].categories.find(group=>group.category==='assignment').count,1); assert.equal(ctx.parses,1);
  }));
  void test('one failed parse does not interrupt scan/other files; unchanged failures are not repeatedly reparsed', () => fixture(async ctx => {
    ctx.write('a-bad.pdf','broken'); ctx.write('b-good.txt','Homework\n1. Explain'); ctx.write('c-old.ppt','unparsed old office'); await ctx.scan(true);
    const result=ctx.browse({query:'.'}); assert.equal(result.summary.files,3); assert.equal(result.summary.failed,1); assert.equal(result.summary.unsupported,1);
    assert.equal(result.entries.find(node=>node.name==='b-good.txt').assignmentCount,1); const parses=ctx.parses; await ctx.scan(true); assert.equal(ctx.parses,parses);
  }));
  void test('re-entry, refresh, restart and unchanged scans reuse parser and Section cache', () => fixture(async ctx => {
    ctx.write('lecture.txt','Homework\n1. A'); await ctx.scan(true); const entry=ctx.browse({query:'lecture'}).entries[0], file=ctx.manager.getExplorerFile(ctx.folder.id,entry.key), section=file.assignmentSections[0];
    await ctx.manager.reviewAssignmentSection(section.id,'confirmed'); await ctx.restart(); ctx.browse(); ctx.browse({query:'lecture'}); await ctx.scan(true);
    assert.equal(ctx.parses,1); assert.equal(ctx.manager.getAssignmentSections(`document_${entry.hash}`)[0].id,section.id); assert.equal(ctx.manager.getAssignmentSections(`document_${entry.hash}`)[0].status,'confirmed');
  }));
  void test('ordinary file open resolves the exact indexed duplicate location, blocks arbitrary keys and live modifications', () => fixture(async ctx => {
    const a=ctx.write('a.bin','same'),b=ctx.write('nested/b.bin','same'); await ctx.scan(); const entries=ctx.browse({query:'.bin'}).entries;
    assert.equal(entries.length,2); assert.equal(entries[0].hash,entries[1].hash); const second=entries.find(node=>node.name==='b.bin');
    assert.equal((await ctx.manager.resolveExplorerFile(ctx.folder.id,second.key)).path,b); await assert.rejects(ctx.manager.resolveExplorerFile(ctx.folder.id,'C:\\arbitrary.exe'));
    fs.writeFileSync(b,'different'); await assert.rejects(ctx.manager.resolveExplorerFile(ctx.folder.id,second.key),/变化/); assert.equal(fs.readFileSync(a,'utf8'),'same');
  }));
  void test('large unsupported files remain stream-indexed and can resolve without the parser 64 MiB limit', () => fixture(async ctx => {
    const target=ctx.write('archive.bin',Buffer.alloc(65*1024*1024,17)); await ctx.scan(true); const entry=ctx.browse().entries[0]; assert.equal(entry.status,'unsupported'); assert.equal(ctx.parses,0);
    assert.equal((await ctx.manager.resolveExplorerFile(ctx.folder.id,entry.key)).path,target);
  }));
  void test('moves preserve hash/Section/Citation and update location without duplicate missing entries', () => fixture(async ctx => {
    const original=ctx.write('a.txt','Homework\n1. A'); await ctx.scan(true); const entry=ctx.browse({query:'a.txt'}).entries[0], section=ctx.manager.getExplorerFile(ctx.folder.id,entry.key).assignmentSections[0];
    const citation=await ctx.manager.createAssignmentCitation(section.id); const moved=path.join(ctx.source,'moved.txt'); fs.renameSync(original,moved); await ctx.scan(true);
    const next=ctx.browse({query:'.txt'}); assert.equal(next.total,1); assert.equal(next.entries[0].hash,entry.hash); assert.equal(next.entries[0].name,'moved.txt');
    assert.equal((await ctx.manager.resolveCitation(citation)).file.path,moved); assert.equal(ctx.parses,1);
  }));
  void test('changed hash automatically reparses and invalidates old assignment identity', () => fixture(async ctx => {
    const target=ctx.write('a.txt','Homework\n1. A'); await ctx.scan(true); const entry=ctx.browse({query:'a.txt'}).entries[0], section=ctx.manager.getExplorerFile(ctx.folder.id,entry.key).assignmentSections[0];
    fs.writeFileSync(target,'Homework\n1. Changed'); await ctx.scan(true); const next=ctx.browse({query:'a.txt'}).entries[0]; assert.notEqual(next.hash,entry.hash); assert.equal(ctx.parses,2);
    assert.equal(ctx.manager.validateSection(section.id).status,'invalid_file_changed'); assert.equal(ctx.manager.getExplorerFile(ctx.folder.id,next.key).document.status,'completed');
  }));
  void test('deleted files remain visible as missing; removing index deletes only browser metadata', () => fixture(async ctx => {
    const deleted=ctx.write('gone.txt'),kept=ctx.write('keep.txt'); await ctx.scan(); fs.unlinkSync(deleted); await ctx.scan();
    const missing=ctx.browse({query:'gone'}).entries[0]; assert.equal(missing.status,'missing'); assert.equal(ctx.browse().summary.missing,1); await assert.rejects(ctx.manager.resolveExplorerFile(ctx.folder.id,missing.key),/不存在/);
    await ctx.manager.removeFolder(ctx.folder.id); assert(fs.existsSync(kept)); ctx.sql(db=>assert.equal(db.prepare('SELECT count(*) AS n FROM knowledge_explorer_nodes').get().n,0));
  }));
  void test('browse reads only indexed metadata even when a root goes offline; scan preserves prior snapshot on failure', () => fixture(async ctx => {
    ctx.write('lecture.txt'); await ctx.scan(); const before=ctx.browse({query:'lecture'}); fs.renameSync(ctx.source,`${ctx.source}-offline`);
    try { assert.deepEqual(ctx.browse({query:'lecture'}),before); await assert.rejects(ctx.manager.scanFolder(ctx.folder.id)); assert.deepEqual(ctx.browse({query:'lecture'}),before); }
    finally { fs.renameSync(`${ctx.source}-offline`,ctx.source); }
  }));
  void test('v7 migration backfills nested browser paths without reading originals or reparsing', () => fixture(async ctx => {
    ctx.write('nested/a.txt'); await ctx.scan(); ctx.sql(db=>db.exec('DROP TABLE knowledge_explorer_nodes; PRAGMA user_version=7'));
    fs.renameSync(ctx.source,`${ctx.source}-offline`); try { await ctx.restart(); assert.equal(ctx.browse({query:'a.txt'}).total,1); assert(ctx.manager.listExplorerDirectories(ctx.folder.id).some(node=>node.name==='nested')); assert.equal(ctx.parses,0); }
    finally { fs.renameSync(`${ctx.source}-offline`,ctx.source); }
    ctx.sql(db=>{assert.equal(db.prepare('PRAGMA user_version').get().user_version,8); assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);});
  }));
  void test('local search and Citation remain available after automatic parsing, with metadata-only new storage', () => fixture(async ctx => {
    const original=ctx.write('课件/lecture.txt','Homework\n1. Magnetic domain structure'); const bytes=fs.readFileSync(original),mtime=fs.statSync(original).mtimeMs; await ctx.scan(true);
    const hit=(await ctx.manager.searchDocuments({query:'Magnetic'})).hits[0]; assert(hit); const citation=await ctx.manager.createCitation(hit.source); assert.equal((await ctx.manager.resolveCitation(citation)).file.path,original);
    ctx.sql(db=>{const row=db.prepare("SELECT * FROM knowledge_explorer_nodes WHERE kind='file'").get(); assert(!Object.values(row).some(value=>String(value).includes('Magnetic domain structure')));});
    assert.deepEqual(fs.readFileSync(original),bytes); assert.equal(fs.statSync(original).mtimeMs,mtime); assert(fs.readdirSync(ctx.data).every(name=>/^knowledge.sqlite(?:-wal|-shm)?$/.test(name)));
  }));
  void test('short normalized course names do not match unrelated folder basenames in explorerSource, while exact C++ and R folders match', () => fixture(async ctx => {
    ctx.write('Docs/week1/reading.pdf', 'docs reading');
    ctx.write('Physics/week2/notes.pdf', 'physics notes');
    ctx.write('C#/week1/code.pdf', 'csharp code');
    ctx.write('C++/week1/lecture.pdf', 'cpp lecture');
    ctx.write('archive/c++/week2/lab.pdf', 'cpp lowercase lab');
    ctx.write('Reports/week1/summary.pdf', 'reports summary');
    ctx.write('R/week1/script.pdf', 'r script');
    ctx.write('2025 半导体物理/week1/handout.pdf', 'semiconductor handout');
    await ctx.scan();
    for (const [query, courseName, expectedDir] of [
      ['reading.pdf', 'C++', path.join(ctx.source, 'Docs', 'week1')],
      ['notes.pdf', 'C++', path.join(ctx.source, 'Physics', 'week2')],
      ['code.pdf', 'C++', path.join(ctx.source, 'C#', 'week1')],
      ['lecture.pdf', 'C++', path.join(ctx.source, 'C++')],
      ['lab.pdf', 'C++', path.join(ctx.source, 'archive', 'c++')],
      ['summary.pdf', 'R', path.join(ctx.source, 'Reports', 'week1')],
      ['script.pdf', 'R', path.join(ctx.source, 'R')],
      ['handout.pdf', '半导体物理', path.join(ctx.source, '2025 半导体物理')],
    ]) {
      const entry = ctx.browse({ query }).entries[0];
      await ctx.manager.setProfileOverride(entry.hash, { category: null, courseName });
      const next = ctx.browse({ query }).entries[0];
      assert.equal(next.source.path, expectedDir, `${query} (${courseName})`);
      assert.equal(next.source.name, path.basename(expectedDir), `${query} (${courseName})`);
    }
  }));
  void test('browseExplorer falls back to target folder root when directoryKey belongs to another folder or is invalid', () => fixture(async ctx => {
    ctx.write('SubA/a.txt', 'from folder A');
    await ctx.scan();
    const folderA = ctx.folder;
    const sourceB = path.join(path.dirname(ctx.source), '第二资料库');
    fs.mkdirSync(path.join(sourceB, 'SubB'), { recursive: true });
    fs.writeFileSync(path.join(sourceB, 'b-root.txt'), 'root of B');
    fs.writeFileSync(path.join(sourceB, 'SubB', 'b-nested.txt'), 'nested in B');
    const folderB = await ctx.manager.addFolder(sourceB);
    await ctx.manager.scanFolder(folderB.id);
    const subA = ctx.manager.listExplorerDirectories(folderA.id).find(node => node.name === 'SubA');
    const subB = ctx.manager.listExplorerDirectories(folderB.id).find(node => node.name === 'SubB');
    assert(subA && subB);
    assert.deepEqual(ctx.manager.browseExplorer({ folderId: folderA.id, directoryKey: subA.key }).entries.map(node => node.name), ['a.txt']);
    assert.deepEqual(ctx.manager.browseExplorer({ folderId: folderB.id, directoryKey: subB.key }).entries.map(node => node.name), ['b-nested.txt']);
    const foreign = ctx.manager.browseExplorer({ folderId: folderB.id, directoryKey: subA.key });
    assert.equal(foreign.total, 2);
    assert.deepEqual(foreign.entries.map(node => node.name), ['SubB', 'b-root.txt']);
    const stale = ctx.manager.browseExplorer({ folderId: folderB.id, directoryKey: 'nonexistent/sub' });
    assert.equal(stale.total, 2);
    assert.deepEqual(stale.entries.map(node => node.name), ['SubB', 'b-root.txt']);
    const rootFile = foreign.entries.find(node => node.name === 'b-root.txt');
    const fileKeyBrowse = ctx.manager.browseExplorer({ folderId: folderB.id, directoryKey: rootFile.key });
    assert.equal(fileKeyBrowse.total, 2);
    assert.deepEqual(fileKeyBrowse.entries.map(node => node.name), ['SubB', 'b-root.txt']);
  }));
  void test('deleted and renamed subdirectories disappear after rescan while preserving renamed directories and missing files', () => fixture(async ctx => {
    fs.mkdirSync(path.join(ctx.source,'空目录'));
    ctx.write('保留目录/keep.txt','keep');
    fs.mkdirSync(path.join(ctx.source,'保留目录','子删目录'));
    ctx.write('保留目录/旧子目录/sub.txt','sub');
    ctx.write('旧目录/深层/note.txt','note');
    ctx.write('待删目录/gone.txt','gone');
    await ctx.scan();
    const noteHash = ctx.browse({query:'note.txt'}).entries[0].hash;
    fs.rmdirSync(path.join(ctx.source,'空目录'));
    fs.rmdirSync(path.join(ctx.source,'保留目录','子删目录'));
    fs.renameSync(path.join(ctx.source,'保留目录','旧子目录'),path.join(ctx.source,'保留目录','新子目录'));
    fs.renameSync(path.join(ctx.source,'旧目录'),path.join(ctx.source,'新目录'));
    fs.rmSync(path.join(ctx.source,'待删目录'),{recursive:true,force:true});
    await ctx.scan();
    const dirs = ctx.manager.listExplorerDirectories(ctx.folder.id);
    assert(dirs.every(node=>!node.missing));
    assert.deepEqual(dirs.map(node=>path.relative(ctx.source,node.path)).sort(),['','保留目录',path.join('保留目录','新子目录'),'新目录',path.join('新目录','深层')].sort());
    const rootBrowse = ctx.browse();
    assert.deepEqual(rootBrowse.entries.map(node=>node.name),['保留目录','新目录']);
    assert(rootBrowse.entries.every(node=>!node.missing));
    assert.equal(rootBrowse.summary.files,3);
    assert.equal(rootBrowse.summary.missing,1);
    const keepDir = dirs.find(node=>node.name==='保留目录');
    const keepBrowse = ctx.browse({directoryKey:keepDir.key});
    assert.deepEqual(keepBrowse.entries.map(node=>[node.kind,node.name]),[['directory','新子目录'],['file','keep.txt']]);
    const renamedDir = dirs.find(node=>node.name==='新目录');
    const renamedBrowse = ctx.browse({directoryKey:renamedDir.key});
    assert.deepEqual(renamedBrowse.entries.map(node=>node.name),['深层']);
    const deepBrowse = ctx.browse({directoryKey:renamedBrowse.entries[0].key});
    assert.deepEqual(deepBrowse.entries.map(node=>node.name),['note.txt']);
    assert.equal(deepBrowse.entries[0].hash,noteHash);
    assert.equal(deepBrowse.entries[0].missing,false);
    const noteSearch = ctx.browse({query:'note.txt'});
    assert.equal(noteSearch.total,1);
    assert.equal(noteSearch.entries[0].path,path.join(ctx.source,'新目录','深层','note.txt'));
    const goneSearch = ctx.browse({query:'gone.txt'});
    assert.equal(goneSearch.total,1);
    assert.equal(goneSearch.entries[0].status,'missing');
    assert.equal(goneSearch.entries[0].missing,true);
    await assert.rejects(ctx.manager.resolveExplorerFile(ctx.folder.id,goneSearch.entries[0].key),/不存在/);
    ctx.sql(db=>{
      assert.equal(db.prepare("SELECT count(*) AS n FROM knowledge_explorer_nodes WHERE kind='directory' AND missing=1").get().n,0);
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
    });
  }));
  void test('pre-existing missing directory rows stay hidden before rescan while missing files in surviving folders remain visible', () => fixture(async ctx => {
    ctx.write('保留目录/keep.txt','keep');
    const removed = ctx.write('保留目录/removed.txt','removed');
    fs.mkdirSync(path.join(ctx.source,'旧幽灵目录'));
    await ctx.scan();
    ctx.sql(db=>db.prepare("UPDATE knowledge_explorer_nodes SET missing=1 WHERE folder_id=? AND kind='directory' AND name='旧幽灵目录'").run(ctx.folder.id));
    await ctx.restart();
    const dirsBefore = ctx.manager.listExplorerDirectories(ctx.folder.id);
    assert(!dirsBefore.some(node=>node.name==='旧幽灵目录'));
    assert.deepEqual(ctx.browse().entries.map(node=>node.name),['保留目录']);
    fs.rmdirSync(path.join(ctx.source,'旧幽灵目录'));
    fs.unlinkSync(removed);
    await ctx.scan();
    ctx.sql(db=>assert.equal(db.prepare("SELECT count(*) AS n FROM knowledge_explorer_nodes WHERE kind='directory' AND missing=1").get().n,0));
    const keepDir = ctx.manager.listExplorerDirectories(ctx.folder.id).find(node=>node.name==='保留目录');
    const keepBrowse = ctx.browse({directoryKey:keepDir.key});
    assert.deepEqual(keepBrowse.entries.map(node=>[node.name,node.status]),[['keep.txt','pending'],['removed.txt','missing']]);
  }));
  void test('paused folders block resolveExplorerFile while dual-copy active folder opens cleanly', () => fixture(async ctx => {
    const root = path.dirname(ctx.source);
    const pausedDir = path.join(root, 'a-paused'), activeDir = path.join(root, 'b-active');
    fs.mkdirSync(pausedDir); fs.mkdirSync(activeDir);
    fs.writeFileSync(path.join(pausedDir, 'only-paused.txt'), 'private paused file');
    fs.writeFileSync(path.join(pausedDir, 'paused-copy.txt'), 'dual copy content');
    const activeCopy = path.join(activeDir, 'active-copy.txt');
    fs.writeFileSync(activeCopy, 'dual copy content');
    const pausedFolder = await ctx.manager.addFolder(pausedDir); await ctx.manager.scanFolder(pausedFolder.id);
    const activeFolder = await ctx.manager.addFolder(activeDir); await ctx.manager.scanFolder(activeFolder.id);
    await ctx.manager.setFolderEnabled(pausedFolder.id, false);
    const pausedEntries = ctx.manager.browseExplorer({ folderId: pausedFolder.id }).entries;
    const onlyPaused = pausedEntries.find(node => node.name === 'only-paused.txt');
    const pausedCopy = pausedEntries.find(node => node.name === 'paused-copy.txt');
    const activeEntry = ctx.manager.browseExplorer({ folderId: activeFolder.id }).entries.find(node => node.name === 'active-copy.txt');
    assert(onlyPaused && pausedCopy && activeEntry);
    await assert.rejects(ctx.manager.resolveExplorerFile(pausedFolder.id, onlyPaused.key), /暂停/);
    await assert.rejects(ctx.manager.resolveExplorerFile(pausedFolder.id, pausedCopy.key), /暂停/);
    assert.equal((await ctx.manager.resolveExplorerFile(activeFolder.id, activeEntry.key)).path, activeCopy);
  }));
  void test('scheduleRecognition stops mid-run when a folder is paused or removed and recovers on re-enable', () => fixture(async ctx => {
    const root = path.dirname(ctx.source);
    const pauseDir = path.join(root, 'rec-paused'), dbPath = path.join(ctx.data, 'rec-midrun.sqlite');
    fs.mkdirSync(pauseDir);
    fs.writeFileSync(path.join(pauseDir, '01-first.txt'), 'Homework\n1. First question');
    fs.writeFileSync(path.join(pauseDir, '02-second.txt'), 'Homework\n1. Second question');
    let releaseFirst; const firstStarted = new Promise(resolve => { releaseFirst = resolve; });
    let allowFirstFinish; const holdFirst = new Promise(resolve => { allowFirstFinish = resolve; });
    const parsedFiles = [];
    const manager = new KnowledgeManager(dbPath, {
      searchWorkerPath: path.join(runtime, 'knowledge-search-worker.cjs'),
      executeDocument: async file => {
        parsedFiles.push(file.filename);
        if (parsedFiles.length === 1) { releaseFirst(); await holdFirst; }
        const text = fs.readFileSync(file.locations[0].path, 'utf8');
        return { fileHash: file.hash, title: file.filename, status: 'completed', parserType: 'txt', pageCount: 1, pages: [{ pageNumber: 1, text }] };
      },
    });
    try {
      const folder = await manager.addFolder(pauseDir);
      await manager.scanFolder(folder.id, { recognize: true });
      await firstStarted;
      await manager.setFolderEnabled(folder.id, false);
      allowFirstFinish();
      await manager.whenIdle();
      assert.equal(parsedFiles.length, 1);
      const entries = manager.browseExplorer({ folderId: folder.id });
      assert.equal(entries.recognition.running, false);
      for (const entry of entries.entries) {
        assert.equal(manager.getAssignmentSections(`document_${entry.hash}`).length, 0);
      }
      // Re-enabling and scanning with recognize recovers both files cleanly.
      await manager.setFolderEnabled(folder.id, true);
      await manager.scanFolder(folder.id, { recognize: true });
      await manager.whenIdle();
      const recovered = manager.browseExplorer({ folderId: folder.id });
      assert.equal(recovered.entries.length, 2);
      for (const entry of recovered.entries) {
        assert.equal(manager.getStatus(entry.hash).status, 'completed');
        assert.equal(manager.getAssignmentSections(`document_${entry.hash}`).length, 1);
      }
      // Removing a folder mid-recognition also stops cleanly without throwing.
      const removeDir = path.join(root, 'rec-removed'); fs.mkdirSync(removeDir);
      fs.writeFileSync(path.join(removeDir, '01-rm.txt'), 'Homework\n1. Removed first');
      fs.writeFileSync(path.join(removeDir, '02-rm.txt'), 'Homework\n1. Removed second');
      const beforeRemoveCount = parsedFiles.length;
      let releaseRm; const rmStarted = new Promise(resolve => { releaseRm = resolve; });
      let allowRmFinish; const holdRm = new Promise(resolve => { allowRmFinish = resolve; });
      const prevHook = parsedFiles.length;
      const manager2 = new KnowledgeManager(path.join(ctx.data, 'rec-remove.sqlite'), {
        searchWorkerPath: path.join(runtime, 'knowledge-search-worker.cjs'),
        executeDocument: async file => {
          parsedFiles.push(file.filename);
          if (parsedFiles.length === prevHook + 1) { releaseRm(); await holdRm; }
          const text = fs.readFileSync(file.locations[0].path, 'utf8');
          return { fileHash: file.hash, title: file.filename, status: 'completed', parserType: 'txt', pageCount: 1, pages: [{ pageNumber: 1, text }] };
        },
      });
      try {
        const rmFolder = await manager2.addFolder(removeDir);
        await manager2.scanFolder(rmFolder.id, { recognize: true });
        await rmStarted;
        await manager2.removeFolder(rmFolder.id);
        allowRmFinish();
        await manager2.whenIdle();
        assert.equal(parsedFiles.length - beforeRemoveCount, 1);
      } finally { await manager2.close(); }
    } finally { await manager.close(); }
  }));
})().catch(error=>{console.error(error);process.exitCode=1;});
