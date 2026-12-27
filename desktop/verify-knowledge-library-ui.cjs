/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const vm = require('node:vm');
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
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
