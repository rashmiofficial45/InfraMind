// Read replay JSONL from stdin. Application logs may be interleaved.
import { createInterface } from 'node:readline';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const unseen = process.argv[2] === 'unseen';
const cases = JSON.parse(await readFile(new URL(unseen ? '../unseen/cases.json' : './cases.json', import.meta.url)));
const rows = [];
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.startsWith('{')) continue;
  const row = JSON.parse(line);
  if (row.id && 'validCitationRanges' in row) rows.push(row);
}
assert.deepEqual(rows.map(row => row.id), cases.map(row => row.id), 'Incomplete or out-of-order replay');
assert.ok(rows.every(row => row.controlled === rows[0].controlled), 'Do not mix model and stub runs');
const controlled = rows[0].controlled;
const report = { controlled, cases: cases.length, states: {}, citationBearing: 0, invalidRanges: 0,
  numericMatches: 0, numericCases: 0, rejected: [], errors: [], modes: {} };
const times = {};
for (const [index, row] of rows.entries()) {
  const item = cases[index];
  report.states[row.state] = (report.states[row.state] ?? 0) + 1;
  if (row.sources?.length) report.citationBearing++;
  if (!row.validCitationRanges) report.invalidRanges++;
  if (row.status >= 400) report.rejected.push([row.id, row.status]);
  if (row.error) report.errors.push([row.id, row.error]);
  if (item.kind === 'numeric') {
    report.numericCases++;
    const result = row.answer?.split('**Result:** ')[1];
    if (item.expected === null ? ['partial','abstained'].includes(row.state) && !result
      : row.state === 'answered' && result === item.expected && row.sources?.length && row.validCitationRanges) report.numericMatches++;
  }
  if (Number.isFinite(row.firstTextMs)) (times[item.mode] ??= []).push(row);
}
function distribution(values) {
  values.sort((a,b) => a - b);
  const n = values.length;
  return { n, median: (values[Math.floor((n - 1)/2)] + values[Math.floor(n/2)]) / 2, p95: values[Math.ceil(.95*n)-1] };
}
for (const [mode, items] of Object.entries(times)) {
  report.modes[mode] = { firstTextMs: distribution(items.map(r => r.firstTextMs)), elapsedMs: distribution(items.map(r => r.elapsedMs)) };
}
console.log(JSON.stringify(report, null, 2));
