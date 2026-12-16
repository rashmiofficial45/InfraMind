import { signInToTeam } from './team-login';
import { expect, test } from '@playwright/test';
import type { Conversation, Evidence } from '../shared/contracts';

test('a saved legacy DNS answer opens with readable sections, table, command flow and citations', async ({ page }) => {
  const setup = '# DNS deployment guide > A reference for configuring a custom domain. ' +
    '## 1. The short answer **DNS stays unchanged on routine deployments.** ' +
    '--- ## 2. Example setup | Item | Configuration | | --- | --- | | Registrar | Example registrar | | Hosting | Example host |';
  const deployment = '| `api` | `203.0.113.10` | | CNAME | `docs` | `docs-host.example.test` | ' +
    'Use the values supplied by your hosting platform. ### Case C — Redeploying a project ' +
    '```text Commit → Push → Deploy ``` DNS stays unchanged while the hostname points to the same project. ' +
    '### Case D — Connecting external';
  const sources: Evidence[] = [setup, deployment].map((text, index) => ({
    id: index + 1, recordId: '1'.repeat(24), kind: 'document', title: 'DNS guide', part: index === 0 ? 1 : 22,
    text, score: .8, keyword: .7, semantic: .8,
  }));
  const question = 'Do I need to set CNAME for each deployment?';
  const summary = { _id: '2'.repeat(24), title: question, updatedAt: '2026-12-08T00:00:00Z' };
  const saved: Conversation = { ...summary, turns: [{ question, answer: `${setup}\n\n[1]\n\n${deployment}\n\n[2]\n\n$$x^2$$`, state: 'answered', sources }] };
  await page.route('**/api/conversations?scope=all', route => route.fulfill({ json: [summary] }));
  await page.route(`**/api/conversations/${summary._id}`, route => route.fulfill({ json: saved }));

  await page.goto('/#copilot');
  await signInToTeam(page);
  await page.getByRole('button', { name: 'Open sidebar' }).click();
  await page.getByRole('button', { name: summary.title, exact: true }).click();

  const answer = page.locator('.message-answer');
  await expect(answer.getByRole('heading', { level: 1, name: 'DNS deployment guide', exact: true })).toBeVisible();
  await expect(answer.locator('blockquote')).toHaveText('A reference for configuring a custom domain.');
  await expect(answer.getByRole('heading', { level: 2, name: '1. The short answer', exact: true })).toBeVisible();
  await expect(answer.getByRole('table').getByRole('cell', { name: 'Example registrar' })).toBeVisible();
  await expect(answer.getByText('The source excerpt starts mid-table.')).toBeVisible();
  await expect(answer.getByRole('listitem').filter({ hasText: 'docs-host.example.test' })).toBeVisible();
  await expect(answer).not.toContainText('203.0.113.10');
  await expect(answer.getByRole('heading', { level: 3, name: 'Case C — Redeploying a project', exact: true })).toBeVisible();
  await expect(answer.locator('pre code')).toHaveText('Commit → Push → Deploy');
  await expect(answer).not.toContainText('### Case D');
  await expect(answer.getByRole('heading', { name: 'Case D — Connecting external' })).toHaveCount(0);
  await expect(answer.locator('math msup')).toHaveCount(1);
  const citation = answer.getByRole('button', { name: 'Source 1: DNS guide' });
  await expect(page.getByRole('combobox',{name:/Answer (source|style)/})).toHaveCount(0);
  const modes = page.getByRole('group',{name:'Answer format'});
  await expect(modes.getByRole('button')).toHaveCount(2);
  for (const name of ['Structured','Standard']) {
    await modes.getByRole('button',{name}).click();
    await expect(modes.getByRole('button',{name})).toHaveAttribute('aria-pressed','true');
    await expect(answer.getByRole('table').getByRole('cell',{name:'Example registrar'})).toBeVisible();
    await expect(citation).toBeVisible();
    await expect(answer.locator('pre code')).toHaveText('Commit → Push → Deploy');
  }
  await citation.press('Enter');
  await expect(page.locator('.evidence-text')).toContainText('Source 1 · Chunk 1');
  await expect(page.locator('.evidence-text').getByRole('table').getByRole('cell', { name: 'Example registrar' })).toBeVisible();
});
