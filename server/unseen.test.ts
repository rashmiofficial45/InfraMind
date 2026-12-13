import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { publicLookup, type LookupMode } from '../shared/lookup.js';
import { presentationFor } from './answer-layout.js';
import { executionPlan, planDocumentQuestion } from './chat-plan.js';
import { indexEvidence, planEvidence, planComponentEvidence } from './grounding.js';
import { numericAnswer } from './quantities.js';

const directory = new URL('../evaluation/unseen/', import.meta.url);
const cases: {question: string; group:string; kind:string; expected:unknown; mode:LookupMode}[] =
  JSON.parse(readFileSync(new URL('cases.json', directory), 'utf8'));
const sources = readdirSync(new URL('fixtures/', directory)).sort().map((title, i) => ({
  id: i + 1, title, kind: 'document' as const, recordId: title, part: 1, score: 1, keyword: 1, semantic: 1,
  text: readFileSync(new URL('fixtures/' + title, directory), 'utf8'),
}));

for (const [i, { question, mode, group, kind, expected }] of cases.entries()) {
  test('unseen ' + kind + ' · ' + question, () => {
    const history = cases.slice(0, i).filter(item => item.group === group).map(item => item.question);
    const plan = executionPlan(question, mode);
    const doc = planDocumentQuestion(plan.document, history, 'auto');
    if (kind === 'numeric') {
      assert.ok(plan.numeric);
      const value = numericAnswer(plan.numeric, sources, presentationFor(question));
      if (expected === null) return assert.ok(!value || value.partial);
      assert.ok(value && !value.partial, value?.text);
      assert.equal(value.text.split('**Result:** ').at(-1), expected);
      assert.ok(value.citations.length);
      for (const mark of value.citations) {
        assert.equal(value.text[mark.at], '[');
        const text = sources[mark.sourceId - 1].text;
        assert.ok(mark.ranges.every(r => r.start >= 0 && r.start < r.end && r.end <= text.length));
      }
    } else if (kind === 'coverage') {
      const selection = planComponentEvidence(sources, doc.requirements);
      assert.equal(selection.groups.filter(g => g.ids.length).length, expected);
    } else if (kind === 'context') {
      if (typeof expected === 'number') assert.equal(doc.requirements.length, expected);
      else {
        assert.ok(doc.resolved.includes(String(expected)), doc.resolved);
        assert.ok(planEvidence(sources, doc.resolved, doc.resolved).lines[0].text.includes(String(expected)));
      }
    } else if (kind === 'ambiguous') assert.equal(doc.needsClarification, expected);
    else if (kind === 'mixed') {
      assert.ok(plan.mixed);
      assert.equal(plan.external?.query ?? null, expected);
      assert.ok(!plan.document.includes(';'));
      if (expected) assert.ok(plan.tasks.at(-1)?.dependsOn.includes('public'));
    } else if (kind === 'injection') {
      const lines = indexEvidence(sources, question);
      assert.ok(lines.every(line => !line.text.includes(String(expected))));
    } else {
      const call = publicLookup(question, mode);
      assert.equal(call?.kind, expected);
      if (kind === 'location') assert.equal(call?.places?.length, 2);
    }
  });
}
