const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const KNOWLEDGE_ROOT = path.resolve(__dirname, '../modules/knowledge');
const moduleCache = new Map();

function loadTsModule(filePath) {
  const resolved = path.resolve(filePath);
  if (moduleCache.has(resolved)) return moduleCache.get(resolved);
  const source = fs.readFileSync(resolved, 'utf8');
  const transpiled = ts.transpileModule(source, {
    fileName: resolved,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const exportsObj = {};
  const moduleObj = { exports: exportsObj };
  moduleCache.set(resolved, exportsObj);
  const localRequire = (specifier) => {
    if (specifier.startsWith('.')) {
      const base = path.resolve(path.dirname(resolved), specifier);
      const candidates = [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        path.join(base, 'index.ts'),
      ];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return loadTsModule(candidate);
        }
      }
      throw new Error(`Unable to resolve ${specifier} from ${resolved}`);
    }
    return require(specifier);
  };
  vm.runInThisContext(
    `(function(exports, require, module, __filename, __dirname) {${transpiled}\n})`,
    { filename: resolved },
  )(exportsObj, localRequire, moduleObj, resolved, path.dirname(resolved));
  moduleCache.set(resolved, moduleObj.exports);
  return moduleObj.exports;
}

const auditMod = loadTsModule(path.join(KNOWLEDGE_ROOT, 'library-audit.ts'));
const indexMod = loadTsModule(path.join(KNOWLEDGE_ROOT, 'index.ts'));
const {
  AUDIT_FILE_CAP,
  AUDIT_PAGE_SIZE,
  UNASSIGNED_COURSE_NAME,
  auditKnowledgeLibrary,
  formatAuditBytes,
  formatLibraryCatalogMarkdown,
  isAuditAbortError,
  isStaleParserVersion,
  loadAuditableFiles,
} = auditMod;

const NOW = '2026-12-01T10:00:00.000Z';

function makeLocation(overrides = {}) {
  const filename = overrides.filename ?? 'lecture.pdf';
  const sourceFolderId = overrides.sourceFolderId ?? 'folder-1';
  const filePath = overrides.path ?? `/Users/alice/Desktop/private/${filename}`;
  return {
    path: filePath,
    filename,
    extension: overrides.extension ?? path.extname(filename).slice(1).toLowerCase(),
    size: overrides.size ?? 1024,
    createdAt: overrides.createdAt ?? NOW,
    modifiedAt: overrides.modifiedAt ?? NOW,
    sourceFolderId,
  };
}

function makeFile(overrides = {}) {
  const hash = overrides.hash ?? 'a'.repeat(64);
  const primary = makeLocation({
    filename: overrides.filename ?? 'lecture.pdf',
    extension: overrides.extension,
    size: overrides.size ?? 1024,
    path: overrides.path,
    sourceFolderId: overrides.sourceFolderId,
  });
  const locations = overrides.locations ?? [primary];
  return {
    ...primary,
    id: overrides.id ?? `knowledge_${hash}`,
    hash,
    indexedAt: overrides.indexedAt ?? NOW,
    locations,
    document: overrides.document,
    classification: overrides.classification,
    profile: overrides.profile,
    assignmentSections: overrides.assignmentSections,
  };
}

function makeProfile({
  courseName = null,
  category = null,
  analysisStatus = null,
  courseSource = courseName ? 'existing' : 'none',
  override = null,
} = {}) {
  const analysis = analysisStatus
    ? {
        id: 'analysis-1',
        fileHash: 'a'.repeat(64),
        parserVersion: 'document-parser-v1',
        analysisVersion: 'knowledge-profile-v1',
        status: analysisStatus,
        profile:
          analysisStatus === 'completed'
            ? {
                fileHash: 'a'.repeat(64),
                parserVersion: 'document-parser-v1',
                analysisVersion: 'knowledge-profile-v1',
                analyzedAt: NOW,
                category: category ?? 'other',
                confidence: 0.9,
                courseName,
                subject: null,
                title: 'Doc',
                language: 'zh',
                hasAssignment: false,
                hasSolution: false,
                hasExercises: false,
                assignmentCandidatePages: [],
                evidence: [],
              }
            : null,
        model: 'test-model',
        service: 'test-service',
        returnedModel: null,
        sampledPages: [1],
        sampledCharacters: 100,
        partial: false,
        passes: 1,
        errorCode: null,
        errorMessage: null,
        updatedAt: NOW,
      }
    : null;
  return {
    analysis,
    override,
    category,
    classificationSource: override ? 'user' : analysisStatus === 'completed' ? 'ai' : null,
    course: {
      courseName,
      courseId: courseName ? `course_${courseName}` : null,
      source: courseSource,
    },
  };
}

function makeSection(id, status, sectionType = 'assignment') {
  return {
    id,
    fileHash: 'a'.repeat(64),
    documentId: `document_${'a'.repeat(64)}`,
    sourceParserVersion: 'document-parser-v1',
    detectorVersion: 'assignment-sections-v1',
    sectionType,
    pageStart: 1,
    pageEnd: 2,
    locator: { version: 1, ranges: [] },
    confidence: 0.95,
    evidence: [],
    detectionMethod: 'deterministic',
    status,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

void test('public module index exports auditKnowledgeLibrary and formatLibraryCatalogMarkdown', () => {
  assert.equal(typeof indexMod.auditKnowledgeLibrary, 'function');
  assert.equal(typeof indexMod.formatLibraryCatalogMarkdown, 'function');
  assert.equal(typeof indexMod.loadAuditableFiles, 'function');
});

void test('empty library returns zeroed audit metrics without NaN and clean Markdown placeholder', () => {
  const report = auditKnowledgeLibrary([]);
  assert.deepEqual(report, {
    uniqueFileCount: 0,
    totalLocationCount: 0,
    totalUniqueBytes: 0,
    duplicateGroups: [],
    totalReclaimableBytes: 0,
    staleParserCount: 0,
    byCourse: [],
  });

  const md = formatLibraryCatalogMarkdown([]);
  assert.match(md, /^# 资料库目录/m);
  assert.match(md, /为空/);
});

void test('duplicate deduplication, reclaimable-byte math, descending sort, and non-mutation', () => {
  const locA1 = makeLocation({
    filename: 'large.pdf',
    path: '/Users/alice/A/large.pdf',
    size: 5000,
    sourceFolderId: 'f1',
  });
  const locA2 = makeLocation({
    filename: 'large-copy.pdf',
    path: '/Users/alice/B/large-copy.pdf',
    size: 5000,
    sourceFolderId: 'f2',
  });
  const locA3 = makeLocation({
    filename: 'large-copy2.pdf',
    path: '/Users/alice/C/large-copy2.pdf',
    size: 5000,
    sourceFolderId: 'f3',
  });
  const locB1 = makeLocation({
    filename: 'huge-pair.pdf',
    path: '/Users/alice/A/huge-pair.pdf',
    size: 12000,
    sourceFolderId: 'f1',
  });
  const locB2 = makeLocation({
    filename: 'huge-pair-dup.pdf',
    path: '/Users/alice/B/huge-pair-dup.pdf',
    size: 12000,
    sourceFolderId: 'f2',
  });
  const locC1 = makeLocation({
    filename: 'small.txt',
    path: '/Users/alice/A/small.txt',
    size: 300,
    sourceFolderId: 'f1',
  });
  const locC2 = makeLocation({
    filename: 'small-dup.txt',
    path: '/Users/alice/B/small-dup.txt',
    size: 300,
    sourceFolderId: 'f2',
  });
  const locUnique = makeLocation({
    filename: 'unique.md',
    path: '/Users/alice/A/unique.md',
    size: 700,
    sourceFolderId: 'f1',
  });

  // Pass duplicate hash records (split locations + duplicate location) to verify hash & location dedupe.
  const input = [
    makeFile({ hash: 'h-small', filename: 'small.txt', size: 300, locations: [locC1, locC2] }),
    makeFile({ hash: 'h-large', filename: 'large.pdf', size: 5000, locations: [locA1, locA2] }),
    makeFile({ hash: 'h-large', filename: 'large.pdf', size: 5000, locations: [locA2, locA3] }),
    makeFile({ hash: 'h-huge', filename: 'huge-pair.pdf', size: 12000, locations: [locB1, locB2] }),
    makeFile({ hash: 'h-unique', filename: 'unique.md', size: 700, locations: [locUnique] }),
  ];
  const snapshotBefore = JSON.stringify(input);

  const report = auditKnowledgeLibrary(input);

  assert.equal(JSON.stringify(input), snapshotBefore, 'auditKnowledgeLibrary must not mutate inputs');
  assert.equal(report.uniqueFileCount, 4);
  assert.equal(report.totalLocationCount, 8); // 2 + 3 + 2 + 1
  assert.equal(report.totalUniqueBytes, 300 + 5000 + 12000 + 700);
  // Reclaimable: huge-pair = 12000*(2-1)=12000, large = 5000*(3-1)=10000, small = 300*(2-1)=300
  assert.equal(report.totalReclaimableBytes, 22300);
  assert.deepEqual(
    report.duplicateGroups.map((g) => ({
      hash: g.hash,
      locationCount: g.locationCount,
      reclaimableBytes: g.reclaimableBytes,
    })),
    [
      { hash: 'h-huge', locationCount: 2, reclaimableBytes: 12000 },
      { hash: 'h-large', locationCount: 3, reclaimableBytes: 10000 },
      { hash: 'h-small', locationCount: 2, reclaimableBytes: 300 },
    ],
  );
  assert.equal(report.duplicateGroups[1].locations.length, 3);
});

void test('multi-state course readiness ratios, stale parser detection, and 未归类资料 sorted last', () => {
  const files = [
    // Course: 半导体物理 (5 files: 2 ready, 1 stale, 1 failed, 1 processing -> readinessRatio = 2/5 = 0.4)
    makeFile({
      hash: 's1',
      filename: 'ch1.pdf',
      document: {
        fileHash: 's1',
        title: 'ch1',
        parserType: 'pdf',
        status: 'completed',
        pageCount: 12,
        parserVersion: 'document-parser-v2',
        errorCode: null,
        errorMessage: null,
      },
      profile: makeProfile({ courseName: '半导体物理', category: 'lecture_slide', analysisStatus: 'completed' }),
      assignmentSections: [
        makeSection('sec-1', 'confirmed', 'assignment'),
        makeSection('sec-2', 'confirmed', 'exercise'),
        makeSection('sec-3', 'confirmed', 'solution'), // solution is not counted as assignment
        makeSection('sec-4', 'candidate', 'assignment'),
        makeSection('sec-5', 'invalid', 'assignment'),
      ],
    }),
    makeFile({
      hash: 's2',
      filename: 'ch2.pdf',
      document: {
        fileHash: 's2',
        title: 'ch2',
        parserType: 'pdf',
        status: 'completed',
        pageCount: 8,
        parserVersion: 'document-parser-v2',
        errorCode: null,
        errorMessage: null,
      },
      profile: makeProfile({ courseName: '半导体物理', category: 'note', analysisStatus: 'failed' }),
    }),
    makeFile({
      hash: 's3',
      filename: 'ch3-old.pdf',
      document: {
        fileHash: 's3',
        title: 'ch3-old',
        parserType: 'pdf',
        status: 'completed',
        pageCount: 5,
        parserVersion: 'document-parser-v1', // stale when currentParserVersion = 2
        errorCode: null,
        errorMessage: null,
      },
      profile: makeProfile({ courseName: '半导体物理', category: 'exam', analysisStatus: 'completed' }),
    }),
    makeFile({
      hash: 's4',
      filename: 'broken.pdf',
      document: {
        fileHash: 's4',
        title: 'broken',
        parserType: 'pdf',
        status: 'failed',
        pageCount: 0,
        parserVersion: 'document-parser-v1', // failed is NOT counted as staleParser
        errorCode: 'CORRUPT',
        errorMessage: 'bad pdf',
      },
      profile: makeProfile({ courseName: '半导体物理', category: 'other' }),
    }),
    makeFile({
      hash: 's5',
      filename: 'parsing.pdf',
      document: {
        fileHash: 's5',
        title: 'parsing',
        parserType: 'pdf',
        status: 'processing',
        pageCount: 0,
        parserVersion: 'document-parser-v1',
        errorCode: null,
        errorMessage: null,
      },
      profile: makeProfile({ courseName: '半导体物理', category: 'assignment' }),
    }),
    // Course: 线性代数 (2 files: 1 ready, 1 pending -> readinessRatio = 0.5)
    makeFile({
      hash: 'l1',
      filename: 'matrix.pdf',
      document: {
        fileHash: 'l1',
        title: 'matrix',
        parserType: 'pdf',
        status: 'completed',
        pageCount: 20,
        parserVersion: '2',
        errorCode: null,
        errorMessage: null,
      },
      profile: makeProfile({ courseName: '线性代数', category: 'textbook' }),
    }),
    makeFile({
      hash: 'l2',
      filename: 'unparsed.docx',
      document: null,
      profile: makeProfile({ courseName: '线性代数', category: 'assignment' }),
    }),
    // Unassigned files (2 files: 1 stale legacy 'old', 1 explicit pending -> readinessRatio = 0)
    makeFile({
      hash: 'u1',
      filename: 'misc-old.txt',
      document: {
        fileHash: 'u1',
        title: 'misc',
        parserType: 'txt',
        status: 'completed',
        pageCount: 1,
        parserVersion: 'old',
        errorCode: null,
        errorMessage: null,
      },
      profile: undefined,
    }),
    makeFile({
      hash: 'u2',
      filename: 'cleared.md',
      document: {
        fileHash: 'u2',
        title: 'cleared',
        parserType: 'markdown',
        status: 'pending',
        pageCount: 0,
        parserVersion: 'document-parser-v2',
        errorCode: null,
        errorMessage: null,
      },
      profile: makeProfile({
        courseName: null,
        courseSource: 'user',
        override: { category: 'note', courseName: '', updatedAt: NOW },
      }),
    }),
  ];

  const reportV2 = auditKnowledgeLibrary(files, 2);
  assert.equal(reportV2.uniqueFileCount, 9);
  assert.equal(reportV2.staleParserCount, 2); // s3 (v1 < 2) and u1 ('old')
  assert.equal(reportV2.byCourse.length, 3);
  assert.equal(
    reportV2.byCourse.at(-1).courseName,
    UNASSIGNED_COURSE_NAME,
    '未归类资料 must always be sorted last',
  );

  const semi = reportV2.byCourse.find((c) => c.courseName === '半导体物理');
  assert.deepEqual(semi, {
    courseName: '半导体物理',
    total: 5,
    parsedReady: 2,
    staleParser: 1,
    failed: 1,
    pending: 0,
    processing: 1,
    analyzed: 2,
    confirmedAssignments: 2,
    readinessRatio: 0.4,
  });

  const linear = reportV2.byCourse.find((c) => c.courseName === '线性代数');
  assert.deepEqual(linear, {
    courseName: '线性代数',
    total: 2,
    parsedReady: 1,
    staleParser: 0,
    failed: 0,
    pending: 1,
    processing: 0,
    analyzed: 0,
    confirmedAssignments: 0,
    readinessRatio: 0.5,
  });

  const unassigned = reportV2.byCourse.find(
    (c) => c.courseName === UNASSIGNED_COURSE_NAME,
  );
  assert.deepEqual(unassigned, {
    courseName: UNASSIGNED_COURSE_NAME,
    total: 2,
    parsedReady: 0,
    staleParser: 1,
    failed: 0,
    pending: 1,
    processing: 0,
    analyzed: 0,
    confirmedAssignments: 0,
    readinessRatio: 0,
  });

  // With default currentParserVersion ('document-parser-v1'): s3 (v1) is ready, only u1 ('old') is stale.
  const reportDefault = auditKnowledgeLibrary(files);
  assert.equal(reportDefault.staleParserCount, 1);
  const semiDefault = reportDefault.byCourse.find(
    (c) => c.courseName === '半导体物理',
  );
  assert.equal(semiDefault.parsedReady, 3);
  assert.equal(semiDefault.staleParser, 0);
  assert.equal(semiDefault.readinessRatio, 0.6);

  // Stale parser version helper boundary checks
  assert.equal(isStaleParserVersion('document-parser-v1', 'document-parser-v1'), false);
  assert.equal(isStaleParserVersion('document-parser-v1', 1), false);
  assert.equal(isStaleParserVersion('document-parser-v1', 2), true);
  assert.equal(isStaleParserVersion('document-parser-v2', 'document-parser-v2'), false);
  assert.equal(isStaleParserVersion('document-parser-v2', 1), false);
  assert.equal(isStaleParserVersion('document-parser-v0', 1), true);
  assert.equal(isStaleParserVersion('old', 1), true);
  assert.equal(isStaleParserVersion('legacy-v1', 'document-parser-v1'), true);
  assert.equal(isStaleParserVersion('', 'document-parser-v1'), true);
  assert.equal(isStaleParserVersion(null, 1), true);
});

void test('Markdown export redacts local paths by default, opts in via includePaths, escapes special chars, and supports courseFilter', () => {
  const secretWinPath = 'C:\\Users\\AlicePrivate\\SecretCourse\\hw_[1]*final*.pdf';
  const secretUnixPath = '/home/alice/private-vault/note_a.md';
  const backtickPath = '/home/alice/dir`with`ticks/copy.pdf';

  const files = [
    makeFile({
      hash: 'm1',
      filename: 'hw_[1]*final*(v2)<draft>.pdf',
      extension: 'pdf',
      path: secretWinPath,
      locations: [
        makeLocation({ filename: 'hw_[1]*final*(v2)<draft>.pdf', path: secretWinPath, sourceFolderId: 'f1' }),
        makeLocation({ filename: 'copy.pdf', path: backtickPath, sourceFolderId: 'f2' }),
      ],
      document: {
        fileHash: 'm1',
        title: 'hw',
        parserType: 'pdf',
        status: 'completed',
        pageCount: 14,
        parserVersion: 'document-parser-v1',
        errorCode: null,
        errorMessage: null,
      },
      profile: makeProfile({ courseName: '量子力学', category: 'assignment' }),
      assignmentSections: [makeSection('a1', 'confirmed', 'assignment')],
    }),
    makeFile({
      hash: 'm2',
      filename: 'Line1\n# Injected [link](https://bad.example).md',
      extension: 'md',
      path: secretUnixPath,
      locations: [makeLocation({ filename: 'note_a.md', path: secretUnixPath, sourceFolderId: 'f1' })],
      document: null,
      profile: makeProfile({ courseName: '量子力学', category: 'note' }),
      assignmentSections: [makeSection('a2', 'candidate', 'assignment')],
    }),
    makeFile({
      hash: 'm3',
      filename: 'midterm.pdf',
      extension: 'pdf',
      path: '/home/alice/private-vault/midterm.pdf',
      locations: [makeLocation({ filename: 'midterm.pdf', path: '/home/alice/private-vault/midterm.pdf', sourceFolderId: 'f1' })],
      document: {
        fileHash: 'm3',
        title: 'midterm',
        parserType: 'pdf',
        status: 'completed',
        pageCount: 6,
        parserVersion: 'document-parser-v1',
        errorCode: null,
        errorMessage: null,
      },
      profile: makeProfile({ courseName: '概率论', category: 'exam' }),
    }),
    makeFile({
      hash: 'm4',
      filename: 'loose.txt',
      extension: 'txt',
      path: '/home/alice/private-vault/loose.txt',
      locations: [makeLocation({ filename: 'loose.txt', path: '/home/alice/private-vault/loose.txt', sourceFolderId: 'f1' })],
      document: null,
      classification: {
        suggestion: null,
        review: { category: 'courseware', basedOnId: null, updatedAt: NOW },
      },
    }),
  ];

  // Default: privacy mode (includePaths defaults to false)
  const redacted = formatLibraryCatalogMarkdown(files);
  assert(!redacted.includes('AlicePrivate'), 'must not leak Windows username/path by default');
  assert(!redacted.includes('private-vault'), 'must not leak Unix local path by default');
  assert(!redacted.includes('dir`with`ticks'), 'must not leak secondary copy path by default');
  assert(!redacted.includes(secretWinPath));
  assert(!redacted.includes(secretUnixPath));

  // Verify structure, grouping, badges, page counts, and Markdown escaping
  assert(redacted.includes('## 量子力学'));
  assert(redacted.includes('## 概率论'));
  assert(redacted.includes(`## ${UNASSIGNED_COURSE_NAME}`));
  assert(
    redacted.indexOf(`## ${UNASSIGNED_COURSE_NAME}`) > redacted.indexOf('## 量子力学'),
    '未归类资料 section must appear last',
  );
  assert(redacted.includes('### 作业'));
  assert(redacted.includes('### 笔记'));
  assert(redacted.includes('### 试卷'));
  assert(redacted.includes('### 课件'));
  assert(redacted.includes('hw\\_\\[1\\]\\*final\\*\\(v2\\)\\<draft\\>.pdf'));
  assert(redacted.includes('PDF · 14 页 · 2 处副本'));
  assert(redacted.includes('[含作业]'));
  // Candidate-only assignment must NOT produce [含作业] on m2's line
  const m2Line = redacted.split('\n').find((line) => line.includes('Injected'));
  assert(m2Line, 'm2 line should be present');
  assert(!m2Line.includes('[含作业]'), 'candidate-only section must not add [含作业]');
  assert(!m2Line.includes('页'), 'unparsed file must not show page count');
  assert(
    !redacted.split('\n').some((line) => line.startsWith('# Injected')),
    'embedded newline in filename must not inject a Markdown heading',
  );
  assert(m2Line.includes('\\[link\\]\\(https://bad.example\\)'));

  // Opt-in includePaths: true
  const withPaths = formatLibraryCatalogMarkdown(files, { includePaths: true });
  assert(withPaths.includes(secretWinPath), 'opt-in includePaths: true should include primary path');
  assert(withPaths.includes(secretUnixPath), 'opt-in includePaths: true should include Unix path');
  assert(withPaths.includes(backtickPath), 'opt-in includePaths: true should include all duplicate locations');
  assert(withPaths.includes(`\`\`${backtickPath}\`\``), 'path with backticks must use wider inline-code fence');

  // courseFilter
  const onlyQuantum = formatLibraryCatalogMarkdown(files, { courseFilter: '量子力学' });
  assert(onlyQuantum.includes('## 量子力学'));
  assert(!onlyQuantum.includes('## 概率论'));
  assert(!onlyQuantum.includes(`## ${UNASSIGNED_COURSE_NAME}`));
  assert(!onlyQuantum.includes('AlicePrivate'), 'courseFilter must preserve default path redaction');

  const onlyUnassigned = formatLibraryCatalogMarkdown(files, { courseFilter: UNASSIGNED_COURSE_NAME });
  assert(onlyUnassigned.includes(`## ${UNASSIGNED_COURSE_NAME}`));
  assert(onlyUnassigned.includes('loose.txt'));
  assert(!onlyUnassigned.includes('midterm.pdf'));

  const emptyFilter = formatLibraryCatalogMarkdown(files, { courseFilter: '不存在*[课程]' });
  assert(emptyFilter.includes('不存在\\*\\[课程\\]'));
  assert(emptyFilter.includes('暂无'));
});

void test('loadAuditableFiles paginates cleanly, enforces 2,000-file cap with truncation flag, and honors AbortSignal', async () => {
  // 1. Library exceeding 2,000 files (2,350 total) caps at 2,000 in 4 pages of 500
  const calls = [];
  const totalLarge = 2350;
  const largeResult = await loadAuditableFiles(async (query = {}) => {
    calls.push({ limit: query.limit, offset: query.offset });
    const limit = query.limit ?? 100;
    const offset = query.offset ?? 0;
    const count = Math.max(0, Math.min(limit, totalLarge - offset));
    const files = Array.from({ length: count }, (_, i) => {
      const idx = offset + i;
      return makeFile({
        hash: `hash-${idx}`,
        filename: `doc-${idx}.pdf`,
        path: `/synth/doc-${idx}.pdf`,
      });
    });
    return { files, total: totalLarge };
  });

  assert.equal(largeResult.cap, AUDIT_FILE_CAP);
  assert.equal(largeResult.files.length, 2000);
  assert.equal(largeResult.totalInLibrary, 2350);
  assert.equal(largeResult.truncated, true);
  assert.equal(calls.length, 4);
  assert.deepEqual(calls, [
    { limit: AUDIT_PAGE_SIZE, offset: 0 },
    { limit: AUDIT_PAGE_SIZE, offset: 500 },
    { limit: AUDIT_PAGE_SIZE, offset: 1000 },
    { limit: AUDIT_PAGE_SIZE, offset: 1500 },
  ]);

  // 2. Non-truncated multi-page library (750 files)
  const smallCalls = [];
  const smallResult = await loadAuditableFiles(async (query = {}) => {
    smallCalls.push({ limit: query.limit, offset: query.offset });
    const limit = query.limit ?? 100;
    const offset = query.offset ?? 0;
    const count = Math.max(0, Math.min(limit, 750 - offset));
    return {
      files: Array.from({ length: count }, (_, i) =>
        makeFile({ hash: `s-${offset + i}`, filename: `s-${offset + i}.txt` }),
      ),
      total: 750,
    };
  });
  assert.equal(smallResult.files.length, 750);
  assert.equal(smallResult.totalInLibrary, 750);
  assert.equal(smallResult.truncated, false);
  assert.equal(smallCalls.length, 2);

  // 3. Abort mid-pagination cancels further IPC calls
  const controller = new AbortController();
  let abortCalls = 0;
  await assert.rejects(
    loadAuditableFiles(
      async (query = {}) => {
        abortCalls += 1;
        if (abortCalls === 1) controller.abort();
        return {
          files: [makeFile({ hash: `a-${query.offset}`, filename: 'a.pdf' })],
          total: 10,
        };
      },
      { cap: 10, pageSize: 1, signal: controller.signal },
    ),
    (err) => isAuditAbortError(err),
  );
  assert.equal(abortCalls, 1, 'aborted load must not issue subsequent listFiles calls');

  // 4. Pre-aborted signal makes zero calls
  const preAborted = new AbortController();
  preAborted.abort();
  let zeroCalls = 0;
  await assert.rejects(
    loadAuditableFiles(
      async () => {
        zeroCalls += 1;
        return { files: [], total: 0 };
      },
      { signal: preAborted.signal },
    ),
    (err) => isAuditAbortError(err),
  );
  assert.equal(zeroCalls, 0);
});

void test('defensive byte formatting and malformed size handling never produce NaN', () => {
  const report = auditKnowledgeLibrary([
    makeFile({
      hash: 'bad-size',
      filename: 'weird.bin',
      size: Number.NaN,
      locations: [
        makeLocation({ path: '/a/1', size: -10, sourceFolderId: 'f1' }),
        makeLocation({ path: '/a/2', size: Number.POSITIVE_INFINITY, sourceFolderId: 'f2' }),
      ],
    }),
  ]);
  assert.equal(report.totalUniqueBytes, 0);
  assert.equal(report.totalReclaimableBytes, 0);
  assert.equal(report.duplicateGroups.length, 1);
  assert.equal(report.duplicateGroups[0].reclaimableBytes, 0);

  assert.equal(formatAuditBytes(0), '0 B');
  assert.equal(formatAuditBytes(-5), '0 B');
  assert.equal(formatAuditBytes(Number.NaN), '0 B');
  assert.equal(formatAuditBytes(1536), '1.5 KB');
  assert.equal(formatAuditBytes(2 * 1024 * 1024), '2.0 MB');
});

void test('renderer audit module and panel remain strictly read-only and free of main/Node imports', () => {
  const auditSource = fs.readFileSync(
    path.join(KNOWLEDGE_ROOT, 'library-audit.ts'),
    'utf8',
  );
  const panelSource = fs.readFileSync(
    path.join(KNOWLEDGE_ROOT, 'components/KnowledgeLibraryAudit.tsx'),
    'utf8',
  );
  for (const [label, source] of [
    ['library-audit.ts', auditSource],
    ['KnowledgeLibraryAudit.tsx', panelSource],
  ]) {
    assert(!/from\s+['"][^'"]*\/main(?:\/|['"])/.test(source), `${label} must never import from main/`);
    assert(!/from\s+['"]node:/.test(source), `${label} must never import Node builtins`);
  }
  for (const forbiddenMethod of [
    'removeFolder',
    'addFolder',
    'setFolderEnabled',
    'scanFolder',
    'parseFile',
    'rebuildSearchIndex',
    'setProfileOverride',
    'clearProfileOverride',
  ]) {
    assert(
      !panelSource.includes(forbiddenMethod),
      `KnowledgeLibraryAudit.tsx must stay strictly read-only (found ${forbiddenMethod})`,
    );
  }
  const explorerSource = fs.readFileSync(
    path.join(KNOWLEDGE_ROOT, 'components/KnowledgeExplorer.tsx'),
    'utf8',
  );
  assert(
    explorerSource.includes('KnowledgeLibraryAudit'),
    'KnowledgeExplorer.tsx must wire KnowledgeLibraryAudit',
  );
});

void test('loadAuditableFiles handles overlapping pages and stuck-offset mocks without infinite loops', async () => {
  // Overlapping pagination: page 2 repeats h2 with an additional location
  const overlapPages = [
    {
      total: 3,
      files: [
        makeFile({ hash: 'h1', filename: 'a.pdf', path: '/p/a.pdf', sourceFolderId: 'f1' }),
        makeFile({ hash: 'h2', filename: 'b.pdf', path: '/p/b1.pdf', sourceFolderId: 'f1' }),
      ],
    },
    {
      total: 3,
      files: [
        makeFile({ hash: 'h2', filename: 'b.pdf', path: '/p/b2.pdf', sourceFolderId: 'f2' }),
        makeFile({ hash: 'h3', filename: 'c.pdf', path: '/p/c.pdf', sourceFolderId: 'f1' }),
      ],
    },
  ];
  let idx = 0;
  const merged = await loadAuditableFiles(
    async () => overlapPages[idx++] ?? { files: [], total: 3 },
    { cap: 10, pageSize: 2 },
  );
  assert.equal(merged.files.length, 3);
  assert.equal(merged.truncated, false);
  const h2 = merged.files.find((f) => f.hash === 'h2');
  assert.equal(h2.locations.length, 2, 'merged overlapping pages must retain both unique locations');

  // Stuck mock ignoring offset: returns same file forever with total=50 -> stops after page 2 yields 0 new hashes
  let stuckCalls = 0;
  const stuck = await loadAuditableFiles(
    async () => {
      stuckCalls += 1;
      return {
        total: 50,
        files: [makeFile({ hash: 'only-one', filename: 'same.pdf' })],
      };
    },
    { cap: 20, pageSize: 5 },
  );
  assert.equal(stuck.files.length, 1);
  assert.equal(stuckCalls, 2, 'pagination must terminate immediately when a page yields zero new files');
});

void test('fallback primary location works when locations array is empty', () => {
  const fileWithEmptyLocations = makeFile({
    hash: 'fallback-loc',
    filename: 'solo.pdf',
    path: '/Users/alice/private/solo.pdf',
    size: 4096,
    locations: [],
  });
  const report = auditKnowledgeLibrary([fileWithEmptyLocations]);
  assert.equal(report.uniqueFileCount, 1);
  assert.equal(report.totalLocationCount, 1);
  assert.equal(report.totalUniqueBytes, 4096);
  assert.equal(report.duplicateGroups.length, 0);

  const redacted = formatLibraryCatalogMarkdown([fileWithEmptyLocations]);
  assert(!redacted.includes('/Users/alice/private/solo.pdf'));
  const revealed = formatLibraryCatalogMarkdown([fileWithEmptyLocations], {
    includePaths: true,
  });
  assert(revealed.includes('/Users/alice/private/solo.pdf'));
});

