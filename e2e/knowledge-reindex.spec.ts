import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import mongoose from 'mongoose';
import { Document } from '../server/models';
import type { DocumentRecord, Evidence } from '../shared/contracts';

const password = 'synthetic-browser-test-password';
const title = 'Willow grant ledger reindex test';
const fixture = fileURLToPath(new URL('../evaluation/independent/fixtures/grant-ledger.pdf', import.meta.url));

test.use({ screenshot: 'only-on-failure' });

test('PDF upload, reindex and visibility work with real Ollama', async ({ page, browser }, testInfo) => {
  test.skip(!process.env.INFRAMIND_BROWSER_OLLAMA_URL, 'Set INFRAMIND_BROWSER_OLLAMA_URL to run against loopback Ollama.');
  test.setTimeout(120_000);
  await page.goto('/#knowledge');
  await page.getByLabel('Email address').fill('browser-test@example.test');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  const upload = async (label: string, visibility: 'workspace' | 'admin') => {
    await page.getByLabel('Document title').fill(label);
    await page.getByLabel('Choose a document file').setInputFiles(fixture);
    await page.getByLabel('Visibility').selectOption(visibility);
    const response = page.waitForResponse(item => item.url().endsWith('/api/documents') && item.request().method() === 'POST');
    await page.getByRole('button', { name: 'Index document' }).click();
    return response;
  };
  const initial = await upload(title, 'workspace');
  expect(initial.status()).toBe(201);
  const pdf: DocumentRecord = await initial.json();
  expect(pdf.pages).toBe(2);
  const row = page.getByRole('listitem').filter({ has: page.getByText(title, { exact: true }) });
  await expect(row).toContainText('2 PDF pages');
  expect((await upload('Identical test copy', 'workspace')).status()).toBe(200);
  await expect(page.getByText('An identical document is already indexed for this visibility.')).toBeVisible();
  await expect(page.getByText('Identical test copy', { exact: true })).toHaveCount(0);

  async function evidence() {
    const result = await page.request.post('/api/retrieve', { data: { query: 'When do appeals close after 10 calendar days?', strategy: 'keyword', corpus: 'documents' } });
    expect(result.ok()).toBe(true);
    const payload: { sources: Evidence[] } = await result.json();
    const match = payload.sources.find(source => source.recordId === pdf._id && source.page === 2);
    expect(match?.text).toContain('17:15');
    expect(match?.passageId).toBeTruthy();
    return match?.passageId;
  }
  const previousPassage = await evidence();
  const testUri = process.env.INFRAMIND_BROWSER_TEST_URI;
  if (!testUri || !/^\/inframind_browser_[a-f0-9]{32}$/.test(new URL(testUri).pathname)) {
    throw new Error('The reindex smoke test requires the disposable browser database.');
  }
  await mongoose.connect(testUri);
  try {
    const result = await Document.updateOne({ _id: pdf._id }, { indexVersion: 0 });
    expect(result.modifiedCount).toBe(1);
  }
  finally { await mongoose.disconnect(); }
  await page.reload();
  await expect(row).toContainText('Index update available.');
  await row.screenshot({ path: testInfo.outputPath('index-update-available.png') });
  await page.getByRole('button', { name: `Re-index ${title}` }).click();
  await expect(page.getByText('Document index updated.')).toBeVisible({ timeout: 60_000 });
  await expect(row).not.toContainText('Index update available.');
  await expect(row).toContainText('2 PDF pages');
  expect(await evidence()).not.toBe(previousPassage);

  const privateTitle = 'Administrator grant ledger reindex test';
  const privatePdf = await upload(privateTitle, 'admin');
  expect(privatePdf.status()).toBe(201);
  const privateRecord: DocumentRecord = await privatePdf.json();
  await expect(page.getByRole('listitem').filter({ hasText: privateTitle })).toContainText('Admin only');
  await page.screenshot({ path: testInfo.outputPath('knowledge-after-reindex.png'), fullPage: true });
  const operator = 'browser-reindex-operator@example.test';
  const created = await page.request.post('/api/admin/users', { data: { email: operator, password, role: 'operator' } });
  expect(created.status()).toBe(201);
  const context = await browser.newContext({ baseURL: new URL(page.url()).origin });
  try {
    const operatorPage = await context.newPage();
    await operatorPage.goto('/#knowledge');
    await operatorPage.getByLabel('Email address').fill(operator);
    await operatorPage.getByLabel('Password').fill(password);
    await operatorPage.getByRole('button', { name: 'Sign in' }).click();
    await expect(operatorPage.getByText(title, { exact: true })).toBeVisible();
    await expect(operatorPage.getByText(privateTitle, { exact: true })).toHaveCount(0);
    expect((await operatorPage.request.post(`/api/documents/${privateRecord._id}/reindex`, { data: {} })).status()).toBe(404);
  } finally { await context.close(); }
});
