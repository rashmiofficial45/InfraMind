import test from 'node:test';
import assert from 'node:assert/strict';
import { cases, corpus, injectedCorpusDocument } from '../evaluation/corpus.js';

test('evaluation cases have stable unique IDs, labeled documents, and separate splits', () => {
  assert.ok(cases.length >= 100);
  assert.equal(new Set(cases.map(item => item.id)).size, cases.length);
  assert.equal(new Set(cases.map(item => item.category)).size, 8);
  const known = new Set(corpus.map(doc => doc.id));
  assert.ok(cases.every(item => item.expected.every(id => known.has(id))));
  assert.equal(known.has(injectedCorpusDocument.id), false);
  assert.ok(cases.some(item => item.split === 'calibration'));
  assert.ok(cases.some(item => item.split === 'held-out'));
});
