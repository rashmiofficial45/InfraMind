import { expect, test } from '@playwright/test';

test('an expired team session signs out even when the concurrent health check fails first', async ({ page }) => {
  let sessions = 0;
  let checks = 0;
  await page.route('**/api/auth/session', async route => {
    if (++sessions === 1) {
      return route.fulfill({ json: { _id: '1'.repeat(24), role: 'admin', email: 'team@example.test' } });
    }
    await new Promise(resolve => setTimeout(resolve, 100));
    await route.fulfill({ status: 401, json: {} });
  });
  await page.route('**/api/health', route => route.fulfill({ status: ++checks === 1 ? 200 : 503, json: {} }));
  await page.route('**/api/spaces', route => route.fulfill({ json: [] }));
  await page.route('**/api/conversations*', route => route.fulfill({ json: [] }));
  await page.goto('/team#copilot');
  await expect(page.locator('#copilot-question-input')).toBeVisible();
  await expect.poll(() => checks).toBe(1);
  expect(sessions).toBe(1);
  await expect(page.locator('.team-sign-in')).toBeVisible({ timeout: 15000 });
  expect(checks).toBe(2);
  expect(sessions).toBe(2);
});
