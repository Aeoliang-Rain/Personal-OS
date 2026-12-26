// Run after pnpm desktop:renderer. Real Electron/SQLite/Workers with a local, scripted provider.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { _electron: electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { electronExecutable } = require('./dev-runtime.cjs');

function provider() {
  const { net } = require('electron');
  global.requests = [];
  global.noticeRequest = Promise.withResolvers();
  global.stopRequest = Promise.withResolvers();
  global.generationStopped = Promise.withResolvers();
  net.fetch = async (url, options) => {
    if (url !== 'https://fixture.invalid/v1/chat/completions') throw Error('Unexpected model endpoint');
    const payload = JSON.parse(options.body);
    global.requests.push(payload);
    const respond = message => ({ ok: true, text: async () => JSON.stringify({ choices: [{ message }] }) });
    const call = (id, name, args) => respond({
      content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
    });
    switch (global.requests.length) {
      case 1: return call('catalog', 'knowledge_catalog', { keyword: '作业' });
      case 2: return call('search', 'knowledge_search', { queries: ['交付要求', '交付时间'] });
      case 3: return call('read', 'knowledge_read', { evidenceId: 'E1', direction: 'after' });
      case 4: return respond({ content: JSON.stringify({ answer: '交一份合成报告。[E3] 截止周三。[E2]', citations: ['E3', 'E2'] }) });
      case 5: return respond({ content: JSON.stringify({ calls: [{ name: 'knowledge_search', arguments: { queries: ['交付要求'] } }] }) });
      case 6: return respond({ content: JSON.stringify({ answer: '已找到相关要求。[E1]', citations: ['E1'] }) });
      case 7: return respond({ content: JSON.stringify({ intent: 'chat', reply: '普通对话已恢复', actions: [] }) });
      case 8: return call('notice', 'knowledge_search', { queries: ['交付时间'] });
      case 9:
        await new Promise(resolve => {
          global.resumeNotice = resolve;
          global.noticeRequest.resolve(payload);
        });
        return call('next', 'knowledge_catalog', { keyword: '作业' });
      case 10:
        global.stopRequest.resolve(payload);
        return new Promise((_, reject) => {
          options.signal.addEventListener('abort', () => {
            global.generationStopped.resolve();
            reject(options.signal.reason);
          }, { once: true });
        });
      case 11: return respond({ content: JSON.stringify({ answer: '@catalog', citations: [] }) });
      case 12: return respond({ content: JSON.stringify({ answer: '@count', citations: [] }) });
      default: throw Error('Unexpected extra request');
    }
  };
}

async function verify() {
  const parent = path.resolve(__dirname, '../work');
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, 'knowledge-agent-'));
  const profile = path.join(root, 'profile');
  const folder = path.join(root, '合成资料');
  const other = path.join(root, '补充通知');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, '课堂通知.md'), '交付时间为周三。');
  fs.mkdirSync(profile);
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, '作业说明.md'), '交付要求' + '甲'.repeat(236) + '交一份合成报告。' + '乙'.repeat(800) + '文末不应传输');
  const bootstrap = path.join(root, 'fixture.cjs');
  fs.writeFileSync(bootstrap, `
    const { app, dialog, BrowserWindow } = require('electron');
    app.setPath('userData', ${JSON.stringify(profile)});
    app.setPath('sessionData', ${JSON.stringify(profile)});
    // Each fixture owns a unique profile. Linux runners may lack Unix-domain sockets.
    if (process.platform === "linux") app.requestSingleInstanceLock = () => true;
    const folders = ${JSON.stringify([folder, other])};
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folders.shift()] });
    BrowserWindow.prototype.show = function() {};
    const loadFile = BrowserWindow.prototype.loadFile;
    BrowserWindow.prototype.loadFile = function(...args) {
      this.webContents.setBackgroundThrottling(false);
      return loadFile.apply(this, args);
    };
    (${provider.toString()})();
    require(${JSON.stringify(path.join(__dirname, 'main.cjs'))});
  `);
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.QISHI_DESKTOP_DEV_URL;
  delete env.QISHI_DEV_RESTART_SESSION;
  let application;
  try {
    application = await electron.launch({ executablePath: electronExecutable(), args: [bootstrap], env, timeout: 30000 });
    const page = await application.firstWindow();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForFunction(() => !!window.qishiDesktop?.knowledge?.knowledgeTool);
    const [, noticeFolderId] = await page.evaluate(async () => {
      const { knowledge, saveAiConfig } = window.qishiDesktop;
      await saveAiConfig({ endpoint: 'https://fixture.invalid/v1', model: 'synthetic', apiKey: '' });
      const ids = [];
      for (let index = 0; index < 2; index++) {
        const { id } = await knowledge.addFolder();
        ids.push(id);
        await knowledge.scanFolder(id);
        const file = (await knowledge.listFiles({ folderId: id })).files[0];
        await knowledge.parseFile(file.hash);
      }
      return ids;
    });
    await page.waitForFunction(async () => (await window.qishiDesktop.knowledge.getSearchIndexInfo()).parsedFiles === 2);
    const button = name => page.getByRole('button', { name, exact: true });
    await page.reload();
    await button('AI 助理').click();
    await button('问资料').click();
    await page.getByLabel('工具调用方式').waitFor();
    assert.equal(await page.locator('.knowledge-mode').getByRole('combobox').count(), 1);
    async function send(text) {
      await page.getByLabel('AI 消息', { exact: true }).fill(text);
      await button('发送').click();
    }
    const waitForProvider = key => application.evaluate(async (_electron, name) => {
      const step = global[name];
      const timeout = setTimeout(() => step.reject(Error('Missing provider event: ' + name)), 12000);
      try { return await step.promise; }
      finally { clearTimeout(timeout); }
    }, key);
    await send('根据作业资料查找交付要求和交付时间');
    const source = page.locator('.answer-sources button').filter({ hasText: '[E3]' });
    await source.click();
    await page.locator('.answer-sources blockquote').filter({ hasText: '交一份合成报告' }).waitFor();
    await page.getByLabel('工具调用方式').selectOption('json');
    await send('再检查一下要求');
    await page.getByText('已找到相关要求。[E1]', { exact: true }).waitFor();
    await button('退出资料问答').click();
    await send('你好');
    await page.getByText('普通对话已恢复', { exact: true }).waitFor();

    const requests = await application.evaluate(() => global.requests);
    assert.equal(requests.length, 7);
    assert.deepEqual(requests[0].tools.map(tool => tool.function.name), ['knowledge_catalog', 'knowledge_search', 'knowledge_read']);
    assert.equal(JSON.parse(requests[0].messages.at(-1).content).overview.data.searchable, 2);
    assert.doesNotMatch(JSON.stringify(requests[0].messages), /交一份合成报告|甲甲甲|周三/);
    assert.match(requests[1].messages.at(-1).content, /作业说明/);
    assert.equal(requests[2].messages.at(-1).tool_call_id, 'search');
    assert.match(requests[2].messages.at(-1).content, /交付时间为周三/);
    assert.match(requests[3].messages.at(-1).content, /交一份合成报告/);
    assert.doesNotMatch(JSON.stringify(requests), /文末不应传输|knowledge-agent-|[a-f0-9]{64}/);
    assert.equal(requests[4].tools, undefined);
    assert.equal(requests[4].response_format.type, 'json_object');
    assert.equal(requests[6].tools, undefined);
    assert.doesNotMatch(JSON.stringify(requests[6].messages), /合成报告|作业资料|交付要求|再检查一下/);
    await page.waitForFunction(async () => (await window.qishiDesktop.loadState()).chatHistory?.at(-1)?.text === '普通对话已恢复');
    const { chatHistory, tasks, events } = await page.evaluate(() => window.qishiDesktop.loadState());
    assert.doesNotMatch(JSON.stringify(chatHistory), /甲甲甲|乙乙乙|knowledge_search|contentFingerprint/);
    assert.equal(tasks.length + events.length, 0);
    await page.reload();
    await button('AI 助理').click();
    await button('问资料').waitFor();
    await source.click();
    await page.locator('.answer-sources blockquote').filter({ hasText: '交一份合成报告' }).waitFor();
    fs.writeFileSync(path.join(folder, '作业说明.md'), '更新后的交付要求。');
    await source.click();
    await page.getByText('原文已变化或暂时无法访问，请检查来源并重新检索。').waitFor();
    assert.equal(await page.locator('.answer-sources blockquote').count(), 0);

    // The first search result is already at the provider when the folder is disabled.
    await button('问资料').click();
    await send('课堂通知的交付时间是什么？');
    await button('停止生成').waitFor();
    const pending = await waitForProvider('noticeRequest');
    assert.equal(pending.messages.at(-1).tool_call_id, 'notice');
    assert.match(pending.messages.at(-1).content, /交付时间为周三/);
    const paused = await page.evaluate(id => window.qishiDesktop.knowledge.setFolderEnabled(id, false), noticeFolderId);
    assert.equal(paused.enabled, false);
    await application.evaluate(() => global.resumeNotice());
    await button('停止生成').waitFor({ state: 'hidden' });
    const afterPause = await application.evaluate(() => global.requests.slice(9));
    assert.doesNotMatch(JSON.stringify(afterPause), /交付时间为周三/, 'A disabled source was replayed in a later model request');
    assert.equal(afterPause.length, 0, 'A folder change should end the in-flight turn');

    // A deliberate stop preserves the question so that "继续" has a referent.
    const question = '合成问题 A：请列出资料库概览';
    const userRow = text => page.locator('.chat-message.user').filter({ hasText: text });
    await send(question);
    const interrupted = await waitForProvider('stopRequest');
    assert.equal(JSON.parse(interrupted.messages.at(-1).content).question, question);
    await button('停止生成').click();
    await waitForProvider('generationStopped');
    await button('停止生成').waitFor({ state: 'hidden' });
    await userRow(question).waitFor();
    await send('继续');
    const catalogReply = page.locator('.chat-message.assistant').filter({ hasText: '份可检索正文。' });
    await catalogReply.waitFor();
    const continued = await application.evaluate(() => global.requests[10].messages);
    assert.equal(JSON.parse(continued.at(-1).content).question, '继续');
    const context = continued.slice(1, -1);
    assert.ok(context.some(message => message.role === 'user' && message.content.includes(question)));
    assert.match(JSON.stringify(context), /已停止生成/);
    await page.waitForFunction(async () => (await window.qishiDesktop.loadState()).chatHistory?.at(-1)?.text.includes('份可检索正文。'));
    const savedHistory = () => page.evaluate(async () => (await window.qishiDesktop.loadState()).chatHistory);
    const beforeEdit = await savedHistory();
    assert.equal(beforeEdit.at(-2).text, '继续');

    // Cancelling an edit neither dispatches a request nor changes the saved exchange.
    const edit = userRow('继续').getByRole('button', { name: '编辑', exact: true });
    const editor = page.getByLabel('编辑提问', { exact: true });
    await edit.click();
    assert.equal(await editor.inputValue(), '继续');
    await editor.fill('这条草稿不应发送');
    await button('取消编辑').click();
    await editor.waitFor({ state: 'hidden' });
    await userRow('继续').waitFor();
    await catalogReply.waitFor();
    assert.deepEqual(await savedHistory(), beforeEdit);
    assert.equal(await application.evaluate(() => global.requests.length), 11);

    // Editing replaces only that question and its answer, including in the provider context.
    const replacement = '只统计剩余资料数量';
    await edit.click();
    await editor.fill(replacement);
    await button('重新发送').click();
    const countReply = '资料库中有一份资料。';
    await page.getByText(countReply, { exact: true }).waitFor();
    const afterEdit = await application.evaluate(() => global.requests.slice(11));
    assert.equal(afterEdit.length, 1);
    const resent = afterEdit[0].messages;
    assert.equal(JSON.parse(resent.at(-1).content).question, replacement);
    assert.deepEqual(resent.slice(1, -1), context, 'Only the original stopped exchange should precede the replacement');
    assert.doesNotMatch(JSON.stringify(resent.slice(1)), /份可检索正文。|这条草稿不应发送/);
    assert.equal(await userRow('继续').count(), 0);
    assert.equal(await catalogReply.count(), 0);
    await page.waitForFunction(async reply => (await window.qishiDesktop.loadState()).chatHistory?.at(-1)?.text === reply, countReply);
    const saved = await savedHistory();
    assert.deepEqual(saved.slice(0, -2), beforeEdit.slice(0, -2));
    assert.deepEqual(saved.slice(-2).map(message => message.text), [replacement, countReply]);
    assert.deepEqual(errors, []);
    console.log('PASS: single-library multi-folder native catalog/search/read, explicit JSON mode, citation reload and invalidation, bounded data, isolated ordinary chat, mid-turn folder disablement, stop/continue and edit/resend');
  } finally {
    await application?.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
