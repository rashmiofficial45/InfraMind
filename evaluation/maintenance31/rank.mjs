// Run alongside the paired builds on Oracle. No database or model calls.
import assert from 'node:assert/strict';
import { hierarchy as base } from '../base/server/document-tree.js';
import { hierarchy as next } from '../next/server/document-tree.js';

const query = 'Explain the procedure for restoring the archive';
const vector = [1, 0];
const passages = Array.from({ length: 10000 }, (_, i) => ({
  recordId: String(Math.floor(i / 100)),
  part: (i % 100) + 1,
  title: 'Archive ' + Math.floor(i / 100),
  section: 'Storage',
  text: 'Follow the procedure for restoring the archive from backup number ' + i + '.',
  similarity: new Map([[vector, 0.53 + ((i * 193) % 1000) / 2500]]),
}));
const times = { base: [], next: [] };
const cpu = { base: [], next: [] };
let expected;
for (let round = 0; round <= 30; round++) {
  const entries = Object.entries({ base, next });
  for (const [id, rank] of round % 2 ? entries.reverse() : entries) {
    const start = process.cpuUsage();
    const t = performance.now();
    const found = rank(query, vector, passages, 6);
    const elapsed = performance.now() - t;
    const { user, system } = process.cpuUsage(start);
    if (round) cpu[id].push(Math.round((user + system) / 1000));
    assert.equal(found.length, 6);
    expected ??= found;
    assert.deepEqual(found, expected);
    if (round) times[id].push(Math.round(elapsed));
  }
}
console.log(JSON.stringify({ times, cpu }));
