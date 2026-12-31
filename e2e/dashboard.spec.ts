import { expect, test, type Page } from '@playwright/test';
import { openTeamSidebar, signInToTeam } from './team-login';

test('workspace chat history survives reload, search, rename, pin and deletion', async ({ page }) => {
  await page.goto('/team');
  await signInToTeam(page);
  const composer = page.getByRole('textbox', { name: 'Your question' });
  await expect(page.getByRole('button', { name: 'Upload files' })).toBeVisible();
  await composer.fill('Draft for the next chat');
  await openTeamSidebar(page);
  await page.getByRole('link', { name: 'Files', exact: true }).click();
  await expect(page.getByRole('button', { name: 'browse files' })).toBeVisible();
  await page.getByRole('link', { name: 'New chat', exact: true }).click();
  await expect(composer).toHaveValue('Draft for the next chat');
  // Exercise the real history API using the model-free empty team knowledge base.
  await openTeamSidebar(page);
  await page.getByRole('link', { name: 'Copilot', exact: true }).click();
  await expect(composer).toHaveAttribute('placeholder', 'Ask your workspace…');
  const question = 'What is the synthetic alert threshold?';
  await composer.fill(question);
  await page.getByLabel('Send question').click();
  await expect(page).toHaveURL(/#copilot\/[a-f0-9]{24}$/);
  await page.reload();
  await expect(page.locator('.message-answer')).toContainText('The available evidence');
  await expect(page.locator('.question-actions time')).toBeVisible();
  await composer.fill('A follow-up to keep');
  await openTeamSidebar(page);
  await page.getByRole('button', { name: 'Options for ' + question }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await page.getByLabel('Chat title', { exact: true }).fill('Harbor shifts');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'Options for Harbor shifts' }).click();
  await page.getByRole('menuitem', { name: 'Pin' }).click();
  await expect(page.getByRole('heading', { name: 'Pinned' })).toBeVisible();
  await expect(page.getByText('Chats you start')).toBeVisible();
  await page.getByRole('button', { name: 'Pinned' }).click();
  await expect(page.getByRole('button', { name: 'Harbor shifts', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Pinned' }).click();
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(composer).toHaveValue('');
  await composer.fill('Draft for the next chat');
  await openTeamSidebar(page);
  const search = page.getByLabel('Search chat titles');
  await search.fill('absent term');
  await expect(page.getByText('No matching chats.')).toBeVisible();
  await search.fill('harbor');
  await page.getByRole('button', { name: 'Harbor shifts', exact: true }).click();
  await expect(composer).toHaveValue('A follow-up to keep');
  await expect(page.locator('.message-answer')).toHaveCount(1);
  await openTeamSidebar(page);
  await page.getByRole('button', { name: 'Options for Harbor shifts' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await page.getByRole('button', { name: 'Delete chat', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Options for Harbor shifts' })).toHaveCount(0);
  await expect(page).toHaveURL(/#copilot$/);
  await expect(composer).toHaveValue('Draft for the next chat');
});

// Layout fixtures stay independent of the sign-in limit. The lifecycle test above
// exercises real authentication, persistence and scoped API access.
async function openFixture(page: Page, path: string, ready = true) {
  await page.route('**/api/health', route => route.fulfill({ json: { chatReady: ready, embeddingReady: ready } }));
  await page.route('**/api/auth/session', route => route.fulfill({
    json: { _id: '1'.repeat(24), email: 'reader@example.test', role: 'operator' },
  }));
  await page.route('**/api/spaces/*/files/progress', route => route.fulfill({ json: [] }));
  await page.goto(path);
}

test('the file library keeps search, space options and file actions usable on narrow screens', async ({ page }) => {
  const space = { _id: 'a'.repeat(24), name: 'My files', files: 1, parts: 3 };
  const file = { _id: 'b'.repeat(24), title: 'Monthly operating results and forecasts.pdf', pages: 7,
    createdAt: '2026-05-04T09:00:00Z', parts: 3 };
  await page.route('**/api/spaces', route => route.fulfill({ json: [space] }));
  await page.route('**/api/spaces/*/files', route => route.fulfill({ json: [file] }));
  await page.route('**/api/conversations?scope=all', route => route.fulfill({ json: [] }));
  await page.route('**/api/retrieve', route => route.fulfill({ json: { sources: [{
    id: 1, title: file.title, page: 3, text: 'Monthly sales improved.', score: .81, part: 2, semantic: null,
  }] } }));
  await page.setViewportSize({ width: 320, height: 720 });
  await openFixture(page, '/team#files');
  const library = page.getByRole('region', { name: 'Space files' });
  await expect(library.getByRole('button', { name: 'Add files' })).toBeVisible();
  await expect(library.locator('.space-file')).toContainText('7 pages');
  await expect(library.locator('.file-status')).toHaveText('Ready');
  const menu = library.locator('.space-menu summary');
  await menu.press('Enter');
  await library.getByRole('button', { name: 'Delete space' }).press('Escape');
  await expect(menu).toBeFocused();
  await expect(library.getByRole('button', { name: 'Delete space' })).toBeHidden();
  await menu.click();
  await library.getByRole('button', { name: 'Rename space' }).click();
  await expect(page.getByRole('dialog', { name: 'Rename space' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeFocused();
  await library.getByText('File types and limits').click();
  await expect(library.getByText(/750 pages/)).toBeVisible();
  await library.getByLabel('Search file contents').fill('sales');
  await library.getByLabel('Search method').selectOption('keyword');
  const request = page.waitForRequest('**/api/retrieve');
  await library.getByRole('button', { name: 'Search files' }).click();
  expect((await request).postDataJSON()).toMatchObject({ query: 'sales', spaceId: space._id, strategy: 'keyword' });
  await expect(library.locator('mark')).toHaveText('sales');
  await expect(library.locator('.space-hit')).toContainText('Page 3');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await library.getByLabel('Clear search').click();
  await expect(library.getByLabel('Search file contents')).toBeFocused();
  await expect(library.locator('.space-hit')).toHaveCount(0);
  await library.getByRole('button', { name: 'Ask about ' + file.title }).click();
  await expect(page.getByLabel('Remove tag ' + file.title)).toBeVisible();
});

test('dropping at the end of a long folder reveals the selection and waits for confirmation', async ({ page }) => {
  const files = Array.from({ length: 24 }, (_, i) => ({
    _id: i.toString(16).padStart(24, '0'), title: `Notes-${i}.md`, parts: 1, createdAt: new Date().toISOString(),
  }));
  const space = { _id: 'a'.repeat(24), name: 'My files', files: files.length, parts: files.length };
  let uploads = 0;
  await page.route('**/api/spaces', route => route.fulfill({ json: [space] }));
  await page.route('**/api/conversations?scope=all', route => route.fulfill({ json: [] }));
  await page.route('**/api/spaces/*/files', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: files });
    uploads++;
    // The list is read again after an upload, so the server must include the new file in it.
    const added = { ...files[0], _id: 'c'.repeat(24), title: 'Readme.txt' };
    files.unshift(added);
    return route.fulfill({ status: 201, json: added });
  });
  await page.setViewportSize({ width: 1280, height: 840 });
  await openFixture(page, '/team#files');
  const row = page.getByText(files.at(-1)!.title, { exact: true });
  await row.scrollIntoViewIfNeeded();
  await expect(page.getByRole('button', { name: 'Add files' })).not.toBeInViewport();
  const dataTransfer = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['Sample'], 'Readme.txt', { type: 'text/plain' }));
    return transfer;
  });
  await row.dispatchEvent('dragover', { dataTransfer });
  await expect(page.getByText('Release to add files')).toBeVisible();
  await row.dispatchEvent('drop', { dataTransfer });
  await dataTransfer.dispose();
  await expect(page.locator('.space-queue')).toContainText('Readme.txt');
  await expect(page.getByRole('button', { name: 'Upload 1 file' })).toBeInViewport();
  await expect(page.getByText('Release to add files')).toBeHidden();
  expect(uploads).toBe(0);
  await page.getByRole('button', { name: 'Upload 1 file' }).click();
  await expect(page.locator('.space-file')).toHaveCount(25);
  await expect(page.locator('.space-heading')).toContainText('25 files');
  expect(uploads).toBe(1);
  await page.getByRole('button', { name: 'Dismiss' }).click();
  const picker = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Add files', exact: true }).click();
  await (await picker).setFiles({ name: 'More.txt', mimeType: 'text/plain', buffer: Buffer.from('more') });
  await page.getByRole('button', { name: 'Remove selection More.txt' }).click();
  await expect(page.locator('.space-queue')).toHaveCount(0);
  expect(uploads).toBe(1);
});

test('desktop history follows the source space from Files and keeps scopes separate', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const spaceId = 'a'.repeat(24);
  const otherId = 'b'.repeat(24);
  const thread = { _id: 'c'.repeat(24), spaceId: otherId, updatedAt: new Date().toISOString(), title: 'Field notes' };
  await page.route('**/api/spaces', route => route.fulfill({ json: [
    { _id: spaceId, name: 'My files', files: 0, parts: 0 },
    { _id: otherId, name: 'Station', files: 1, parts: 3 },
  ] }));
  await page.route('**/api/spaces/*/files', route => route.fulfill({ json: route.request().url().includes(otherId)
    ? [{ _id: 'e'.repeat(24), title: 'Station.pdf', pages: 3, parts: 3, createdAt: new Date().toISOString() }] : [] }));
  await page.route('**/api/conversations?scope=all', route => route.fulfill({ json: [thread] }));
  await page.route('**/api/conversations/' + thread._id, route => route.fulfill({ json: { ...thread,
    turns: [{ question: 'Where?', answer: 'At the station.', sources: [], state: 'answered' }] } }));
  await openFixture(page, '/team#files');
  await expect(page.getByRole('heading', { name: 'My files' })).toBeVisible();
  await page.getByLabel('Collapse sidebar').click();
  await page.keyboard.press('Control+k');
  await expect(page.getByLabel('Search commands, spaces and chats')).toBeFocused();
  await page.getByRole('option', { name: /Field notes/ }).click();
  await expect(page.locator('.message-answer')).toContainText('At the station.');
  await expect(page.getByRole('combobox', { name: 'Search files' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Tag a file' }).click();
  await expect(page.getByRole('listbox', { name: 'Tag a file' }).getByRole('option')).toHaveText([/Station.pdf/]);
  await page.keyboard.press('Escape');
  await page.getByLabel('Your question').fill('Station follow-up');
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'My files' })).toBeVisible();
  await page.goForward();
  await expect(page.getByLabel('Your question')).toHaveValue('Station follow-up');
  await page.getByLabel('View files in Station').click();
  await expect(page.getByText('Station.pdf', { exact: true })).toBeVisible();
  await openTeamSidebar(page);
  await page.getByRole('link', { name: 'Files', exact: true }).click();
  await expect(page.getByText('Station.pdf', { exact: true })).toBeVisible();
});

test('an empty folder sends general questions from the keyboard and the send button', async ({ page }) => {
  const space = { _id: '6'.repeat(24), name: 'Empty folder', files: 0, parts: 0 };
  const conversationId = '7'.repeat(24);
  const requests: object[] = [];
  await page.route('**/api/spaces', route => route.fulfill({ json: [space] }));
  await page.route('**/api/spaces/*/files', route => route.fulfill({ json: [] }));
  await page.route('**/api/conversations?scope=all', route => route.fulfill({ json: [] }));
  await page.route('**/api/chat', route => {
    requests.push(route.request().postDataJSON());
    const frames = [{ type: 'token', text: 'Example' }, { type: 'done', state: 'general', answer: 'Example',
      sources: [], citations: [], conversationId }];
    return route.fulfill({ contentType: 'text/event-stream', body: frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join('') });
  });
  await openFixture(page, '/team');
  const input = page.getByLabel('Your question');
  const send = page.getByLabel('Send question');
  await input.fill('   ');
  await expect(send).toBeDisabled();
  await input.fill('what is dns');
  await expect(send).toBeEnabled();
  await input.press('Enter');
  await expect(page.locator('.assistant-label')).toContainText('General answer');
  await expect(page.locator('.turn-actions')).toHaveCount(1);
  await input.fill('How does it work?');
  await send.click();
  await expect(page.locator('.turn-actions')).toHaveCount(2);
  await expect(page.locator('.citation')).toHaveCount(0);
  expect(requests).toMatchObject([
    { spaceId: space._id, general: true, question: 'what is dns' },
    { spaceId: space._id, general: true, conversationId, question: 'How does it work?' },
  ]);
});

test('uploading a file in an empty folder switches the composer to document answers', async ({ page }) => {
  // Simulate the indexing boundary. The browser must not start a local model.
  const space = { _id: '3'.repeat(24), name: 'Reports', files: 0, parts: 0 };
  const file = { _id: '4'.repeat(24), title: 'Metrics.csv', parts: 1, createdAt: new Date().toISOString() };
  await page.route('**/api/chat', route => route.fulfill({ status: 409, json: { error: 'Test complete' } }));
  await page.route('**/api/spaces', route => route.fulfill({ json: [space] }));
  await page.route('**/api/spaces/*/files', route => {
    if (route.request().method() === 'POST') {
      space.files = space.parts = 1;
      return route.fulfill({ status: 201, json: file });
    }
    return route.fulfill({ json: space.files ? [file] : [] });
  });
  await page.route('**/api/conversations?scope=all', route => route.fulfill({ json: [] }));
  await openFixture(page, '/team');
  await expect(page.getByRole('button', { name: 'Upload files' })).toBeVisible();
  await page.getByLabel('Your question').fill('What was the weekly total?');
  await expect(page.getByLabel('Send question')).toBeEnabled();
  await expect(page.getByText('Only files in this space')).toHaveCount(0);
  const add = page.getByRole('button', { name: 'Upload files' });
  const dialog = page.getByRole('dialog', { name: 'Add files' });
  await page.getByRole('button', { name: 'Structured' }).click();
  await add.click();
  await expect(dialog).toContainText('Reports');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(add).toBeFocused();
  await add.click();
  await dialog.locator('input[type="file"]').setInputFiles([
    { name: 'Invalid.zip', mimeType: 'application/zip', buffer: Buffer.from('invalid') },
    { name: 'Metrics.csv', mimeType: 'text/csv', buffer: Buffer.from('Week,Total\n1,15') },
  ]);
  await expect(dialog.getByText('Unsupported file type')).toBeVisible();
  expect(space.files).toBe(0);
  await dialog.getByRole('button', { name: 'Upload 1 file', exact: true }).click();
  await expect(dialog.getByText('Ready', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Back to chat' }).click();
  await expect(page).toHaveURL(/\/team$/);
  await expect(page.getByLabel('Your question')).toBeFocused();
  await expect(page.getByLabel('Your question')).toHaveValue('What was the weekly total?');
  await expect(page.getByRole('button', { name: 'Structured' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('Send question')).toBeEnabled();
  await expect(page.getByRole('combobox', { name: 'Search files' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Tag a file' }).click();
  await expect(page.getByRole('listbox', { name: 'Tag a file' }).getByRole('option')).toHaveText([/Metrics.csv/]);
  await page.keyboard.press('Escape');
  await page.getByLabel('Your question').fill('What was the weekly total?');
  await expect(add).toBeEnabled();
  await page.getByLabel('View files in Reports').click();
  await expect(page.locator('.space-file')).toContainText('Metrics.csv');
  await page.getByRole('button', { name: 'Ask about Metrics.csv' }).click();
  await expect(page.getByLabel('Remove tag ' + file.title)).toBeVisible();
  await expect(page.getByLabel('Your question')).toHaveValue('What was the weekly total?');
  await expect(page.getByLabel('Send question')).toBeEnabled();
  const sent = page.waitForRequest('**/api/chat');
  await page.getByLabel('Send question').click();
  const body = (await sent).postDataJSON();
  expect(body).toMatchObject({ spaceId: space._id, fileId: file._id, mode: 'private' });
  expect(body.general).toBeUndefined();
});

test('offline file selection stays local and does not unlock sending', async ({ page }) => {
  let writes = 0;
  const space = { _id: '5'.repeat(24), name: 'Handbook', files: 0, parts: 0 };
  await page.route('**/api/conversations?scope=all', route => route.fulfill({ json: [] }));
  await page.route('**/api/spaces', route => route.fulfill({ json: [space] }));
  await page.route('**/api/spaces/*/files', route => {
    if (route.request().method() === 'POST') writes++;
    return route.fulfill({ json: [] });
  });
  await openFixture(page, '/team', false);
  await page.getByRole('button', { name: 'Upload files' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add files' });
  await expect(dialog).toContainText('Uploads are offline');
  await dialog.locator('input[type="file"]').setInputFiles({
    name: 'Draft.txt', mimeType: 'text/plain', buffer: Buffer.from('Local preview'),
  });
  const submit = dialog.getByRole('button', { name: 'Upload 1 file', exact: true });
  await expect(submit).toBeVisible();
  await expect(submit).toBeDisabled();
  await dialog.getByLabel('Remove selection Draft.txt').click();
  await expect(submit).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByLabel('Send question')).toBeDisabled();
  expect(writes).toBe(0);
});
