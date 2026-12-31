import { expect, test, type Page } from '@playwright/test';
import { openTeamSidebar } from './team-login';

const space = { _id: '6'.repeat(24), name: 'My files', files: 1, parts: 4 };
const turn = { question: 'Where?', answer: 'At the station.', sources: [], citations: [], state: 'answered' };
const chat = { _id: '7'.repeat(24), spaceId: space._id, title: 'Harbor shifts', updatedAt: new Date().toISOString(), turns: [turn] };

async function open(page: Page, hash: string, chats: object[]) {
  await page.route('**/api/**', route => route.fulfill({ json: [] }));
  await page.route('**/api/auth/session', route => route.fulfill({ json: { _id: '1'.repeat(24), email: 'reader@example.test', role: 'operator' } }));
  await page.route('**/api/health', route => route.fulfill({ json: { database: true, ollama: true, chatReady: true, embeddingReady: true,
    busy: false, model: 'qwen3.5:4b-q4', embedding: 'x' } }));
  await page.route('**/api/spaces', route => route.fulfill({ json: [space] }));
  await page.route('**/api/spaces/*/files', route => route.fulfill({ json: [{ _id: 'a'.repeat(24), title: 'Guide.md', parts: 4,
    createdAt: new Date().toISOString() }] }));
  await page.route('**/api/conversations?scope=all', route => route.fulfill({ json: chats }));
  await page.route('**/api/conversations/' + chat._id, route => route.fulfill({ json: chat }));
  await page.goto('/team' + hash);
}

test('the account menu works from the keyboard and opens its dialogs', async ({ page }) => {
  await open(page, '#files', []);
  await openTeamSidebar(page);
  await expect(page.getByText('Chats you start')).toBeVisible();
  const account = page.getByRole('button', { name: 'Account', exact: true });
  await account.click();
  const menu = page.getByRole('menu', { name: 'Account' });
  await expect(menu).toContainText('reader@example.test');
  await expect(menu.getByRole('menuitem', { name: 'Search' })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(menu.getByRole('menuitem', { name: 'Log out' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(account).toBeFocused();
  const before = await page.evaluate(() => document.documentElement.dataset.theme);
  await account.click();
  await menu.getByRole('menuitem', { name: /theme/ }).click();
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).not.toBe(before);
  await account.click();
  await menu.getByRole('menuitem', { name: 'Keyboard shortcuts' }).click();
  await expect(page.getByRole('dialog', { name: /shortcuts/i })).toBeVisible();
});

test('a failed pin is reported and new questions in an old chat follow a divider', async ({ page }) => {
  await open(page, '#spaces/' + space._id + '/chat/' + chat._id, [chat]);
  await page.route('**/api/conversations/' + chat._id, route => route.fulfill(route.request().method() === 'PATCH'
    ? { status: 503, json: { error: 'Pinning is unavailable' } } : { json: chat }));
  await page.route('**/api/chat', route => route.fulfill({ contentType: 'text/event-stream', body: 'data: ' + JSON.stringify({
    type: 'done', ...turn, answer: 'At noon.', conversationId: chat._id }) + '\n\n' }));
  await expect(page.locator('.message-answer')).toHaveCount(1);
  await expect(page.getByRole('separator', { name: 'New' })).toHaveCount(0);
  await page.getByLabel('Your question').fill('When?');
  await page.getByLabel('Send question').click();
  await expect(page.locator('.turn').nth(1).getByRole('separator', { name: 'New' })).toBeVisible();
  await openTeamSidebar(page);
  await page.getByRole('button', { name: 'Options for Harbor shifts' }).click();
  await page.getByRole('menuitem', { name: 'Pin' }).click();
  await expect(page.getByText('Pinning is unavailable')).toBeVisible();
});

test('a question can be copied and edited, and shows when it was asked', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => { document.documentElement.dataset.copied = text; } } });
  });
  const asked = new Date(); asked.setHours(0, 5, 0, 0);
  const timed = { ...chat, turns: [turn, { ...turn, question: 'Which platform?', askedAt: asked.toISOString() }] };
  await open(page, '#spaces/' + space._id + '/chat/' + chat._id, [timed]);
  await page.route('**/api/conversations/' + chat._id, route => route.fulfill({ json: timed }));
  await page.reload();
  const [old, recent] = [page.locator('.turn').nth(0), page.locator('.turn').nth(1)];
  // Chats saved before times were recorded show no time rather than a guess.
  await expect(old.locator('.question-actions time')).toHaveCount(0);
  await expect(recent.locator('.question-actions time')).toContainText(':05');
  await recent.getByRole('button', { name: 'Copy question' }).click();
  await expect(recent.getByText('Copied')).toBeAttached();
  expect(await page.evaluate(() => document.documentElement.dataset.copied)).toBe('Which platform?');
  await recent.getByRole('button', { name: 'Edit question' }).click();
  await expect(page.getByLabel('Your question')).toHaveValue('Which platform?');
  await expect(page.getByLabel('Your question')).toBeFocused();
  await expect(recent.getByRole('button', { name: 'Edit question' })).toBeDisabled();
});
