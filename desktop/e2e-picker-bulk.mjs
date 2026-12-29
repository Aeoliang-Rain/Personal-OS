// Run with Playwright Chromium installed or point CHROMIUM_EXECUTABLE at an existing Chromium build.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import tailwindcss from '@tailwindcss/postcss';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../', import.meta.url));
const work = path.join(root, 'work');
await fs.mkdir(work, { recursive: true });
const fixture = await fs.mkdtemp(path.join(work, 'picker-bulk-'));
let browser;
try {
  await fs.writeFile(path.join(fixture, 'index.html'),
    '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="./fixture.jsx"></script></body></html>');
  await fs.writeFile(path.join(fixture, 'fixture.jsx'), `
    import { createRoot } from 'react-dom/client';
    import '@/app/globals.css';
    import { Dialog } from '@/components/ui/dialog';
    import { useState } from 'react';
    const values = { milestones: [
      { id: 'a', title: '展览', date: '2030-01-02', annual: false, note: '' },
      { id: 'b', title: '入学', date: '2029-11-01', annual: false, note: '' }],
      picker: [{ id: 'a', title: '午饭', options: ['面馆','食堂'] }, { id: 'b', title: '书目', options: ['甲','乙'] }] };
    const model = { ready: true, values, snapshot: { values } };

    import { PickerManager } from '@/modules/personal-tools/picker-manager';
    function Fixture() {
      const [activeId, select] = useState('a');
      const [result, setResult] = useState('');
      return <Dialog open><PickerManager model={model} session={{ activeId, select, result, setResult }} /></Dialog>;
    }
    createRoot(document.getElementById('root')).render(<Fixture />);
  `);
  await build({
    root: fixture, base: './', configFile: false, logLevel: 'warn',
    resolve: { alias: { '@': root } }, oxc: { jsx: { runtime: 'automatic' } },
    css: { postcss: { plugins: [tailwindcss({ base: root })] } },
  });
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE || undefined });
  const page = await browser.newPage({ viewport: { width: 420, height: 800 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // All module assets are fulfilled from this run's build. The page never reaches the network.
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://fixture.test') return route.abort();
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    return route.fulfill({ path: path.join(fixture, 'dist', file) });
  });
  await page.goto('https://fixture.test/');
  await page.getByRole('button', { name: '批量添加' }).click();
  const input = page.locator('textarea');
  await input.fill('食堂\n中餐\n中餐\n\n西餐');
  await page.getByText(/净新增 2 项/).waitFor();
  assert.ok(await input.evaluate(el => el.clientWidth >= el.parentElement.clientWidth - 4));
  assert.ok(await input.evaluate(el => el === document.activeElement));
  await page.keyboard.press('Tab');
  assert.ok(await page.getByRole('button', { name: '确认添加有效项' }).evaluate(el => el === document.activeElement));
  await page.getByRole('button', { name: '取消批量添加' }).click();
  assert.equal(await input.count(), 0);
  console.log('PASS: bulk entry width, preview, focus and cancellation');
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await fs.rm(fixture, { recursive: true, force: true });
}
