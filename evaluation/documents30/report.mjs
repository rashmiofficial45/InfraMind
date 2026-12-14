// Summarize redacted observations. Human grades are separate from the frozen inputs.
import { readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';
const read = (name) => JSON.parse(readFileSync(new URL(name, import.meta.url)));
const cases = read('cases.json');
const grades = read('grades.json');
const rows = read('observations.json');
const of = (kind) => rows.filter((r) => r.type === kind);
function stats(sample) {
  const values = sample
    .map((r) => r.ms)
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const p = (q) => values[Math.ceil(q * values.length) - 1];
  return { n: values.length, p50: p(0.5), p95: p(0.95), max: p(1), total: values.reduce((a, b) => a + b, 0) };
}
const questions = of('case').filter(x=>x.run==='public');
assert.equal(questions.length, cases.length);
assert.equal(grades.length, cases.length);
let hits = 0,
  markers = 0,
  supported = 0,
  valid = 0;
for (const [i, x] of questions.entries()) {
  assert.equal(x.id, i + 1);
  if (
    cases[i][2] !== 'absent' &&
    cases[i][0].split(',').every((n) => x.retrieved?.slice(0, 4).includes(n + '.pdf'))
  )
    hits++;
  const citations = x.citations ?? [];
  markers += citations.length;
  valid += citations.filter((c) => c.marker && c.ranges.length && c.ranges.every((r) => r.length > 0)).length;
  assert.equal(grades[i].id, x.id);
  assert.ok(grades[i].supported <= citations.length);
  supported += grades[i].supported;
}
console.log({
  hits,
  markers,
  valid,
  supported,
  streams: questions.filter((x) => x.streamOK).length,
  grades: grades.reduce((res, g) => ({ ...res, [g.grade]: (res[g.grade] ?? 0) + 1 }), {}),
  completed: stats(questions),
  full: stats(questions.filter((x) => grades[x.id - 1].grade === 'full')),
  returned: stats(questions.filter((x) => x.state === 'answered' || x.state === 'partial')),
});
for (const kind of ['public', 'collection']) {
  const files = of('file').filter((x) => !x.error && x.run === kind);
  const sum = (field) => files.reduce((s, f) => s + f[field], 0);
  console.log(kind, { files: stats(files), pages: sum('pages'), chunks: sum('parts'), bytes: sum('bytes') });
}
for (const strategy of ['keyword', 'semantic', 'hybrid']) {
  const probes = of('search').filter((x) => x.strategy === strategy);
  const ranks = probes.map(
    (r) => 1 + (r.files ?? []).indexOf(r.query.includes('00007') ? 'audit-7.pdf' : 'monetary20210127a1.pdf'),
  );
  console.log(strategy, { ranks, ...stats(probes) });
}
