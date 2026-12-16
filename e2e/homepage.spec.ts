import { signInToTeam } from './team-login';
import { test, expect } from '@playwright/test';

test('public preview links each answer back to its own runbook', async ({page}) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Try the demo' }).click();
  await expect(page).toHaveURL(/#explore$/);
  const demo = page.getByRole('region', { name: 'Guest demo' });
  const questions = demo.getByRole('combobox');
  await expect(questions.locator('option')).toHaveCount(9);
  await page.setViewportSize({width:320,height:720});
  await questions.selectOption({label:'Maintenance'});
  await expect(demo.getByText('Which Harbor region has the longer maintenance window, and by how many minutes?')).toBeVisible();
  expect(await demo.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await questions.selectOption({label: 'Is it broken?'});
  await demo.getByRole('button', {name: 'Run question'}).click();
  await expect(demo.locator('article')).toContainText('abstained');
  await demo.locator('summary').click();
  await expect(demo.locator('details')).toContainText('Context and query planning');
  await demo.getByRole('button', {name: 'Reset'}).click();
  await expect(demo.locator('article')).toHaveCount(0);
  await page.goto('/#demo');
  await expect(page).toHaveURL(/#demo$/);
  await page.reload();
  const preview = page.getByRole('region', { name: 'Interactive runbook preview' });
  for (const label of ['HTTP 502 errors', 'High CPU usage', 'Disk capacity', 'TLS certificates']) {
    const topic = preview.getByRole('button', {name: label, exact: true, pressed: false});
    if (await topic.count()) await topic.click();
    await expect(preview.getByRole('button', { name: label, exact: true, pressed: true })).toBeVisible();
    const source = preview.locator('[aria-controls="runbook-source"]');
    await source.click();
    const quote = preview.locator('blockquote');
    await expect(quote).toBeVisible();
    const steps = await preview.getByRole('listitem').allTextContents();
    expect(steps.length).toBeGreaterThan(1);
    for (const step of steps) await expect(quote).toContainText(step);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('team links open a dismissible sign-in over the current homepage and keep the requested page', async ({ page }) => {
  await page.goto('/team#copilot');
  const dialog = page.getByRole('dialog', { name: 'Sign in to InfraMind' });
  await expect(dialog).toBeVisible();
  await expect(page.locator('#im-title')).toBeVisible();
  await expect(dialog.getByLabel('Email address')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/$/);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Close sign-in' }).click();
  await expect(dialog).toHaveCount(0);

  await page.goto('/team#knowledge');
  await signInToTeam(page);
  await expect(page.getByRole('heading', { name: 'Knowledge base', exact: true })).toBeVisible();
});

test('a local preview question survives sign-in without being submitted', async ({ page }) => {
  await page.goto('/#demo');
  const question = 'What should I check after a 502?';
  await page.getByLabel('Your question').fill(question);
  await page.getByRole('button', { name: 'Sign in to ask' }).click();
  await signInToTeam(page);
  await expect(page).toHaveURL(/\/team#copilot$/);
  await expect(page.getByLabel('Your question')).toHaveValue(question);
  await expect(page.locator('.message-answer')).toHaveCount(0);
});
