import assert from 'node:assert/strict';
import test from 'node:test';
import { presentationFor } from './answer-layout.js';
import { coversMonths, supportedScope } from './claim-evidence.js';
import { durationComparison, exactPassages, hasAmbiguousUnscopedSources, needsClarification, planEvidence } from './grounding.js';
import { rank } from './rag.js';
import { periodAnswer } from './table-facts.js';
import type { Evidence } from '../shared/contracts.js';

function doc(id: number, title: string, text: string): Evidence {
  return { id, kind: 'document', recordId: title, title, part: 1, page: 1, text, similarity: 0.7, keyword: 0.5 };
}

test('coversMonths abstains when an asked month+year is absent from month-bearing sources', () => {
  const texts = ['Completed inspections | January | February\nCount | 200 | 230\nReporting year: 2025.'];
  assert.equal(coversMonths('What was the March 2025 inspection count at Grove?', texts), false);
  assert.equal(coversMonths('What was the February 2025 inspection count at Grove?', texts), true);
  assert.equal(coversMonths('How many inspections occurred in March 2025?', ['General policy overview.']), true);
});

test('monthTableDifference computes unambiguous pipe-table deltas with verified citations', () => {
  const sources = [
    doc(1, 'Beacon.pdf', 'Beacon station\nCompleted inspections | January | February\nCount | 120 | 150\nReporting year: 2025.'),
    doc(2, 'Rill.pdf', 'Rill station\nCompleted inspections | January | February\nCount | 80 | 100\nReporting year: 2025.'),
  ];
  const answer = periodAnswer('How many more or fewer inspections did Beacon complete in February than January?', sources);
  assert.ok(answer);
  assert.match(answer.text, /\*\*30 more\*\*/);
  assert.match(answer.text, /150 − 120 = \+30/);
  assert.equal(answer.citations[0].sourceId, 1);
  assert.equal(periodAnswer('How many more or fewer inspections did Beacon complete in March than January?', sources), undefined);
});

test('durationComparison supports inspection durations and filters Between X and Y pairs', () => {
  const sources = [
    doc(1, 'Beacon.pdf', 'The inspection runs every Wednesday and lasts 42 minutes.'),
    doc(2, 'Fen.pdf', 'The inspection runs every Friday and lasts 18 minutes.'),
    doc(3, 'Grove.pdf', 'The inspection runs every Saturday and lasts 48 minutes.'),
    doc(4, 'Mesa.pdf', 'The inspection runs every Monday and lasts 35 minutes.'),
  ];
  const q = 'Between Fen and Mesa, which inspection takes longer and by how many minutes?';
  const result = durationComparison(q, sources, presentationFor(q, 'auto'));
  assert.ok(result);
  assert.match(result.text, /Mesa has the longer duration by 17 minutes\./);
  assert.equal(result.citations.length, 2);
});

test('rank matches lightweight English stems without breaking exact matches', () => {
  const chunks = [
    { title: 'Rill.pdf', text: 'Rill pumping station. Shift coordinator: Mara.', embedding: [] },
    { title: 'Unrelated.pdf', text: 'DNS resolver configuration checklist.', embedding: [] },
  ];
  const hits = rank('Who coordinates shifts at Rill?', [], chunks, 4, 'keyword');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].title, 'Rill.pdf');
});

test('planEvidence scopes single-entity proper-noun lookups when no other source mentions the subject', () => {
  const sources = [
    doc(1, 'Rill.pdf', 'The inspection runs every Tuesday and lasts 26 minutes.'),
    doc(2, 'Beacon.pdf', 'The inspection runs every Wednesday and lasts 42 minutes.'),
    doc(3, 'Fen.pdf', 'The inspection runs every Friday and lasts 18 minutes.'),
    doc(4, 'Mesa.pdf', 'The inspection runs every Monday and lasts 35 minutes.'),
  ];
  const scoped = planEvidence(sources, 'Which day is the weekly inspection at Rill?', 'Which day is the weekly inspection at Rill?');
  assert.ok(scoped.lines.length > 0);
  assert.ok(scoped.lines.every(l => l.source === 1));
});

test('monthTableDifference and monthTableValue parse fenced PDF-formatted pipe rows', () => {
  const text = '# Beacon pumping station\n\n```\nCompleted inspections | January | February\n```\n\n```\nCount                 | 120     | 150\n```\n\nReporting year: 2025.';
  const sources = [doc(1, 'Beacon.pdf', text)];
  const diff = periodAnswer('How many more or fewer inspections did Beacon complete in February than January?', sources);
  assert.ok(diff && /\*\*30 more\*\*/.test(diff.text));
  const val = periodAnswer('How many inspections did Beacon complete in February 2025?', sources);
  assert.ok(val && /\*\*150\*\*/.test(val.text));
  assert.equal(supportedScope('How many inspections did Beacon complete in February 2025?', val!.citations, sources), true);
});

test('exactPassages matches weekly schedule queries and ambiguity guards reject unscoped conflicts', () => {
  const sources = [
    doc(1, 'Rill.pdf', 'The inspection runs every Tuesday and lasts 26 minutes.\nAfter an inspection failure, call team Quartz.'),
    doc(2, 'Beacon.pdf', 'The inspection runs every Wednesday and lasts 42 minutes.\nAfter an inspection failure, call team Sable.'),
  ];
  const weekly = exactPassages('Which day is the weekly inspection at Rill?', sources);
  assert.equal(weekly?.length, 1);
  assert.match(weekly![0].text, /Tuesday/);
  assert.equal(needsClarification('Who coordinates shifts there?'), true);
  assert.equal(needsClarification('What was its January count?'), true);
  assert.equal(hasAmbiguousUnscopedSources('Which day does the inspection run?', sources), true);
  assert.equal(hasAmbiguousUnscopedSources('How long does the inspection last?', sources), true);
  assert.equal(hasAmbiguousUnscopedSources('Which team should I call after a failure?', sources), true);
  assert.equal(hasAmbiguousUnscopedSources('Which day does the inspection run at Rill?', sources), false);
});
