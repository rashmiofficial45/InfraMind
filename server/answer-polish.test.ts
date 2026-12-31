import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RichText, structuredMarkdown } from '../client/src/rich-text.js';
import { SourceList } from '../client/src/ui.js';
import { conversationMarkdown } from '../client/src/answer-actions.js';
import type { Evidence, Turn } from '../shared/contracts.js';

const source = (id: number, title = 'Release-Guide.md', section?: string): Evidence => ({
  id, recordId: title, kind: 'document', title, section, part: id, text: 'Passage ' + id, score: 1, keyword: 1, semantic: 1,
});
// Every printed marker is a verified citation, as the server sends it.
function reply(question: string, answer: string, sources = [source(1), source(2)]): Turn {
  const citations = [...answer.matchAll(/\[(\d)\](?!\()/g)].map(match => ({ sourceId: Number(match[1]), at: match.index, ranges: [] }));
  return { question, answer, sources, citations, state: 'answered' };
}
function render(turn: Turn, structured = true) {
  return renderToStaticMarkup(createElement(RichText, {
    text: turn.answer, question: turn.question, structured, sources: turn.sources, citations: turn.citations, select() {},
  }));
}
const chips = (html: string) => html.match(/class="citation"/g)?.length ?? 0;
const words = (html: string) => html.replace(/<[^>]+>/g, '').replace(/\u00a0/g, ' ');

test('a citation on its own line joins the end of the block it supports, in both formats', () => {
  const turn = reply('Summarize', 'Opening line.\n\n[1]\n\n> A quoted rule.\n\n[1]\n\n- One\n- Two\n\n[2]\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n[2]');
  for (const structured of [true, false]) {
    const html = render(turn, structured);
    assert.equal(chips(html), 4);
    assert.match(html, /<p>Opening line\.\u00a0<button/);
    assert.match(html, /A quoted rule\.\u00a0<button[\s\S]*?<\/button><\/p>\s*<\/blockquote>/);
    assert.match(html, /<li>Two\u00a0<button/);
    // A table has no last sentence, so its citation keeps a row of its own.
    assert.equal(html.match(/class="citation-row"/g)?.length, 1);
  }
});

test('a cited checklist item is announced by its words alone', () => {
  assert.match(render(reply('Summarize', '- [ ] Check the seal\n\n[1]')), /<input[^>]*aria-label="Check the seal"/);
});

test('chips name the document, and shrink only when the same passage repeats', () => {
  const html = render(reply('Summarize', 'Alpha. [1]\n\nBeta. [1]\n\nGamma. [2]'), false);
  assert.deepEqual([...html.matchAll(/data-repeat="(\w+)"/g)].map(match => match[1]), ['false', 'true', 'false']);
  assert.equal(html.match(/>Release Guide</g)?.length, 2);
  assert.equal(html.match(/aria-label="Source 1: Release-Guide\.md"/g)?.length, 2);
});

const procedure = '# Manual\n\n## Steps\n\n1. Open the tunnel. [1]\n\n### Code\n\n```bash\nssh host\n```\n\n[2]\n\n' +
  '## Next steps\n\n2. Leave it running. [1]\n\n*Warning: Close it afterwards.* [1]';

test('commands sit under their step and the numbering continues in one list', async () => {
  const turn = reply('How do I connect?', procedure);
  const html = render(turn);
  assert.equal(html.match(/<ol/g)?.length, 1);
  assert.equal(html.match(/<li/g)?.length, 2);
  assert.doesNotMatch(words(html), /Next steps/);
  assert.doesNotMatch(html, /<h3>/);
  assert.match(html, /<li>[\s\S]*ssh host[\s\S]*<\/li>\s*<li>/);
  assert.equal(chips(html), 4);
  assert.match(html, /data-tone="warning"[\s\S]*<strong>Warning:<\/strong>/);
  // Standard keeps the server's own layout.
  assert.match(render(turn, false), /<h2>Next steps<\/h2>/);
  const md = await structuredMarkdown(turn);
  assert.match(md, /1\. Open the tunnel\. \[1\] \[2\]\n {3}```bash\n {3}ssh host\n {3}```\n2\. Leave it running\. \[1\]/);
  assert.match(md, /> ⚠️ \*\*Warning:\*\* Close it afterwards\./);
  assert.doesNotMatch(md, /\u00a0|InframindCitation|<span/);
});

test('steps from the document that do not continue the count are left alone', () => {
  const html = render(reply('How do I connect?', '# Manual\n\n1. First\n2. Second\n\n```sh\nunrelated\n```\n\n## Next steps\n\n1. Other list'));
  assert.equal(html.match(/<ol/g)?.length, 2);
  assert.match(html, /<\/ol>\s*<div class="code-frame">/);
  assert.match(words(html), /Next steps/);
});

test('emojis decorate structured headings once, and never standard answers or a heading still streaming', () => {
  const answer = '# 🚀 Publish\n\n## Verification\n\nDone here.\n\n## Something else\n\nMore.';
  const html = render(reply('Summarize', answer));
  assert.deepEqual([...html.matchAll(/class="heading-emoji" aria-hidden="true">([^<]+)</g)].map(match => match[1]), ['✅ ', '📌 ']);
  assert.doesNotMatch(render(reply('Summarize', answer), false), /heading-emoji|callout/);
  assert.doesNotMatch(render(reply('Summarize', '# 🚀 Publish\n\nText.\n\n## Verif')), /heading-emoji/);
  assert.doesNotMatch(render(reply('Give me exact quotes', '> The rule.')), /callout/);
});

test('a structured conversation export nests each answer under its question', async () => {
  const turn = reply('How do I connect?', procedure);
  const md = conversationMarkdown('Tunnels', [turn], [await structuredMarkdown(turn, true)]);
  assert.match(md, /^# Tunnels\n\n# 💬 How do I connect\?\n[\s\S]*\n## 📘 Manual\n\n### 📋 Steps\n[\s\S]*\n### 📚 Sources\n/);
  assert.match(conversationMarkdown('Tunnels', [turn]), /## 1\. How do I connect\?/);
});

test('the sources panel lists each file once with one row per passage', () => {
  const html = renderToStaticMarkup(createElement(SourceList, { onSelect() {}, sources: [
    source(1, 'Guide.md', 'Guide › Setup'), source(2, 'Other.pdf'), source(3, 'Guide.md', 'Guide › Fixes › Old version')] }));
  assert.equal(html.match(/<h3/g)?.length, 2);
  assert.deepEqual([...html.matchAll(/data-source-id="(\d)"/g)].map(match => match[1]), ['1', '3', '2']);
  assert.match(html, /<strong dir="auto">Old version<\/strong><small dir="auto">Fixes<\/small>/);
});
