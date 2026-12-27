const vm = require('node:vm');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { PersonalOsStore } = require('./personal-os-store.cjs');

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'xike-library-check-'));
  const handlers = new Map();
  const stores = [];
  class TrackedStore extends PersonalOsStore { constructor(...args) { super(...args); stores.push(this); } }
  let chosenFolder;
  let focused = 0;
  let trashHandler = async (target) => fs.rm(target, { recursive: true, force: true });
  const testWindow = { isDestroyed: () => false, focus: () => { focused++; }, webContents: { focus: () => { focused++; } } };
  const electron = {
    app: { getPath: () => root, requestSingleInstanceLock: () => false, quit() {} },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    safeStorage: { isEncryptionAvailable: () => false },
    dialog: { showOpenDialog: async () => ({ canceled: !chosenFolder, filePaths: chosenFolder ? [chosenFolder] : [] }) },
    shell: { trashItem: async (target) => trashHandler(target) },
    BrowserWindow: { getFocusedWindow: () => testWindow, fromWebContents: () => testWindow },
  };
  const source = await fs.readFile(path.join(__dirname, 'main.cjs'), 'utf8');
  vm.runInNewContext(source, { require: (name) => name === 'electron' ? electron : name === './personal-os-store.cjs' ? { PersonalOsStore: TrackedStore } : require(name), __dirname, process, Buffer, structuredClone, setTimeout, clearTimeout, URL, AbortController });
  const sync = (collections) => handlers.get('qishi:material:sync')(null, collections);
  let result = await sync([{ id: 'course-a', name: '测试课程', courseKey: 'A', tone: 'blue' }]);
  const folder = path.join(root, 'course-materials', 'course-a');
  await fs.writeFile(path.join(folder, '讲义.txt'), 'test');
  result = await sync(result.collections);
  assert.equal(result.materials.length, 1);
  assert.equal(result.materials[0].name, '讲义.txt');
  await fs.rename(path.join(folder, '讲义.txt'), path.join(folder, '新讲义.txt'));
  result = await sync(result.collections);
  assert.equal(result.materials[0].name, '新讲义.txt');
  await fs.unlink(path.join(folder, '新讲义.txt'));
  result = await sync(result.collections);
  assert.equal(result.materials.length, 0);
  await fs.rmdir(folder);
  result = await sync(result.collections);
  assert.equal(result.collections.length, 0, 'Externally deleted folder must disappear');
  await handlers.get('qishi:state:save')(null, { chatHistory: [{ role: 'user', text: '历史记录测试' }] });
  assert.equal((await handlers.get('qishi:state:load')()).chatHistory[0].text, '历史记录测试');
  const persisted = stores[0].readState();
  assert.equal(persisted.chatHistory[0].text, '历史记录测试');
  const dropSource = path.join(root, '拖入验收.txt');
  await fs.writeFile(dropSource, 'drop source');
  const drop = handlers.get('qishi:material:drop');
  const imported = await drop(null, 'drop-test', [dropSource, path.join(root, 'missing.txt'), root]);
  assert.equal(imported.materials.length, 1);
  assert.equal(imported.errors.length, 2);
  assert.equal(await fs.readFile(dropSource, 'utf8'), 'drop source');
  assert.equal(await fs.readFile(imported.materials[0].storedPath, 'utf8'), 'drop source');
  const again = await drop(null, 'drop-test', [dropSource]);
  assert.notEqual(again.materials[0].storedPath, imported.materials[0].storedPath);
  const legacy = await drop(null, 'SYN20', [dropSource]);
  assert.equal(legacy.materials.length, 1);
  await assert.rejects(() => drop(null, '../escape', [dropSource]), /分类/);
  await assert.rejects(() => drop(null, 'drop-test', ['relative.txt']), /本地文件/);
  await assert.rejects(() => drop(null, 'drop-test', Array(51).fill(dropSource)), /50/);
  result = await sync([{ id: 'migration', name: '迁移验收', tone: 'blue' }]);
  const original = path.join(root, 'course-materials', 'migration', 'test.txt');
  await fs.writeFile(original, 'preserved');
  result = await sync(result.collections);
  chosenFolder = path.join(root, 'new-library');
  await fs.mkdir(chosenFolder);
  const moved = await handlers.get('qishi:material:choose-root')();
  assert.equal(await fs.readFile(original, 'utf8'), 'preserved');
  assert.equal(await fs.readFile(moved.materials[0].storedPath, 'utf8'), 'preserved');
  assert.equal(await handlers.get('qishi:material:root')(), await fs.realpath(chosenFolder));
  assert(focused >= 2, 'Native chooser must restore window and web contents focus');
  const priorFocus = focused;
  await handlers.get('qishi:focus-input')({ sender: testWindow.webContents });
  assert.equal(focused, priorFocus + 2);
  result = await sync(result.collections);
  assert.equal(result.materials.length, 4);
  chosenFolder = path.join(root, 'occupied');
  await fs.mkdir(chosenFolder);
  await fs.writeFile(path.join(chosenFolder, 'keep.txt'), 'keep');
  await assert.rejects(() => handlers.get('qishi:material:choose-root')(), /空文件夹/);
  assert.equal(await fs.readFile(path.join(chosenFolder, 'keep.txt'), 'utf8'), 'keep');
  const libraryRoot = await handlers.get('qishi:material:root')();
  const legacyFile = path.join(libraryRoot, 'migration', '839ad135-854f-4754-870f-84412a2096c9-第1章 绪论.pdf');
  await fs.writeFile(legacyFile, 'legacy');
  result = await sync(result.collections);
  assert.equal(result.materials.find((entry) => entry.storedPath === legacyFile).name, '第1章 绪论.pdf');
  const mkdir = handlers.get('qishi:material:mkdir');
  await mkdir(null, 'migration', '', '章节');
  await mkdir(null, 'migration', '章节', '复习');
  await assert.rejects(() => mkdir(null, 'migration', '../escape', 'bad'), /路径/);
  const nested = await drop(null, 'migration', [dropSource], '章节/复习');
  assert.equal(path.basename(nested.materials[0].storedPath), '拖入验收.txt');
  result = await sync(result.collections);
  assert(result.folders.some((entry) => entry.path === '章节/复习'));
  assert.equal(result.materials.find((entry) => entry.storedPath === nested.materials[0].storedPath).folder, '章节/复习');
  await handlers.get('qishi:material:move')(null, nested.materials[0].storedPath, '章节');
  result = await sync(result.collections);
  assert(result.materials.some((entry) => entry.folder === '章节' && entry.name === '拖入验收.txt'));
  await assert.rejects(() => fs.access(nested.materials[0].storedPath));
  const materialDb = stores[0].db;
  const beforeFailure = stores[0].readState().materials;
  materialDb.exec("CREATE TRIGGER m6_fail_material BEFORE UPDATE ON documents WHEN NEW.key='materials' BEGIN SELECT RAISE(ABORT,'fixture write failure'); END");
  await assert.rejects(() => drop(null, 'migration', [dropSource], '章节/复习'), /fixture write failure/);
  assert.deepEqual(stores[0].readState().materials, beforeFailure);
  assert.deepEqual(await fs.readdir(path.join(libraryRoot, 'migration', '章节', '复习')), []);
  const failureRoot = path.join(root, 'failed-root');
  await fs.mkdir(failureRoot);
  chosenFolder = failureRoot;
  await assert.rejects(() => handlers.get('qishi:material:choose-root')(), /fixture write failure/);
  assert.deepEqual(await fs.readdir(failureRoot), []);
  assert.equal(await fs.readFile(original, 'utf8'), 'preserved');
  materialDb.exec('DROP TRIGGER m6_fail_material');

  // Regression (a): import and move normalize folder paths (trailing slash, backslash, root) to match sync.
  await mkdir(null, 'migration', '', 'week1');
  await mkdir(null, 'migration', '', 'a');
  await mkdir(null, 'migration', 'a', 'b');
  const trailingImport = await drop(null, 'migration', [dropSource], 'week1/');
  assert.equal(trailingImport.materials[0].folder, 'week1', 'import with trailing slash must store canonical folder');
  assert.equal(
    stores[0].readState().materials.find((entry) => entry.storedPath === trailingImport.materials[0].storedPath)?.folder,
    'week1',
  );
  const backslashImport = await drop(null, 'migration', [dropSource], 'a\\b');
  assert.equal(backslashImport.materials[0].folder, 'a/b', 'import with backslash must store canonical folder');
  assert.equal(
    stores[0].readState().materials.find((entry) => entry.storedPath === backslashImport.materials[0].storedPath)?.folder,
    'a/b',
  );
  const move = handlers.get('qishi:material:move');
  await move(null, trailingImport.materials[0].storedPath, 'a\\b');
  const movedToAB = stores[0].readState().materials.find((entry) => entry.id === trailingImport.materials[0].id);
  assert.equal(movedToAB?.folder, 'a/b', 'move with backslash must store canonical folder before sync');
  await move(null, movedToAB.storedPath, 'week1/');
  const movedToWeek1 = stores[0].readState().materials.find((entry) => entry.id === trailingImport.materials[0].id);
  assert.equal(movedToWeek1?.folder, 'week1', 'move with trailing slash must store canonical folder before sync');
  result = await sync(result.collections);
  assert.equal(
    result.materials.find((entry) => entry.id === trailingImport.materials[0].id)?.folder,
    movedToWeek1.folder,
    'normalized folder from move must match sync',
  );
  assert.equal(
    result.materials.find((entry) => entry.id === backslashImport.materials[0].id)?.folder,
    'a/b',
    'normalized folder from import must match sync',
  );
  await move(null, movedToWeek1.storedPath, '');
  const movedToRoot = stores[0].readState().materials.find((entry) => entry.id === trailingImport.materials[0].id);
  assert.equal(movedToRoot?.folder, '', 'move to root must store empty string folder');
  result = await sync(result.collections);
  assert.equal(result.materials.find((entry) => entry.id === trailingImport.materials[0].id)?.folder, '');

  // Regression (b): remove on an externally deleted file removes state cleanly even if trashItem throws plain Error.
  const remove = handlers.get('qishi:material:remove');
  const ghostImport = await drop(null, 'migration', [dropSource], 'week1');
  const ghostPath = ghostImport.materials[0].storedPath;
  await fs.unlink(ghostPath);
  let trashCalls = 0;
  trashHandler = async () => {
    trashCalls++;
    throw new Error('Failed to move item to trash');
  };
  await remove(null, ghostPath);
  assert.equal(trashCalls, 0, 'already-deleted file should skip shell.trashItem cleanly');
  assert.equal(
    stores[0].readState().materials.some((entry) => entry.storedPath === ghostPath),
    false,
    'externally deleted file must be removed from state without rollback',
  );

  // Also verify TOCTOU race where file disappears between pre-check and trashItem rejection (plain Error without .code).
  const raceImport = await drop(null, 'migration', [dropSource], 'week1');
  const racePath = raceImport.materials[0].storedPath;
  trashCalls = 0;
  trashHandler = async (target) => {
    trashCalls++;
    await fs.unlink(target);
    throw new Error('Failed to move item to trash');
  };
  await remove(null, racePath);
  assert.equal(trashCalls, 1);
  assert.equal(
    stores[0].readState().materials.some((entry) => entry.storedPath === racePath),
    false,
    'race-deleted file must stay removed from state when catch lstat sees ENOENT',
  );

  // Also verify remove-folder on externally deleted collection directory with plain-Error trashItem.
  result = await sync([...result.collections, { id: 'ghost-col', name: '临时分类', tone: 'blue' }]);
  await fs.rmdir(path.join(libraryRoot, 'ghost-col'));
  trashCalls = 0;
  trashHandler = async () => {
    trashCalls++;
    throw new Error('Failed to move item to trash');
  };
  await handlers.get('qishi:material:remove-folder')(null, 'ghost-col');
  assert.equal(trashCalls, 0);
  assert.equal(
    stores[0].readState().materialCollections.some((entry) => entry.id === 'ghost-col'),
    false,
  );

  // Regression (c): remove when file still exists and trashItem throws plain Error must roll back state.
  const lockedImport = await drop(null, 'migration', [dropSource], 'week1');
  const lockedPath = lockedImport.materials[0].storedPath;
  const beforeLockedRemove = stores[0].readState().materials;
  trashCalls = 0;
  trashHandler = async () => {
    trashCalls++;
    throw new Error('Permission denied: file locked');
  };
  await assert.rejects(() => remove(null, lockedPath), /file locked/);
  assert.equal(trashCalls, 1);
  assert.deepEqual(
    stores[0].readState().materials,
    beforeLockedRemove,
    'failed trashItem on existing file must roll back state',
  );
  await fs.lstat(lockedPath);
  trashHandler = async (target) => fs.rm(target, { recursive: true, force: true });
  await remove(null, lockedPath);
  assert.equal(stores[0].readState().materials.some((entry) => entry.storedPath === lockedPath), false);
  await assert.rejects(() => fs.lstat(lockedPath), { code: 'ENOENT' });

  for (const store of stores) store.close();
  await fs.rm(root, { recursive: true, force: true });
  console.log('PASS: file sync, chat persistence, library relocation preserves originals and rejects occupied folders');
})().catch((error) => { console.error(error); process.exitCode = 1; });
