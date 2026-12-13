import type { Page } from '@playwright/test';

export async function signInToTeam(page: Page, email = 'browser-test@example.test', password = 'synthetic-browser-test-password') {
  const dialog = page.getByRole('dialog', { name: 'Sign in to InfraMind' });
  await dialog.getByLabel('Email address').fill(email);
  await dialog.getByLabel('Password', { exact: true }).fill(password);
  await dialog.getByRole('button', { name: 'Sign in', exact: true }).click();
}
