import { expect, test } from '@playwright/test';

test('opening a saved chat does not move the message box or the answers', async ({ page }) => {
  const id = '8'.repeat(24);
  const chat = { _id: '2'.repeat(24), title: 'Pump checks', updatedAt: new Date().toISOString(), spaceId: id };
  const turns = Array.from({ length: 8 }, (_, i) => ({ question: `What is the rating of unit ${i}?`, state: 'answered', citations: [],
    sources: [], answer: `# Pump manual\n\n- Unit ${i} runs at **4.${i} bar**.\n\n| Unit | Bar |\n| --- | --- |\n| ${i} | 4.${i} |` }));
  await page.addInitScript(() => {
    const shifts: number[] = [];
    Object.assign(window, { shifts });
    new PerformanceObserver(list => { for (const entry of list.getEntries()) shifts.push((entry as unknown as { value: number }).value); })
      .observe({ type: 'layout-shift', buffered: true });
  });
  await page.route('**/api/**', route => route.fulfill({ json: [] }));
  await page.route('**/api/auth/session', route => route.fulfill({ json: { _id: '1'.repeat(24), email: 'reader@example.test', role: 'operator' } }));
  await page.route('**/api/health', route => route.fulfill({ json: { database: true, ollama: true, chatReady: true, embeddingReady: true,
    busy: false, model: 'qwen3.5:4b-q4', embedding: 'x' } }));
  await page.route('**/api/spaces', route => route.fulfill({ json: [{ _id: id, name: 'Manuals', files: 1, parts: 3 }] }));
  await page.route('**/api/conversations/*', async route => {
    await new Promise(resolve => setTimeout(resolve, 150));
    await route.fulfill({ json: { ...chat, turns } });
  });
  await page.goto(`/team#spaces/${id}/chat/${chat._id}`);
  await expect(page.locator('.message-answer')).toHaveCount(8);
  await expect(page.locator('.message-answer table')).toHaveCount(8);
  await page.waitForTimeout(600);
  // 0.1 is the usual limit for a good score. Before the fix this was above 1 on a phone.
  expect(await page.evaluate(() => (window as unknown as { shifts: number[] }).shifts.reduce((sum, value) => sum + value, 0))).toBeLessThan(.1);
});
