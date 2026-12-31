import { expect, test } from '@playwright/test';

const id = '8'.repeat(24);
const file = (n: number) => ({ _id: String(n).repeat(24), title: `Manual ${n}.pdf`, parts: 3, pages: 1, createdAt: new Date().toISOString() });
const job = (n: number, status: string) => ({ _id: String(n).repeat(24), title: `Manual ${n}.pdf`, status, parts: 3, indexedParts: 1, processingVersion: 1 });

test('finished uploads appear without a reload, one by one and after a visit to the chat', async ({ page }) => {
  let ready = [file(1)];
  let jobs = [job(2, 'embedding'), job(3, 'queued'), job(4, 'queued')];
  await page.route('**/api/**', route => route.fulfill({ json: [] }));
  await page.route('**/api/auth/session', route => route.fulfill({ json: { _id: '1'.repeat(24), email: 'reader@example.test', role: 'operator' } }));
  await page.route('**/api/health', route => route.fulfill({ json: { database: true, ollama: true, chatReady: true, embeddingReady: true,
    busy: false, model: 'qwen3.5:4b-q4', embedding: 'x' } }));
  await page.route('**/api/spaces', route => route.fulfill({ json: [{ _id: id, name: 'Manuals', files: 1, parts: 3 }] }));
  await page.route('**/api/spaces/*/files', route => route.fulfill({ json: ready }));
  await page.route('**/api/spaces/*/files/progress', route => route.fulfill({ json: jobs }));
  await page.goto('/team#spaces/' + id);
  const row = (n: number) => page.getByText(`Manual ${n}.pdf`).first();
  await expect(row(1)).toBeVisible();
  await expect(page.locator('.file-stat-health')).toHaveText('3 updating');
  // One file finishes while two are still waiting.
  ready = [file(1), file(2)];
  jobs = [job(3, 'embedding'), job(4, 'queued')];
  await expect(page.locator('.file-stat').first()).toContainText('2', { timeout: 6000 });
  await expect(page.locator('.file-stat-health')).toHaveText('2 updating');
  // The other two finish while the reader is in the chat.
  await page.evaluate(space => { location.hash = `spaces/${space}/chat`; }, id);
  await expect(page.locator('.file-stat')).toHaveCount(0);
  ready = [1, 2, 3, 4].map(file);
  jobs = [];
  await page.evaluate(space => { location.hash = 'spaces/' + space; }, id);
  await expect(page.locator('.file-stat').first()).toContainText('4');
  await expect(page.locator('.file-stat-health')).toHaveText('All ready');
});
