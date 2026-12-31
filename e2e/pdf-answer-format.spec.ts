import { openTeamSidebar, signInToTeam } from './team-login';
import { expect, test } from '@playwright/test';
import type { Locator } from '@playwright/test';
import { requestedAnswerFormat } from '../server/answer-format';
import { indexEvidence, readLineSelection } from '../server/grounding';
import type { Conversation, Evidence, Turn } from '../shared/contracts';

const examples = [
  {
    kind: 'table',
    question: 'Show the Alder DNS record inventory as a table with records and values.',
    title: 'Alder DNS deployment',
    content: [
      '## Record inventory', '', '| Record | Name | Value |', '| --- | --- | --- |',
      '| CNAME | portal | edge.alder.example |', '| TXT | _verify | alder-site-9 |', '| TTL | portal | 300 seconds |',
    ].join('\n'),
    marker: 'alder-site-9',
  },
  {
    kind: 'checklist',
    question: 'Give the Birch restore rehearsal as a checklist.',
    title: 'Birch backup recovery',
    content: [
      '## Restore rehearsal',
      '- Select the manifest with the latest verified checksum.',
      '- Restore the snapshot to the isolated rehearsal workspace.',
      '- Compare the row counts with the manifest.',
      '- Record the rehearsal result in the recovery journal.',
    ].join('\n'),
    marker: 'recovery journal',
  },
  {
    kind: 'task status',
    question: 'Show the Elm certificate checks as a checklist.',
    title: 'Elm certificates',
    content: '## Verification\n\n- [x] Check the certificate hostname.\n- [ ] Check the expiry date.',
    marker: 'expiry date',
  },
  {
    kind: 'bullets',
    question: 'Give me the Iris archive request inputs as bullet points.',
    title: 'Iris log retention',
    content: '## Archive request\n\n1. Provide the log class.\n2. Provide the project key.\n3. Provide the time window.',
    marker: 'time window',
  },
  {
    kind: 'numbered',
    question: 'What are the Cedar queue triage steps? Give me a numbered list.',
    title: 'Cedar queue triage',
    content: '## Triage order\n\n- Open the message-lag dashboard.\n- Compare the current and scheduled worker counts.\n- Record the oldest message timestamp.',
    marker: 'oldest message',
  },
  {
    kind: 'code',
    question: 'Give the documented Kestrel gateway status check in a code block.',
    title: 'Kestrel API gateway',
    content: "## Status check\n\n```sh\ncurl -I https://gateway.kestrel.example/health/summary\n```",
    marker: '/health/summary',
  },
] as const;

type Example = (typeof examples)[number];

async function expectFormat(answer: Locator, example: Example) {
  switch (example.kind) {
    case 'table': {
      const table = answer.getByRole('table');
      await expect(table.getByRole('columnheader')).toHaveText(['Record', 'Name', 'Value']);
      await expect(table.getByRole('cell', { name: 'edge.alder.example' })).toBeVisible();
      await expect(table.getByRole('cell', { name: '300 seconds' })).toBeVisible();
      break;
    }
    case 'checklist':
      await expect(answer.getByRole('checkbox')).toHaveCount(4);
      await expect(answer.getByRole('checkbox', { name: /Compare the row counts/ })).toBeDisabled();
      await expect(answer.getByRole('checkbox', { name: /Record the rehearsal result/ })).not.toBeChecked();
      break;
    case 'task status':
      await expect(answer.getByRole('checkbox', { name: /Check the certificate hostname/ })).toBeChecked();
      await expect(answer.getByRole('checkbox', { name: /Check the expiry date/ })).toBeDisabled();
      break;
    case 'bullets':
      await expect(answer.locator('ul > li')).toHaveText(['Provide the log class.', 'Provide the project key.', /^Provide the time window\.\s/]);
      await expect(answer.locator('ul > li').last().getByRole('button', { name: /^Source 1/ })).toBeVisible();
      await expect(answer.locator('ol')).toHaveCount(0);
      break;
    case 'numbered':
      await expect(answer.locator('ol > li')).toHaveText([
        'Open the message-lag dashboard.', 'Compare the current and scheduled worker counts.', /^Record the oldest message timestamp\.\s/,
      ]);
      break;
    case 'code':
      await expect(answer.locator('pre code')).toHaveText('curl -I https://gateway.kestrel.example/health/summary');
      break;
  }
}

test('grounded tables, task lists, numbered and bullet lists, and code retain their formats in Copilot', async ({ page }) => {
  // Browser tests omit Ollama. Select the matching excerpt deterministically, then
  // use the production grounding and formatting functions before sending chat events.
  const replies = examples.map((example, index) => {
    const source: Evidence = {
      id: 1, recordId: String(index + 1).repeat(24), kind: 'document', part: index + 1,
      page: index + 2, passageId: String(index + 1).repeat(24),
      title: example.title, text: example.content + '\n\nUnselected background.', score: .8, keyword: .8, semantic: .8,
    };
    const format = requestedAnswerFormat(example.question);
    expect(format).toBeDefined();
    const lines = indexEvidence([source], example.question);
    const selected = lines.find(line => line.text.includes(example.marker));
    expect(selected).toBeDefined();
    const grounded = readLineSelection(JSON.stringify({ lines: [selected?.line] }), lines, [source], format);
    expect(grounded.state).toBe('answered');
    expect(grounded.text).toContain(example.marker);
    const turn: Turn = { question: example.question, answer: grounded.text ?? '', state: 'answered', sources: [source], citations: grounded.citations };
    return { example, source, turn };
  });
  const summary = { _id: '9'.repeat(24), title: 'PDF answer formats', updatedAt: '2026-12-08T00:00:00Z' };
  const saved: Conversation = { ...summary, turns: [] };
  await page.route('**/api/conversations?scope=all', route => route.fulfill({ json: [summary] }));
  await page.route(`**/api/conversations/${summary._id}`, route => route.fulfill({ json: saved }));
  await page.route('**/api/chat', async route => {
    const { question } = route.request().postDataJSON() as { question: string };
    const reply = replies.find(item => item.turn.question === question);
    if (!reply) {
      await route.fulfill({ status: 400, json: { error: 'Unexpected question in format test.' } });
      return;
    }
    saved.turns?.push(reply.turn);
    const { answer, state, sources, citations } = reply.turn;
    const events = [
      { type: 'sources', sources }, { type: 'citations', sources, citations }, { type: 'token', text: answer },
      { type: 'done', conversationId: summary._id, answer, state, sources, citations },
    ];
    await route.fulfill({
      contentType: 'text/event-stream',
      body: events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''),
    });
  });

  await page.goto('/#copilot');
  await signInToTeam(page);

  const answerFor = (question: string) =>
    page.locator('.turn').filter({ has: page.getByText(question, { exact: true }) }).locator('.message-answer');
  for (const { example, source } of replies) {
    await test.step(example.kind, async () => {
      await page.getByRole('region', { name: 'Copilot conversation' }).getByRole('textbox', { name: 'Your question' }).fill(example.question);
      await page.getByRole('button', { name: 'Send question' }).click();
      const answer = answerFor(example.question);
      await expectFormat(answer, example);

      const citation = answer.getByRole('button', { name: `Source ${source.id}: ${source.title}, page ${source.page}` });
      await citation.press('Enter');
      const evidence = page.locator('.evidence-text');
      await expect(evidence.getByRole('heading', { name: `Source ${source.id}` })).toBeVisible();
      await expect(evidence.getByText(`Page ${source.page}`, { exact: true })).toBeVisible();
      await expect(evidence.getByRole('heading', { name: source.title, exact: true }).first()).toBeVisible();
      await expect(evidence.locator('.score-list')).toBeHidden();
      await expect(evidence).toHaveAttribute('data-passage-id', source.passageId!);
      await expect(evidence).toContainText(example.marker);
      await expect(evidence.getByText('Unselected background.')).toBeHidden();
      if (example.kind === 'checklist') await expect(evidence.getByRole('checkbox')).toHaveCount(0);
      if (example.kind === 'task status') {
        await expect(evidence.getByRole('checkbox', { name: /Check the certificate hostname/ })).toBeDisabled();
        await expect(evidence.getByRole('checkbox', { name: /Check the expiry date/ })).not.toBeChecked();
      }
      await page.getByRole('button', { name: 'Close source' }).click();
    });
  }

  await page.reload();
  await openTeamSidebar(page);
  await page.getByRole('button', { name: summary.title, exact: true }).click();
  for (const example of examples) await expectFormat(answerFor(example.question), example);
  const tableExample = examples[0];
  await answerFor(tableExample.question).getByRole('button', { name: `Source 1: ${tableExample.title}, page 2` }).press('Enter');
  const evidence = page.locator('.evidence-text');
  await expect(evidence.getByText('Page 2', { exact: true })).toBeVisible();
  await expect(evidence.getByRole('table').getByRole('cell', { name: 'alder-site-9' })).toBeVisible();
  await evidence.getByText('Full passage').click();
  await expect(evidence.getByText('Unselected background.')).toBeVisible();
  await evidence.getByText('Match details').click();
  await expect(evidence.locator('.score-list dd').first()).toHaveText('1');
  await expect(evidence.locator('.score-list')).toBeInViewport();
});

test('stopping Copilot preserves the question and allows a clean retry', async ({ page }) => {
  const question = 'Which log should I inspect?';
  let unblock: () => void = () => {};
  let requested: () => void = () => {};
  const generationStarted = new Promise<void>(resolve => { requested = resolve; });
  const finishStopped = new Promise<void>(resolve => { unblock = resolve; });
  const reply = 'The available evidence does not answer this question.';
  let calls = 0;
  await page.route('**/api/conversations?scope=all', route => route.fulfill({ json: [] }));
  await page.route('**/api/chat', async route => {
    if (++calls === 1) {
      requested();
      await finishStopped;
      await route.abort().catch(() => undefined);
      return;
    }
    const events = [
      { type: 'sources', sources: [] }, { type: 'citations', sources: [], citations: [] },
      { type: 'token', text: reply },
      { type: 'done', conversationId: '8'.repeat(24), answer: reply, state: 'abstained', sources: [], citations: [] },
    ];
    await route.fulfill({
      contentType: 'text/event-stream',
      body: events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''),
    });
  });
  try {
    await page.goto('/#copilot');
    await signInToTeam(page);
    const input = page.getByRole('region', { name: 'Copilot conversation' }).getByRole('textbox', { name: 'Your question' });
    await input.fill(question);
    await page.getByRole('button', { name: 'Send question' }).click();
    await generationStarted;
    await page.getByRole('button', { name: 'Stop generation' }).click();
    unblock();
    await expect(page.getByRole('status')).toHaveText('Generation stopped.');
    await expect(input).toHaveValue(question);
    await expect(page.locator('.turn')).toHaveCount(0);
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page.locator('.message-answer')).toHaveText(reply);
    await expect(page.getByRole('status')).toHaveText('Copilot abstained because the evidence was insufficient.');
    await expect(page.locator('.turn')).toHaveCount(1);
  } finally {
    unblock();
  }
});
