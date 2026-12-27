const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const XLSX = require('xlsx');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const { parseWeekList, parseDay, parsePeriodRange, DEFAULT_PERIOD_MAP, buildImportPreview } = require('./course-import/domain.mjs');
const { assertCoursesUnchanged, courseOccurrences, courseWeekOnDate } = require('./calendar-domain.mjs');
const { parseTable, spatialTable } = require('./course-import/tables.cjs');
const { csvRows, decodeCsv, parserAdapters, parseFile } = require('./course-import/parsers.cjs');
const { registerCourseImport, courseImportRuntimeDir } = require('./course-import/bridge.cjs');

function loadTs(file) {
  const absolute = path.resolve(__dirname, file), exports = {};
  const source = ts.transpileModule(fs.readFileSync(absolute, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(source, { exports, Date, require: name => name.startsWith('.')
    ? name.endsWith('.mjs') ? require(path.resolve(path.dirname(absolute), name)) : loadTs(path.relative(__dirname, path.resolve(path.dirname(absolute), `${name}.ts`))) : require(name) });
  return exports;
}
const config = { semesterStart: '2027-01-04', semesterName: 'Synthetic semester', defaultWeeks: '', periodMap: DEFAULT_PERIOD_MAP, confirmed: true };
const row = (id, fields = {}) => ({ id, name: 'Synthetic course', teacher: 'Test teacher', location: 'A101', code: 'TEST-001', day: 1, startPeriod: 1, endPeriod: 2, weeksText: '1-4', selected: true, updateTargetId: '', confidence: 1, source: { file: 'fixture.csv' }, raw: '', ...fields });
const request = (rows, strategy = 'add', settings = config) => ({ rows, strategy, config: settings });
const testResults = [];
function pass(message) { testResults.push(message); console.log(`PASS: ${message}`); }
(async () => {
  assert.deepEqual(parseWeekList('第1-8周（单）'), [1, 3, 5, 7]); assert.deepEqual(parseWeekList('2～8双周'), [2, 4, 6, 8]);
  assert.deepEqual(parseWeekList('1-3,5,7-8'), [1, 2, 3, 5, 7, 8]);
  for (const value of ['1-31', '4-2', '单周', '1-8单双', '1-16x']) assert.throws(() => parseWeekList(value));
  for (const [value, expected] of [['Monday', 1], ['Tuesday', 2], ['星期三', 3], ['日', 7]]) assert.equal(parseDay(value), expected);
  for (const [value, expected] of [
    ['1,2,3节', [1, 3]], ['第1、2、3、4节', [1, 4]], ['1、2节', [1, 2]], ['1, 2, 3', [1, 3]],
    ['3-4', [3, 4]], ['3~4', [3, 4]], ['第3～4节', [3, 4]], ['第 5 至 6 节', [5, 6]], ['3-3', [3, 3]],
    ['1', [1, 1]], ['24', [24, 24]], ['第12节', [12, 12]], ['1 2', [1, 2]], ['1 2 3', [1, 3]], ['第1 2节', [1, 2]],
  ]) assert.deepEqual(parsePeriodRange(value), expected, `parsePeriodRange(${JSON.stringify(value)})`);
  for (const value of ['1,3', '1,1', '1,2,4', '3,2,1', '1 3', '1 1', '4-1', '0', '0-2', '25', '1-25', '99', '23,24,25', '1-2-3', '', null]) {
    assert.equal(parsePeriodRange(value), null, `parsePeriodRange(${JSON.stringify(value)}) should be null`);
  }
  const empty = { courses: [], events: [], annotations: [], calendarRevision: 0 };
  assert.throws(() => buildImportPreview(empty, request([row('a')], 'add', { ...config, confirmed: false })), /核对/);
  for (const change of [{ name: '' }, { day: '' }, { weeksText: '' }, { startPeriod: 2 }, { endPeriod: 25 }, { semesterStart: '2027-01-05' }]) {
    assert.equal(buildImportPreview(empty, request([row('bad', change)])).valid, false);
  }
  assert.equal(buildImportPreview(empty, request([row('gap', { startPeriod: 1, endPeriod: 4 })], 'add', { ...config, periodMap: '1 08:00-08:45\n4 10:00-10:45' })).valid, false);
  const combined = buildImportPreview(empty, request([row('wide', { startPeriod: 1, endPeriod: 4 })]));
  assert.equal(combined.courses[0].time, '08:30–11:55');
  const single = buildImportPreview(empty, request([row('single', { startPeriod: 2, endPeriod: 2 })], 'add', { ...config, periodMap: '2 09:15-10:00' }));
  assert.equal(single.courses[0].time, '09:15–10:00');
  pass('odd/even and disjoint teaching weeks; weekday aliases; strict period ranges; missing fields and exact period mapping without guessed times');
  for (const protoKey of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf', '周constructor', '星期__proto__', 'CONSTRUCTOR']) {
    assert.equal(parseDay(protoKey), null);
  }
  const mixedProtoPreview = buildImportPreview(empty, request([
    row('proto-ctor', { day: 'constructor' }),
    row('proto-dunder', { day: '__proto__' }),
    row('valid-sibling', { day: 3, name: 'Valid course' }),
  ]));
  assert.equal(mixedProtoPreview.valid, false);
  assert.equal(mixedProtoPreview.results.length, 3);
  assert.equal(mixedProtoPreview.results[0].status, 'invalid');
  assert.match(mixedProtoPreview.results[0].messages[0], /星期/);
  assert.equal(mixedProtoPreview.results[1].status, 'invalid');
  assert.match(mixedProtoPreview.results[1].messages[0], /星期/);
  assert.equal(mixedProtoPreview.results[2].status, 'ready');
  assert.equal(mixedProtoPreview.changes.length, 1);
  assert.equal(mixedProtoPreview.changes[0].after.name, 'Valid course');
  assert.equal(mixedProtoPreview.courses.length, 1);
  pass('parseDay rejects Object.prototype keys and malformed day rows do not crash valid siblings in buildImportPreview');

  const table = parseTable({ rows: [['课程', '教师', '星期', '节次', '教室', '周次'], ['合成课程', '测试教师', '1,3', '1-2', 'A', '1-8'], ['', '', '', '', 'B', '9-16']],
    merges: [{ s: { r: 1, c: 0 }, e: { r: 2, c: 0 } }, { s: { r: 1, c: 1 }, e: { r: 2, c: 1 } }, { s: { r: 1, c: 2 }, e: { r: 2, c: 2 } }, { s: { r: 1, c: 3 }, e: { r: 2, c: 3 } }], source: { file: 'fixture.xlsx' } });
  assert.equal(table.rows.length, 4); assert.equal(table.rows[3].location, 'B'); assert.equal(table.rows[3].day, 3);
  const multiPeriodTable = parseTable({ rows: [
    ['课程', '教师', '星期', '节次', '教室', '周次'],
    ['实验课', '陈老师', '周二', '1,2,3节', 'C101', '1-8'],
    ['设计课', '王老师', '周四', '第1、2、3、4节', 'C102', '1-8'],
    ['无效节次课', '李老师', '周五', '1,3', 'C103', '1-8'],
  ], source: { file: 'periods.csv' } });
  assert.equal(multiPeriodTable.rows[0].startPeriod, 1); assert.equal(multiPeriodTable.rows[0].endPeriod, 3);
  assert.equal(multiPeriodTable.rows[1].startPeriod, 1); assert.equal(multiPeriodTable.rows[1].endPeriod, 4);
  assert.equal(multiPeriodTable.rows[2].startPeriod, ''); assert.equal(multiPeriodTable.rows[2].endPeriod, '');
  const gridWithMultiPeriod = parseTable({ rows: [['节次', '星期一', '星期二'], ['1,2,3节', '物理实验\n1-8周', '']], source: { file: 'grid.xlsx' } });
  assert.equal(gridWithMultiPeriod.rows.length, 1);
  assert.equal(gridWithMultiPeriod.rows[0].startPeriod, 1); assert.equal(gridWithMultiPeriod.rows[0].endPeriod, 3);
  const spatialGrid = spatialTable([
    { text: '节次', x: 10, y: 10, h: 12, w: 30 }, { text: '星期一', x: 120, y: 10, h: 12, w: 40 }, { text: '星期二', x: 240, y: 10, h: 12, w: 40 },
    { text: '1-2', x: 10, y: 40, h: 12, w: 30 }, { text: '高等数学', x: 120, y: 40, h: 12, w: 50 },
    { text: '99', x: 10, y: 60, h: 12, w: 20 }, { text: '1-8周', x: 120, y: 60, h: 12, w: 40 },
    { text: '0', x: 10, y: 80, h: 12, w: 12 }, { text: 'A101', x: 120, y: 80, h: 12, w: 35 },
    { text: '3,4,5节', x: 10, y: 110, h: 12, w: 45 }, { text: '物理实验', x: 120, y: 110, h: 12, w: 50 },
  ], { file: 'scan.pdf', page: 1 });
  assert.equal(spatialGrid.rows.length, 3);
  assert.equal(spatialGrid.rows[1][0], '1-2\n99\n0');
  assert.equal(spatialGrid.rows[1][1], '高等数学\n1-8周\nA101');
  assert.equal(spatialGrid.rows[2][0], '3,4,5节');
  const parsedSpatialGrid = parseTable(spatialGrid);
  assert.equal(parsedSpatialGrid.rows.length, 2);
  assert.equal(parsedSpatialGrid.rows[1].startPeriod, 3); assert.equal(parsedSpatialGrid.rows[1].endPeriod, 5);
  assert.deepEqual(csvRows('Course;Day;Period\r\n"Course;\nTwo";1;1-2'), [['Course', 'Day', 'Period'], ['Course;\nTwo', '1', '1-2']]);
  assert.deepEqual(csvRows('\uFEFF课程,星期,节次\r高等数学,星期一,1-2\r"线性代数 ""A""",星期三,3-4\r'), [
    ['课程', '星期', '节次'],
    ['高等数学', '星期一', '1-2'],
    ['线性代数 "A"', '星期三', '3-4'],
  ]);
  assert.deepEqual(csvRows('A,B\rC,D\rE,F'), [['A', 'B'], ['C', 'D'], ['E', 'F']]);
  assert.deepEqual(csvRows('A,B\r\nC,D\r\nE,F\r\n'), [['A', 'B'], ['C', 'D'], ['E', 'F']]);
  assert.deepEqual(csvRows('A,B\nC,D\nE,F\n'), [['A', 'B'], ['C', 'D'], ['E', 'F']]);
  assert.deepEqual(csvRows('A,B\rC,D\r\nE,F\nG,H'), [['A', 'B'], ['C', 'D'], ['E', 'F'], ['G', 'H']]);
  assert.deepEqual(csvRows('A,B\r\rC,D'), [['A', 'B'], [''], ['C', 'D']]);
  assert.deepEqual(csvRows('A,B\r\n\r\nC,D'), [['A', 'B'], [''], ['C', 'D']]);
  assert.deepEqual(csvRows('A,B\n\nC,D'), [['A', 'B'], [''], ['C', 'D']]);
  assert.deepEqual(csvRows('Course;Day;Note\r"Course\rTwo";1;"line1\r\nline2"\r"Course ""Three""";2;"keep\r"\r'), [
    ['Course', 'Day', 'Note'],
    ['Course\rTwo', '1', 'line1\r\nline2'],
    ['Course "Three"', '2', 'keep\r'],
  ]);
  assert.deepEqual(csvRows('Course,Day,Note\r\n"Course\r\nTwo",1,"tail\r"\r\n"Course\rThree",2,"end\r"'), [
    ['Course', 'Day', 'Note'],
    ['Course\r\nTwo', '1', 'tail\r'],
    ['Course\rThree', '2', 'end\r'],
  ]);
  assert.deepEqual(
    csvRows(['H1;H2', 'r1;v1', 'r2;v2', 'r3;v3', 'r4;v4', 'r5;v5', 'r6;v6', 'r7;v7', 'r8;a,b,c,d,e,f,g,h,i,j,k'].join('\r')).slice(0, 2),
    [['H1', 'H2'], ['r1', 'v1']],
  );
  assert.throws(() => csvRows('A,B\r"unclosed,1'), /引号未闭合/);
  assert.equal(decodeCsv(Buffer.from('\ufeff课程,周次', 'utf16le')), '课程,周次');
  pass('merged field cells, multiple meetings, multi-period specs and classroom changes; CR/CRLF/LF and quoted multiline CSV and UTF-16 BOM');

  const spatialTokens = (rows, xs) => rows.flatMap(([y, cells]) => cells.flatMap((text, col) => text ? [{ text, x: xs[col], y, h: 12, w: 60 }] : []));
  const cnFieldTable = spatialTable(spatialTokens([
    [10, ['课程名称', '星期', '节次', '教室', '教师']],
    [30, ['高等数学', '星期一', '1-2', 'A101', '张老师']],
    [50, ['线性代数', '星期二', '3-4', 'B202', '李老师']],
  ], [10, 140, 220, 300, 380]), { file: 'cn-field.pdf', page: 1 });
  assert.equal(cnFieldTable.rows.length, 3);
  const cnFieldParsed = parseTable(cnFieldTable);
  assert.equal(cnFieldParsed.layout, '字段表');
  assert.equal(cnFieldParsed.rows.length, 2);
  assert.equal(cnFieldParsed.rows[0].name, '高等数学'); assert.equal(cnFieldParsed.rows[0].day, 1);
  assert.equal(cnFieldParsed.rows[0].startPeriod, 1); assert.equal(cnFieldParsed.rows[0].endPeriod, 2);
  assert.equal(cnFieldParsed.rows[0].location, 'A101'); assert.equal(cnFieldParsed.rows[0].teacher, '张老师');
  assert.equal(cnFieldParsed.rows[1].name, '线性代数'); assert.equal(cnFieldParsed.rows[1].day, 2);
  assert.equal(cnFieldParsed.rows[1].startPeriod, 3); assert.equal(cnFieldParsed.rows[1].endPeriod, 4);
  assert.equal(cnFieldParsed.rows[1].location, 'B202'); assert.equal(cnFieldParsed.rows[1].teacher, '李老师');

  const cnClassDayTable = spatialTable(spatialTokens([
    [10, ['课程名称', '上课星期', '节次', '教室', '教师']],
    [30, ['大学物理', '星期三', '5-6', 'C303', '王老师']],
    [50, ['离散数学', '星期四', '7-8', 'D404', '赵老师']],
  ], [10, 140, 220, 300, 380]), { file: 'cn-classday.pdf', page: 1 });
  assert.equal(cnClassDayTable.rows.length, 3);
  const cnClassDayParsed = parseTable(cnClassDayTable);
  assert.equal(cnClassDayParsed.layout, '字段表');
  assert.equal(cnClassDayParsed.rows.length, 2);
  assert.equal(cnClassDayParsed.rows[0].name, '大学物理'); assert.equal(cnClassDayParsed.rows[0].day, 3);
  assert.equal(cnClassDayParsed.rows[1].name, '离散数学'); assert.equal(cnClassDayParsed.rows[1].day, 4);

  const cnGridTable = spatialTable(spatialTokens([
    [10, ['节次', '星期一', '星期二', '星期三']],
    [30, ['1-2', '高等数学', '', '大学英语']],
    [46, ['', '教学楼101', '', '外语楼201']],
    [62, ['', '1-16周', '', '1-16周']],
    [90, ['3-4', '', '线性代数', '']],
    [106, ['', '', 'B202', '']],
    [122, ['', '', '2-16周(双)', '']],
  ], [10, 100, 250, 400]), { file: 'cn-grid.pdf', page: 1 });
  assert.equal(cnGridTable.rows.length, 3);
  const cnGridParsed = parseTable(cnGridTable);
  assert.equal(cnGridParsed.layout, '周网格');
  assert.equal(cnGridParsed.rows.length, 3);
  assert.equal(cnGridParsed.rows[0].name, '高等数学'); assert.equal(cnGridParsed.rows[0].day, 1);
  assert.equal(cnGridParsed.rows[0].startPeriod, 1); assert.equal(cnGridParsed.rows[0].endPeriod, 2);
  assert.equal(cnGridParsed.rows[0].location, '教学楼101'); assert.equal(cnGridParsed.rows[0].weeksText, '1-16周');
  assert.equal(cnGridParsed.rows[1].name, '大学英语'); assert.equal(cnGridParsed.rows[1].day, 3);
  assert.equal(cnGridParsed.rows[1].location, '外语楼201');
  assert.equal(cnGridParsed.rows[2].name, '线性代数'); assert.equal(cnGridParsed.rows[2].day, 2);
  assert.equal(cnGridParsed.rows[2].startPeriod, 3); assert.equal(cnGridParsed.rows[2].endPeriod, 4);
  assert.equal(cnGridParsed.rows[2].location, 'B202'); assert.equal(cnGridParsed.rows[2].weeksText, '2-16周(双)');

  const enGridTable = spatialTable(spatialTokens([
    [10, ['Period', 'Mon', 'Tue', 'Wed']],
    [30, ['1-2', 'Calculus', '', '']],
    [46, ['', 'Room 101', '', '']],
    [62, ['', '1-16周', '', '']],
    [90, ['3-4', '', 'Physics', '']],
    [106, ['', '', 'Room 202', '']],
    [122, ['', '', '1-8周', '']],
  ], [10, 100, 250, 400]), { file: 'en-grid.pdf', page: 1 });
  assert.equal(enGridTable.rows.length, 3);
  const enGridParsed = parseTable(enGridTable);
  assert.equal(enGridParsed.layout, '周网格');
  assert.equal(enGridParsed.rows.length, 2);
  assert.equal(enGridParsed.rows[0].name, 'Calculus'); assert.equal(enGridParsed.rows[0].day, 1);
  assert.equal(enGridParsed.rows[0].startPeriod, 1); assert.equal(enGridParsed.rows[0].endPeriod, 2);
  assert.equal(enGridParsed.rows[0].location, 'Room 101'); assert.equal(enGridParsed.rows[0].weeksText, '1-16周');
  assert.equal(enGridParsed.rows[1].name, 'Physics'); assert.equal(enGridParsed.rows[1].day, 2);
  assert.equal(enGridParsed.rows[1].startPeriod, 3); assert.equal(enGridParsed.rows[1].endPeriod, 4);
  assert.equal(enGridParsed.rows[1].location, 'Room 202'); assert.equal(enGridParsed.rows[1].weeksText, '1-8周');

  const mixedAliasGridTable = spatialTable(spatialTokens([
    [10, ['节次', '教室', '周次', '星期一', '星期二']],
    [30, ['1-2', '', '', '概率论', '']],
    [46, ['', '', '', 'A101', '']],
    [62, ['', '', '', '1-16周', '']],
  ], [10, 80, 150, 230, 360]), { file: 'mixed-grid.pdf', page: 1 });
  assert.equal(mixedAliasGridTable.rows.length, 2);
  const mixedAliasGridParsed = parseTable(mixedAliasGridTable);
  assert.equal(mixedAliasGridParsed.layout, '周网格');
  assert.equal(mixedAliasGridParsed.rows.length, 1);
  assert.equal(mixedAliasGridParsed.rows[0].name, '概率论'); assert.equal(mixedAliasGridParsed.rows[0].day, 1);
  assert.equal(mixedAliasGridParsed.rows[0].startPeriod, 1); assert.equal(mixedAliasGridParsed.rows[0].endPeriod, 2);
  assert.equal(mixedAliasGridParsed.rows[0].location, 'A101'); assert.equal(mixedAliasGridParsed.rows[0].weeksText, '1-16周');
  pass('spatialTable preserves Chinese field tables (星期/上课星期) and merges multiline cells in Chinese/English/alias-prefixed weekly grids');

  const offsetBook = XLSX.utils.book_new();
  const offsetSheet = {
    '!ref': 'B2:E4',
    '!merges': [{ s: { r: 2, c: 1 }, e: { r: 3, c: 1 } }, { s: { r: 2, c: 4 }, e: { r: 3, c: 4 } }],
    B2: { t: 's', v: '课程' }, C2: { t: 's', v: '星期' }, D2: { t: 's', v: '节次' }, E2: { t: 's', v: '周次' },
    B3: { t: 's', v: '合成数学' }, C3: { t: 's', v: '1' }, D3: { t: 's', v: '1-2' }, E3: { t: 's', v: '1-8' },
    C4: { t: 's', v: '3' }, D4: { t: 's', v: '3-4' },
  };
  XLSX.utils.book_append_sheet(offsetBook, offsetSheet, 'Offset');
  const offsetBuffer = XLSX.write(offsetBook, { type: 'buffer', bookType: 'xlsx' });
  const excelAdapter = parserAdapters.find(item => item.id === 'excel');
  const [offsetTable] = await excelAdapter.parse(offsetBuffer, { file: 'offset.xlsx' });
  const offsetParsed = parseTable(offsetTable);
  assert.equal(offsetParsed.layout, '字段表');
  assert.equal(offsetParsed.rows.length, 2);
  assert.equal(offsetParsed.rows[0].name, '合成数学'); assert.equal(offsetParsed.rows[0].day, 1); assert.equal(offsetParsed.rows[0].startPeriod, 1); assert.equal(offsetParsed.rows[0].endPeriod, 2); assert.equal(offsetParsed.rows[0].weeksText, '1-8');
  assert.equal(offsetParsed.rows[1].name, '合成数学'); assert.equal(offsetParsed.rows[1].day, 3); assert.equal(offsetParsed.rows[1].startPeriod, 3); assert.equal(offsetParsed.rows[1].endPeriod, 4); assert.equal(offsetParsed.rows[1].weeksText, '1-8');

  const mergedPeriodGrid = parseTable({
    rows: [
      ['节次', '星期一', '星期二', '星期三'],
      ['第1-2节', '合成物理\nA101\n1-8周', '', '合成实验\nC303\n1-16周'],
      ['', '', '合成化学\nB202\n9-16周', ''],
      ['第3-4节', '', '', ''],
      ['', '', '', ''],
    ],
    merges: [
      { s: { r: 1, c: 0 }, e: { r: 2, c: 0 } },
      { s: { r: 3, c: 0 }, e: { r: 4, c: 0 } },
      { s: { r: 1, c: 3 }, e: { r: 4, c: 3 } },
    ],
    source: { file: 'grid-merged-period.xlsx' },
  });
  assert.equal(mergedPeriodGrid.layout, '周网格');
  assert.equal(mergedPeriodGrid.rows.length, 3);
  const byName = new Map(mergedPeriodGrid.rows.map(item => [item.name, item]));
  assert.equal(byName.get('合成物理').startPeriod, 1); assert.equal(byName.get('合成物理').endPeriod, 2);
  assert.equal(byName.get('合成化学').day, 2); assert.equal(byName.get('合成化学').startPeriod, 1); assert.equal(byName.get('合成化学').endPeriod, 2);
  assert.equal(byName.get('合成实验').day, 3); assert.equal(byName.get('合成实验').startPeriod, 1); assert.equal(byName.get('合成实验').endPeriod, 4);

  const crlfGrid = parseTable({
    rows: [
      ['节次', '星期一', '星期二'],
      ['第3-4节', '合成高数\r\nA101\r\n1-8周\r\n---\r\n合成线代\r\nB202\r\n9-16周', '合成体育\r\n体育馆\r\n1-8周\r\n\r\n合成音乐\r\nD101\r\n9-16周'],
    ],
    source: { file: 'grid-crlf.xlsx' },
  });
  assert.equal(crlfGrid.layout, '周网格');
  assert.equal(crlfGrid.rows.length, 4);
  assert.equal(crlfGrid.rows[0].name, '合成高数'); assert.equal(crlfGrid.rows[0].location, 'A101'); assert.equal(crlfGrid.rows[0].weeksText, '1-8周');
  assert.equal(crlfGrid.rows[1].name, '合成线代'); assert.equal(crlfGrid.rows[1].location, 'B202'); assert.equal(crlfGrid.rows[1].weeksText, '9-16周');
  assert.equal(crlfGrid.rows[2].name, '合成体育'); assert.equal(crlfGrid.rows[2].location, '体育馆'); assert.equal(crlfGrid.rows[2].weeksText, '1-8周');
  assert.equal(crlfGrid.rows[3].name, '合成音乐'); assert.equal(crlfGrid.rows[3].location, 'D101'); assert.equal(crlfGrid.rows[3].weeksText, '9-16周');

  const customMapped = parseTable({
    rows: [['课程', '课程全称', '星期', '节次', '周次'], ['简称', '合成数据结构全称', '2', '3-4', '1-16']],
    source: { file: 'custom-headers.csv' },
  }, { name: '课程全称' });
  assert.equal(customMapped.layout, '字段表');
  assert.equal(customMapped.rows.length, 1);
  assert.equal(customMapped.rows[0].name, '合成数据结构全称');
  assert.equal(customMapped.rows[0].day, 2); assert.equal(customMapped.rows[0].startPeriod, 3); assert.equal(customMapped.rows[0].endPeriod, 4);
  const customFallback = parseTable({
    rows: [['课程', '课程全称', '星期', '节次', '周次'], ['简称', '合成数据结构全称', '2', '3-4', '1-16']],
    source: { file: 'custom-headers-fallback.csv' },
  }, { name: '不存在列' });
  assert.equal(customFallback.rows[0].name, '简称');
  pass('non-A1 XLSX vertical merges, merged weekly grid periods, CRLF multi-course grid cells, and explicit custom header precedence');
  const source = { file: 'ocr.png', contentHash: 'a'.repeat(64), recordKey: '0:0' };
  const corrected = buildImportPreview(empty, request([row('corrected', { location: 'I301', source })]));
  const repeated = buildImportPreview({ ...empty, courses: corrected.courses }, request([row('repeat', { location: '1301', source: { ...source, file: 'renamed.png' } })]));
  assert.equal(repeated.changes.length, 0, 'same original remains idempotent after a human OCR correction');
  const nextSemester = buildImportPreview({ ...empty, courses: corrected.courses }, request([row('next-term', { source, semesterStart: '2027-06-07' })]));
  assert.equal(nextSemester.changes.length, 1);
  pass('original-file fingerprint prevents reimport after manual OCR correction; reusing a timetable in another semester is allowed');

  const isImmutableError = error => error instanceof Error && !(error instanceof TypeError) && !(error instanceof RangeError) && /课程记录保持固定/.test(error.message);
  const reverseKeys = value => Array.isArray(value) ? value.map(reverseKeys)
    : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).reverse().map(key => [key, reverseKeys(value[key])])) : value;
  const provenancePreview = buildImportPreview(empty, request([
    row('prov-a', { source: { file: 'schedule.xlsx', sheet: 'Sheet1', page: 1, row: 2, contentHash: 'a'.repeat(64), recordKey: '0:0' }, confidence: 0.9 }),
    row('prov-b', { day: 3, location: 'B202', source: { file: 'schedule.xlsx', sheet: 'Sheet2', page: 2, row: 3, contentHash: 'c'.repeat(64), recordKey: '1:0' }, confidence: 0.8 }),
  ]));
  const [provA, provB] = provenancePreview.courses;
  assert.doesNotThrow(() => assertCoursesUnchanged([provA], [reverseKeys(provA)]));
  assert.doesNotThrow(() => assertCoursesUnchanged([provA, provB], [reverseKeys(provB), reverseKeys(provA)]));
  for (const patch of [
    { file: 'tampered.xlsx' }, { sheet: 'TamperedSheet' }, { page: 9 }, { row: 99 },
    { confidence: 0.1 }, { contentHash: 'b'.repeat(64) }, { recordKey: '0:9' },
    { extra: 'injected' }, { extra: undefined }, { page: undefined },
  ]) {
    assert.throws(() => assertCoursesUnchanged([provA], [{ ...provA, importSource: { ...provA.importSource, ...patch } }]), isImmutableError);
  }
  const { contentHash: _omittedHash, ...withoutHash } = provA.importSource;
  assert.throws(() => assertCoursesUnchanged([provA], [{ ...provA, importSource: withoutHash }]), isImmutableError);
  assert.throws(() => assertCoursesUnchanged([{ ...provA, activeWeeks: [1, null] }], [{ ...provA, activeWeeks: [1, undefined] }]), isImmutableError);
  assert.throws(() => assertCoursesUnchanged([provA, provA], [provA, provB]), isImmutableError);
  for (const invalid of [[null], [undefined], [42], ['import-prov-a'], [true], [[]], [new Date('2027-01-04T00:00:00Z')], [{ name: 'No id' }], [{ id: 123 }]]) {
    assert.throws(() => assertCoursesUnchanged([provA], invalid), isImmutableError);
  }
  assert.throws(() => assertCoursesUnchanged([provA, provB], [null, provA]), isImmutableError);
  const cyclic = structuredClone(provA); cyclic.importSource.self = cyclic;
  assert.throws(() => assertCoursesUnchanged([provA], [cyclic]), isImmutableError);
  assert.doesNotThrow(() => assertCoursesUnchanged(null, [provA]));
  assert.doesNotThrow(() => assertCoursesUnchanged(undefined, []));
  assert.throws(() => assertCoursesUnchanged([provA], null), /课程数据格式无效/);
  assert.throws(() => assertCoursesUnchanged(null, [null]), /课程数据格式无效/);
  pass('assertCoursesUnchanged checks nested importSource provenance, preserves key-order invariance, and rejects null/undefined/primitive/cyclic entries with domain error');

  const output = path.resolve(__dirname, '../work/course-import'); fs.mkdirSync(output, { recursive: true });
  const fixture = fs.mkdtempSync(path.join(output, 'core-')), database = path.join(fixture, 'data.sqlite');
  const crCsvPath = path.join(fixture, 'cr-only.csv');
  fs.writeFileSync(
    crCsvPath,
    '\uFEFF课程,教师,星期,节次,教室,周次,备注\r"高等数学 ""A""",张老师,星期一,1-2,A101,1-8,"第一行\r第二行"\r线性代数,李老师,星期三,3-4,B202,2-10,"含回车\r\n换行"\r',
    'utf8',
  );
  const crParsed = await parseFile(crCsvPath);
  assert.equal(crParsed.pages[0].layout, '字段表');
  assert.equal(crParsed.rows.length, 2);
  assert.equal(crParsed.rows[0].name, '高等数学 "A"');
  assert.equal(crParsed.rows[0].day, 1);
  assert.equal(crParsed.rows[0].startPeriod, 1);
  assert.equal(crParsed.rows[0].endPeriod, 2);
  assert.equal(crParsed.rows[0].location, 'A101');
  assert.equal(crParsed.rows[0].weeksText, '1-8');
  assert.equal(crParsed.rows[1].name, '线性代数');
  assert.equal(crParsed.rows[1].day, 3);
  assert.equal(crParsed.rows[1].startPeriod, 3);
  assert.equal(crParsed.rows[1].endPeriod, 4);
  assert.equal(buildImportPreview(empty, request(crParsed.rows)).valid, true);

  const crlfCsvPath = path.join(fixture, 'crlf-grid.csv');
  fs.writeFileSync(
    crlfCsvPath,
    '节次,星期一,星期三\r\n1-2,"概率论\r\n王老师\r\nC303\r\n1-12周",\r\n3-4,,"离散数学\r\n赵老师\r\nD404\r\n1-16周"\r\n',
    'utf8',
  );
  const crlfParsed = await parseFile(crlfCsvPath);
  assert.equal(crlfParsed.pages[0].layout, '周网格');
  assert.equal(crlfParsed.rows.length, 2);
  assert.equal(crlfParsed.rows[0].name, '概率论');
  assert.equal(crlfParsed.rows[0].day, 1);
  assert.equal(crlfParsed.rows[1].name, '离散数学');
  assert.equal(crlfParsed.rows[1].day, 3);
  assert.equal(buildImportPreview(empty, request(crlfParsed.rows)).valid, true);

  const lfCsvPath = path.join(fixture, 'lf-table.csv');
  fs.writeFileSync(
    lfCsvPath,
    '课程,教师,星期,节次,教室,周次\n大学物理,陈老师,星期二,5-6,E505,1-14\n数据结构,周老师,星期四,7-8,F606,1-16\n',
    'utf8',
  );
  const lfParsed = await parseFile(lfCsvPath);
  assert.equal(lfParsed.pages[0].layout, '字段表');
  assert.equal(lfParsed.rows.length, 2);
  assert.equal(buildImportPreview(empty, request(lfParsed.rows)).valid, true);
  pass('end-to-end parseFile and buildImportPreview handle CR-only, CRLF, LF, and quoted multiline CSV files');

  let store = await new PersonalOsStore(database).open(path.join(fixture, 'missing.json'), {});
  try {
    assert.deepEqual(store.readState().courses, [], 'new installation is empty');
    const total = () => store.db.prepare('SELECT total_changes() AS n').get().n;
    const before = total(), initial = store.readState(), preview = store.previewCourseImport(request([row('one'), row('two', { day: 3, location: 'B202', weeksText: '2-4(双)' })]));
    assert.equal(total(), before); assert.deepEqual(store.readState(), initial, 'parse/preview/cancel never write');
    assert.equal(preview.conflicts.length, 0); assert.equal(preview.changes.length, 2);
    const applied = store.applyCourseImport(preview); assert.equal(applied.courses.length, 2); assert.equal(applied.calendarRevision, initial.calendarRevision + 1);
    assert.equal(store.db.prepare("SELECT value FROM metadata WHERE key='schema_version'").get().value, '5');
    assert.throws(() => store.applyCourseImport(preview), /已变化/);
    const duplicate = store.previewCourseImport(request([row('new-file-id'), row('another', { day: 3, location: 'B202', weeksText: '2,4' })]));
    assert.equal(duplicate.changes.length, 0); assert.equal(duplicate.results.filter(r => r.status === 'duplicate').length, 2);
    assert.equal(store.applyCourseImport(duplicate).calendarRevision, applied.calendarRevision);
    pass('fresh profile initialization; read-only preview/cancellation; multiple meetings; idempotent repeat across file IDs; schema unchanged');

    const merge = store.previewCourseImport(request([row('merge', { weeksText: '3-6' }), row('merge-next', { weeksText: '7-8' })], 'merge'));
    assert.equal(merge.changes.length, 1); assert.deepEqual(merge.changes[0].after.activeWeeks, [1, 2, 3, 4, 5, 6, 7, 8]);
    assert.equal(merge.changes[0].after.id, applied.courses[0].id);
    store.applyCourseImport(merge);
    assert.equal(store.previewCourseImport(request([row('repeat-merged', { weeksText: '3-6' })], 'merge')).changes.length, 0);
    const withinBatch = buildImportPreview(empty, request([row('x', { weeksText: '1-2' }), row('y', { weeksText: '3-4' })], 'merge'));
    assert.equal(withinBatch.changes.length, 1); assert.equal(withinBatch.changes[0].kind, 'add');
    const oldCourse = store.readState().courses[0];
    store.savePatch({ tasks: [{ id: 'linked-task', title: 'Keep course binding', source: 'manual', status: 'inbox', courseKey: oldCourse.code }], materialCollections: [{ id: 'library-test', name: 'Test', courseKey: oldCourse.code }] });
    const links = store.readState();
    const update = store.previewCourseImport(request([row('update', { name: 'Edited course', code: 'different', day: 5, updateTargetId: oldCourse.id })], 'update'));
    assert.equal(update.changes[0].before.day, 1); assert.equal(update.changes[0].after.day, 5);
    store.applyCourseImport(update); const edited = store.readState().courses[0];
    assert.equal(edited.id, oldCourse.id); assert.equal(edited.code, oldCourse.code);
    assert.deepEqual(store.readState().tasks, links.tasks); assert.deepEqual(store.readState().materialCollections, links.materialCollections);
    assert.equal(buildImportPreview({ ...empty, courses: [{ ...oldCourse, code: '' }], tasks: [{ courseKey: oldCourse.name }] }, request([row('guard', { name: 'Unsafe rename', updateTargetId: oldCourse.id })], 'update')).valid, false);
    assert.throws(() => store.savePatch({ courses: [] }), /课程记录保持固定/);
    const savedCourses = store.readState().courses, revBeforeGuard = store.getRevision();
    assert.throws(() => store.savePatch({ courses: [{ ...savedCourses[0], importSource: { ...savedCourses[0].importSource, file: 'tampered.csv' } }, savedCourses[1]] }), isImmutableError);
    assert.throws(() => store.savePatch({ courses: [null, savedCourses[1]] }), isImmutableError);
    assert.equal(store.getRevision(), revBeforeGuard);
    assert.deepEqual(store.readState().courses, savedCourses);
    assert.doesNotThrow(() => store.savePatch({ courses: savedCourses.map(reverseKeys) }));
    pass('merge consolidates teaching weeks; explicit update preserves IDs and codes; task/library bindings and generic write guard preserved');

    const conflict = store.previewCourseImport(request([row('collision', { day: 5, name: 'Conflicting course' })]));
    assert.equal(conflict.conflicts.length, 4); assert.throws(() => store.applyCourseImport(conflict), /明确确认/);
    const tampered = structuredClone(conflict); tampered.request.rows[0].day = 6;
    assert.throws(() => store.applyCourseImport(tampered, true), /已变化/);
    const stable = store.readState();
    // Fail after the courses document was written; both document and revision must roll back.
    store.db.exec("CREATE TRIGGER fixture_failure BEFORE UPDATE ON metadata WHEN NEW.key='calendar_revision' BEGIN SELECT RAISE(ABORT,'fixture failure after course write'); END");
    assert.throws(() => store.applyCourseImport(conflict, true), /fixture failure/);
    assert.deepEqual(store.readState(), stable);
    store.db.exec('DROP TRIGGER fixture_failure');
    store.applyCourseImport(conflict, true);
    const withEvent = buildImportPreview({ ...empty, events: [{ id: 'night', title: 'Overnight event', date: '2027-01-03', endDate: '2027-01-04', startTime: '23:00', endTime: '09:00' }] }, request([row('overnight')]));
    assert.equal(withEvent.conflicts.length, 1);
    pass('date-specific course/event conflicts; explicit conflict consent; tampered/stale previews; transactional rollback after document write');

    const clock = new Date('2027-01-01T00:00:00Z');
    const draft = store.createProposal([{ type: 'upsert', title: 'Existing proposal', date: '2027-01-05', startTime: '12:00', endTime: '13:00' }], null, clock);
    store.applyCourseImport(store.previewCourseImport(request([row('last', { day: 2, startPeriod: 3, endPeriod: 4 })])));
    assert.throws(() => store.applyProposal(draft.id, clock), /已变化/);
    const collidingDraft = store.createProposal([{ type: 'upsert', title: 'Must protect imported class', date: '2027-01-05', startTime: '10:30', endTime: '11:00' }], null, clock);
    assert.throws(() => store.applyProposal(collidingDraft.id, clock), /冲突|重叠/);
    const saved = store.readState(); store.close();
    store = await new PersonalOsStore(database).open(path.join(fixture, 'missing.json'), {});
    assert.deepEqual(store.readState(), saved); assert.equal(store.db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    const { createDesktopContextReader } = loadTs('../lib/agent/service/desktop-context-reader.ts');
    const { readCalendarContext } = loadTs('../lib/agent/calendar-read-adapter.ts');
    const context = await createDesktopContextReader({ loadState: async () => store.readState(), getPersonalModels: async () => store.listModels() }, () => clock.toISOString())({ requiredContext: ['calendar'] });
    const calendar = readCalendarContext(context.calendar, { startDate: '2027-01-04', endDate: '2027-01-10' });
    assert.ok(calendar.events.some(event => event.title === 'Synthetic course' && event.date === '2027-01-05' && event.startTime === '10:20'));
    assert.equal(courseWeekOnDate(edited, '2027-01-08'), 1); assert.equal(courseOccurrences([edited])[0].date, '2027-01-08');
    pass('restart integrity; existing Agent context uses actual imported semester; stale proposals rejected and Planner protects imported periods');
  } finally { store.close(); }

  const handlers = new Map(), frame = { url: 'file:///fixture/index.html' }, owner = { id: 1, isDestroyed: () => false, once() {}, webContents: { mainFrame: frame, getURL: () => frame.url } };
  const api = registerCourseImport({ app: { isPackaged: false }, handle: (name, fn) => handlers.set(name, fn), BrowserWindow: { fromWebContents: sender => sender === owner.webContents ? owner : null }, dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [path.join(fixture, 'fake.xlsx')] }) }, preview: () => {}, apply: () => {} });
  const event = { sender: owner.webContents, senderFrame: frame };
  const selected = await handlers.get('qishi:course-import:select')(event);
  assert.throws(() => handlers.get('qishi:course-import:status')({ ...event, senderFrame: {} }, selected.id), /主页面/);
  assert.throws(() => handlers.get('qishi:course-import:drop')(event, [path.join(fixture, 'bad.exe')]), /支持格式/);
  handlers.get('qishi:course-import:cancel')(event, selected.id);
  assert.throws(() => handlers.get('qishi:course-import:status')(event, selected.id), /会话已关闭/); api.close();
  pass('IPC main-frame ownership, extension allowlist and cancellation removes session');

  const bridgeSource = fs.readFileSync(path.join(__dirname, 'course-import/bridge.cjs'), 'utf8');
  const root = path.resolve(__dirname, '..');
  const asarRoot = path.join(fixture, 'resources', 'app.asar');
  const loadBridge = (workerCalls, bridgeDir) => {
    const filename = path.join(bridgeDir, 'bridge.cjs');
    const loaded = { exports: {} };
    class FakeWorker extends EventEmitter {
      constructor(scriptPath, options) {
        super();
        workerCalls.push({ scriptPath, options });
        queueMicrotask(() => this.emit('message', { result: { rows: [], pages: [] } }));
      }
      terminate() { return Promise.resolve(0); }
    }
    vm.runInThisContext(`(function(exports,require,module,__filename,__dirname){${bridgeSource}\n})`, { filename })(
      loaded.exports,
      name => (name === 'node:worker_threads' ? { Worker: FakeWorker } : require(name)),
      loaded,
      filename,
      bridgeDir,
    );
    return loaded.exports;
  };
  for (const [isPackaged, baseRoot] of [[false, root], [true, root], [true, asarRoot]]) {
    const workerCalls = [];
    const bridgeModule = loadBridge(workerCalls, path.join(baseRoot, 'desktop', 'course-import'));
    const bridgeHandlers = new Map();
    const bridgeApi = bridgeModule.registerCourseImport({
      app: { isPackaged },
      handle: (name, fn) => bridgeHandlers.set(name, fn),
      BrowserWindow: { fromWebContents: sender => sender === owner.webContents ? owner : null },
      dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [path.join(fixture, 'fake.xlsx')] }) },
      preview: () => {},
      apply: () => {},
    });
    try {
      const job = await bridgeHandlers.get('qishi:course-import:select')(event);
      bridgeHandlers.get('qishi:course-import:start')(event, job.id, {});
      let status = bridgeHandlers.get('qishi:course-import:status')(event, job.id);
      for (let i = 0; i < 20 && status.status === 'running'; i++) {
        await new Promise(resolve => setTimeout(resolve, 5));
        status = bridgeHandlers.get('qishi:course-import:status')(event, job.id);
      }
      const expectedRuntime = path.join(baseRoot, 'desktop-dist', 'course-import');
      assert.equal(status.status, 'done');
      assert.equal(workerCalls.length, 1);
      assert.equal(workerCalls[0].scriptPath, path.join(expectedRuntime, 'parser-worker.cjs'));
      assert.equal(workerCalls[0].options.workerData.options.runtime, expectedRuntime);
    } finally {
      bridgeApi.close();
    }
  }
  assert.equal(typeof courseImportRuntimeDir, 'function');
  assert.equal(courseImportRuntimeDir(), path.join(root, 'desktop-dist', 'course-import'));
  assert.equal(courseImportRuntimeDir(path.join(asarRoot, 'desktop', 'course-import')), path.join(asarRoot, 'desktop-dist', 'course-import'));
  pass('course-import bridge resolves <root>/desktop-dist/course-import/parser-worker.cjs for both packaged and unpackaged runs');
  fs.writeFileSync(path.join(output, 'core-results.json'), JSON.stringify({ passed: true, results: testResults }, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
