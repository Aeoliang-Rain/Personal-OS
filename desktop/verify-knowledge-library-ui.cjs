/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const ts = require('typescript');
void (async () => {
  const workspace = path.resolve(__dirname, '../work/knowledge-k3-2/unit');
  fs.mkdirSync(workspace, { recursive: true });
  const runtime = path.join(workspace, 'runtime');
  const { buildKnowledgeRuntime } = await import('./knowledge-build.mjs');
  await buildKnowledgeRuntime(runtime);
  const { KnowledgeManager } = require(
    path.join(runtime, 'knowledge-core.cjs'),
  );
  async function fixture(run) {
    const root = fs.mkdtempSync(path.join(workspace, 'fixture-')),
      source = path.join(root, '大学课程资料');
    fs.mkdirSync(source);
    const database = path.join(root, 'knowledge.sqlite');
    let ai = 0;
    const forbidden = () => {
      ai++;
      throw Error('No AI');
    };
    const manager = new KnowledgeManager(database, {
      getCourses: async () => [{ id: 'magnetism', name: '星光场与磁性物理' }],
      documentAnalyzer: { getIdentity: forbidden, analyzeDocument: forbidden },
      classificationProvider: { getProfile: forbidden, classify: forbidden },
      executeDocument: async (file) => {
        const pages = fs
          .readFileSync(file.locations[0].path, 'utf8')
          .split('\f')
          .map((text, index) => ({ pageNumber: index + 1, text }));
        return {
          fileHash: file.hash,
          title: file.filename,
          parserType: 'pdf',
          status: 'completed',
          pages,
          pageCount: pages.length,
        };
      },
    });
    let folder;
    const ctx = {
      root,
      source,
      manager,
      write(name, text = name) {
        const file = path.join(source, name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
        return file;
      },
      async scan(recognize = false) {
        folder = await manager.addFolder(source);
        await manager.listKnowledgeCourses();
        await manager.scanFolder(folder.id, { recognize });
        await manager.whenIdle();
      },
      browse(options = {}) {
        return manager.browseExplorer({ folderId: folder.id, ...options });
      },
      sql(run) {
        const db = new DatabaseSync(database);
        try {
          return run(db);
        } finally {
          db.close();
        }
      },
      get folder() {
        return folder;
      },
    };
    try {
      await run(ctx);
      assert.equal(ai, 0);
    } finally {
      await manager.close();
      assert.equal(path.dirname(path.resolve(root)), workspace);
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
  void test('course grouping preserves two actual source directories and filters each independently', () =>
    fixture(async (ctx) => {
      ctx.write('星光场与磁性材料/课件/formal.pdf');
      ctx.write('星光场与磁性物理笔记-25年秋/笔记/note.md');
      await ctx.scan();
      const group = ctx
        .browse()
        .groups.find((group) => group.course === '星光场与磁性物理');
      assert.equal(group.sources.length, 2);
      for (const source of group.sources) {
        const result = ctx.browse({
          course: group.course,
          sourceKey: source.source.key,
        });
        assert.equal(result.total, 1);
        assert(result.entries[0].path.startsWith(source.source.path));
      }
    }));
  void test('separate registered roots join the course view without merging their source identities', () =>
    fixture(async (ctx) => {
      ctx.write('星光场与磁性材料/课件/a.pdf');
      await ctx.scan();
      const external = path.join(ctx.root, '星光场与磁性物理笔记');
      fs.mkdirSync(external);
      fs.writeFileSync(path.join(external, 'b.md'), 'different');
      const folder = await ctx.manager.addFolder(external);
      await ctx.manager.scanFolder(folder.id);
      const result = ctx.manager.browseExplorer({
        folderId: '',
        course: '星光场与磁性物理',
      });
      assert.equal(result.total, 2);
      assert.equal(
        new Set(result.entries.map((file) => file.source.folderId)).size,
        2,
      );
      assert.equal(result.groups[0].sources.length, 2);
    }));
  void test('source grouping retains root files and generic directory classification fixes', () =>
    fixture(async (ctx) => {
      ctx.write('root.txt');
      ctx.write('课件/lecture.pdf');
      ctx.write('教材/book.pdf');
      await ctx.scan();
      for (const entry of ctx.browse({ query: '.' }).entries)
        assert.equal(entry.source.path, ctx.source);
      assert.equal(
        ctx.browse({ query: 'lecture.pdf' }).entries[0].category,
        'lecture_slide',
      );
      assert.equal(
        ctx.browse({ query: 'book.pdf' }).entries[0].course.courseName,
        null,
      );
    }));
  void test('moving a file recomputes the actual source while hash and manual corrections survive', () =>
    fixture(async (ctx) => {
      const file = ctx.write(
        '星光场与磁性材料/课件/lecture.pdf',
        'stable bytes',
      );
      await ctx.scan();
      const before = ctx.browse({ query: 'lecture.pdf' }).entries[0];
      await ctx.manager.setProfileOverride(before.hash, {
        category: 'lecture_slide',
        courseName: '星光场与磁性物理',
      });
      const moved = path.join(
        ctx.source,
        '星光场与磁性物理笔记',
        '笔记',
        'lecture.pdf',
      );
      fs.mkdirSync(path.dirname(moved), { recursive: true });
      fs.renameSync(file, moved);
      await ctx.scan();
      const after = ctx.browse({ query: 'lecture.pdf' }).entries[0];
      assert.equal(after.hash, before.hash);
      assert.notEqual(after.source.key, before.source.key);
      assert.equal(after.source.path, path.dirname(path.dirname(moved)));
      assert.equal(after.needsReview, false);
    }));
  void test('multiple assignment locations use detected ranges and candidate/confirmed statuses', () =>
    fixture(async (ctx) => {
      ctx.write(
        '星光场与磁性材料/课件/lecture.pdf',
        'Homework\n1. Explain\fbody\fExercises\n1. Compare\fAnswers\n1. Solution',
      );
      await ctx.scan(true);
      let entry = ctx.browse({ query: 'lecture.pdf' }).entries[0];
      assert(entry.assignmentLocations.length >= 2);
      assert(
        entry.assignmentLocations.every(
          (section) => section.status === 'candidate',
        ),
      );
      assert.equal(entry.hasAssignment, false);
      const first = entry.assignmentLocations[0];
      await ctx.manager.reviewAssignmentSection(first.id, 'confirmed');
      entry = ctx.browse({ query: 'lecture.pdf' }).entries[0];
      assert.equal(
        entry.assignmentLocations.find((section) => section.id === first.id)
          .status,
        'confirmed',
      );
      const saved = ctx.manager
        .getAssignmentSections(`document_${entry.hash}`)
        .find((section) => section.id === first.id);
      assert.equal(first.pageStart, saved.pageStart);
      assert.equal(first.pageEnd, saved.pageEnd);
      assert(first.location.includes(String(saved.pageStart)));
    }));
  void test('rejected and fingerprint-invalid regions disappear from list locations and virtual assignment filters', () =>
    fixture(async (ctx) => {
      ctx.write('课件/lecture.pdf', 'Homework\n1. Explain');
      await ctx.scan(true);
      let entry = ctx.browse({ query: 'lecture.pdf' }).entries[0];
      const section = entry.assignmentLocations[0];
      await ctx.manager.reviewAssignmentSection(section.id, 'rejected');
      assert.equal(
        ctx.browse({ query: 'lecture.pdf' }).entries[0].assignmentLocations
          .length,
        0,
      );
      await ctx.manager.redetectAssignmentSections(`document_${entry.hash}`);
      ctx.sql((db) =>
        db
          .prepare(
            'UPDATE knowledge_document_pages SET content=? WHERE document_id=?',
          )
          .run('Changed parse', `document_${entry.hash}`),
      );
      entry = ctx.browse({ query: 'lecture.pdf' }).entries[0];
      assert.equal(entry.assignmentLocations.length, 0);
      assert.equal(entry.hasAssignment, false);
      assert.equal(ctx.browse({ category: 'assignments' }).total, 0);
    }));
  void test('weak course matches enter review while explicit user confirmation removes the pending item', () =>
    fixture(async (ctx) => {
      ctx.write('星光场与磁性材料/课件/lecture.pdf');
      await ctx.scan();
      let entry = ctx.browse({ query: 'lecture.pdf' }).entries[0];
      assert(entry.needsReview);
      assert(entry.reviewReasons.some((reason) => reason.includes('相近')));
      await ctx.manager.setProfileOverride(entry.hash, {
        category: 'lecture_slide',
        courseName: '星光场与磁性物理',
      });
      entry = ctx.browse({ query: 'lecture.pdf' }).entries[0];
      assert.equal(entry.needsReview, false);
      assert.equal(ctx.browse({ pendingOnly: true }).total, 0);
      assert.equal(ctx.browse().reviewCount, 0);
    }));
  void test('unparsed unsupported files can be corrected with the existing overrides table', () =>
    fixture(async (ctx) => {
      ctx.write('unknown.bin');
      await ctx.scan();
      const entry = ctx.browse().entries[0];
      assert(entry.needsReview);
      await ctx.manager.setProfileOverride(entry.hash, {
        category: 'other',
        courseName: '',
      });
      assert.equal(ctx.browse().entries[0].needsReview, false);
      assert.equal(ctx.browse().entries[0].course.source, 'user');
    }));
  void test('partial confirmation keeps unresolved metadata pending and review filters cover all pages', () =>
    fixture(async (ctx) => {
      for (let i = 0; i < 32; i++) ctx.write(`file-${i}.bin`);
      await ctx.scan();
      const entry = ctx.browse({ query: 'file-0.bin' }).entries[0];
      await ctx.manager.setProfileOverride(entry.hash, {
        category: 'note',
        courseName: null,
      });
      const current = ctx.browse({ query: 'file-0.bin' }).entries[0];
      assert(current.needsReview);
      assert.equal(current.category, 'note');
      assert.equal(
        ctx.browse({ pendingOnly: true, offset: 25 }).entries.length,
        7,
      );
      assert.equal(
        ctx.browse({ pendingOnly: true, category: 'note' }).total,
        1,
      );
      assert.equal(
        ctx.browse({ pendingOnly: true, sourceKey: current.source.key }).total,
        32,
      );
    }));
  void test('review count is deduplicated by hash while source locations remain independently browsable', () =>
    fixture(async (ctx) => {
      ctx.write('A/a.bin', 'same');
      ctx.write('B/b.bin', 'same');
      await ctx.scan();
      assert.equal(ctx.browse({ query: '.bin' }).total, 2);
      assert.equal(ctx.browse().reviewCount, 1);
      assert.equal(ctx.browse({ pendingOnly: true }).total, 1);
    }));
  void test('batch corrections persist only selected identities, survive rescans, and leave citations unchanged', () =>
    fixture(async (ctx) => {
      ctx.write('课件/a.pdf', 'Homework\n1. Explain');
      ctx.write('b.bin');
      ctx.write('c.bin');
      await ctx.scan(true);
      const files = ctx.browse({ query: '.' }).entries,
        a = files.find((file) => file.name === 'a.pdf'),
        b = files.find((file) => file.name === 'b.bin'),
        c = files.find((file) => file.name === 'c.bin');
      const citation = await ctx.manager.createAssignmentCitation(
        a.assignmentLocations[0].id,
      );
      const beforeSchema = ctx.sql((db) =>
        db
          .prepare(
            'SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name',
          )
          .all(),
      );
      assert.deepEqual(
        await ctx.manager.setProfileOverrides(
          [a, b].map((file) => ({
            fileHash: file.hash,
            value: { category: 'note', courseName: '星光场与磁性物理' },
          })),
        ),
        { updated: 2 },
      );
      await ctx.scan();
      assert.equal(ctx.browse({ query: 'c.bin' }).entries[0].needsReview, true);
      assert.equal(
        ctx.browse({ query: 'b.bin' }).entries[0].needsReview,
        false,
      );
      assert.equal((await ctx.manager.resolveCitation(citation)).valid, true);
      assert.equal(ctx.manager.getDocumentProfile(c.hash).override, null);
      assert.deepEqual(
        ctx.sql((db) =>
          db
            .prepare(
              'SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name',
            )
            .all(),
        ),
        beforeSchema,
      );
    }));
  void test('invalid or missing batch members roll back previous writes rather than partially succeeding', () =>
    fixture(async (ctx) => {
      ctx.write('a.bin');
      ctx.write('b.bin');
      await ctx.scan();
      const files = ctx.browse().entries;
      const change = (fileHash) => ({
        fileHash,
        value: { category: 'note', courseName: '星光场与磁性物理' },
      });
      await assert.rejects(
        ctx.manager.setProfileOverrides([
          change(files[0].hash),
          change('f'.repeat(64)),
        ]),
      );
      assert.equal(
        ctx.manager.getDocumentProfile(files[0].hash).override,
        null,
      );
      ctx.sql((db) =>
        db.exec(
          `CREATE TRIGGER batch_failure BEFORE INSERT ON knowledge_document_profile_overrides WHEN NEW.file_hash='${files[1].hash}' BEGIN SELECT RAISE(ABORT,'batch failure'); END;`,
        ),
      );
      await assert.rejects(
        ctx.manager.setProfileOverrides(files.map((file) => change(file.hash))),
      );
      assert(
        files.every(
          (file) => ctx.manager.getDocumentProfile(file.hash).override === null,
        ),
      );
      await assert.rejects(
        ctx.manager.setProfileOverrides([
          change(files[0].hash),
          change(files[0].hash),
        ]),
      );
      await assert.rejects(ctx.manager.setProfileOverrides([]));
    }));
  function loadTsx(filename) {
    const loadedModule = { exports: {} };
    const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText;
    vm.runInThisContext(
      `(function(exports, require, module) {\n${source}\n})`,
      { filename },
    )(loadedModule.exports, require, loadedModule);
    return loadedModule.exports;
  }
  const { fileIconKind, KnowledgeFileIcon, KnowledgeCategoryIcon } = loadTsx(
    path.join(__dirname, '../modules/knowledge/components/knowledge-icons.tsx'),
  );
  void test('fileIconKind rejects prototype-chain and internal icon keys while preserving normal extensions', () => {
    for (const ext of [
      'constructor',
      '.constructor',
      'CONSTRUCTOR',
      '__proto__',
      '.__proto__',
      'toString',
      '.toString',
      'valueOf',
      'hasOwnProperty',
      'folder',
      '.folder',
      'archive',
      '.archive',
      'image',
      '.image',
      'other',
      '.other',
      '',
      '.bin',
    ]) {
      assert.equal(
        fileIconKind(ext, false),
        'other',
        `expected file extension ${JSON.stringify(ext)} to map to "other"`,
      );
    }
    assert.equal(fileIconKind('', true), 'folder');
    assert.equal(fileIconKind('.constructor', true), 'folder');
    assert.equal(fileIconKind('.pdf', true), 'folder');
    assert.equal(fileIconKind('.pdf', false), 'pdf');
    assert.equal(fileIconKind('PDF', false), 'pdf');
    assert.equal(fileIconKind('.ppt', false), 'ppt');
    assert.equal(fileIconKind('.pptx', false), 'pptx');
    assert.equal(fileIconKind('.doc', false), 'doc');
    assert.equal(fileIconKind('.docx', false), 'docx');
    assert.equal(fileIconKind('.txt', false), 'txt');
    assert.equal(fileIconKind('.md', false), 'md');
    assert.equal(fileIconKind('.zip', false), 'archive');
    assert.equal(fileIconKind('.tar', false), 'archive');
    assert.equal(fileIconKind('.png', false), 'image');
    assert.equal(fileIconKind('.JPEG', false), 'image');
  });
  void test('KnowledgeFileIcon safely renders fallback for prototype and internal keys and renders normal icons', () => {
    for (const extension of [
      'constructor',
      '.constructor',
      '__proto__',
      '.__proto__',
      'toString',
      '.toString',
      'folder',
      '.folder',
      'archive',
      '.archive',
      'image',
      '.image',
      'other',
      '.other',
    ]) {
      const html = renderToStaticMarkup(
        React.createElement(KnowledgeFileIcon, { extension, directory: false }),
      );
      assert(
        html.includes('data-file-kind="other"'),
        `expected fallback data-file-kind for ${extension}, got: ${html}`,
      );
      assert(
        html.includes('title="文件"'),
        `expected fallback title for ${extension}, got: ${html}`,
      );
      assert(
        html.includes('knowledge-format-icon other'),
        `expected fallback tone class for ${extension}, got: ${html}`,
      );
      assert(html.includes('<svg'), `expected svg icon for ${extension}`);
    }
    const dirHtml = renderToStaticMarkup(
      React.createElement(KnowledgeFileIcon, {
        extension: '.pdf',
        directory: true,
      }),
    );
    assert(dirHtml.includes('data-file-kind="folder"'));
    assert(dirHtml.includes('title="文件夹"'));
    assert(dirHtml.includes('<svg'));

    const normalCases = [
      { extension: '.pdf', kind: 'pdf', tone: 'pdf', label: 'PDF' },
      { extension: '.docx', kind: 'docx', tone: 'word', label: 'DOCX' },
      {
        extension: '.zip',
        kind: 'archive',
        tone: 'archive',
        label: '压缩文件',
      },
      { extension: '.png', kind: 'image', tone: 'image', label: '图片' },
    ];
    for (const item of normalCases) {
      const html = renderToStaticMarkup(
        React.createElement(KnowledgeFileIcon, {
          extension: item.extension,
          directory: false,
        }),
      );
      assert(html.includes(`data-file-kind="${item.kind}"`));
      assert(html.includes(`title="${item.label}"`));
      assert(html.includes(`knowledge-format-icon ${item.tone}`));
      assert(html.includes('<svg'));
    }
  });
  void test('KnowledgeCategoryIcon falls back to unknown icon for unknown or prototype-chain categories', () => {
    const unknownHtml = renderToStaticMarkup(
      React.createElement(KnowledgeCategoryIcon, { category: 'unknown' }),
    );
    assert(unknownHtml.includes('<svg'));
    assert(unknownHtml.includes('knowledge-category-icon'));

    const noteHtml = renderToStaticMarkup(
      React.createElement(KnowledgeCategoryIcon, { category: 'note' }),
    );
    assert(noteHtml.includes('<svg'));
    assert.notEqual(noteHtml, unknownHtml);

    for (const category of [
      'constructor',
      '__proto__',
      'toString',
      'hasOwnProperty',
      'unexpected_category',
      '',
    ]) {
      const html = renderToStaticMarkup(
        React.createElement(KnowledgeCategoryIcon, { category }),
      );
      assert.equal(
        html,
        unknownHtml,
        `expected unknown fallback icon for category ${JSON.stringify(category)}`,
      );
    }
  });

  function createReviewHarness(componentName) {
    const states = [];
    const refs = [];
    const ids = [];
    const effects = [];
    const timers = new Map();
    let stateCursor = 0;
    let refCursor = 0;
    let idCursor = 0;
    let effectCursor = 0;
    let pendingEffects = [];
    let idCounter = 0;
    let nextTimerId = 1;

    const react = {
      useState(initial) {
        const index = stateCursor++;
        if (!(index in states)) {
          states[index] = typeof initial === 'function' ? initial() : initial;
        }
        const setState = (next) => {
          states[index] =
            typeof next === 'function' ? next(states[index]) : next;
        };
        return [states[index], setState];
      },
      useRef(initial) {
        const index = refCursor++;
        if (!(index in refs)) refs[index] = { current: initial };
        return refs[index];
      },
      useId() {
        const index = idCursor++;
        if (!(index in ids)) ids[index] = `review-id-${++idCounter}`;
        return ids[index];
      },
      useEffect(fn, deps) {
        const index = effectCursor++;
        const prev = effects[index];
        const changed =
          !prev ||
          !deps ||
          !prev.deps ||
          deps.length !== prev.deps.length ||
          deps.some((dep, i) => !Object.is(dep, prev.deps[i]));
        if (changed) pendingEffects.push({ index, fn, deps });
      },
    };
    const Fragment = Symbol('Fragment');
    const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
    const fakeSetTimeout = (fn) => {
      const id = nextTimerId++;
      timers.set(id, fn);
      return id;
    };
    const fakeClearTimeout = (id) => {
      timers.delete(id);
    };

    const cache = new Map();
    function loadTs(filename) {
      if (cache.has(filename)) return cache.get(filename).exports;
      const loaded = { exports: {} };
      cache.set(filename, loaded);
      const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
        },
      }).outputText;
      const wrapper = vm.runInThisContext(
        `(function(exports, require, module, setTimeout, clearTimeout) {\n${source}\n})`,
        { filename },
      );
      wrapper(
        loaded.exports,
        (specifier) => {
          if (specifier === 'react') return react;
          if (specifier === 'react/jsx-runtime') {
            return { jsx, jsxs: jsx, Fragment };
          }
          if (specifier === '@/components/ui/button') {
            return { Button: 'button' };
          }
          if (!specifier.startsWith('.')) return require(specifier);
          const resolved = path.resolve(path.dirname(filename), specifier);
          for (const candidate of [
            resolved,
            `${resolved}.ts`,
            `${resolved}.tsx`,
          ]) {
            if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
              return loadTs(candidate);
            }
          }
          return require(resolved);
        },
        loaded,
        fakeSetTimeout,
        fakeClearTimeout,
      );
      return loaded.exports;
    }

    const reviewModule = loadTs(
      path.resolve(
        __dirname,
        '../modules/knowledge/components/KnowledgeReview.tsx',
      ),
    );
    const Component = reviewModule[componentName];
    return {
      reviewModule,
      render(props) {
        stateCursor = 0;
        refCursor = 0;
        idCursor = 0;
        effectCursor = 0;
        pendingEffects = [];
        const tree = Component(props);
        const toRun = pendingEffects;
        pendingEffects = [];
        for (const item of toRun) {
          effects[item.index]?.cleanup?.();
          const cleanup = item.fn();
          effects[item.index] = {
            deps: item.deps,
            cleanup: typeof cleanup === 'function' ? cleanup : undefined,
          };
        }
        return tree;
      },
      flushTimers() {
        const pending = [...timers.entries()];
        timers.clear();
        for (const [, fn] of pending) fn();
      },
      async flushMicrotasks() {
        for (let i = 0; i < 8; i++) await Promise.resolve();
      },
      unmount() {
        for (const item of effects) item?.cleanup?.();
      },
    };
  }

  function textOf(node) {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') {
      return String(node);
    }
    if (Array.isArray(node)) return node.map(textOf).join('');
    if (typeof node === 'object' && node.props) {
      return textOf(node.props.children);
    }
    return '';
  }

  function findAll(node, predicate, out = []) {
    if (node == null || typeof node !== 'object') return out;
    if (Array.isArray(node)) {
      for (const item of node) findAll(item, predicate, out);
      return out;
    }
    if (predicate(node)) out.push(node);
    if (node.props && 'children' in node.props) {
      findAll(node.props.children, predicate, out);
    }
    return out;
  }

  function findButton(tree, label) {
    return findAll(
      tree,
      (node) => node.type === 'button' && textOf(node).trim().includes(label),
    )[0];
  }

  function makeSyntheticEntry(index, overrides = {}) {
    const hash = String(index).padStart(64, 'a');
    return {
      folderId: 'folder-1',
      key: `file-${index}`,
      parentKey: 'root',
      path: `/courses/file-${index}.pdf`,
      name: `file-${index}.pdf`,
      kind: 'file',
      hash,
      extension: 'pdf',
      size: 128,
      modifiedAt: '2026-01-01T00:00:00.000Z',
      missing: false,
      recognizedHash: hash,
      category: 'lecture_slide',
      categorySource: 'rule',
      course: {
        courseName: '星光场与磁性物理',
        courseId: 'magnetism',
        source: 'folder',
      },
      status: 'ready',
      assignmentCount: 0,
      hasAssignment: false,
      assignmentLocations: [],
      source: {
        key: 'src-1',
        folderId: 'folder-1',
        directoryKey: 'dir-1',
        path: '/courses',
        name: 'courses',
      },
      needsReview: true,
      reviewReasons: ['课程来自目录或内容推测，待核对'],
      confidence: 0.7,
      ...overrides,
    };
  }

  void test('whitespace targetCourse in batch review preserves existing and pending courses instead of unlinking', () =>
    fixture(async (ctx) => {
      ctx.write('星光场与磁性材料/课件/lecture.pdf', 'lecture bytes');
      ctx.write('笔记/pending-note.md', 'note bytes');
      ctx.write('unknown.bin', 'bin bytes');
      await ctx.scan();

      const recorded = [];
      const api = {
        browseExplorer: async (query) => ctx.manager.browseExplorer(query),
        setProfileOverrides: async (changes) => {
          recorded.push(changes);
          return ctx.manager.setProfileOverrides(changes);
        },
      };
      const harness = createReviewHarness('KnowledgeReviewPanel');
      const props = {
        api,
        courses: [{ id: 'magnetism', name: '星光场与磁性物理' }],
        revision: 0,
        onChanged() {},
        onClose() {},
      };
      try {
        harness.render(props);
        harness.flushTimers();
        await harness.flushMicrotasks();
        let tree = harness.render(props);

        findButton(tree, '选择本页').props.onClick();
        tree = harness.render(props);

        const courseInput = findAll(
          tree,
          (node) => node.props?.['aria-label'] === '批量目标课程',
        )[0];
        courseInput.props.onChange({ target: { value: '   ' } });
        tree = harness.render(props);

        findButton(tree, '预览批量确认').props.onClick();
        tree = harness.render(props);

        const preview = findAll(
          tree,
          (node) => node.props?.['aria-label'] === '批量核对确认预览',
        )[0];
        assert(preview, 'batch preview should be visible');
        const previewText = textOf(preview);
        assert(
          !previewText.includes('明确不关联'),
          `whitespace targetCourse must not display unlink: ${previewText}`,
        );
        assert(
          previewText.includes('目标课程：星光场与磁性物理'),
          `existing course should be preserved in preview: ${previewText}`,
        );
        assert(
          previewText.includes('目标课程：保持待确认'),
          `pending course should remain pending in preview: ${previewText}`,
        );
        assert(
          previewText.includes('（本次不写入）'),
          `unresolved entry should stay no-op in preview: ${previewText}`,
        );

        findButton(tree, '确认保存所选资料').props.onClick();
        await harness.flushMicrotasks();

        assert.equal(recorded.length, 1);
        const lectureBefore = ctx.browse({ query: 'lecture.pdf' }).entries[0];
        const noteBefore = ctx.browse({ query: 'pending-note.md' }).entries[0];
        const unknownBefore = ctx.browse({ query: 'unknown.bin' }).entries[0];

        const lectureChange = recorded[0].find(
          (item) => item.fileHash === lectureBefore.hash,
        );
        const noteChange = recorded[0].find(
          (item) => item.fileHash === noteBefore.hash,
        );
        const unknownChange = recorded[0].find(
          (item) => item.fileHash === unknownBefore.hash,
        );

        assert.equal(lectureChange?.value.courseName, '星光场与磁性物理');
        assert.equal(noteChange?.value.courseName, null);
        assert.equal(unknownChange, undefined);

        assert.equal(lectureBefore.course.courseName, '星光场与磁性物理');
        assert.equal(lectureBefore.needsReview, false);
        assert.equal(noteBefore.course.courseName, null);
        assert.notEqual(noteBefore.course.source, 'user');
        assert.equal(noteBefore.needsReview, true);
        assert.equal(
          ctx.manager.getDocumentProfile(unknownBefore.hash).override,
          null,
        );
      } finally {
        harness.unmount();
      }
    }));

  void test('opening inline review editor disables pagination and off-page refresh reconciles editing without locking controls', async () => {
    const allEntries = Array.from({ length: 30 }, (_, index) =>
      makeSyntheticEntry(index),
    );
    let currentEntries = allEntries;
    const offsetsSeen = [];
    const api = {
      browseExplorer: async (query) => {
        offsetsSeen.push(query.offset ?? 0);
        const start = query.offset ?? 0;
        return {
          entries: currentEntries.slice(start, start + (query.limit ?? 25)),
          total: currentEntries.length,
          groups: [],
          reviewCount: currentEntries.length,
          summary: {
            files: currentEntries.length,
            types: {},
            recognized: currentEntries.length,
            pending: 0,
            failed: 0,
            unsupported: 0,
            missing: 0,
          },
          recognition: { running: false, processed: 0, total: 0 },
        };
      },
    };

    const harness = createReviewHarness('KnowledgeReviewPanel');
    let props = {
      api,
      courses: [{ id: 'magnetism', name: '星光场与磁性物理' }],
      revision: 0,
      onChanged() {},
      onClose() {},
    };
    try {
      harness.render(props);
      harness.flushTimers();
      await harness.flushMicrotasks();
      let tree = harness.render(props);

      assert.equal(findButton(tree, '下一页').props.disabled, false);
      const editButtons = findAll(
        tree,
        (node) => node.type === 'button' && textOf(node).trim() === '核对',
      );
      editButtons[0].props.onClick();
      tree = harness.render(props);

      assert.equal(
        findAll(
          tree,
          (node) => node.type === harness.reviewModule.KnowledgeReviewEditor,
        ).length,
        1,
        'inline editor should be mounted for edited entry',
      );
      const fieldsetsWhileEditing = findAll(
        tree,
        (node) => node.type === 'fieldset',
      );
      assert.equal(fieldsetsWhileEditing.length, 2);
      assert(fieldsetsWhileEditing.every((node) => node.props.disabled));
      assert.equal(
        findButton(tree, '上一页').props.disabled,
        true,
        'previous page button must be disabled while editing',
      );
      assert.equal(
        findButton(tree, '下一页').props.disabled,
        true,
        'next page button must be disabled while editing',
      );

      // Even if a click handler runs while editing, offset must not advance.
      findButton(tree, '下一页').props.onClick();
      harness.render(props);
      harness.flushTimers();
      await harness.flushMicrotasks();
      assert(
        !offsetsSeen.includes(25),
        'pagination click while editing must not load page 2',
      );

      // Background refresh still containing entry #0 preserves open editor.
      props = { ...props, revision: 1 };
      harness.render(props);
      harness.flushTimers();
      await harness.flushMicrotasks();
      tree = harness.render(props);
      assert.equal(
        findAll(
          tree,
          (node) => node.type === harness.reviewModule.KnowledgeReviewEditor,
        ).length,
        1,
        'editor should remain open when edited entry is still on current page',
      );

      // Background refresh drops entry #0 (resolved elsewhere / moved off-page).
      currentEntries = allEntries.slice(1);
      props = { ...props, revision: 2 };
      harness.render(props);
      harness.flushTimers();
      await harness.flushMicrotasks();
      tree = harness.render(props);

      assert.equal(
        findAll(
          tree,
          (node) => node.type === harness.reviewModule.KnowledgeReviewEditor,
        ).length,
        0,
        'editor should unmount once edited entry leaves page',
      );
      const fieldsetsAfterRefresh = findAll(
        tree,
        (node) => node.type === 'fieldset',
      );
      assert.equal(fieldsetsAfterRefresh.length, 2);
      assert(
        fieldsetsAfterRefresh.every((node) => !node.props.disabled),
        'filters and batch controls must unlock when edited entry leaves current page',
      );
      assert.equal(
        findButton(tree, '下一页').props.disabled,
        false,
        'pagination must unlock when edited entry leaves current page',
      );
    } finally {
      harness.unmount();
    }
  });

  void test('rapid double-click submit in batch preview and single editor fires only one override write', async () => {
    const entries = [makeSyntheticEntry(1), makeSyntheticEntry(2)];
    let batchCalls = 0;
    let resolveBatch;
    let rejectBatch;
    const panelApi = {
      browseExplorer: async () => ({
        entries,
        total: entries.length,
        groups: [],
        reviewCount: entries.length,
        summary: {
          files: entries.length,
          types: {},
          recognized: entries.length,
          pending: 0,
          failed: 0,
          unsupported: 0,
          missing: 0,
        },
        recognition: { running: false, processed: 0, total: 0 },
      }),
      setProfileOverrides: () => {
        batchCalls++;
        return new Promise((resolve, reject) => {
          resolveBatch = resolve;
          rejectBatch = reject;
        });
      },
    };
    const panelHarness = createReviewHarness('KnowledgeReviewPanel');
    const panelProps = {
      api: panelApi,
      courses: [{ id: 'magnetism', name: '星光场与磁性物理' }],
      revision: 0,
      onChanged() {},
      onClose() {},
    };
    try {
      panelHarness.render(panelProps);
      panelHarness.flushTimers();
      await panelHarness.flushMicrotasks();
      let tree = panelHarness.render(panelProps);

      findButton(tree, '选择本页').props.onClick();
      tree = panelHarness.render(panelProps);
      findButton(tree, '预览批量确认').props.onClick();
      tree = panelHarness.render(panelProps);

      const confirmButton = findButton(tree, '确认保存所选资料');
      // Double-click synchronously before React re-renders with busy=true.
      confirmButton.props.onClick();
      confirmButton.props.onClick();
      assert.equal(
        batchCalls,
        1,
        'double-clicking batch confirmation must issue only one setProfileOverrides call',
      );

      // Lock releases after rejection so retry works.
      rejectBatch(new Error('network fail'));
      await panelHarness.flushMicrotasks();
      tree = panelHarness.render(panelProps);
      findButton(tree, '确认保存所选资料').props.onClick();
      assert.equal(batchCalls, 2);
      resolveBatch({ updated: 2 });
      await panelHarness.flushMicrotasks();
    } finally {
      panelHarness.unmount();
    }

    let singleCalls = 0;
    let savedCount = 0;
    let resolveSingle;
    let rejectSingle;
    const editorApi = {
      setProfileOverride: () => {
        singleCalls++;
        return new Promise((resolve, reject) => {
          resolveSingle = resolve;
          rejectSingle = reject;
        });
      },
    };
    const editorHarness = createReviewHarness('KnowledgeReviewEditor');
    const editorProps = {
      entry: entries[0],
      api: editorApi,
      courses: [{ id: 'magnetism', name: '星光场与磁性物理' }],
      onSaved() {
        savedCount++;
      },
      onClose() {},
    };
    try {
      let tree = editorHarness.render(editorProps);
      const form = findAll(tree, (node) => node.type === 'form')[0];
      const event = { preventDefault() {} };
      // Double-submit synchronously before React re-renders with busy=true.
      form.props.onSubmit(event);
      form.props.onSubmit(event);
      assert.equal(
        singleCalls,
        1,
        'double-submitting single editor must issue only one setProfileOverride call',
      );

      rejectSingle(new Error('save fail'));
      await editorHarness.flushMicrotasks();
      tree = editorHarness.render(editorProps);
      findAll(tree, (node) => node.type === 'form')[0].props.onSubmit(event);
      assert.equal(singleCalls, 2);
      resolveSingle({
        category: 'lecture_slide',
        courseName: '星光场与磁性物理',
      });
      await editorHarness.flushMicrotasks();
      assert.equal(savedCount, 1);
    } finally {
      editorHarness.unmount();
    }
  });

  void test('review-batch-helper handles whitespace trimming, unlinked overrides, and editing reconciliation', () => {
    const helperFile = path.resolve(
      __dirname,
      '../modules/knowledge/components/review-batch-helper.ts',
    );
    const loaded = { exports: {} };
    const code = ts.transpileModule(fs.readFileSync(helperFile, 'utf8'), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText;
    vm.runInThisContext(
      '(function(exports, require, module) {\n' + code + '\n})',
      {
        filename: helperFile,
      },
    )(loaded.exports, require, loaded);
    const { buildBatchReviewPreview, reconcileEditingEntry } = loaded.exports;

    const existing = makeSyntheticEntry(1);
    const pendingCourse = makeSyntheticEntry(2, {
      category: 'note',
      course: { courseName: null, courseId: null, source: 'none' },
    });
    const userUnlinked = makeSyntheticEntry(3, {
      category: 'other',
      categorySource: 'rule',
      course: { courseName: null, courseId: null, source: 'user' },
    });
    const unresolved = makeSyntheticEntry(4, {
      category: 'other',
      categorySource: 'rule',
      course: { courseName: null, courseId: null, source: 'none' },
    });
    const noHash = makeSyntheticEntry(5, { hash: null });

    const whitespaceRows = buildBatchReviewPreview(
      [existing, pendingCourse, userUnlinked, unresolved, noHash],
      { targetCategory: '   ', targetCourse: '  \t  ', targetUnlinked: false },
    );
    assert.deepEqual(whitespaceRows[0].change, {
      fileHash: existing.hash,
      value: { category: 'lecture_slide', courseName: '星光场与磁性物理' },
    });
    assert.deepEqual(whitespaceRows[1].change, {
      fileHash: pendingCourse.hash,
      value: { category: 'note', courseName: null },
    });
    assert.deepEqual(whitespaceRows[2].change, {
      fileHash: userUnlinked.hash,
      value: { category: null, courseName: '' },
    });
    assert.equal(whitespaceRows[3].change, null);
    assert.equal(whitespaceRows[4].change, null);

    const paddedRows = buildBatchReviewPreview([pendingCourse, unresolved], {
      targetCategory: '',
      targetCourse: '  量子力学  ',
      targetUnlinked: false,
    });
    assert.equal(paddedRows[0].change?.value.courseName, '量子力学');
    assert.equal(paddedRows[1].change?.value.courseName, '量子力学');

    const unlinkedRows = buildBatchReviewPreview([existing, noHash], {
      targetCategory: '',
      targetCourse: '量子力学',
      targetUnlinked: true,
    });
    assert.equal(unlinkedRows[0].change?.value.courseName, '');
    assert.equal(unlinkedRows[1].change, null);

    const updatedExisting = { ...existing, name: 'renamed.pdf' };
    assert.equal(
      reconcileEditingEntry(existing, [pendingCourse, updatedExisting]),
      updatedExisting,
    );
    assert.equal(reconcileEditingEntry(existing, [pendingCourse]), null);
    assert.equal(reconcileEditingEntry(existing, []), null);
    assert.equal(reconcileEditingEntry(existing, null), null);
    assert.equal(reconcileEditingEntry(null, [existing]), null);
    assert.equal(reconcileEditingEntry(noHash, [noHash, existing]), null);
  });

  function loadTsModule(filePath, customRequire) {
    const output = ts.transpileModule(fs.readFileSync(filePath, 'utf8'), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    }).outputText;
    const mod = { exports: {} };
    vm.runInNewContext(
      `(function(exports, require, module, setTimeout, clearTimeout, setInterval, clearInterval){${output}\n})`,
      { console, Promise, Object, Array, Map, Set, Error, Date, Math, Number, String, Boolean },
      { filename: filePath },
    )(
      mod.exports,
      customRequire.require,
      mod,
      customRequire.setTimeout,
      customRequire.clearTimeout,
      customRequire.setInterval,
      customRequire.clearInterval,
    );
    return mod.exports;
  }

  function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  function mountKnowledgeExplorer(api) {
    const slots = [];
    let cursor = 0;
    let pendingEffects = [];
    let dirty = true;
    let tree = null;
    let nextTimerId = 1;
    const timers = new Map();
    const intervals = new Map();
    const Fragment = Symbol('Fragment');
    const jsx = (type, props, key) => ({ type, props: props ?? {}, key });

    const depsChanged = (prev, next) =>
      !prev ||
      !next ||
      prev.length !== next.length ||
      next.some((item, index) => !Object.is(item, prev[index]));

    const hooks = {
      useState(initial) {
        const index = cursor++;
        if (slots.length <= index) {
          slots.push({
            kind: 'state',
            value: typeof initial === 'function' ? initial() : initial,
          });
        }
        const slot = slots[index];
        const setState = (next) => {
          const resolved = typeof next === 'function' ? next(slot.value) : next;
          if (!Object.is(resolved, slot.value)) {
            slot.value = resolved;
            dirty = true;
          }
        };
        return [slot.value, setState];
      },
      useRef(initial) {
        const index = cursor++;
        if (slots.length <= index) {
          slots.push({ kind: 'ref', current: initial });
        }
        return slots[index];
      },
      useEffect(fn, deps) {
        const index = cursor++;
        if (slots.length <= index) {
          slots.push({ kind: 'effect', deps: undefined, cleanup: undefined });
        }
        pendingEffects.push({ index, fn, deps });
      },
    };

    const knowledgeTypes = loadTsModule(
      path.resolve(__dirname, '../modules/knowledge/contracts/knowledge-types.ts'),
      {
        require: (name) => require(name),
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
      },
    );
    const analysisTypes = loadTsModule(
      path.resolve(
        __dirname,
        '../modules/knowledge/contracts/analysis/analysis-types.ts',
      ),
      {
        require: (name) => require(name),
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
      },
    );

    const { KnowledgeExplorer } = loadTsModule(
      path.resolve(
        __dirname,
        '../modules/knowledge/components/KnowledgeExplorer.tsx',
      ),
      {
        require: (name) => {
          if (name === 'react') return hooks;
          if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment };
          if (name === '@/components/ui/button') return { Button: 'button' };
          if (name === '../contracts/knowledge-types') return knowledgeTypes;
          if (name === '../contracts/analysis/analysis-types') return analysisTypes;
          if (name === './KnowledgeSearch') return { KnowledgeSearch: 'KnowledgeSearch' };
          if (name === './KnowledgeDocumentProfile')
            return { KnowledgeDocumentProfile: 'KnowledgeDocumentProfile' };
          if (name === './KnowledgeAssignmentSections')
            return { KnowledgeAssignmentSections: 'KnowledgeAssignmentSections' };
          if (name === './knowledge-icons')
            return {
              KnowledgeFileIcon: 'KnowledgeFileIcon',
              KnowledgeCategoryIcon: 'KnowledgeCategoryIcon',
            };
          if (name === './KnowledgeFolderTree')
            return { KnowledgeFolderTree: 'KnowledgeFolderTree' };
          if (name === './KnowledgeReview')
            return {
              KnowledgeReviewEditor: 'KnowledgeReviewEditor',
              KnowledgeReviewPanel: 'KnowledgeReviewPanel',
            };
          if (name === './KnowledgeLibraryAudit')
            return { KnowledgeLibraryAudit: 'KnowledgeLibraryAudit' };
          throw new Error(`Unexpected import in KnowledgeExplorer test: ${name}`);
        },
        setTimeout: (fn) => {
          const id = nextTimerId++;
          timers.set(id, fn);
          return id;
        },
        clearTimeout: (id) => {
          timers.delete(id);
        },
        setInterval: (fn) => {
          const id = nextTimerId++;
          intervals.set(id, fn);
          return id;
        },
        clearInterval: (id) => {
          intervals.delete(id);
        },
      },
    );

    function renderOnce() {
      dirty = false;
      cursor = 0;
      pendingEffects = [];
      tree = KnowledgeExplorer({ api });
      const effects = pendingEffects;
      for (const effect of effects) {
        const slot = slots[effect.index];
        if (depsChanged(slot.deps, effect.deps)) {
          if (typeof slot.cleanup === 'function') slot.cleanup();
          slot.cleanup = effect.fn();
          slot.deps = effect.deps;
        }
      }
    }

    async function settle() {
      for (let step = 0; step < 30; step++) {
        while (dirty) renderOnce();
        await new Promise((resolve) => setImmediate(resolve));
        if (!dirty) return;
      }
      throw new Error('KnowledgeExplorer UI harness did not settle');
    }

    async function runTimers() {
      const queued = [...timers.entries()];
      timers.clear();
      for (const [, fn] of queued) fn();
      await settle();
    }

    function collect(node, predicate, out = []) {
      if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') {
        return out;
      }
      if (Array.isArray(node)) {
        for (const item of node) collect(item, predicate, out);
        return out;
      }
      if (predicate(node)) out.push(node);
      if (node.props && 'children' in node.props) {
        collect(node.props.children, predicate, out);
      }
      return out;
    }

    function textOf(node) {
      if (node == null || typeof node === 'boolean') return '';
      if (typeof node === 'string' || typeof node === 'number') return String(node);
      if (Array.isArray(node)) return node.map(textOf).join('');
      if (node.props && 'children' in node.props) return textOf(node.props.children);
      return '';
    }

    function findAll(predicate) {
      return collect(tree, predicate);
    }

    function find(predicate) {
      return findAll(predicate)[0] ?? null;
    }

    function button(label) {
      const match = find(
        (node) =>
          node.type === 'button' &&
          (label instanceof RegExp
            ? label.test(textOf(node).trim())
            : textOf(node).trim() === label),
      );
      assert(match, `Expected button matching ${label}`);
      return match;
    }

    async function click(label) {
      const target = typeof label === 'object' && label && 'props' in label ? label : button(label);
      assert(!target.props.disabled, `Button "${textOf(target).trim()}" is disabled`);
      target.props.onClick();
      await settle();
    }

    function booleanFlags() {
      const flags = {};
      slots.forEach((slot, index) => {
        if (slot.kind !== 'state') return;
        if (typeof slot.value === 'boolean') {
          flags[`slot:${index}`] = slot.value;
        } else if (slot.value && typeof slot.value === 'object' && !Array.isArray(slot.value)) {
          for (const [key, value] of Object.entries(slot.value)) {
            if (typeof value === 'boolean') flags[`slot:${index}.${key}`] = value;
          }
        }
      });
      return flags;
    }

    function unmount() {
      timers.clear();
      intervals.clear();
      for (const slot of slots) {
        if (slot.kind === 'effect' && typeof slot.cleanup === 'function') {
          slot.cleanup();
          slot.cleanup = undefined;
        }
      }
    }

    return {
      settle,
      runTimers,
      tree: () => tree,
      find,
      findAll,
      textOf,
      button,
      click,
      booleanFlags,
      unmount,
    };
  }

  function createExplorerApi(manager, hooks = {}) {
    const calls = { listExplorerDirectories: [], browseExplorer: [], getExplorerFile: [] };
    const api = {
      listFolders: async () => (hooks.listFolders ? hooks.listFolders() : manager.listFolders()),
      listKnowledgeCourses: async () => manager.listKnowledgeCourses(),
      listExplorerDirectories: async (folderId) => {
        calls.listExplorerDirectories.push(folderId);
        return hooks.listExplorerDirectories
          ? hooks.listExplorerDirectories(folderId)
          : manager.listExplorerDirectories(folderId);
      },
      browseExplorer: async (query) => {
        calls.browseExplorer.push({ ...query });
        return hooks.browseExplorer
          ? hooks.browseExplorer(query)
          : manager.browseExplorer(query);
      },
      getExplorerFile: async (folderId, key) => {
        calls.getExplorerFile.push({ folderId, key });
        return hooks.getExplorerFile
          ? hooks.getExplorerFile(folderId, key)
          : manager.getExplorerFile(folderId, key);
      },
      removeFolder: async (id) => manager.removeFolder(id),
      setFolderEnabled: async (id, enabled) => manager.setFolderEnabled(id, enabled),
      scanFolder: async (id, options) => manager.scanFolder(id, options),
      addFolder: async () => null,
      openExplorerFile: async () => ({ opened: true }),
      openAssignmentSection: async () => ({ opened: true }),
      parseFile: async (hash) => manager.parseFile(hash),
    };
    return { api, calls };
  }

  void test('KnowledgeExplorer resets directory, pagination, selection and review state on folder removal without racing deleted folder', () =>
    fixture(async (ctx) => {
      for (let i = 0; i < 27; i++) ctx.write(`SubA/file-${String(i).padStart(2, '0')}.bin`, `a-${i}`);
      await ctx.scan();
      const folderA = ctx.folder;
      const sourceB = path.join(ctx.root, 'FolderB');
      fs.mkdirSync(path.join(sourceB, 'SubB'), { recursive: true });
      fs.writeFileSync(path.join(sourceB, 'b-root.txt'), 'b root');
      fs.writeFileSync(path.join(sourceB, 'SubB', 'b-nested.txt'), 'b nested');
      const folderB = await ctx.manager.addFolder(sourceB);
      await ctx.manager.scanFolder(folderB.id);

      let pendingListFolders = null;
      const { api, calls } = createExplorerApi(ctx.manager, {
        listFolders: () =>
          pendingListFolders ? pendingListFolders.promise : Promise.resolve(ctx.manager.listFolders()),
      });
      const ui = mountKnowledgeExplorer(api);
      try {
        await ui.settle();
        await ui.runTimers();
        await ui.click('SubA');
        await ui.runTimers();
        assert.match(ui.textOf(ui.tree()), /共 27 项 · 第 1 页/);
        await ui.click('下一页');
        await ui.runTimers();
        assert.match(ui.textOf(ui.tree()), /共 27 项 · 第 2 页/);
        await ui.click('核对');
        assert(ui.find((node) => node.type === 'KnowledgeReviewEditor'));
        assert(ui.find((node) => node.type === 'section' && node.props['aria-label'] === '文件详情'));

        calls.listExplorerDirectories.length = 0;
        calls.browseExplorer.length = 0;
        pendingListFolders = deferred();

        await ui.click('删除索引');
        await ui.runTimers();

        assert.deepEqual(
          calls.listExplorerDirectories.filter((id) => id === folderA.id),
          [],
          'removed folder must not be queried by listExplorerDirectories while listFolders is pending',
        );
        assert.deepEqual(
          calls.browseExplorer.filter((query) => query.folderId === folderA.id),
          [],
          'removed folder must not be queried by browseExplorer while listFolders is pending',
        );
        const treeDuringDelete = ui.find((node) => node.type === 'KnowledgeFolderTree');
        assert(
          treeDuringDelete.props.folders.every((item) => item.id !== folderA.id),
          'deleted folder should be removed from folder tree before listFolders resolves',
        );
        assert.equal(
          ui.find((node) => node.props?.role === 'alert'),
          null,
          'no error alert should appear from racing deleted folder',
        );

        const release = pendingListFolders;
        pendingListFolders = null;
        release.resolve(ctx.manager.listFolders());
        await ui.settle();
        await ui.runTimers();

        const folderTree = ui.find((node) => node.type === 'KnowledgeFolderTree');
        assert.equal(folderTree.props.folderId, folderB.id);
        assert.equal(folderTree.props.directoryKey, '');
        assert.equal(ui.find((node) => node.type === 'KnowledgeReviewEditor'), null);
        assert.equal(
          ui.find((node) => node.type === 'section' && node.props['aria-label'] === '文件详情'),
          null,
        );
        const lastBrowse = calls.browseExplorer.at(-1);
        assert.equal(lastBrowse.folderId, folderB.id);
        assert.equal(lastBrowse.directoryKey, '');
        assert.equal(lastBrowse.offset, 0);
        const rendered = ui.textOf(ui.tree());
        assert.match(rendered, /共 2 项 · 第 1 页/);
        assert.match(rendered, /SubB/);
        assert.match(rendered, /b-root\.txt/);
        assert.doesNotMatch(rendered, /这里没有文件/);
        assert.equal(ui.button('返回上级目录').props.disabled, true);
      } finally {
        ui.unmount();
      }
    }));

  void test('KnowledgeExplorer resets stale subfolder, offset, selection and review state when active folder disappears on refresh', () =>
    fixture(async (ctx) => {
      for (let i = 0; i < 26; i++) ctx.write(`SubA/file-${String(i).padStart(2, '0')}.bin`, `a-${i}`);
      await ctx.scan();
      const folderA = ctx.folder;
      const sourceB = path.join(ctx.root, 'FolderB');
      fs.mkdirSync(sourceB, { recursive: true });
      fs.writeFileSync(path.join(sourceB, 'only-b.txt'), 'b content');
      const folderB = await ctx.manager.addFolder(sourceB);
      await ctx.manager.scanFolder(folderB.id);

      const { api, calls } = createExplorerApi(ctx.manager);
      const ui = mountKnowledgeExplorer(api);
      try {
        await ui.settle();
        await ui.runTimers();
        await ui.click('SubA');
        await ui.runTimers();
        await ui.click('下一页');
        await ui.runTimers();
        await ui.click('核对');
        assert(ui.find((node) => node.type === 'KnowledgeReviewEditor'));

        await ctx.manager.removeFolder(folderA.id);
        calls.browseExplorer.length = 0;
        await ui.click('刷新');
        await ui.runTimers();

        const folderTree = ui.find((node) => node.type === 'KnowledgeFolderTree');
        assert.equal(folderTree.props.folderId, folderB.id);
        assert.equal(folderTree.props.directoryKey, '');
        assert.equal(ui.find((node) => node.type === 'KnowledgeReviewEditor'), null);
        assert.equal(
          ui.find((node) => node.type === 'section' && node.props['aria-label'] === '文件详情'),
          null,
        );
        const lastBrowse = calls.browseExplorer.at(-1);
        assert.equal(lastBrowse.folderId, folderB.id);
        assert.equal(lastBrowse.directoryKey, '');
        assert.equal(lastBrowse.offset, 0);
        const rendered = ui.textOf(ui.tree());
        assert.match(rendered, /only-b\.txt/);
        assert.match(rendered, /共 1 项 · 第 1 页/);
        assert.doesNotMatch(rendered, /这里没有文件/);
      } finally {
        ui.unmount();
      }
    }));

  void test('KnowledgeExplorer clears loading and aria-busy when the last folder is deleted mid-fetch', () =>
    fixture(async (ctx) => {
      ctx.write('a.txt', 'alpha');
      await ctx.scan();
      const folderA = ctx.folder;

      let pendingBrowse = null;
      const { api } = createExplorerApi(ctx.manager, {
        browseExplorer: (query) =>
          pendingBrowse ? pendingBrowse.promise : Promise.resolve(ctx.manager.browseExplorer(query)),
      });
      const ui = mountKnowledgeExplorer(api);
      try {
        await ui.settle();
        pendingBrowse = deferred();
        await ui.runTimers();

        const rootBusy = ui.find(
          (node) => node.type === 'section' && node.props['aria-label'] === '智能文件资源管理器',
        );
        assert.equal(rootBusy.props['aria-busy'], true);

        await ctx.manager.removeFolder(folderA.id);
        await ui.click('刷新');

        const rootAfter = ui.find(
          (node) => node.type === 'section' && node.props['aria-label'] === '智能文件资源管理器',
        );
        assert.equal(
          rootAfter.props['aria-busy'],
          false,
          'aria-busy must clear when folderId empties mid-fetch',
        );

        const release = pendingBrowse;
        pendingBrowse = null;
        release.resolve({
          entries: [],
          total: 0,
          groups: [],
          reviewCount: 0,
          summary: { files: 0, types: {}, recognized: 0, pending: 0, failed: 0, unsupported: 0, missing: 0 },
          recognition: { running: false, processed: 0, total: 0 },
        });
        await ui.settle();
        const rootFinal = ui.find(
          (node) => node.type === 'section' && node.props['aria-label'] === '智能文件资源管理器',
        );
        assert.equal(rootFinal.props['aria-busy'], false);
      } finally {
        ui.unmount();
      }
    }));

  void test('KnowledgeExplorer clears detailLoading when closing detail or emptying folderId mid-fetch', () =>
    fixture(async (ctx) => {
      ctx.write('a.txt', 'alpha');
      ctx.write('b.txt', 'beta');
      await ctx.scan();
      const folderA = ctx.folder;

      const pendingDetails = [];
      const { api } = createExplorerApi(ctx.manager, {
        getExplorerFile: (folderId, key) => {
          const gate = deferred();
          pendingDetails.push({
            gate,
            resolve: () => gate.resolve(ctx.manager.getExplorerFile(folderId, key)),
          });
          return gate.promise;
        },
      });
      const ui = mountKnowledgeExplorer(api);
      try {
        await ui.settle();
        await ui.runTimers();

        const detailButtons = ui.findAll(
          (node) => node.type === 'button' && ui.textOf(node).trim() === '详情',
        );
        assert.equal(detailButtons.length, 2);

        const beforeOpen = ui.booleanFlags();
        await ui.click(detailButtons[0]);
        const afterOpen = ui.booleanFlags();
        const detailLoadingKey = Object.keys(afterOpen).find(
          (key) => afterOpen[key] === true && beforeOpen[key] === false,
        );
        assert(detailLoadingKey, 'detailLoading state should become true on openDetails');
        let detailSection = ui.find(
          (node) => node.type === 'section' && node.props['aria-label'] === '文件详情',
        );
        assert.equal(detailSection.props['aria-busy'], true);

        // Switching to a second file mid-fetch must keep detailLoading true until the second fetch settles.
        await ui.click(detailButtons[1]);
        detailSection = ui.find(
          (node) => node.type === 'section' && node.props['aria-label'] === '文件详情',
        );
        assert.equal(detailSection.props['aria-busy'], true);
        pendingDetails[0].resolve();
        await ui.settle();
        detailSection = ui.find(
          (node) => node.type === 'section' && node.props['aria-label'] === '文件详情',
        );
        assert.equal(detailSection.props['aria-busy'], true);
        pendingDetails[1].resolve();
        await ui.settle();
        detailSection = ui.find(
          (node) => node.type === 'section' && node.props['aria-label'] === '文件详情',
        );
        assert.equal(detailSection.props['aria-busy'], false);

        // Closing detail mid-fetch must clear detailLoading instead of leaking true.
        await ui.click(detailButtons[0]);
        assert.equal(ui.booleanFlags()[detailLoadingKey], true);
        await ui.click('关闭详情');
        assert.equal(
          ui.find((node) => node.type === 'section' && node.props['aria-label'] === '文件详情'),
          null,
        );
        assert.equal(
          ui.booleanFlags()[detailLoadingKey],
          false,
          'detailLoading must clear when closing detail mid-fetch',
        );
        pendingDetails[2].resolve();
        await ui.settle();
        assert.equal(ui.booleanFlags()[detailLoadingKey], false);

        // Emptying folderId mid-fetch must also clear detailLoading and close detail.
        await ui.click(detailButtons[0]);
        assert.equal(ui.booleanFlags()[detailLoadingKey], true);
        await ctx.manager.removeFolder(folderA.id);
        await ui.click('刷新');
        assert.equal(
          ui.find((node) => node.type === 'section' && node.props['aria-label'] === '文件详情'),
          null,
        );
        assert.equal(
          ui.booleanFlags()[detailLoadingKey],
          false,
          'detailLoading must clear when folderId empties mid-fetch',
        );
        pendingDetails[3].gate.resolve(null);
        await ui.settle();
        assert.equal(ui.booleanFlags()[detailLoadingKey], false);
      } finally {
        ui.unmount();
      }
    }));

  const transpiledCache = new Map();
  const repoRoot = path.resolve(__dirname, '..');

  function resolveTsFile(baseDir, specifier) {
    const base = specifier.startsWith('@/')
      ? path.join(repoRoot, specifier.slice(2))
      : path.resolve(baseDir, specifier);
    for (const candidate of [
      base,
      `${base}.ts`,
      `${base}.tsx`,
      path.join(base, 'index.ts'),
      path.join(base, 'index.tsx'),
    ]) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    }
    throw new Error(`Unable to resolve module ${specifier} from ${baseDir}`);
  }

  function transpileFile(filename) {
    if (!transpiledCache.has(filename)) {
      const source = fs.readFileSync(filename, 'utf8');
      transpiledCache.set(
        filename,
        ts.transpileModule(source, {
          compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2022,
            jsx: ts.JsxEmit.ReactJSX,
          },
        }).outputText,
      );
    }
    return transpiledCache.get(filename);
  }

  function createReactHarness() {
    const ELEMENT = Symbol('element');
    const FRAGMENT = Symbol('fragment');
    const jsx = (type, props, key) => ({
      $$typeof: ELEMENT,
      type,
      props: props ?? {},
      key: key === undefined ? null : String(key),
    });

    const instances = new Map();
    let nextInstanceId = 1;
    let currentInstance = null;
    let hookCursor = 0;
    let pendingEffects = [];
    let rootSpec = null;
    let rootTree = null;
    let scheduled = false;

    function cleanupInstance(inst) {
      for (const hook of inst.hooks) {
        if (
          hook &&
          typeof hook === 'object' &&
          typeof hook.cleanup === 'function'
        ) {
          hook.cleanup();
          hook.cleanup = null;
        }
      }
    }

    function scheduleRender() {
      if (scheduled || !rootSpec) return;
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        renderNow();
      });
    }

    function reconcile(node, pathPrefix, visited) {
      if (
        node === null ||
        node === undefined ||
        typeof node === 'boolean' ||
        typeof node === 'string' ||
        typeof node === 'number'
      ) {
        return node;
      }
      if (Array.isArray(node)) {
        return node.map((child, index) => {
          const segment =
            child && child.$$typeof === ELEMENT && child.key !== null
              ? `k:${child.key}`
              : `i:${index}`;
          return reconcile(child, `${pathPrefix}/${segment}`, visited);
        });
      }
      if (node.$$typeof !== ELEMENT) return node;
      const elPath =
        node.key !== null && !pathPrefix.endsWith(`/k:${node.key}`)
          ? `${pathPrefix}/k:${node.key}`
          : pathPrefix;
      if (node.type === FRAGMENT) {
        return {
          $$typeof: ELEMENT,
          type: FRAGMENT,
          key: node.key,
          props: {
            ...node.props,
            children: reconcile(node.props.children, `${elPath}/f`, visited),
          },
        };
      }
      if (typeof node.type === 'function') {
        let inst = instances.get(elPath);
        if (!inst || inst.type !== node.type) {
          if (inst) cleanupInstance(inst);
          inst = { id: nextInstanceId++, type: node.type, hooks: [] };
          instances.set(elPath, inst);
        }
        visited.add(elPath);
        const prevInst = currentInstance;
        const prevCursor = hookCursor;
        currentInstance = inst;
        hookCursor = 0;
        let rendered;
        try {
          rendered = node.type(node.props);
        } finally {
          currentInstance = prevInst;
          hookCursor = prevCursor;
        }
        return {
          $$typeof: ELEMENT,
          type: node.type,
          key: node.key,
          props: node.props,
          rendered: reconcile(rendered, `${elPath}/r`, visited),
        };
      }
      return {
        $$typeof: ELEMENT,
        type: node.type,
        key: node.key,
        props: {
          ...node.props,
          children: reconcile(
            node.props.children,
            `${elPath}/${String(node.type)}`,
            visited,
          ),
        },
      };
    }

    function renderNow() {
      if (!rootSpec) return null;
      const visited = new Set();
      pendingEffects = [];
      rootTree = reconcile(
        jsx(rootSpec.Component, rootSpec.props),
        'root',
        visited,
      );
      for (const [key, inst] of instances.entries()) {
        if (!visited.has(key)) {
          cleanupInstance(inst);
          instances.delete(key);
        }
      }
      const activeInstances = new Set(instances.values());
      const effects = pendingEffects;
      pendingEffects = [];
      for (const { inst, entry } of effects) {
        if (!activeInstances.has(inst)) continue;
        if (typeof entry.cleanup === 'function') entry.cleanup();
        const cleanup = entry.fn();
        entry.cleanup = typeof cleanup === 'function' ? cleanup : null;
      }
      return rootTree;
    }

    const reactStub = {
      Fragment: FRAGMENT,
      useState(initial) {
        const inst = currentInstance;
        const idx = hookCursor++;
        if (idx >= inst.hooks.length) {
          inst.hooks.push(typeof initial === 'function' ? initial() : initial);
        }
        const setState = (next) => {
          const prev = inst.hooks[idx];
          const resolved = typeof next === 'function' ? next(prev) : next;
          if (!Object.is(prev, resolved)) {
            inst.hooks[idx] = resolved;
            scheduleRender();
          }
        };
        return [inst.hooks[idx], setState];
      },
      useRef(initial) {
        const inst = currentInstance;
        const idx = hookCursor++;
        if (idx >= inst.hooks.length) {
          inst.hooks.push({ current: initial });
        }
        return inst.hooks[idx];
      },
      useId() {
        const inst = currentInstance;
        const idx = hookCursor++;
        if (idx >= inst.hooks.length) {
          inst.hooks.push(`:r${inst.id}-${idx}:`);
        }
        return inst.hooks[idx];
      },
      useEffect(fn, deps) {
        const inst = currentInstance;
        const idx = hookCursor++;
        const prev = inst.hooks[idx];
        const changed =
          !prev ||
          !deps ||
          !prev.deps ||
          deps.length !== prev.deps.length ||
          deps.some((value, i) => !Object.is(value, prev.deps[i]));
        if (changed) {
          const entry = { fn, deps, cleanup: prev?.cleanup ?? null };
          inst.hooks[idx] = entry;
          pendingEffects.push({ inst, entry });
        }
      },
      useMemo(fn, deps) {
        const inst = currentInstance;
        const idx = hookCursor++;
        const prev = inst.hooks[idx];
        const changed =
          !prev ||
          !deps ||
          !prev.deps ||
          deps.length !== prev.deps.length ||
          deps.some((value, i) => !Object.is(value, prev.deps[i]));
        if (changed) {
          inst.hooks[idx] = { value: fn(), deps };
        }
        return inst.hooks[idx].value;
      },
      useCallback(fn, deps) {
        return reactStub.useMemo(() => fn, deps);
      },
    };

    const jsxRuntimeStub = { jsx, jsxs: jsx, Fragment: FRAGMENT };
    const buttonStub = {
      Button: ({ children, ...props }) => jsx('button', { ...props, children }),
    };
    const lucideStub = new Proxy(
      {},
      {
        get(_target, name) {
          return (props) => jsx('svg', { 'data-icon': String(name), ...props });
        },
      },
    );

    const loadedModules = new Map();
    function loadTs(relPath) {
      const filename = path.isAbsolute(relPath)
        ? relPath
        : path.join(repoRoot, relPath);
      if (loadedModules.has(filename))
        return loadedModules.get(filename).exports;
      const mod = { exports: {} };
      loadedModules.set(filename, mod);
      const code = transpileFile(filename);
      vm.runInThisContext(
        `(function(exports, require, module) {\n${code}\n})`,
        {
          filename,
        },
      )(
        mod.exports,
        (specifier) => {
          if (specifier === 'react') return reactStub;
          if (specifier === 'react/jsx-runtime') return jsxRuntimeStub;
          if (specifier === '@/components/ui/button') return buttonStub;
          if (specifier === 'lucide-react') return lucideStub;
          if (specifier.startsWith('.') || specifier.startsWith('@/')) {
            return loadTs(resolveTsFile(path.dirname(filename), specifier));
          }
          return require(specifier);
        },
        mod,
      );
      return mod.exports;
    }

    function findAll(node, predicate, results = []) {
      if (node === null || node === undefined || typeof node !== 'object') {
        return results;
      }
      if (Array.isArray(node)) {
        for (const item of node) findAll(item, predicate, results);
        return results;
      }
      if (node.$$typeof === ELEMENT) {
        if (predicate(node)) results.push(node);
        if ('rendered' in node) findAll(node.rendered, predicate, results);
        if (node.props && 'children' in node.props) {
          findAll(node.props.children, predicate, results);
        }
      }
      return results;
    }

    function textOf(node) {
      if (node === null || node === undefined || typeof node === 'boolean') {
        return '';
      }
      if (typeof node === 'string' || typeof node === 'number') {
        return String(node);
      }
      if (Array.isArray(node)) return node.map(textOf).join('');
      if (node.$$typeof === ELEMENT) {
        if ('rendered' in node) return textOf(node.rendered);
        return textOf(node.props?.children);
      }
      return '';
    }

    async function flush(delayMs = 0) {
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
      for (let i = 0; i < 8; i += 1) {
        await new Promise((resolve) => setImmediate(resolve));
        if (scheduled) {
          scheduled = false;
          renderNow();
        }
      }
      return rootTree;
    }

    return {
      loadTs,
      mount(Component, props) {
        rootSpec = { Component, props };
        return renderNow();
      },
      update(props) {
        rootSpec = { ...rootSpec, props };
        return renderNow();
      },
      unmount() {
        for (const inst of instances.values()) cleanupInstance(inst);
        instances.clear();
        rootSpec = null;
        rootTree = null;
      },
      get tree() {
        return rootTree;
      },
      findAll,
      textOf,
      flush,
    };
  }

  void test('KnowledgeFolderTree isolates shared-source selection by (course, sourceKey, category) and sets aria-current', () =>
    fixture(async (ctx) => {
      ctx.write('公共资料/课件/physics.pdf', 'physics');
      ctx.write('公共资料/课件/math.pdf', 'math');
      await ctx.scan();
      const entries = ctx.browse({ query: '.pdf' }).entries;
      const physics = entries.find((entry) => entry.name === 'physics.pdf');
      const math = entries.find((entry) => entry.name === 'math.pdf');
      await ctx.manager.setProfileOverride(physics.hash, {
        category: 'lecture_slide',
        courseName: '星光场与磁性物理',
      });
      await ctx.manager.setProfileOverride(math.hash, {
        category: 'lecture_slide',
        courseName: '高等数学',
      });
      const browseResult = ctx.browse();
      const physicsGroup = browseResult.groups.find(
        (group) => group.course === '星光场与磁性物理',
      );
      const mathGroup = browseResult.groups.find(
        (group) => group.course === '高等数学',
      );
      assert(physicsGroup && mathGroup);
      assert.equal(
        physicsGroup.sources[0].source.key,
        mathGroup.sources[0].source.key,
        'both courses must share the exact same physical source key',
      );
      const sharedSourceKey = physicsGroup.sources[0].source.key;
      const directories = ctx.manager.listExplorerDirectories(ctx.folder.id);

      const ui = createReactHarness();
      const { KnowledgeFolderTree } = ui.loadTs(
        'modules/knowledge/components/KnowledgeFolderTree.tsx',
      );
      const baseProps = {
        api: { listExplorerDirectories: async () => directories },
        folders: [ctx.folder],
        folderId: ctx.folder.id,
        directoryKey: '',
        virtual: true,
        course: '星光场与磁性物理',
        sourceKey: '',
        category: '',
        groups: browseResult.groups,
        revision: 0,
        onNavigate: () => {},
        onGroup: () => {},
      };
      try {
        ui.mount(KnowledgeFolderTree, baseProps);
        await ui.flush();

        // Expand both courses and both shared sources so all virtual nodes are rendered.
        for (const label of [
          '展开课程 星光场与磁性物理',
          '展开课程 高等数学',
        ]) {
          const toggle = ui
            .findAll(
              ui.tree,
              (el) => el.type === 'button' && el.props['aria-label'] === label,
            )
            .at(0);
          assert(toggle, `expected toggle button ${label}`);
          toggle.props.onClick();
        }
        await ui.flush();

        const sourceToggles = ui.findAll(
          ui.tree,
          (el) =>
            el.type === 'button' &&
            typeof el.props['aria-label'] === 'string' &&
            el.props['aria-label'].startsWith('展开来源 '),
        );
        assert.equal(sourceToggles.length, 2);
        for (const toggle of sourceToggles) toggle.props.onClick();
        await ui.flush();

        const selectedButtons = () =>
          ui.findAll(
            ui.tree,
            (el) =>
              el.type === 'button' &&
              typeof el.props.className === 'string' &&
              el.props.className.split(/\s+/).includes('selected'),
          );
        const currentButtons = () =>
          ui.findAll(
            ui.tree,
            (el) =>
              el.type === 'button' && el.props['aria-current'] === 'location',
          );
        const courseBranch = (courseName) =>
          ui
            .findAll(
              ui.tree,
              (el) => el.type === 'li' && el.key === `course:${courseName}`,
            )
            .at(0);

        // 1. Course selection
        assert.equal(selectedButtons().length, 1);
        assert.equal(currentButtons().length, 1);
        assert(
          ui.textOf(selectedButtons()[0]).includes('星光场与磁性物理'),
          'selected button must be the active course',
        );
        assert.equal(selectedButtons()[0].props['aria-current'], 'location');

        // 2. Shared source selection: only 星光场与磁性物理's source button may be selected
        ui.update({
          ...baseProps,
          virtual: true,
          course: '星光场与磁性物理',
          sourceKey: sharedSourceKey,
          category: '',
        });
        await ui.flush();
        assert.equal(
          selectedButtons().length,
          1,
          'only one course source button may be .selected when sharing a directory',
        );
        assert.equal(
          currentButtons().length,
          1,
          'active virtual source button must set aria-current="location"',
        );
        assert.equal(
          ui.findAll(
            courseBranch('星光场与磁性物理'),
            (el) =>
              el.type === 'button' && el.props['aria-current'] === 'location',
          ).length,
          1,
        );
        assert.equal(
          ui.findAll(
            courseBranch('高等数学'),
            (el) =>
              el.type === 'button' &&
              (el.props['aria-current'] === 'location' ||
                (typeof el.props.className === 'string' &&
                  el.props.className.split(/\s+/).includes('selected'))),
          ).length,
          0,
          'unrelated course sharing the same sourceKey must not be selected',
        );

        // 3. Shared source + category selection: only 星光场与磁性物理's 课件 button may be selected
        ui.update({
          ...baseProps,
          virtual: true,
          course: '星光场与磁性物理',
          sourceKey: sharedSourceKey,
          category: 'lecture_slide',
        });
        await ui.flush();
        assert.equal(
          selectedButtons().length,
          1,
          'only one course category button may be .selected when sharing a directory',
        );
        assert.equal(
          currentButtons().length,
          1,
          'active virtual category button must set aria-current="location"',
        );
        assert(ui.textOf(selectedButtons()[0]).includes('课件'));
        assert.equal(
          ui.findAll(
            courseBranch('星光场与磁性物理'),
            (el) =>
              el.type === 'button' && el.props['aria-current'] === 'location',
          ).length,
          1,
        );
        assert.equal(
          ui.findAll(
            courseBranch('高等数学'),
            (el) =>
              el.type === 'button' &&
              (el.props['aria-current'] === 'location' ||
                (typeof el.props.className === 'string' &&
                  el.props.className.split(/\s+/).includes('selected'))),
          ).length,
          0,
          'unrelated course sharing sourceKey and category must not be selected',
        );

        // 4. Switching active course to 高等数学 on the exact same sharedSourceKey + category moves selection exclusively
        ui.update({
          ...baseProps,
          virtual: true,
          course: '高等数学',
          sourceKey: sharedSourceKey,
          category: 'lecture_slide',
        });
        await ui.flush();
        assert.equal(selectedButtons().length, 1);
        assert.equal(currentButtons().length, 1);
        assert.equal(
          ui.findAll(
            courseBranch('高等数学'),
            (el) =>
              el.type === 'button' && el.props['aria-current'] === 'location',
          ).length,
          1,
        );
        assert.equal(
          ui.findAll(
            courseBranch('星光场与磁性物理'),
            (el) =>
              el.type === 'button' &&
              (el.props['aria-current'] === 'location' ||
                (typeof el.props.className === 'string' &&
                  el.props.className.split(/\s+/).includes('selected'))),
          ).length,
          0,
        );

        // 5. Course-level button stays unselected when a category filter is set without sourceKey
        ui.update({
          ...baseProps,
          virtual: true,
          course: '星光场与磁性物理',
          sourceKey: '',
          category: 'lecture_slide',
        });
        await ui.flush();
        assert.equal(selectedButtons().length, 0);
        assert.equal(currentButtons().length, 0);

        // 6. Switching back to physical directory view clears virtual selection & aria-current
        ui.update({
          ...baseProps,
          virtual: false,
          course: '',
          sourceKey: '',
          category: '',
        });
        await ui.flush();
        assert.equal(selectedButtons().length, 1);
        assert.equal(currentButtons().length, 1);
        assert.equal(
          ui.findAll(
            courseBranch('星光场与磁性物理'),
            (el) =>
              el.type === 'button' &&
              (el.props['aria-current'] === 'location' ||
                (typeof el.props.className === 'string' &&
                  el.props.className.split(/\s+/).includes('selected'))),
          ).length,
          0,
        );
      } finally {
        ui.unmount();
      }
    }));

  void test('KnowledgeFolderTree navigate() guards malformed parent cycles without infinite looping', async () => {
    const mkDir = (key, parentKey, name) => ({
      folderId: 'folder-cycle',
      key,
      parentKey,
      path: `/synthetic/${name}`,
      name,
      kind: 'directory',
      hash: null,
      extension: '',
      size: 0,
      modifiedAt: '',
      missing: false,
      recognizedHash: null,
    });
    const guardArray = (items) => {
      const guarded = [...items];
      const origFind = Array.prototype.find;
      let calls = 0;
      guarded.find = function (...args) {
        calls += 1;
        if (calls > 50) {
          throw new Error(
            'Infinite parent-traversal cycle detected in KnowledgeFolderTree.navigate()',
          );
        }
        return origFind.apply(this, args);
      };
      return guarded;
    };

    const cases = [
      {
        label: 'two-node cycle',
        nodes: [
          mkDir('root', 'sub-a', 'root-cycle'),
          mkDir('sub-a', 'root', 'sub-a'),
          mkDir('root', '', 'root'),
        ],
        expandLabels: [],
        targetName: 'sub-a',
        expectedKey: 'sub-a',
      },
      {
        label: 'self-referencing parent cycle',
        nodes: [
          mkDir('root', 'root', 'root-self'),
          mkDir('child', 'root', 'child'),
          mkDir('root', '', 'root'),
        ],
        expandLabels: [],
        targetName: 'child',
        expectedKey: 'child',
      },
      {
        label: 'three-node rho cycle',
        nodes: [
          mkDir('root', 'sub-a', 'root-cycle'),
          mkDir('sub-a', 'root', 'sub-a'),
          mkDir('leaf', 'sub-a', 'leaf'),
          mkDir('root', '', 'root'),
        ],
        expandLabels: ['展开 sub-a'],
        targetName: 'leaf',
        expectedKey: 'leaf',
      },
      {
        label: 'valid three-level hierarchy',
        nodes: [
          mkDir('root', '', 'root'),
          mkDir('mid', 'root', 'mid'),
          mkDir('leaf', 'mid', 'leaf'),
        ],
        expandLabels: ['展开 mid'],
        targetName: 'leaf',
        expectedKey: 'leaf',
      },
    ];

    for (const scenario of cases) {
      const ui = createReactHarness();
      const { KnowledgeFolderTree } = ui.loadTs(
        'modules/knowledge/components/KnowledgeFolderTree.tsx',
      );
      const navigated = [];
      const guardedNodes = guardArray(scenario.nodes);
      try {
        ui.mount(KnowledgeFolderTree, {
          api: { listExplorerDirectories: async () => guardedNodes },
          folders: [
            {
              id: 'folder-cycle',
              path: '/synthetic/root',
              enabled: true,
              addedAt: '',
              lastScannedAt: null,
            },
          ],
          folderId: 'folder-cycle',
          directoryKey: '',
          virtual: false,
          course: '',
          sourceKey: '',
          category: '',
          groups: [],
          revision: 0,
          onNavigate: (id, key) => navigated.push({ id, key }),
          onGroup: () => {},
        });
        await ui.flush();

        for (const label of scenario.expandLabels) {
          const toggleBtn = ui
            .findAll(
              ui.tree,
              (el) => el.type === 'button' && el.props['aria-label'] === label,
            )
            .at(0);
          assert(
            toggleBtn,
            `expected expand button ${label} for ${scenario.label}`,
          );
          toggleBtn.props.onClick();
          await ui.flush();
        }

        const targetBtn = ui
          .findAll(
            ui.tree,
            (el) =>
              el.type === 'button' &&
              typeof el.props.className === 'string' &&
              el.props.className.includes('knowledge-directory-select') &&
              ui.textOf(el).trim() === scenario.targetName,
          )
          .at(0);
        assert(targetBtn, `expected button for ${scenario.label}`);
        targetBtn.props.onClick();
        await ui.flush();

        assert.deepEqual(navigated, [
          { id: 'folder-cycle', key: scenario.expectedKey },
        ]);
      } finally {
        ui.unmount();
      }
    }
  });

  void test('KnowledgeDocumentProfile resets local category/course draft state after clearProfileOverride succeeds', async () => {
    const ui = createReactHarness();
    const { KnowledgeDocumentProfile } = ui.loadTs(
      'modules/knowledge/components/KnowledgeDocumentProfile.tsx',
    );
    const { CURRENT_PARSER_VERSION } = ui.loadTs(
      'modules/knowledge/contracts/parser/document-types.ts',
    );

    const makeFile = (override, courseName) => ({
      id: 'file_1',
      hash: 'a'.repeat(64),
      filename: 'lecture.pdf',
      extension: 'pdf',
      path: '/synthetic/lecture.pdf',
      size: 1024,
      modifiedAt: '2026-01-01T00:00:00.000Z',
      locations: [],
      document: {
        id: `document_${'a'.repeat(64)}`,
        fileHash: 'a'.repeat(64),
        parserType: 'pdf',
        parserVersion: CURRENT_PARSER_VERSION,
        status: 'completed',
        title: 'lecture.pdf',
        pageCount: 2,
        errorMessage: null,
        parsedAt: '2026-01-01T00:00:00.000Z',
      },
      profile: {
        category: override?.category ?? 'lecture_slide',
        classificationSource: override ? 'user' : 'ai',
        course: {
          courseName,
          source: override ? 'user' : 'existing',
          match: override ? null : 'exact',
        },
        override,
        analysis: null,
      },
    });

    let shouldFailClear = true;
    const clearedHashes = [];
    const api = {
      clearProfileOverride: async (hash) => {
        if (shouldFailClear) throw new Error('simulated clear failure');
        clearedHashes.push(hash);
      },
      setProfileOverride: async () => {},
      analyzeFile: async () => ({ status: 'completed' }),
    };

    const courses = [
      { id: 'c1', name: '星光场与磁性物理' },
      { id: 'c2', name: '高等数学' },
    ];
    let currentFile = makeFile(
      {
        category: 'note',
        courseName: '旧人工课程',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      '旧人工课程',
    );

    const run = async (operation) => {
      try {
        await operation();
        currentFile = makeFile(null, '星光场与磁性物理');
        ui.update({
          file: currentFile,
          api,
          courses,
          busy: false,
          configured: false,
          run,
        });
      } catch {
        // Simulates KnowledgeExplorer.run catching error without refreshing file.
      }
    };

    try {
      ui.mount(KnowledgeDocumentProfile, {
        file: currentFile,
        api,
        courses,
        busy: false,
        configured: false,
        run,
      });
      await ui.flush();

      const getSelect = () =>
        ui.findAll(ui.tree, (el) => el.type === 'select').at(0);
      const getInput = () =>
        ui.findAll(ui.tree, (el) => el.type === 'input').at(0);
      const getButton = (label) =>
        ui
          .findAll(
            ui.tree,
            (el) => el.type === 'button' && ui.textOf(el).trim() === label,
          )
          .at(0);

      getSelect().props.onChange({ target: { value: 'exam' } });
      getInput().props.onChange({ target: { value: '未保存草稿课程' } });
      await ui.flush();

      assert.equal(getSelect().props.value, 'exam');
      assert.equal(getInput().props.value, '未保存草稿课程');
      assert.equal(getButton('保存资料修正').props.disabled, false);

      // Failed clear must keep the user's unsaved draft intact.
      getButton('清除资料修正').props.onClick();
      await ui.flush();
      assert.equal(getSelect().props.value, 'exam');
      assert.equal(getInput().props.value, '未保存草稿课程');

      // Successful clear must reset local category & course draft state.
      shouldFailClear = false;
      getButton('清除资料修正').props.onClick();
      await ui.flush();

      assert.deepEqual(clearedHashes, ['a'.repeat(64)]);
      assert.equal(
        getSelect().props.value,
        '',
        'category draft must reset to empty string after clearProfileOverride',
      );
      assert.equal(
        getInput().props.value,
        '星光场与磁性物理',
        'course input must fall back to cleared profile course instead of stale draft',
      );
      assert.equal(
        getButton('保存资料修正').props.disabled,
        true,
        'save button must return to disabled after draft reset',
      );
    } finally {
      ui.unmount();
    }
  });

  void test('KnowledgeExplorer keys KnowledgeDocumentProfile by selected.hash so rescan hash changes isolate draft state', async () => {
    const ui = createReactHarness();
    const { KnowledgeExplorer } = ui.loadTs(
      'modules/knowledge/components/KnowledgeExplorer.tsx',
    );
    const { KnowledgeDocumentProfile } = ui.loadTs(
      'modules/knowledge/components/KnowledgeDocumentProfile.tsx',
    );
    const { CURRENT_PARSER_VERSION } = ui.loadTs(
      'modules/knowledge/contracts/parser/document-types.ts',
    );

    const folder = {
      id: 'folder-1',
      path: '/synthetic/lib',
      enabled: true,
      addedAt: '2026-01-01T00:00:00.000Z',
      lastScannedAt: '2026-01-01T00:00:00.000Z',
    };
    const rootDir = {
      folderId: folder.id,
      key: '/synthetic/lib',
      parentKey: '',
      path: '/synthetic/lib',
      name: 'lib',
      kind: 'directory',
      hash: null,
      extension: '',
      size: 0,
      modifiedAt: '',
      missing: false,
      recognizedHash: null,
    };
    const hashV1 = '1'.repeat(64);
    const hashV2 = '2'.repeat(64);
    let activeHash = hashV1;
    let activeCourse = '星光场与磁性物理';

    const makeExplorerEntry = () => ({
      folderId: folder.id,
      key: '/synthetic/lib/doc.pdf',
      parentKey: rootDir.key,
      path: '/synthetic/lib/doc.pdf',
      name: 'doc.pdf',
      kind: 'file',
      hash: activeHash,
      extension: 'pdf',
      size: 2048,
      modifiedAt: '2026-01-01T00:00:00.000Z',
      missing: false,
      recognizedHash: activeHash,
      category: 'lecture_slide',
      categorySource: 'ai',
      course: { courseName: activeCourse, source: 'existing', match: 'exact' },
      status: 'ready',
      assignmentCount: 0,
      hasAssignment: false,
      assignmentLocations: [],
      source: {
        key: JSON.stringify([folder.id, rootDir.key]),
        folderId: folder.id,
        directoryKey: rootDir.key,
        path: rootDir.path,
        name: rootDir.name,
      },
      needsReview: false,
      reviewReasons: [],
      confidence: 0.9,
    });

    const makeDetailFile = () => ({
      id: `file_${activeHash}`,
      hash: activeHash,
      filename: 'doc.pdf',
      extension: 'pdf',
      path: '/synthetic/lib/doc.pdf',
      size: 2048,
      modifiedAt: '2026-01-01T00:00:00.000Z',
      locations: [
        {
          sourceFolderId: folder.id,
          path: '/synthetic/lib/doc.pdf',
          filename: 'doc.pdf',
        },
      ],
      document: {
        id: `document_${activeHash}`,
        fileHash: activeHash,
        parserType: 'pdf',
        parserVersion: CURRENT_PARSER_VERSION,
        status: 'completed',
        title: 'doc.pdf',
        pageCount: 1,
        errorMessage: null,
        parsedAt: '2026-01-01T00:00:00.000Z',
      },
      profile: {
        category: 'lecture_slide',
        classificationSource: 'ai',
        course: {
          courseName: activeCourse,
          source: 'existing',
          match: 'exact',
        },
        override: null,
        analysis: null,
      },
    });

    const api = {
      listFolders: async () => [folder],
      listKnowledgeCourses: async () => [
        { id: 'c1', name: '星光场与磁性物理' },
        { id: 'c2', name: '高等数学' },
      ],
      listExplorerDirectories: async () => [rootDir],
      browseExplorer: async () => ({
        entries: [makeExplorerEntry()],
        total: 1,
        groups: [],
        reviewCount: 0,
        summary: {
          files: 1,
          types: { pdf: 1 },
          recognized: 1,
          pending: 0,
          failed: 0,
          unsupported: 0,
          missing: 0,
        },
        recognition: { running: false, processed: 0, total: 0 },
      }),
      getExplorerFile: async () => makeDetailFile(),
      getAssignmentSections: async () => [],
    };

    try {
      ui.mount(KnowledgeExplorer, { api });
      await ui.flush(200);

      const detailBtn = ui
        .findAll(
          ui.tree,
          (el) => el.type === 'button' && ui.textOf(el).trim() === '详情',
        )
        .at(0);
      assert(detailBtn, 'expected 详情 button in explorer table');
      detailBtn.props.onClick();
      await ui.flush();

      const getProfileEl = () =>
        ui.findAll(ui.tree, (el) => el.type === KnowledgeDocumentProfile).at(0);
      const getProfileSection = () =>
        ui
          .findAll(
            ui.tree,
            (el) =>
              el.type === 'section' &&
              el.props.className === 'knowledge-document-profile',
          )
          .at(0);

      const profileBefore = getProfileEl();
      assert(profileBefore, 'expected KnowledgeDocumentProfile to mount');
      assert.equal(
        profileBefore.key,
        hashV1,
        'KnowledgeDocumentProfile must be keyed by selected.hash',
      );

      const selectBefore = ui
        .findAll(getProfileSection(), (el) => el.type === 'select')
        .at(0);
      const inputBefore = ui
        .findAll(getProfileSection(), (el) => el.type === 'input')
        .at(0);
      selectBefore.props.onChange({ target: { value: 'assignment' } });
      inputBefore.props.onChange({ target: { value: '旧哈希未保存草稿' } });
      await ui.flush();

      assert.equal(
        ui.findAll(getProfileSection(), (el) => el.type === 'select').at(0)
          .props.value,
        'assignment',
      );
      assert.equal(
        ui.findAll(getProfileSection(), (el) => el.type === 'input').at(0).props
          .value,
        '旧哈希未保存草稿',
      );

      // Simulate in-place rescan updating file hash while detail panel stays open.
      activeHash = hashV2;
      activeCourse = '高等数学';
      const refreshBtn = ui
        .findAll(
          ui.tree,
          (el) => el.type === 'button' && ui.textOf(el).trim() === '刷新',
        )
        .at(0);
      assert(refreshBtn, 'expected 刷新 button');
      refreshBtn.props.onClick();
      await ui.flush(200);

      const profileAfter = getProfileEl();
      assert(profileAfter, 'expected KnowledgeDocumentProfile after refresh');
      assert.equal(
        profileAfter.key,
        hashV2,
        'KnowledgeDocumentProfile key must update to the new selected.hash',
      );
      assert.equal(
        ui.findAll(getProfileSection(), (el) => el.type === 'select').at(0)
          .props.value,
        '',
        'category draft from previous hash must not leak after rescan',
      );
      assert.equal(
        ui.findAll(getProfileSection(), (el) => el.type === 'input').at(0).props
          .value,
        '高等数学',
        'course draft from previous hash must not leak after rescan',
      );
      const saveBtnAfter = ui
        .findAll(
          getProfileSection(),
          (el) =>
            el.type === 'button' && ui.textOf(el).trim() === '保存资料修正',
        )
        .at(0);
      assert.equal(saveBtnAfter.props.disabled, true);
    } finally {
      ui.unmount();
    }
  });
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
