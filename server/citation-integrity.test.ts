import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Evidence } from '../shared/contracts.js';
import { RichText } from '../client/src/rich-text.js';
import { indexEvidence, readLineSelection } from './grounding.js';

const source: Evidence = {
  id: 1, recordId: 'operations', kind: 'document', title: 'Operations', part: 1,
  text: 'Use the maintenance dashboard. Confirm the latest healthy checkpoint.', score: .9, semantic: .9, keyword: .9,
};

test('trusted citation locations follow exact excerpts and remain valid after list formatting', () => {
  const lines = indexEvidence([source]);
  // Reverse the selection order so a renderer that pairs ranges by passage order will highlight
  // the wrong sentence.
  const result = readLineSelection('{"lines":[2,1]}', lines, [source], 'checklist');
  assert.equal(result.state, 'answered');
  assert.match(result.text ?? '', /^- \[ \] Confirm the latest healthy checkpoint/);
  assert.deepEqual(result.citations?.map(citation => ({
    marker: result.text?.slice(citation.at, citation.at + 3),
    quotes: citation.ranges.map(({ start, end }) => source.text.slice(start, end)),
  })), [
    { marker: '[1]', quotes: ['Confirm the latest healthy checkpoint.'] },
    { marker: '[1]', quotes: ['Use the maintenance dashboard.'] },
  ]);
});

test('a numeric label is plain text when only the terminal marker was verified', () => {
  // Entity decoding produces a second visually identical marker after Markdown parsing. Only the
  // marker present at the verified offset may become interactive.
  const text = 'The label is &#91;1&#93; in the console. [1]';
  const html = renderToStaticMarkup(createElement(RichText, {
    text, sources: [source], select() {},
    citations: [{ at: text.lastIndexOf('[1]'), sourceId: 1, ranges: [{ start: 0, end: 30 }] }],
  }));
  assert.match(html, /The label is \[1\] in the console\./);
  assert.equal((html.match(/aria-label="Source 1: Operations"/g) ?? []).length, 1);
});

test('citation-shaped links in quotes are not trusted controls, even for older answers', () => {
  const html = renderToStaticMarkup(createElement(RichText, {
    text: 'See [the index](#inframind-source-1). Confirm the latest healthy checkpoint. [1]',
    sources: [source], select() {},
  }));
  assert.match(html, /See the index\./);
  assert.equal((html.match(/aria-label="Source 1: Operations"/g) ?? []).length, 1);
});

test('an invented line ID is a validation failure rather than a user-facing abstention', () => {
  const lines = indexEvidence([source]);
  assert.equal(readLineSelection('{"lines":[99]}', lines, [source]).state, 'invalid');
  assert.equal(readLineSelection('{"lines":[]}', lines, [source]).state, 'abstained');
});

test('identical evidence in multiple sources retains distinct passage identities and Unicode offsets', () => {
  // The clipboard emoji occupies two UTF-16 code units. Counting code points would shift the
  // second passage’s start offset by one.
  const quote = 'The maintenance result is ready 🟢.';
  const first = { ...source, passageId: 'passage-one', page: 2, text: `✨ Dashboard. ${quote}` };
  const second = { ...source, id: 2, passageId: 'passage-two', page: 4, text: `📋 Report. ${quote}` };
  const lines = indexEvidence([first, second]);
  const picked = lines.filter(line => line.text === quote).map(line => line.line);
  const answer = readLineSelection(JSON.stringify({ lines: picked }), lines, [first, second]);
  assert.equal(answer.state, 'answered');
  assert.equal(answer.text, `${quote} [1]\n\n${quote} [2]`);
  const resolved = answer.citations?.map(citation => {
    const passage = [first, second].find(item => item.id === citation.sourceId)!;
    return { page: passage.page, passageId: passage.passageId, offset: citation.at,
      selected: citation.ranges.map(range => passage.text.slice(range.start, range.end)) };
  });
  assert.deepEqual(resolved, [
    { page: 2, passageId: 'passage-one', offset: quote.length + 1, selected: [quote] },
    { page: 4, passageId: 'passage-two', offset: quote.length * 2 + 7, selected: [quote] },
  ]);
});
