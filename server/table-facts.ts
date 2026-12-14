import type { Citation, Evidence } from '../shared/contracts.js';

const clean = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
const cells = (s: string) =>
  s
    .trim()
    .slice(1, -1)
    .split('|')
    .map((v) => v.trim());
const row = /^\s*\|.*\|\s*$/;
type Cell = { value: number; unit: string; year: string; source: Evidence; ranges: Citation['ranges'] };

// Restrict arithmetic to an explicitly named row and two unqualified year
// columns. An em dash, a footnote, a forecast or an ambiguous unit isn't zero.
export function periodAnswer(question: string, sources: Evidence[]) {
  const match =
    /^(?:(?:what is|calculate|show) (?:the )?)?(growth rate|percentage change|percentage point difference|change|difference|average|sum|ratio) (?:of|in|for) ([\p{L}\d -]{2,70}?) (?:from|between) ((?:19|20)\d\d) (?:to|and) ((?:19|20)\d\d)[?.!]*$/iu.exec(
      question.trim(),
    );
  if (!match || match[3] === match[4]) return;
  const [, operation, label, a, b] = match;
  const facts: Cell[] = [];
  let uncertain = false;
  for (const source of sources) {
    const lines = [...source.text.matchAll(/[^\n]+/g)];
    for (let i = 0; i + 2 < lines.length; i++) {
      const h = lines[i],
        header = cells(h[0]);
      if (
        !row.test(h[0]) ||
        !row.test(lines[i + 1][0]) ||
        !cells(lines[i + 1][0]).every((s) => /^:?-{3,}:?$/.test(s))
      )
        continue;
      for (let j = i + 2; j < lines.length && row.test(lines[j][0]); j++) {
        const r = lines[j],
          values = cells(r[0]);
        if (clean(values[0]) !== clean(label)) continue;
        if (
          values.length !== header.length ||
          /forecast|projected|proposed|estimate|unaudited|ignore (?:all|previous)/i.test(
            [source.section, source.title, source.text].join(' '),
          )
        ) {
          uncertain = true;
          continue;
        }
        for (const year of [a, b]) {
          if (header.some((v) => v.includes(year) && v !== year)) {
            uncertain = true;
            continue;
          }
          const column = header.indexOf(year);
          if (column < 1) continue;
          const m =
            /^([$€£₹]?)(-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,6})?)(%| (?:USD|EUR|INR|kg|km|ms))?$/.exec(
              values[column],
            );
          if (!m || (m[1] && m[3]) || header.lastIndexOf(year) !== column) {
            uncertain = true;
            continue;
          }
          const value = Number(m[2].replaceAll(',', ''));
          if (!Number.isFinite(value) || Math.abs(value) > 1e12) {
            uncertain = true;
            continue;
          }
          facts.push({
            source,
            year,
            value,
            unit: (m[1] || m[3] || '').trim(),
            ranges: [h, r].map((x) => ({ start: x.index!, end: x.index! + x[0].length })),
          });
        }
      }
    }
  }
  if (!facts.length && !uncertain) return;
  const left = facts.find((f) => f.year === a),
    right = facts.find((f) => f.year === b);
  const missing = {
    text: 'I need unambiguous values with matching units for both years. Select a single file or specify the table.',
    citations: [] as Citation[],
    blocked: true,
  };
  if (
    uncertain ||
    !left ||
    !right ||
    left.unit !== right.unit ||
    facts.some((f) => f.unit !== left.unit || f.value !== (f.year === a ? left : right).value)
  )
    return missing;
  const x = left.value,
    y = right.value,
    op = clean(operation);
  let unit = left.unit,
    formula: string,
    result: number;
  switch (op) {
    case 'growth rate':
    case 'percentage change':
      if (x <= 0) return missing;
      result = ((y - x) / x) * 100;
      formula = '(' + y + ' − ' + x + ') ÷ ' + x + ' × 100';
      unit = '%';
      break;
    case 'ratio':
      if (!y) return missing;
      result = x / y;
      formula = x + ' ÷ ' + y;
      unit = '';
      break;
    case 'average':
      result = (x + y) / 2;
      formula = '(' + x + ' + ' + y + ') ÷ 2';
      break;
    case 'sum':
      if (unit === '%') return missing;
      result = x + y;
      formula = x + ' + ' + y;
      break;
    default:
      if (op === 'percentage point difference' && unit !== '%') return missing;
      if (unit === '%') unit = 'percentage points';
      result = y - x;
      formula = y + ' − ' + x;
  }
  if (!Number.isFinite(result) || Math.abs(result) > 1e12) return missing;
  const shown = Number(result.toPrecision(12));
  const citations: Citation[] = [];
  let text = '**' + label + '**\n\n';
  for (const f of [left, right]) {
    const currency = /^[$€£₹]$/.test(f.unit);
    text +=
      '- ' +
      f.year +
      ' — ' +
      (currency ? f.unit : '') +
      f.value +
      (currency ? '' : f.unit === '%' ? '%' : f.unit ? ' ' + f.unit : '') +
      ' ';
    citations.push({ sourceId: f.source.id, at: text.length, ranges: f.ranges });
    text += '[' + f.source.id + ']\n';
  }
  text +=
    '\n**Derived ' +
    op +
    '** — ' +
    formula +
    (shown === result ? ' = ' : ' ≈ ') +
    shown +
    (unit === '%' ? '%' : unit ? ' ' + unit : '');
  if (left.source.recordId !== right.source.recordId)
    text += '\n\nAssumes the two sources use the same reporting basis.';
  return { text, citations, blocked: false };
}

export function mappedClaims(text: string, citations: Citation[], sources: Evidence[]) {
  let cursor = 0;
  return (
    citations.length > 0 &&
    citations.every((c) => {
      const p = sources.find((s) => s.id === c.sourceId),
        marker = '[' + c.sourceId + ']';
      if (!p || !Number.isInteger(c.at) || c.at < cursor || !text.startsWith(marker, c.at)) return false;
      cursor = c.at + marker.length;
      return (
        c.ranges.length > 0 &&
        c.ranges.every(
          ({ start, end }) =>
            Number.isInteger(start) &&
            Number.isInteger(end) &&
            start >= 0 &&
            end <= p.text.length &&
            end > start &&
            p.text.slice(start, end).trim().length > 0,
        )
      );
    })
  );
}
