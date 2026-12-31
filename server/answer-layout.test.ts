import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RichText } from '../client/src/rich-text.js';
import { answerMarkdown } from '../client/src/answer-actions.js';
import type { Evidence } from '../shared/contracts.js';
import { answerStyles, styleGroups, styleNames, type AnswerStyle } from '../shared/answer-style.js';
import { presentationFor, maxSelections, plainTitle } from './answer-layout.js';
import { indexEvidence, linePrompt, readLineSelection, readSelection } from './grounding.js';

const procedure = 'Open the resolver console. Select the cache tab. Wait for 28 seconds. Confirm the cache status is healthy.';
const source = (text: string, id = 1): Evidence => ({
  id, recordId: 'test-' + id, kind: 'document', title: 'Resolver-policy.pdf', part: id,
  page: 2, text, score: 1, keyword: 1, semantic: 1,
});

function render(text: string, question: string, preference: AnswerStyle = 'auto') {
  const sources = [source(text)];
  const lines = indexEvidence(sources);
  const plan = presentationFor(question, preference);
  const answer = readLineSelection(JSON.stringify({ lines: lines.map(line => line.line) }), lines, sources, plan.format, question, plan);
  assert.equal(answer.state, 'answered');
  const html = renderToStaticMarkup(createElement(RichText, {
    text: answer.text, citations: answer.citations, sources, select: () => undefined,
  }));
  assert.equal(answer.citations.length, lines.length);
  assert.equal(html.match(/class="citation"/g)?.length, lines.length, html);
  for (const [i, marker] of answer.citations.entries()) {
    assert.equal(answer.text.slice(marker.at, marker.at + 3), '[1]');
    const { start, end } = marker.ranges[0];
    assert.equal(text.slice(start, end), lines[i].text);
  }
  return { html, ...answer };
}

for (const [question, preference, expected, format] of [
  ['How do I restore the resolver?', 'auto', 'steps'],
  ['What should I check next?', 'auto', 'steps'],
  ['Troubleshoot the resolver', 'auto', 'steps'],
  ['When does the resolver expire?', 'auto', 'direct'],
  ['How long does this take?', 'auto', 'direct'],
  ['Explain how DNS works', 'auto', 'detailed'],
  ['Explain what the resolver does', 'direct', 'direct'],
  ['Who owns it? Answer in detail.', 'auto', 'detailed'],
  ['Walk me through the recovery', 'auto', 'steps'],
  ['How do I fix it? One sentence.', 'steps', 'direct'],
  ['Tell me about this in short', 'detailed', 'direct'],
  ['Give me a checklist of the checks', 'auto', 'detailed', 'checklist'],
  ['What are the checks?', 'bullets', 'detailed', 'bulleted list'],
  ['How do I verify it?', 'checklist', 'detailed', 'checklist'],
  ['Which steps are required? Use bullet points.', 'checklist', 'detailed', 'bulleted list'],
  ['Show the command', 'auto', 'detailed', 'code block'],
] as const) {
  test(preference + ' presentation for ' + question, () => {
    const plan = presentationFor(question, preference);
    assert.equal(plan.style, expected);
    assert.equal(plan.format, format);
  });
}

test('procedures render a title, steps, measurement, and verification with exact page citations', () => {
  const { html } = render(procedure, 'How do I check the cache?');
  assert.match(html, /<h1>Resolver policy<\/h1>/);
  assert.match(html, /<h2>Steps<\/h2>\s*<ol>/);
  assert.match(html, /<strong>28 seconds<\/strong>/);
  assert.match(html, /<h3>Verification<\/h3>/);
  assert.match(html, /type="checkbox"/);
  assert.doesNotMatch(html, /📘|✅/);
});
test('requesting emoji headings is optional and leaves offsets correct', () => {
  assert.match(render(procedure, 'How do I check the cache? Include emojis.').html, /<h1>📘 Resolver policy/);
});

test('the style selector exposes each API option exactly once', () => {
  const values = styleGroups.flatMap(group => [...group.options]);
  assert.deepEqual(values.sort(), [...answerStyles].sort());
  assert.equal(new Set(Object.values(styleNames)).size, values.length);
});

for (const [description, style, phrase, expected] of [
  ['table', 'table', 'as a Markdown table', /<table>[\s\S]*<td>Open the resolver console\./],
  ['outline', 'outline', 'as an outline', /<h2>1\. Open the resolver console\./],
  ['briefing', 'brief', 'as an executive summary', /<blockquote>[\s\S]*<\/blockquote>\s*<ul>/],
  ['quotes', 'quotes', 'using exact quotes', /<blockquote>\s*<p>Open the resolver console\.\u00a0<button/],
  ['paragraphs', 'paragraphs', 'in paragraphs', /^<div[^>]*><p>Open the resolver console\./],
  ['numbered', 'numbered', 'in a numbered list', /<ol>[\s\S]*<li>Confirm the cache status/],
  ['sources', 'sources', 'grouped by file', /<h1>By source<\/h1>\s*<h2>Resolver policy<\/h2>/],
] as const) {
  test(description + ' works from a menu choice and from the question', () => {
    const manual = render(procedure, 'List the resolver procedure', style);
    const requested = render(procedure, 'List the resolver procedure ' + phrase);
    assert.match(manual.html, expected);
    assert.equal(manual.text, requested.text);
  });
}

test('tables use field names and keep pipes, code and quote citations inside the correct cells', () => {
  const { html } = render('Owner: Cedar team. Delay: 28 seconds. Command: git status | cat.', 'List these as a table');
  assert.match(html, /<th>Field<\/th>/);
  assert.match(html, /<td>Owner<\/td>/);
  assert.match(html, /git status \| cat/);
  assert.equal(html.match(/<td>/g)?.length, 6);
});
test('native checklist becomes a table with statuses and its original single citation', () => {
  const text = '- [x] Open the console.\n- [ ] Check the status.';
  const { html, citations } = render(text, 'Show the checks', 'table');
  assert.match(html, /<td>☑ Open the console\.<\/td>/);
  assert.match(html, /<td>☐ Check the status\.<\/td>/);
  assert.equal(citations.length, 1);
});

test('code first reorders citation metadata with the selected snippet without inventing a command', () => {
  const sources = [source('The sample prints the selected record.\n\n```js\nconsole.log(values[1]);\n```')];
  const plan = presentationFor('Describe this sample', 'code');
  const result = readLineSelection('{"lines":[1,2]}', indexEvidence(sources), sources, plan.format, '', plan);
  assert.equal(result.state, 'answered');
  assert.ok(result.text.indexOf('console.log') < result.text.indexOf('The sample'));
  assert.equal(result.citations[0].ranges[0].start, sources[0].text.indexOf('```'));
  assert.doesNotMatch(render('The resolver takes 28 seconds.', 'Show the command', 'code').html, /<pre>/);
});
test('context and warnings around a code example are not numbered actions', () => {
  const text = 'Atlas exports are generated from sample records. ' + procedure +
    '\n\n```js\nconsole.log(records[1]);\n```\n\nNote: The sample expires today.';
  const result = render(text, 'How do I run the Atlas export?');
  assert.equal(result.html.match(/<ol>/g)?.length, 1);
  assert.equal(result.html.match(/<h2>Steps<\/h2>/g)?.length, 1);
  assert.match(result.text, /1\. Open the resolver/);
  assert.match(result.text, /\n\n\*Note: The sample expires today\.\* \[1\]$/);
});
test('cross-document citations point to the selected records in output order', () => {
  const sources = [source('The east queue holds fifteen messages.'), source('The west queue holds thirty messages.', 2)];
  const result = readLineSelection('{"lines":[2,1,2]}', indexEvidence(sources), sources, undefined, '', presentationFor('Compare both queues.'));
  assert.equal(result.state, 'answered');
  assert.match(result.text, /^# Across your sources/);
  assert.deepEqual(result.citations.map(c => [c.sourceId, result.text.slice(c.at, c.at + 3)]), [[2, '[2]'], [1, '[1]']]);
});
test('an identical instruction in an unrelated file does not duplicate a scoped answer', () => {
  const text = 'Wait for 28 seconds.';
  const sources = [{ ...source(text), title: 'Atlas-export.md' }, { ...source(text, 2), title: 'Cobalt-resolver.pdf' }];
  const lines = indexEvidence(sources);
  const ask = (q: string) => readLineSelection('{"lines":[1,2]}', lines, sources, undefined, q, presentationFor(q));
  const scoped = ask('How long should I wait in the Cobalt resolver console?');
  assert.equal(scoped.state, 'answered');
  assert.equal(scoped.text, text + ' [2]');
  assert.deepEqual(scoped.citations.map(c => c.sourceId), [2]);
  const reverse = ask('How long should I wait for the Atlas export?');
  assert.equal(reverse.text, text + ' [1]');
  const both = ask('How long should I wait in both Atlas and Cobalt?');
  assert.equal(both.state, 'answered');
  assert.deepEqual(both.citations.map(c => c.sourceId), [1, 2]);
});
test('a PDF cover title alone cannot stand in for missing facts', () => {
  const sources = [{ ...source('Cobalt resolver handbook. Maintenance is owned by the Cobalt operations team.'), title: 'Cobalt-resolver.pdf' }];
  const lines = indexEvidence(sources);
  const ask = (q: string, ids: number[]) => readLineSelection(JSON.stringify({ lines: ids }), lines, sources, undefined, q, presentationFor(q));
  assert.equal(ask('Which planet hosts the Cobalt resolver?', [1]).state, 'abstained');
  assert.equal(ask('What is the title of this file?', [1]).state, 'answered');
  assert.equal(ask('Who owns maintenance?', [1, 2]).text, 'Maintenance is owned by the Cobalt operations team. [1]');
});
test('a single expiration question excludes the unrelated processing delay without losing conditions', () => {
  const text = 'Wait for 28 seconds. The export expires in 15 minutes. If paused, allow 2 minutes for cleanup.';
  const sources = [source(text)];
  const ask = (q: string) => readLineSelection('{"lines":[1,2,3]}', indexEvidence(sources), sources, undefined, q, presentationFor(q));
  const answer = ask('How soon does the Atlas sample export expire?');
  assert.equal(answer.state, 'answered');
  assert.doesNotMatch(answer.text, /28 seconds/);
  assert.match(answer.text, /15 minutes/);
  assert.match(answer.text, /If paused/);
  assert.equal(answer.citations[0].ranges[0].start, text.indexOf('The export'));
  assert.match(ask('How long do I wait and when does it expire?').text!, /28 seconds/);
});
test('detailed response selects up to eight passages, including notes, with no extra evidence in the clipboard', () => {
  const text = procedure + ' Open the log view. Save the status report. Notify the owner. Note: The log expires in one day.';
  const { text: answer, citations, html } = render(text, 'Explain the resolver process');
  assert.equal(citations.length, 8);
  assert.match(html, /<h2>Key points<\/h2>\s*<ul>/);
  assert.match(html, /<em>Note: The log expires in one day\.<\/em>/);
  const extra = { ...source('Unselected passage', 2), title: 'Other.pdf' };
  assert.equal(answerMarkdown({ answer, citations, sources: [source(text), extra] }),
    answer + '\n\n## Sources\n\n- [1] Resolver-policy.pdf · p. 2');
});
test('direct answer and prompt have no additional headings or padding', () => {
  const q = 'What is the TTL? Just the value.';
  const text = 'TTL is 30 seconds.';
  assert.equal(render(text, q).text, text + ' [1]');
  assert.match(linePrompt(q, indexEvidence([source(text)])), /direct answer only/);
  assert.match(linePrompt('How do I repair this?', []), /complete procedure/);
});
test('checklist and bullet formats work on ordinary PDF text', () => {
  const checks = render(procedure, 'List the checks', 'checklist');
  assert.equal(checks.html.match(/type="checkbox"/g)?.length, 4);
  const bullets = render(procedure, 'List the checks', 'bullets');
  assert.equal(bullets.html.match(/<li>/g)?.length, 4);
  assert.doesNotMatch(bullets.html, /type="checkbox"/);
});
test('existing native Markdown checklist, table, bold, italics and inline code are retained', () => {
  const text = '# Example\n## Requirements\n\n- [x] Check **logs**\n- [ ] Read *next* `entry`\n\n| Type | Value |\n|---|---|\n| test | 3 |';
  const { html } = render(text, 'Explain the requirements');
  assert.equal(html.match(/<h1>/g)?.length, 1);
  assert.match(html, /<strong>logs<\/strong>/);
  assert.match(html, /<em>next<\/em> <code>entry<\/code>/);
  assert.match(html, /checked=""/);
  assert.match(html, /<table>/);
});

for (const [code, lang] of [
  ['const item = values[1];', 'javascript'], ['git status', 'sh'], ['`df -h`', 'sh'],
  ['SELECT status FROM records;', 'sql'], ['print(42)', 'python'], ['{"state":"ready"}', 'json'],
  ['```ts\nconst item = values[1];\n```', 'ts'], ['def ready():\n    return True', 'python'],
]) {
  test('copy toolbar, literal brackets and cited ' + lang + ' code for ' + code.slice(0, 16), () => {
    const { html, text } = render(code, 'Show the code');
    assert.match(html, /aria-label="Copy code"/);
    assert.ok(html.includes('class="language-' + lang + '"'));
    assert.ok(text.includes(code.replace(/^`([^`]+)`$/, '$1')));
    assert.match(text, /```\n\n\[1\]$/);
  });
}
test('untrusted formatting cannot add sources or authorize unsupported quotes', () => {
  const sources = [source('Resolver is unavailable [9].')];
  const plan = presentationFor('Explain the resolver');
  const lines = indexEvidence(sources);
  for (const ids of [[2], [0], Array(maxSelections + 1).fill(1)]) {
    assert.equal(readLineSelection(JSON.stringify({ lines: ids }), lines, sources, undefined, '', plan).state, 'invalid');
  }
  assert.equal(readLineSelection('{"lines":[]}', lines, sources, undefined, '', plan).state, 'abstained');
  const forged = JSON.stringify({ state: 'answered', quotes: [{source: 1, text: 'The cache is healthy.'}] });
  assert.equal(readSelection(forged, sources, undefined, plan).state, 'abstained');
  assert.doesNotMatch(plainTitle('# Heading\n[9](!)/<script>'), /[#\n\[\]<>]/);
  assert.doesNotMatch(render(sources[0].text, 'Explain the resolver').text, /\[9\]/);
});

test('mixed Markdown keeps its citations across every answer style, starting block and excerpt count', () => {
  const fragments = [
    'Open the sample dashboard.', 'Select the staging branch.', 'Wait for 12 seconds.', 'Confirm the release is healthy.',
    '```js\nconst retry = delays[1];\n```', '| Field | Value |\n| --- | --- |\n| retry | 2 |',
    '- [ ] Check the logs.\n- [x] Record the result.', 'Note: Use the staging profile.',
  ];
  const question = 'How do I run the sample release?';
  for (const style of answerStyles) {
    const plan = presentationFor(question, style);
    for (let offset = 0; offset < fragments.length; offset++) {
      const fixture = fragments.map((_, i) => ({
        ...source(fragments[(i + offset) % fragments.length], i + 1), title: 'Fixture ' + (i + 1) + '.pdf', page: i + 1,
      }));
      for (let count = 1; count <= maxSelections; count++) {
        const sources = fixture.slice(0, count);
        const lines = indexEvidence(sources);
        const selected = JSON.stringify({ lines: lines.map(line => line.line) });
        const result = readLineSelection(selected, lines, sources, plan.format, question, plan);
        const context = `${style}, offset ${offset}, count ${count}`;
        assert.equal(result.state, 'answered', context);
        assert.equal(result.citations.length, count, context);
        assert.equal(new Set(result.citations.map(c => c.sourceId)).size, count, context);
        for (const citation of result.citations) {
          const i = citation.sourceId - 1;
          assert.ok(result.text.startsWith(`[${i + 1}]`, citation.at), context);
          assert.deepEqual(citation.ranges, [{ start: 0, end: sources[i].text.length }], context);
        }
        const html = renderToStaticMarkup(createElement(RichText, {
          text: result.text, sources, citations: result.citations, select: () => undefined,
        }));
        assert.equal(html.match(/class="citation"/g)?.length, count, context);
        assert.ok(answerMarkdown({ answer: result.text, sources, citations: result.citations }).endsWith('p. ' + count), context);
        if (sources.some(item => item.text.includes('delays'))) {
          assert.ok(html.includes('aria-label="Copy code"') && html.includes('delays[1]'), context);
        }
      }
    }
  }
});

test('emphasis never draws attention to just the denominator or final digits of a quantity', () => {
  for (const amount of ['6-5/8 percent', '3/8 percent', '1,500 seconds']) {
    const {html} = render('The threshold is ' + amount + '.', 'What is the threshold?');
    assert.ok(html.includes('<strong>' + amount + '</strong>'), html);
  }
});
