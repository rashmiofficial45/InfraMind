import { openTeamSidebar, signInToTeam } from './team-login';
import { expect, test, type Page } from '@playwright/test';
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
  await openTeamSidebar(page);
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

// Keep presentation-only streams independent of the sign-in budget and database.
async function openComposerFixture(page: Page) {
  await page.route('**/api/auth/session', route => route.fulfill({
    json: { _id: '1'.repeat(24), email: 'reader@example.test', role: 'operator' },
  }));
  await page.route('**/api/health', route => route.fulfill({ json: { model: 'test' } }));
  await page.route('**/api/conversations**', route => route.fulfill({ json: [] }));
  await page.route('**/api/spaces', route => route.fulfill({ json: [] }));
  await page.goto('/#copilot');
}

test('the first reply docks the composer and keeps lists readable for follow-ups', async ({ page }) => {
  const answer = '## Release checks\n\n- [x] Back up files\n- [ ] Check logs\n\n### Notes\n\n- Save the report\n- Review changes\n\n1. Open settings\n2. Check access';
  await page.route('**/api/chat', route => route.fulfill({
    contentType: 'text/event-stream',
    body: [
      { type: 'token', text: answer },
      { type: 'done', conversationId: '1'.repeat(24), answer, state: 'answered', sources: [] },
    ].map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''),
  }));
  await openComposerFixture(page);
  const input = page.getByRole('textbox', { name: 'Your question' });
  await input.fill('What should I check?');
  await page.getByRole('button', { name: 'Send question' }).click();
  const reply = page.locator('.message-answer');
  await expect(reply.getByRole('heading', { name: 'Release checks' })).toBeVisible();
  await expect(reply.getByRole('checkbox')).toHaveCount(2);
  await expect(reply.getByRole('checkbox').first()).toBeChecked();
  await expect(reply.getByRole('checkbox').last()).not.toBeChecked();
  await expect(reply.locator('ul li').filter({ hasText: 'Save the report' })).toHaveCSS('list-style-type', 'disc');
  await expect(reply.locator('ol li').first()).toHaveCSS('list-style-type', 'decimal');
  await expect(input).toBeFocused();
  await expect.poll(() => page.locator('.chat-bottom').evaluate(el =>
    Math.abs(window.innerHeight - el.getBoundingClientRect().bottom))).toBeLessThan(2);
});

test('a reader can pause and resume following streamed Markdown', async ({ page }) => {
  await openComposerFixture(page);
  const input = page.getByRole('textbox', { name: 'Your question' });
  await input.fill('Show the steps and results');
  // Control individual network frames without relying on timers or a model.
  await page.evaluate(() => {
    const request = window.fetch;
    window.fetch = (url, options) => {
      if (!String(url).endsWith('/api/chat')) return request(url, options);
      return Promise.resolve(new Response(new ReadableStream({
        start(controller) {
          let answer = '';
          const send = (frame: object) => controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(frame) + '\n\n'));
          send({ type: 'progress', message: 'Reading documents' });
          window.addEventListener('test-token', event => {
            const text = (event as CustomEvent<string>).detail;
            answer += text;
            send({ type: 'token', text });
          });
          window.addEventListener('test-done', () => {
            send({ type: 'done', answer, state: 'answered', sources: [], conversationId: '2'.repeat(24) });
            controller.close();
          }, { once: true });
        },
      })));
    };
  });
  const push = (text: string) => page.evaluate(detail => window.dispatchEvent(new CustomEvent('test-token', { detail })), text);
  await input.press('Enter');
  await expect(page.getByText('Reading documents')).toBeVisible();
  const region = page.getByRole('region', { name: 'Conversation messages' });
  const distance = () => region.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
  await push('## Checklist\n\n- [x] Read files\n- [ ] Verify results\n\n' + 'Review each section.\n\n'.repeat(60));
  await expect(region.getByRole('checkbox')).toHaveCount(2);
  await expect.poll(distance).toBeLessThan(2);
  await region.evaluate(el => { el.scrollTop = 50; });
  const jump = page.getByRole('button', { name: 'Scroll to bottom' });
  await expect(jump).toBeVisible();
  await push('| Name | Count |\n| --- | --- |\n| Ready | 12 |\n\n');
  await expect(region.getByRole('cell', { name: '12' })).toBeAttached();
  await expect.poll(() => region.evaluate(el => el.scrollTop)).toBe(50);
  await jump.click();
  await expect.poll(distance).toBeLessThan(2);
  await push('```sh\nnpm test\n```');
  await expect(region.locator('pre code')).toHaveText('npm test');
  await page.evaluate(() => window.dispatchEvent(new Event('test-done')));
  await expect(page.getByRole('button', { name: 'Send question' })).toBeVisible();
  await expect.poll(distance).toBeLessThan(2);
  await expect(jump).toBeHidden();
  await expect(input).toBeFocused();
});
