import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadKatex, RichText, structuredMarkdown } from '../client/src/rich-text.js';
import { answerMarkdown } from '../client/src/answer-actions.js';
import type { Turn } from '../shared/contracts.js';

const reply = (question: string, answer: string): Turn => ({
  question, answer, sources: [], citations: [], state: 'general',
});
function render(turn: Turn, structured = true) {
  return renderToStaticMarkup(createElement(RichText, {
    text: turn.answer, question: turn.question, structured,
    sources: turn.sources, citations: turn.citations, select() {},
  }));
}

test('a single paragraph produces a definition, details and emphasis without changing the original', async () => {
  const turn = reply('What is a glacier?', 'A glacier is a moving mass of ice. It flows slowly. It can carve valleys.');
  const original = render(turn, false);
  const html = render(turn);
  assert.match(html, /<h2><span[^>]*>📖 <\/span>Definition<\/h2>/);
  assert.match(html, /<strong>A glacier<\/strong> is a moving mass/);
  assert.match(html, /<h3><span[^>]*>🔑 <\/span>Key points<\/h3>/);
  assert.equal(html.match(/<li>/g)?.length, 2);
  assert.doesNotMatch(original, /<h2>|<li>|<strong>/);
  assert.equal(render(turn, false), original);
  assert.equal(answerMarkdown(turn), turn.answer);
  assert.match(await structuredMarkdown(turn), /## 📖 Definition[\s\S]*### 🔑 Key points\n\n- It flows slowly\.\n- It can carve valleys\./);
});

test('multi-step instructions and checklists stay distinct, including explicit completion states', async () => {
  const steps = reply('How do I set up access?', 'First, open settings. Next, select access. Finally, save it.');
  assert.match(render(steps), /<ol>/);
  assert.match(await structuredMarkdown(steps), /3\. Finally, save it\./);
  for (const answer of ['Check the straps. Verify the seals. Test the closure.',
    '- Tight straps\n- Secure seals\n- Working closure', 'Before departure: pack the maps, carry water, and check the tyres.']) {
    const turn = reply('Give a checklist', answer);
    assert.equal(render(turn).match(/type="checkbox"/g)?.length, 3);
    assert.equal((await structuredMarkdown(turn)).match(/- \[ \]/g)?.length, 3);
  }
  const existing = reply('Give me the checklist', '## Tasks\n\n- [x] Completed\n- [ ] Pending');
  assert.equal(render(existing).match(/checked=""/g)?.length, 1);
  assert.match(await structuredMarkdown(existing), /- \[x\] Completed\n- \[ \] Pending/);
});

test('a comparison table keeps separate verified references to one source, omitting unused sources', async () => {
  const source = { id: 1, recordId: 'x', kind: 'document' as const, title: 'Lab', page: 7, part: 1,
    text: 'North: 8.2 km. South: 4.1 km.', score: 1, keyword: 1, semantic: 1 };
  const answer = 'North: 8.2 km. [1]\n\nSouth: 4.1 km. [1]';
  const turn: Turn = { question: 'Compare both distances', answer, state: 'answered',
    sources: [source, { ...source, id: 2, title: 'Other' }],
    citations: [{ sourceId: 1, at: answer.indexOf('[1]'), ranges: [{ start: 0, end: 14 }] },
      { sourceId: 1, at: answer.lastIndexOf('[1]'), ranges: [{ start: 15, end: 29 }] }] };
  const html = render(turn);
  assert.match(html, /<table>/);
  assert.doesNotMatch(render(turn, false), /<table>/);
  assert.equal(html.match(/aria-label="Source 1: Lab, page 7"/g)?.length, 2);
  const md = await structuredMarkdown(turn);
  assert.match(md, /\| North +\| 8\.2 km\. \[1\]/);
  assert.match(md, /\| South +\| 4\.1 km\. \[1\]/);
  assert.match(md, /## 📚 Sources\n\n- \[1\] Lab · p\. 7$/);
  assert.doesNotMatch(md, /Other|InframindCitation/);
  for (const length of [answer.indexOf('[1]') + 3, answer.length - 1, answer.length]) {
    const count = length === answer.length ? 2 : 1;
    assert.equal(render({ ...turn, answer: answer.slice(0, length) }).match(/class="citation"/g)?.length, count);
  }
});

test('preserve existing headings, nested lists, block math, code, links and table contents during streaming and copy', async () => {
  await loadKatex();
  const answer = '# Analysis\n\n## Plan\n\n- Parent\n  - Child\n\n' +
    '### Example\n\n```python\nprint("A. B. [1]")\n```\n\n$$\nr^2\n$$\n\n' +
    '| Item | Cost |\n| --- | --- |\n| Ink | $3.25 |\n\nSee [the manual](https://example.org) or `a.b`.';
  const turn = reply('Explain in steps', answer);
  const html = render(turn);
  for (const tag of ['h1', 'h2', 'h3', 'table', 'math', 'pre', 'code', 'a']) assert.match(html, new RegExp('<' + tag + '[ >]'));
  assert.equal(html.match(/<ul>/g)?.length, 2);
  assert.equal(html.match(/Copy code only/g)?.length, 1);
  const copy = await structuredMarkdown(turn);
  for (const value of ['print("A. B. [1]")', '$$', 'r^2', '$3.25', 'https://example.org', '`a.b`']) assert.ok(copy.includes(value), value);
  for (let i = 1; i < answer.length; i += 5) {
    assert.doesNotMatch(render({ ...turn, answer: answer.slice(0, i) }), /InframindCitation/);
  }
});

test('abbreviations, decimals and literal numbers are preserved and one citation never becomes a task list', async () => {
  const turn = reply('Who wrote this?', 'Dr. Lee paid $7.50 to A. Smith. She kept the receipt.');
  const md = await structuredMarkdown(turn);
  assert.ok(md.includes('Dr. Lee paid $7.50 to A. Smith.'));
  const cited: Turn = { ...reply('Summarize', 'Check the first condition. Do not start yet. [1]'), state: 'answered' };
  assert.doesNotMatch(render(cited), /<li>|class="citation"/);
  assert.doesNotMatch(render(reply('What is a checklist?', 'A checklist is a written reminder.')), /type="checkbox"/);
});

test('math delimited by Qwen renders in both modes without interpreting money or code as equations', async () => {
  await loadKatex();
  const turn = reply('Show the formula', 'Use $A = \\pi r^2$ or \\(y=x^2\\). Prices are $10 and $32.50.\n\n`$x^2$`');
  for (const structured of [true, false]) {
    const html = render(turn, structured);
    assert.equal(html.match(/<math /g)?.length, 2);
    assert.ok(html.includes('$10 and $32.50'));
    assert.ok(html.includes('<code>$x^2$</code>'));
  }
  assert.ok((await structuredMarkdown(turn)).includes('$$A = \\pi r^2$$'));
  assert.ok(render(reply('Cost?', 'Invoice $100 + tax = $108.')).includes('$100 + tax = $108.'));
});

test('numbered findings remain findings, without a procedural heading', () => {
  const turn = reply('Name two reasons', '1. First reason\n2. Second reason');
  assert.match(render(turn), /<h2><span[^>]*>🔑 <\/span>Key points<\/h2>/);
  assert.equal(render(turn).match(/<li>/g)?.length, 2);
});

test('structured comparisons support bold labels and preserve monetary signs, math and inline code', async () => {
  await loadKatex();
  const turn = reply('Compare the plans', '- **Basic:** $12, billed monthly\n- **Plus**: $15 with `sync`');
  const html = render(turn);
  assert.match(html, /<td>Basic<\/td>/);
  assert.match(html, /<td>\$15 with <code>sync<\/code>/);
  assert.ok((await structuredMarkdown(turn)).includes('$12, billed monthly'));
  assert.ok(render(reply('How much?', 'The change came to -4.2%.')).includes('<strong>-4.2%</strong>'));
});

test('general chat reserves count guidance for list requests and keeps simple prompts short', async t => {
  const { Ollama } = await import('./ollama.js');
  const { readConfig } = await import('./config.js');
  const model = new Ollama(readConfig({}));
  const prompts: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    prompts.push(JSON.parse(String(options.body)).messages[0].content);
    return new Response('{"message":{"content":"Example."},"done":true}\n');
  });
  for (const question of ['What is friction?', 'Show three ways to prepare bread in four steps.', 'Give me a checklist for a camping trip.', 'Who discovered penicillin?']) {
    await model.generalChat(question, [], async () => {}, new AbortController().signal);
  }
  assert.equal(prompts.length, 4);
  assert.match(prompts[0], /One short sentence/);
  assert.equal(prompts[0], prompts[3]);
  assert.match(prompts[1], /requested count and format/);
  assert.equal(prompts[1], prompts[2]);
  for (const prompt of prompts) {
    assert.match(prompt, /No tools\/files\. Admit uncertainty\. Never invent citations\./);
    assert.ok(prompt.length < 150);
  }
  await model.generalChat('Show a small function in Python.', [], async () => {}, new AbortController().signal);
  assert.match(prompts.at(-1)!, /fenced Markdown/);
  assert.doesNotMatch(prompts[0], /fenced Markdown/);
});
