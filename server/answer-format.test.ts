import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RichText } from '../client/src/rich-text.js';
import type { Evidence } from '../shared/contracts.js';
import { formatGroundedAnswer, requestedAnswerFormat } from './answer-format.js';

function markup(answer: string) {
  const sources: Evidence[] = [1, 2].map(id => ({ id, recordId: `runbook-${id}`, kind: 'document', title: `Runbook ${id}`,
    part: 1, text: 'The selected evidence.', semantic: null, keyword: 1, score: 1 }));
  return renderToStaticMarkup(createElement(RichText, { text: answer, sources, select: () => undefined }));
}

test('recognizes explicit presentation requests without treating ordinary topic words as formats', () => {
  assert.equal(requestedAnswerFormat('Show the DNS inventory as a table with records and values.'), 'table');
  assert.equal(requestedAnswerFormat('Give me a numbered list.'), 'ordered list');
  assert.equal(requestedAnswerFormat('List the release checks as checkboxes that I can review.'), 'checklist');
  assert.equal(requestedAnswerFormat('Give the archive request inputs as bullet points.'), 'bulleted list');
  assert.equal(requestedAnswerFormat('Show the health check in a fenced code block.'), 'code block');
  assert.equal(requestedAnswerFormat('In prose, what should I record?'), 'prose');
  assert.equal(requestedAnswerFormat('What must I check in code review?'), undefined);
  assert.equal(requestedAnswerFormat('What permissions are required to read the database table?'), undefined);
  assert.equal(requestedAnswerFormat('Where can I find the deployment checklist?'), undefined);
});

test('native table and code block keep their real cells, language and citation', () => {
  const table = '## Routing records\n\n| Record | Target |\n| --- | --- |\n| CNAME | edge.example.test |\n| TTL | 300 seconds |\n\n[1]';
  const code = '```sh\nls -l\n```\n\n[2]';
  assert.equal(formatGroundedAnswer(table, 'table'), table);
  assert.equal(formatGroundedAnswer(code, 'code block'), code);
  assert.match(markup(table), /<table>[\s\S]*<td>edge\.example\.test<\/td>/);
  assert.match(markup(code), /<pre><code class="language-sh">ls -l\n<\/code><\/pre>/);
  assert.match(markup(table), /aria-label="Source 1: Runbook 1"/);
  assert.match(markup(code), /aria-label="Source 2: Runbook 2"/);
});

test('converts a grounded flat procedure into checkboxes or bullets with an unchanged citation', () => {
  const steps = '### Recovery\n\n1. Verify the manifest.\n2. Record the checksum.\n\n[1]';
  const checklist = formatGroundedAnswer(steps, 'checklist');
  const bullets = formatGroundedAnswer(steps, 'bulleted list');
  assert.equal(checklist, '### Recovery\n\n- [ ] Verify the manifest.\n- [ ] Record the checksum.\n\n[1]');
  assert.equal(bullets, '### Recovery\n\n- Verify the manifest.\n- Record the checksum.\n\n[1]');
  assert.equal((markup(checklist).match(/type="checkbox"/g) ?? []).length, 2);
  assert.match(markup(checklist), /aria-label="Source 1: Runbook 1"/);
  assert.match(markup(bullets), /<ul>/);
});

test('converted flat list items keep verified check status and continuation text', () => {
  const source = '- [x] Confirm the alert.\n  Retain the incident identifier.\n- Recheck the alert dashboard.\n\n[2]';
  const checklist = formatGroundedAnswer(source, 'checklist');
  const ordered = formatGroundedAnswer(source, 'ordered list');
  assert.match(markup(checklist), /checked=""/);
  assert.match(markup(checklist), /Retain the incident identifier\./);
  assert.match(markup(ordered), /<ol\b/);
  assert.match(markup(ordered), /checked=""/);
  assert.match(markup(ordered), /aria-label="Source 2: Runbook 2"/);
});

test('converts Unicode bullet markers and separate verified procedure steps into lists', () => {
  const priorPdf = '• Log class. [1]\n\n&#8226; Project key. [2]\n\n• Time window. [1]';
  const procedure = 'Verify the manifest. [1]\n\nRecord the checksum. [2]';
  const bullets = formatGroundedAnswer(priorPdf, 'bulleted list');
  const steps = formatGroundedAnswer(procedure, 'ordered list');
  assert.match(markup(bullets), /<ul>\s*<li>Log class\./);
  assert.match(markup(bullets), /<li>Project key\./);
  assert.match(markup(steps), /<ol>\s*<li>Verify the manifest\./);
  assert.match(markup(steps), /<li>Record the checksum\./);
  assert.match(markup(steps), /aria-label="Source 2: Runbook 2"/);
});

test('renders a flat procedure as cited prose without rewriting its statements', () => {
  const source = '- Record the alert identifier.\n- Note the first-seen time.\n\n[1]';
  const prose = formatGroundedAnswer(source, 'prose');
  assert.equal(prose, 'Record the alert identifier. Note the first-seen time.\n\n[1]');
  assert.doesNotMatch(markup(prose), /<(?:ul|ol)>/);
  assert.match(markup(prose), /aria-label="Source 1: Runbook 1"/);
});

test('promotes only an explicitly quoted standalone code literal, without inventing a table or command', () => {
  const plain = 'The portal points to edge.example.test. [1]';
  assert.equal(formatGroundedAnswer(plain, 'code block'), plain);
  assert.equal(formatGroundedAnswer(plain, 'table'), plain);
  assert.equal(formatGroundedAnswer('Verify with `ls -l`. [2]', 'code block'), 'Verify with `ls -l`. [2]');
  const block = formatGroundedAnswer('`ls -l` [2]', 'code block');
  assert.equal(formatGroundedAnswer('   `ls -l` [2]', 'code block'), block);
  assert.match(markup(block), /<pre><code>ls -l\n<\/code><\/pre>/);
  assert.match(markup(block), /aria-label="Source 2: Runbook 2"/);
  assert.doesNotMatch(markup(block), /<code>[^<]*\[2\]/);
});

test('keeps nested source structure when flattening it would remove relationships', () => {
  const nested = '- Verify the backups.\n  - Recheck the last-green snapshot.\n- Record the outcome.\n\n[1]';
  assert.equal(formatGroundedAnswer(nested, 'prose'), nested);
});
