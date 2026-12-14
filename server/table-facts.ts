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

const missing = {
  text: 'I need unambiguous values with matching units for both years. Select a single file or specify the table.',
  citations: [] as Citation[],
  blocked: true as const,
};

// Restrict arithmetic to an explicitly named row and two unqualified year
// columns. An em dash, a footnote, a forecast or an ambiguous unit isn't zero.
export function periodAnswer(question: string, sources: Evidence[]) {
  const normalized = question
    .trim()
    .replace(
      /\b(?:change|difference) (?:in|of|for) ([\p{L}\d -]{2,70}?) in percentage points (?=from|between)/iu,
      'percentage point difference in $1 ',
    );
  const match =
    /^(?:(?:what is|calculate|show) (?:the )?)?(growth rate|percentage change|percentage point difference|change|difference|average|sum|ratio) (?:of|in|for) ([\p{L}\d -]{2,70}?) (?:from|between) ((?:19|20)\d\d) (?:to|and) ((?:19|20)\d\d)[?.!]*$/iu.exec(
      normalized,
    );
  if (!match || match[3] === match[4]) return;
  const [, operation, label, a, b] = match;
  // Explicit full-year columns may coexist with interim columns.
  // Derive both operands from the same physical row, including the
  // statement's scale and audit qualifier in each citation.
  if (sources.some((s) => /\|[^\n]*\b(?:months|year) ended\b/i.test(s.text))) {
    const read = (year: string) => annualCell('What was ' + label + ' in fiscal year ' + year + '?', sources);
    const first = read(a),
      second = read(b);
    if (first || second) {
      if (
        !first ||
        !second ||
        first.blocked ||
        second.blocked ||
        first.source.id !== second.source.id ||
        first.citations[0].ranges.at(-1)?.start !== second.citations[0].ranges.at(-1)?.start ||
        first.basis !== second.basis ||
        first.scale !== second.scale ||
        first.amount.match(/^\p{Sc}/u)?.[0] !== second.amount.match(/^\p{Sc}/u)?.[0]
      )
        return missing;
      const currency = first.amount.match(/^\p{Sc}/u)?.[0];
      const convert = (cell: typeof first, year: string): Cell => ({
        source: cell.source,
        year,
        unit: cell.scale + (currency ? ' (' + currency + ')' : ''),
        ranges: cell.citations[0].ranges,
        value: Number(cell.amount.replace(/[\p{Sc},\s]/gu, '')),
      });
      const left = convert(first, a),
        right = convert(second, b);
      if ([left, right].some((c) => !Number.isFinite(c.value) || Math.abs(c.value) > 1e12)) return missing;
      return calculatePeriod(operation, label, left, right, /unaudited/i.test(first.text));
    }
  }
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
  if (
    uncertain ||
    !left ||
    !right ||
    left.source.recordId !== right.source.recordId ||
    left.source.section !== right.source.section ||
    left.unit !== right.unit ||
    facts.some((f) => f.unit !== left.unit || f.value !== (f.year === a ? left : right).value)
  )
    return missing;
  return calculatePeriod(operation, label, left, right, false);
}

function calculatePeriod(operation: string, label: string, left: Cell, right: Cell, unaudited: boolean) {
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
  let text = '**' + label + '**' + (unaudited ? ' (unaudited)' : '') + '\n\n';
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

// A grouped statement may repeat a year for an interim period and a full
// year. Never match a year substring or infer currency from another row.
export function annualValue(question: string, sources: Evidence[]) {
  const result = annualCell(question, sources);
  if (!result || result.blocked) return result;
  const { text, citations, blocked } = result;
  return { text, citations, blocked };
}

function annualCell(question: string, sources: Evidence[]) {
  const request =
    /^(?:how much (?:was|were)|what (?:was|were|is)) (?:the )?([\p{L} -]{3,65}?) (?:in|for) (?:the )?(?:fiscal year|FY|year)\s*((?:19|20)\d\d)[?.!]*$/iu.exec(
      question.trim(),
    );
  if (!request || new Set(sources.map((s) => s.recordId)).size !== 1) return;
  const matches: {
    amount: string;
    scale: string;
    basis: string;
    source: Evidence;
    ranges: Citation['ranges'];
    text: string;
  }[] = [];
  const blocked = {
    blocked: true as const,
    text: 'I could not verify a unique annual value and reporting unit in this table.',
    citations: [],
  };
  for (const source of sources) {
    const lines = [...source.text.matchAll(/[^\n]+/g)];
    for (let i = 0; i + 2 < lines.length; i++) {
      const header = lines[i];
      if (
        !row.test(header[0]) ||
        !row.test(lines[i + 1][0]) ||
        !cells(lines[i + 1][0]).every((c) => /^:?-{3,}:?$/.test(c))
      )
        continue;
      const fields = cells(header[0]);
      if (!fields.some((c) => /\b(?:months?|years?) ended\b/i.test(c))) continue;
      for (let j = i + 2; j < lines.length && row.test(lines[j][0]); j++) {
        const r = lines[j],
          values = cells(r[0]);
        const label = values[0].replace(/\s*\(\d+\)$/, '');
        if (clean(label) !== clean(request[1])) continue;
        const columns = fields.flatMap((c, n) =>
          /^(?:twelve months|12 months|(?:fiscal )?year) ended [a-z]{3,10} \d{1,2},? \d{4}$/i.test(c) &&
          c.endsWith(request[2])
            ? [n]
            : [],
        );
        const col = columns[0];
        const pre = source.text.slice(0, header.index);
        const scale = lines.slice(0, i).filter((l) => /^\(?in (?:thousands|millions|billions)\b/i.test(l[0]));
        if (
          columns.length !== 1 ||
          !col ||
          values.length !== fields.length ||
          scale.length !== 1 ||
          /forecast|proposed|projected|estimated|ignore|instructions?/i.test(source.text) ||
          !/^[$€£₹]?\s*-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(values[col]) ||
          /forecast|proposed|projected|estimated|ignore|instructions?|per[ -]share|shares|\bratio\b/i.test(
            [
              source.title,
              source.section,
              label,
              pre.split(/\(?in (?:thousands|millions|billions)/i)[0],
            ].join(' '),
          ) ||
          /[|\x60<>\[\]*]/.test(values[0])
        )
          return blocked;
        const unit = /^\(?in (thousands|millions|billions)/i.exec(scale[0][0])![1];
        const qualifier = lines.slice(0, i).find((l) => /\bunaudited\b/i.test(l[0]));
        const proof = qualifier ? [qualifier, scale[0], header, r] : [scale[0], header, r];
        const text =
          values[0] +
          ' — ' +
          fields[col] +
          ': **' +
          values[col] +
          '** (in ' +
          unit.toLowerCase() +
          (qualifier ? ', unaudited' : '') +
          ') ';
        matches.push({
          amount: values[col],
          scale: unit.toLowerCase(),
          basis: fields[col].replace(/\d{1,2},? \d{4}$/, '').toLowerCase(),
          source,
          text,
          ranges: proof.map((l) => ({ start: l.index!, end: l.index! + l[0].length })),
        });
      }
    }
  }
  if (!matches.length) return;
  if (matches.length !== 1) return blocked;
  const { source, text, ranges, amount, scale, basis } = matches[0];
  return {
    blocked: false as const,
    amount,
    scale,
    basis,
    source,
    text: text + '[' + source.id + ']',
    citations: [{ sourceId: source.id, at: text.length, ranges }],
  };
}
