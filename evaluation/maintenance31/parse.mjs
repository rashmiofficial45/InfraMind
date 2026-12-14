// Alternate order after warming both parsers. Excludes file reads, embeddings and DB writes.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { prepareIndex as base } from '../base/server/document-index.js';
import { prepareIndex as next } from '../next/server/document-index.js';

const pdfs = ['jan', 'sept', 'apple'].map((name) => ({
  kind: 'pdf',
  bytes: readFileSync('/pdf/' + name + '.pdf'),
}));
const times = { base: [], next: [] };
for (let round = 0; round <= 4; round++) {
  const entries = Object.entries({ base, next });
  for (const [id, parse] of round % 2 ? entries.reverse() : entries) {
    const start = performance.now();
    for (const pdf of pdfs) {
      const plan = await parse(pdf);
      assert.equal(plan.unindexedPages.length, 0);
      assert.equal(new Set(plan.chunks.map((c) => c.page)).size, plan.pages);
    }
    if (round) times[id].push(Math.round(performance.now() - start));
  }
}
console.log(JSON.stringify(times));
