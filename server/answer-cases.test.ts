import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { answerStyleCases } from '../evaluation/answer-style-cases.js';
import { RichText } from '../client/src/rich-text.js';
import { answerMarkdown } from '../client/src/answer-actions.js';
import { publicLookup } from '../shared/lookup.js';
import { answerStyles } from '../shared/answer-style.js';
import type { Evidence } from '../shared/contracts.js';
import { presentationFor } from './answer-layout.js';
import { indexEvidence, readLineSelection } from './grounding.js';
import { runLookup } from './lookup.js';
import { Ollama } from './ollama.js';
import { readConfig } from './config.js';

const wait = 'Wait for 28 seconds.';
const expiry = 'Note: The sample export expires in 15 minutes.';
const code = '```javascript\nconst records = ["queued", "ready"];\nconsole.log(records[1]);\n```';
const retry = 'Retry budget: Meridian allows three attempts.';
const backup = 'Backup schedule: The Meridian backup starts at 02:15 UTC every day.';
const retention = 'Log retention: Meridian logs are kept for 14 days.';
const fixtures: Record<string, string[]> = {
  cobalt: ['Open the Cobalt resolver console. Select the cache tab. ' + wait + ' Confirm the cache status is healthy.'],
  atlas: ['Atlas exports are generated from the approved sample records.\n\nOpen the Atlas export panel. Select the staging environment. ' +
    wait + ' Confirm the export status is ready.\n\n' + code + '\n\n' + expiry],
  restore: ['Open the Juniper archive browser. Select the latest approved snapshot. Restore the archive into a temporary folder. ' +
    'Compare the recovered file checksum to the manifest. Confirm that the restored archive opens.'],
  owner: ['Maintenance is owned by the Cobalt operations team.'],
  limits: [['Timeout: The Meridian request timeout is 90 seconds.', retry, backup, retention].join('\n')],
  expiry: [expiry], wait: [wait], code: [code], retry: [retry], backup: [backup], retention: [retention],
  both: [expiry, retention], missing: ['The system is ready for the maintenance window.'],
};

// These cases validate routing, grounded assembly and UI rendering. The live
// evaluation separately exercises real retrieval, providers and model choices.
test('question set is distinct and covers all selectable formats', () => {
  assert.ok(answerStyleCases.length >= 50);
  assert.equal(new Set(answerStyleCases.map(c => c[2])).size, answerStyleCases.length);
  assert.deepEqual(new Set(answerStyleCases.map(c => c[1])), new Set(answerStyles));
});

for (const [mode, style, question, key, expected, element] of answerStyleCases) {
  test('fixture · ' + mode + ' · ' + style + ' · ' + question, async t => {
    const plan = presentationFor(question, style);
    const call = publicLookup(question, mode);
    let html: string;
    if (mode === 'private') {
      assert.equal(call, undefined);
      const sources: Evidence[] = fixtures[key].map((text, i) => ({
        id: i + 1, recordId: 'sample-' + i, title: 'Sample ' + (i + 1), kind: 'document',
        part: 1, text, score: 1, semantic: 1, keyword: 1, page: i + 1,
      }));
      const lines = indexEvidence(sources, question);
      const result = readLineSelection(JSON.stringify({ lines: lines.map(l => l.line) }), lines, sources, plan.format, question, plan);
      if (!expected) {
        assert.equal(result.state, 'abstained');
        return;
      }
      assert.equal(result.state, 'answered');
      html = renderToStaticMarkup(createElement(RichText, { text: result.text, sources, citations: result.citations, select: () => undefined }));
      assert.equal(html.match(/class="citation"/g)?.length, result.citations.length);
      const copy = answerMarkdown({ answer: result.text, sources, citations: result.citations });
      assert.ok(copy.startsWith(result.text) && copy.includes('## Sources'));
    } else {
      assert.ok(call);
      const map = mode === 'location' || (mode === 'auto' && question.startsWith('Where'));
      assert.equal(call.kind, map ? 'location' : 'web');
      const ai = new Ollama(readConfig({ OLLAMA_URL: 'http://127.0.0.1:1' }));
      let selections = 0;
      ai.generate = async (_prompt, emit) => {
        selections++;
        await emit('{"lines":[1]}');
        return {};
      };
      let requested: URL | undefined;
      t.mock.method(globalThis, 'fetch', async (url: URL) => {
        requested = url;
        if (map) {
          const zone = expected.includes('/');
          const place = { name: key, country: zone ? 'Portugal' : expected, latitude: 1, longitude: 2,
            timezone: zone ? expected : 'Etc/UTC' };
          return Response.json({ results: expected ? [place] : [] });
        }
        // Deliberately opaque text. A mock cannot establish factual accuracy.
        return Response.json({ batchcomplete: true, query: { pages: expected ?
          [{ pageid: 12, index: 1, title: 'Sample', extract: 'A controlled test sentence for the selected topic.' }] : [] } });
      });
      const { answer, tool } = await runLookup(call, new AbortController().signal, ai, undefined, plan);
      assert.equal(requested?.hostname, map ? 'geocoding-api.open-meteo.com' : 'en.wikipedia.org');
      assert.equal(requested?.searchParams.get(map ? 'name' : 'gsrsearch'), key);
      assert.equal(selections, map || !expected ? 0 : 1);
      assert.equal(tool.status, expected ? 'found' : 'empty');
      if (!expected) {
        assert.equal(tool.links.length, 0);
        return;
      }
      assert.equal(new URL(tool.links[0].url).hostname, map ? 'www.openstreetmap.org' : 'en.wikipedia.org');
      assert.equal(tool.markdown, true);
      html = renderToStaticMarkup(createElement(RichText, { text: answer, variant: 'tool' }));
      assert.ok(html.includes(map ? key : 'controlled test sentence'));
      if (map) {
        assert.ok(html.includes(expected));
        assert.ok(html.includes('1.0000, 2.0000'));
        if (element === 'table') assert.match(html, /<th>Time zone<\/th>[\s\S]*<td>[^<]+<\/td>/);
      }
      assert.ok(answerMarkdown({ answer, sources: [], tool }).includes(tool.links[0].url));
    }
    if (mode === 'private') for (const phrase of expected.split('|')) {
      assert.ok(html.replace(/<[^>]+>/g, '').toLowerCase().includes(phrase.toLowerCase()), phrase);
    }
    if (!['web', 'map'].includes(element)) assert.ok(html.includes('<' + element.split(/[ \[]/)[0]), html);
  });
}
