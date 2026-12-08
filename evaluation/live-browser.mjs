import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium, devices, expect } from '@playwright/test';
import mongoose from 'mongoose';
import { createApp } from '../dist-server/server/app.js';
import { bootstrapAdmin } from '../dist-server/server/auth.js';
import { readConfig } from '../dist-server/server/config.js';
import { Chunk, Document, Operation, Session, User } from '../dist-server/server/models.js';
import { benchmarkPdf } from './benchmark-fixtures.mjs';

const output = resolve(process.env.INFRAMIND_EVAL_OUTPUT ?? '/tmp/inframind-live-browser');
const config = readConfig({ ...process.env, PUBLIC_ORIGIN: '' });
const database = new URL(config.uri);
const local = host => ['localhost', '127.0.0.1'].includes(host);
assert(local(database.hostname) && local(new URL(config.ollama).hostname), 'Use isolated loopback services.');
database.pathname = '/inframind_prod_browser_' + randomUUID().replaceAll('-', '');
config.uri = database.toString();
const email = 'live-browser@example.test';
const password = randomUUID();
const manifest = JSON.parse(await readFile(new URL('independent/manifest.json', import.meta.url), 'utf8'));
const checks = [];
const pageErrors = [];
let server;
let browser;
let page;
let origin;

async function check(name, run) {
  try {
    await run();
    checks.push({ name, passed: true });
  } catch (error) {
    checks.push({ name, passed: false, error: String(error.message).slice(0, 1800) });
    await page?.screenshot({ path: resolve(output, name + '-failure.png') }).catch(() => {});
  }
  console.log(JSON.stringify(checks.at(-1)));
}

async function upload(doc) {
  await page.goto(origin + '/#knowledge');
  await page.getByLabel('Document title').fill(doc.title);
  const fileInput = page.getByLabel('Choose a document file');
  if (doc.bytes) await fileInput.setInputFiles({ name: 'large-manual.pdf', mimeType: 'application/pdf', buffer: doc.bytes });
  else if (doc.file) await fileInput.setInputFiles(new URL('independent/' + doc.file, import.meta.url).pathname);
  else await page.getByRole('textbox', { name: 'Or paste text' }).fill(doc.text);
  await page.getByRole('button', { name: 'Index document', exact: true }).click();
  await expect(page.getByText('Document indexed.', { exact: true })).toBeVisible({ timeout: 90000 });
}

async function question(text, fresh = true) {
  if (fresh) await page.getByRole('button', { name: 'New chat' }).click();
  await page.getByRole('textbox', { name: 'Your question' }).fill(text);
  const response = page.waitForResponse(value => value.url().endsWith('/api/chat') && value.request().method() === 'POST', { timeout: 90000 });
  await page.getByRole('button', { name: 'Send question' }).click();
  const result = await response;
  assert.equal(result.status(), 200);
  await expect(page.getByRole('button', { name: 'Send question' })).toBeVisible();
  const id = await page.getByRole('combobox', { name: 'Saved conversations' }).inputValue();
  assert.match(id, /^[a-f0-9]{24}$/);
  const saved = await page.request.get(origin + '/api/conversations/' + id);
  assert.equal(saved.status(), 200);
  return (await saved.json()).turns.at(-1);
}

try {
  await mkdir(output, { recursive: true });
  await mongoose.connect(config.uri, { serverSelectionTimeoutMS: 6000 });
  await Promise.all([Chunk.init(), Document.init(), User.init(), Session.init()]);
  await bootstrapAdmin({ INFRAMIND_ADMIN_EMAIL: email, INFRAMIND_ADMIN_PASSWORD: password });
  server = createApp(config).listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + server.address().port;
  const ready = await fetch(origin + '/api/readyz');
  assert.equal(ready.status, 200);
  browser = await chromium.launch({ executablePath: process.env.INFRAMIND_BROWSER_EXECUTABLE, args: ['--disable-gpu'] });
  const desktop = await browser.newContext({ viewport: { width: 1366, height: 900 }, reducedMotion: 'reduce' });
  page = await desktop.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(origin + '/#knowledge');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Indexed documents' })).toBeVisible();

  for (const id of ['grants', 'research', 'facilities', 'route']) {
    await check('upload-' + id, () => upload(manifest.documents.find(doc => doc.id === id)));
  }
  await page.goto(origin + '/#copilot');
  await check('pdf-citation-desktop', async () => {
    const answer = await question('What 2026 award did the ledger show for Kite Lab?');
    assert.equal(answer.state, 'answered');
    assert.ok(answer.citations.length);
    await expect(page.locator('.message-answer').last()).toContainText('$6300');
    const citation = page.locator('.message-answer').last().getByRole('button', { name: /source/i }).first();
    await citation.press('Enter');
    const evidence = page.locator('.evidence-text');
    await expect(evidence).toContainText('Page 1');
    await expect(evidence).toHaveAttribute('data-passage-id', /.+/);
    await expect(evidence).toContainText('Kite Lab');
    await page.screenshot({ path: resolve(output, 'pdf-citation-desktop.png') });
  });
  for (const [id, name, selector, expected] of [
    ['I075', 'source-table', 'table', 'Harbor Garden'],
    ['I076', 'checklist', 'input[type=checkbox]', null],
    ['I073', 'code-block', 'pre code', 'head -n 1 reading.csv'],
  ]) {
    await check(name, async () => {
      const item = manifest.cases.find(test => test.id === id);
      const answer = await question(item.question);
      assert.equal(answer.state, 'answered');
      const structured = page.locator('.message-answer').last().locator(selector);
      await expect(structured.first()).toBeVisible();
      if (expected) await expect(structured.first()).toContainText(expected);
      if (name === 'checklist') {
        await expect(page.getByRole('checkbox', { name: /sample identifier/i })).toBeChecked();
        await expect(page.getByRole('checkbox', { name: /collection timestamp/i })).not.toBeChecked();
      }
      await page.screenshot({ path: resolve(output, name + '.png') });
    });
  }
  await check('cancel-and-retry', async () => {
    const text = 'Give the Harbor bookmobile closeout tasks as a checklist.';
    await page.getByRole('button', { name: 'New chat' }).click();
    const composer = page.getByRole('textbox', { name: 'Your question' });
    await composer.fill(text);
    await page.getByRole('button', { name: 'Send question' }).click();
    await page.getByRole('button', { name: 'Stop generation' }).click();
    await expect(page.getByRole('status')).toHaveText('Generation stopped.');
    await expect(composer).toHaveValue(text);
    await expect.poll(() => Operation.countDocuments({ kind: 'chat', outcome: 'cancelled' })).toBeGreaterThan(0);
    await page.screenshot({ path: resolve(output, 'cancel-and-retry.png') });
    const retried = await question(text, false);
    assert.equal(retried.state, 'answered');
    await expect(page.locator('.message-answer').last().getByRole('checkbox').first()).toBeVisible();
  });
  await check('mobile-saved-response', async () => {
    const mobile = await browser.newContext({ ...devices['Pixel 7'], storageState: await desktop.storageState(), reducedMotion: 'reduce' });
    const desktopPage = page;
    page = await mobile.newPage();
    page.on('pageerror', error => pageErrors.push(error.message));
    try {
      await page.goto(origin + '/#copilot');
      const list = page.getByRole('combobox', { name: 'Saved conversations' });
      const option = list.getByRole('option', { name: 'What 2026 award did the ledger show for Kite Lab?' });
      await expect(option).toBeAttached();
      await list.selectOption({ label: 'What 2026 award did the ledger show for Kite Lab?' });
      await expect(page.locator('.message-answer').last()).toContainText('$6300');
      const width = await page.locator('html').evaluate(element => ({ scroll: element.scrollWidth, view: element.clientWidth }));
      assert.ok(width.scroll <= width.view + 1, JSON.stringify(width));
      await page.screenshot({ path: resolve(output, 'mobile-saved-response.png'), fullPage: true });
    } finally {
      await mobile.close();
      page = desktopPage;
    }
  });
  await check('large-manual', async () => {
    await upload({ title: 'Synthetic 60-page facilities handbook', bytes: benchmarkPdf(60) });
    await expect(page.getByText('60 PDF pages', { exact: true })).toBeVisible();
    await page.goto(origin + '/#copilot');
    const answer = await question('What is the facility 60 audit interval?');
    assert.equal(answer.state, 'answered');
    assert.ok(answer.sources.some(source => source.page === 60));
    await expect(page.locator('.message-answer').last()).toContainText('80 days');
    await page.screenshot({ path: resolve(output, 'large-manual.png') });
  });
  await writeFile(resolve(output, 'checks.json'), JSON.stringify({ checks, pageErrors }, null, 2) + '\n');
  if (checks.some(result => !result.passed) || pageErrors.length) process.exitCode = 1;
} finally {
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
  if (/^inframind_prod_browser_[a-f0-9]{32}$/.test(mongoose.connection.name ?? '')) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}
