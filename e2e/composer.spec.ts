import { expect, test, type Page } from '@playwright/test';

const space = { _id: '6'.repeat(24), name: 'My files', files: 3, parts: 12 };
const files = [
  { _id: 'a'.repeat(24), title: 'Release guide.md', parts: 4 },
  { _id: 'b'.repeat(24), title: 'Server manual.pdf', parts: 8 },
  { _id: 'c'.repeat(24), title: 'Draft notes.txt', parts: 0, status: 'embedding' },
].map(file => ({ ...file, createdAt: new Date().toISOString() }));

async function open(page: Page) {
  const requests: Record<string, unknown>[] = [];
  await page.route('**/api/**', route => route.fulfill({ json: [] }));
  await page.route('**/api/auth/session', route => route.fulfill({ json: { _id: '1'.repeat(24), email: 'reader@example.test', role: 'operator' } }));
  await page.route('**/api/health', route => route.fulfill({ json: { database: true, ollama: true, chatReady: true, embeddingReady: true,
    busy: false, model: 'qwen3.5:4b-q4', embedding: 'x' } }));
  await page.route('**/api/spaces', route => route.fulfill({ json: [space] }));
  await page.route('**/api/spaces/*/files', route => route.fulfill({ json: files }));
  await page.route('**/api/chat', route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ contentType: 'text/event-stream', body: 'data: ' + JSON.stringify({ type: 'done', state: 'answered',
      answer: 'Answer', sources: [], citations: [], conversationId: '7'.repeat(24) }) + '\n\n' });
  });
  await page.goto('/team#spaces/' + space._id + '/chat');
  await expect(page.getByRole('button', { name: 'Tag a file' })).toBeVisible();
  return requests;
}

test('@ tags a file from the keyboard and scopes the questions that follow', async ({ page }) => {
  const requests = await open(page);
  const input = page.getByLabel('Your question');
  const menu = page.getByRole('listbox', { name: 'Tag a file' });
  await input.pressSequentially('mail me@example.com');
  await expect(menu).toHaveCount(0);
  await input.fill('');
  await input.pressSequentially('Summarize @');
  await expect(menu.getByRole('option')).toHaveCount(2);
  await expect(page.getByText('1 file is still processing.')).toBeVisible();
  await input.press('ArrowDown');
  await expect(menu.getByRole('option', { name: /Server manual/ })).toHaveAttribute('aria-selected', 'true');
  await input.pressSequentially('rel');
  await expect(menu.getByRole('option')).toHaveText([/Release guide/]);
  await input.press('Enter');
  await expect(menu).toHaveCount(0);
  await expect(page.getByLabel('Remove tag Release guide.md')).toBeVisible();
  await expect(input).toHaveValue('Summarize ');
  await input.pressSequentially('it');
  await input.press('Enter');
  await expect(page.locator('.turn-actions')).toHaveCount(1);
  await expect(page.getByLabel('Remove tag Release guide.md')).toBeVisible();
  await input.fill('And then?');
  await input.press('Enter');
  await expect(page.locator('.turn-actions')).toHaveCount(2);
  await input.press('Backspace');
  await expect(page.getByLabel(/Remove tag/)).toHaveCount(0);
  await input.fill('What does @server manual.pdf say');
  await input.press('Enter');
  await expect(page.locator('.turn-actions')).toHaveCount(3);
  await page.getByLabel('Remove tag Server manual.pdf').click();
  await input.fill('Everything');
  await input.press('Enter');
  await expect(page.locator('.turn-actions')).toHaveCount(4);
  expect(requests.map(item => [item.question, item.fileId])).toEqual([
    ['Summarize it', files[0]._id], ['And then?', files[0]._id], ['What does server manual.pdf say', files[1]._id], ['Everything', undefined],
  ]);
});

test('/ inserts prompts and runs actions with the mouse or keyboard', async ({ page }) => {
  const requests = await open(page);
  const input = page.getByLabel('Your question');
  const menu = page.getByRole('listbox', { name: 'Commands' });
  await page.getByRole('button', { name: 'Commands' }).click();
  await expect(menu).toBeVisible();
  await menu.getByRole('option', { name: /compare/ }).click();
  await expect(input).toHaveValue('Compare ');
  await expect(input).toBeFocused();
  await input.fill('');
  await input.pressSequentially('/std');
  await expect(menu).toHaveCount(0);
  await input.fill('');
  await input.pressSequentially('/fi');
  await input.press('Tab');
  await expect(input).toHaveValue('@');
  await page.getByRole('option', { name: /Server manual/ }).click();
  await expect(page.getByLabel('Remove tag Server manual.pdf')).toBeVisible();
  const structured = page.getByRole('button', { name: 'Structured' });
  const before = await structured.getAttribute('aria-pressed');
  await input.pressSequentially(before === 'true' ? '/standard' : '/structured');
  await input.press('Enter');
  await expect(structured).toHaveAttribute('aria-pressed', before === 'true' ? 'false' : 'true');
  await expect(input).toHaveValue('');
  await input.pressSequentially('/');
  await input.press('Escape');
  await expect(menu).toHaveCount(0);
  await input.pressSequentially('download fails');
  await input.press('Enter');
  await expect(page.locator('.turn-actions')).toHaveCount(1);
  expect(requests[0].question).toBe('/download fails');
  await input.pressSequentially('/new');
  await input.press('Enter');
  await expect(page.locator('.turn')).toHaveCount(0);
  await expect(page.getByLabel(/Remove tag/)).toHaveCount(0);
  await input.pressSequentially('/upload');
  await input.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Add files' })).toBeVisible();
});
