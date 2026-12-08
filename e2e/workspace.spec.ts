import { expect, test } from '@playwright/test';

test('local user can sign in, recover an upload draft and see an honest empty-corpus response', async ({ page }) => {
  await page.goto('/#knowledge');
  await page.getByLabel('Email address').fill('browser-test@example.test');
  await page.getByLabel('Password').fill('synthetic-browser-test-password');
  await page.getByRole('button', { name: 'Sign in' }).click();

  const submit = page.getByRole('button', { name: 'Index document' });
  await expect(submit).toBeDisabled();
  const pasted = page.getByRole('textbox', { name: 'Or paste text' });
  await pasted.fill('Synthetic workspace text.');
  await page.getByLabel('Choose a document file').setInputFiles({
    name: 'sample.txt', mimeType: 'text/plain', buffer: Buffer.from('Synthetic file.'),
  });
  await expect(page.getByRole('alert')).toHaveText('Remove the file or clear the pasted text before indexing.');
  await expect(submit).toBeDisabled();
  await page.getByRole('button', { name: 'Remove file' }).press('Enter');
  await expect(pasted).toHaveValue('Synthetic workspace text.');
  await expect(submit).toBeEnabled();

  await page.getByRole('button', { name: 'Open navigation' }).click();
  await page.getByRole('link', { name: 'Copilot', exact: true }).click();
  await page.getByRole('textbox', { name: 'Your question' }).fill('What is the synthetic alert threshold?');
  await page.getByRole('button', { name: 'Send question' }).click();
  await expect(page.locator('.message-answer')).toContainText('The available evidence does not answer this question.');

  await page.getByRole('button', { name: 'Open navigation' }).click();
  await page.getByRole('link', { name: 'Knowledge base', exact: true }).click();
  await expect(pasted).toHaveValue('Synthetic workspace text.');
});

test('runbook formatting and preview checklist edits survive submission', async ({ page }) => {
  await page.goto('/#knowledge');
  await page.getByLabel('Email address').fill('browser-test@example.test');
  await page.getByLabel('Password').fill('synthetic-browser-test-password');
  await page.getByRole('button', { name: 'Sign in' }).click();

  const draft = page.getByRole('textbox', { name: 'Or paste text' });
  const format = page.getByRole('group', { name: 'Runbook formatting' });
  await draft.fill('DNS recovery');
  await format.getByRole('button', { name: 'Title', exact: true }).click();
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue('# DNS recovery');

  await draft.fill('# DNS recovery\n## Lab workspace\n\n### Verification\n\n- Inspect the alias\n- Check the target\n\n- Confirm the CNAME');
  await format.getByRole('button', { name: 'Checklist' }).press('Enter');
  await expect(draft).toHaveValue(/- \[ \] Confirm the CNAME$/);
  await draft.fill((await draft.inputValue()) + '\n-\n  [ ] Review the TTL');
  await page.getByRole('button', { name: 'Preview' }).click();
  const preview = page.locator('.runbook-editor-preview');
  await expect(preview.getByRole('heading', { name: 'DNS recovery', level: 1 })).toBeVisible();
  await expect(preview.getByRole('heading', { name: 'Lab workspace', level: 2 })).toBeVisible();
  await expect(preview.getByRole('heading', { name: 'Verification', level: 3 })).toBeVisible();
  await expect(preview.getByRole('listitem').filter({ hasText: 'Inspect the alias' })).toBeVisible();
  const task = preview.getByRole('checkbox', { name: 'Confirm the CNAME' });
  await expect(task).not.toBeChecked();
  await task.press('Space');
  await expect(task).toBeChecked();
  await expect(task).toBeFocused();
  const continuation = preview.getByRole('checkbox', { name: 'Review the TTL' });
  await continuation.check();
  await expect(continuation).toBeChecked();
  await page.getByRole('button', { name: 'Write' }).click();
  await expect(draft).toHaveValue(/- \[x\] Confirm the CNAME\n-\n  \[x\] Review the TTL$/);
  await page.getByRole('button', { name: 'Preview' }).click();

  // This browser suite runs without Ollama. The API integration suite tests actual indexing.
  await page.route('**/api/documents', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    return route.fulfill({ status: 201, json: {} });
  });
  const submitted = page.waitForRequest(request => request.url().endsWith('/api/documents') && request.method() === 'POST');
  await page.getByRole('button', { name: 'Index document' }).click();
  expect((await submitted).postData()).toContain('- [x] Confirm the CNAME');
  await expect(page.getByText('Document indexed.')).toBeVisible();
  await expect(draft).toHaveValue('');
});
