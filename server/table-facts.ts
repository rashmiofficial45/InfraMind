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

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH_PATTERN = MONTHS.join('|');
const MONTH_VERBS = 'complete|process|record|log|handle|have|report|ship|resolve|close|deploy|run|experience|see';
const TABLE_BLOCK_RE = /\b(?:forecast|projected|proposed|estimated|unaudited|ignore|instructions?)\b/i;
const splitPipe = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map((v) => v.trim());
const isFenceOrBlank = (line: string) => {
  const t = line.trim();
  return !t || /^`{3,}/.test(t) || /^[\s|:-]+$/.test(t);
};

type LineSpan = { line: string; start: number; end: number };

// Collect all pipe-delimited data rows belonging to the table starting at headerIdx,
// skipping markdown fences, blank lines, and separator rows emitted by the PDF layout formatter.
function collectPipeRows(spans: LineSpan[], headerIdx: number, colCount: number): LineSpan[] {
  const rows: LineSpan[] = [];
  for (let j = headerIdx + 1; j < spans.length && j <= headerIdx + 80; j++) {
    const line = spans[j].line;
    if (isFenceOrBlank(line)) continue;
    if (!line.includes('|')) break;
    // Stop if a new separator row follows this line (meaning this line starts a new table).
    if (rows.length > 0 && j + 1 < spans.length && /^[\s|:-]+$/.test(spans[j + 1].line.trim()) && spans[j + 1].line.includes('-')) {
      break;
    }
    const vals = splitPipe(line);
    if (vals.length !== colCount) break;
    rows.push(spans[j]);
  }
  return rows;
}

function metricStemOf(raw: string) {
  const c = clean(raw);
  if (c.endsWith('ies') && c.length > 4) return c.slice(0, -3) + 'y';
  if (c.endsWith('es') && /(?:ch|sh|ss|x|z)es$/.test(c)) return c.slice(0, -2);
  return c.replace(/s$/, '');
}

function metricMatches(cellLabel: string, rawMetric: string) {
  const a = clean(cellLabel);
  const b = clean(rawMetric);
  if (!a || !b) return false;
  if (a === b) return true;
  const sa = metricStemOf(a);
  const sb = metricStemOf(b);
  return sa === sb || (sb.length >= 4 && a.split(/\s+/).map(metricStemOf).includes(sb));
}

function buildLineSpans(text: string): LineSpan[] {
  const lines = text.split('\n');
  let offset = 0;
  return lines.map((line) => {
    const start = offset;
    offset += line.length + 1;
    return { line, start, end: start + line.trimEnd().length };
  });
}

function uniqueEntitySources(rawEntity: string, sources: Evidence[]) {
  const entity = clean(rawEntity);
  const matching = sources.filter((s) => {
    const title = clean(s.title.replace(/\.[^.]+$/, ''));
    return title === entity || title.startsWith(entity + ' ');
  });
  return new Set(matching.map((s) => s.recordId)).size === 1 ? matching : [];
}

function findYearEvidence(rawYear: string, matchingSources: Evidence[]) {
  const re = new RegExp(`\\b${rawYear}\\b`);
  for (const s of matchingSources) {
    const span = buildLineSpans(s.text).find((sp) => re.test(sp.line));
    if (span) return { source: s, span };
  }
}

interface ParsedMonthTable {
  source: Evidence;
  headerSpan: LineSpan;
  header: string[];
  headerNorm: string[];
  monthCols: number[];
  rows: LineSpan[];
}

function parseMonthTables(matchingSources: Evidence[]): ParsedMonthTable[] {
  const monthRe = new RegExp(`^(?:${MONTH_PATTERN})$`);
  const tables: ParsedMonthTable[] = [];
  for (const source of matchingSources) {
    const spans = buildLineSpans(source.text);
    for (let i = 0; i < spans.length - 1; i++) {
      if (!spans[i].line.includes('|')) continue;
      if (isFenceOrBlank(spans[i].line)) continue;
      const header = splitPipe(spans[i].line);
      if (header.length < 2) continue;
      const headerNorm = header.map(clean);
      const monthCols = headerNorm.flatMap((h, idx) => (idx >= 1 && monthRe.test(h) ? [idx] : []));
      if (monthCols.length < 1) continue;
      const rows = collectPipeRows(spans, i, header.length);
      if (!rows.length) continue;
      tables.push({ source, headerSpan: spans[i], header, headerNorm, monthCols, rows });
      i = spans.indexOf(rows.at(-1)!);
    }
  }
  return tables;
}

function matchTableRow(table: ParsedMonthTable, rawMetric: string): LineSpan | 'ambiguous' | undefined {
  const matched = table.rows.filter((sp) => metricMatches(splitPipe(sp.line)[0], rawMetric));
  if (matched.length === 1) return matched[0];
  if (matched.length > 1) return 'ambiguous';
  // Legacy single-row layout where header[0] names the metric (e.g. "Completed inspections | January | February" / "Count | 120 | 150").
  const metricStem = metricStemOf(rawMetric);
  if (table.rows.length === 1 && metricStem && clean(table.header[0]).includes(metricStem)) {
    return table.rows[0];
  }
}

function entityMentionsMetricOutsideTables(matchingSources: Evidence[], tables: ParsedMonthTable[], rawMetric: string) {
  const stem = metricStemOf(rawMetric);
  if (!stem) return false;
  const re = new RegExp(`\\b${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i');
  return matchingSources.some((s) => {
    const tableLines = new Set(
      tables.filter((t) => t.source.id === s.id).flatMap((t) => [t.headerSpan.line, ...t.rows.map((r) => r.line)]),
    );
    return s.text.split('\n').some((line) => !tableLines.has(line) && re.test(line));
  });
}

function entityMentionsMonth(matchingSources: Evidence[], month: string) {
  const re = new RegExp(`\\b${month}\\b`, 'i');
  return matchingSources.some((s) => re.test(s.text));
}

function buildMonthReply(
  body: string,
  source: Evidence,
  headerSpan: LineSpan,
  dataSpan: LineSpan,
  rawYear: string | undefined,
  yearEvidence: { source: Evidence; span: LineSpan } | undefined,
) {
  if (rawYear && !yearEvidence) return undefined;
  if (yearEvidence && yearEvidence.source.id !== source.id) {
    const trimmed = body.replace(/\.\s*$/, ' ');
    const yearNote = ` (reporting year ${rawYear}) `;
    const prefix = `${trimmed}[${source.id}]${yearNote}`;
    return {
      text: `${prefix}[${yearEvidence.source.id}]`,
      citations: [
        {
          sourceId: source.id,
          at: trimmed.length,
          ranges: [
            { start: headerSpan.start, end: headerSpan.end },
            { start: dataSpan.start, end: dataSpan.end },
          ],
        },
        {
          sourceId: yearEvidence.source.id,
          at: prefix.length,
          ranges: [{ start: yearEvidence.span.start, end: yearEvidence.span.end }],
        },
      ],
      blocked: false as const,
    };
  }
  const ranges = [
    { start: headerSpan.start, end: headerSpan.end },
    { start: dataSpan.start, end: dataSpan.end },
    ...(yearEvidence ? [{ start: yearEvidence.span.start, end: yearEvidence.span.end }] : []),
  ];
  return {
    text: `${body}[${source.id}]`,
    citations: [{ sourceId: source.id, at: body.length, ranges }],
    blocked: false as const,
  };
}

// Answer unambiguous single-document month-over-month pipe-table differences
// (both single-row headers and multi-row metric tables), and abstain fast when
// the entity's month table is missing the asked month column or metric row.
function monthTableDifference(question: string, sources: Evidence[]) {
  const q = question.trim();
  const moreMatch = new RegExp(
    `^how many (?:more(?: or fewer)?|fewer(?: or more)?|less) ([\\p{L} -]{2,40}?) did ([\\p{L}\\d -]{2,40}?) (?:${MONTH_VERBS}) in (${MONTH_PATTERN}) than (?:in )?(${MONTH_PATTERN})(?:\\s+((?:19|20)\\d\\d))?[?.!]*$`,
    'iu',
  ).exec(q);
  const deltaMatch = !moreMatch ? new RegExp(
    `^(?:what (?:is|was) the )?(?:difference|change) in ([\\p{L} -]{2,40}?) (?:for|at|of) ([\\p{L}\\d -]{2,40}?) (?:from|between) (${MONTH_PATTERN}) (?:to|and) (${MONTH_PATTERN})(?:\\s+((?:19|20)\\d\\d))?[?.!]*$`,
    'iu',
  ).exec(q) : null;
  const m = moreMatch ?? deltaMatch;
  if (!m) return;
  const [, rawMetric, rawEntity, rawFirst, rawSecond, rawYear] = m;
  // For "X in <target> than <base>", diff = target - base; for "from <base> to <target>", diff = target - base.
  const [rawTarget, rawBase] = deltaMatch ? [rawSecond, rawFirst] : [rawFirst, rawSecond];
  const targetMonth = rawTarget.toLowerCase();
  const baseMonth = rawBase.toLowerCase();
  if (targetMonth === baseMonth) return;
  const matchingSources = uniqueEntitySources(rawEntity, sources);
  if (!matchingSources.length) return;
  const tables = parseMonthTables(matchingSources);
  if (!tables.length) return;
  const yearEvidence = rawYear ? findYearEvidence(rawYear, matchingSources) : undefined;
  const matches: NonNullable<ReturnType<typeof buildMonthReply>>[] = [];
  for (const table of tables) {
    if (TABLE_BLOCK_RE.test(table.source.text)) return;
    const targetIdx = table.headerNorm.indexOf(targetMonth);
    const baseIdx = table.headerNorm.indexOf(baseMonth);
    if (targetIdx < 1 || baseIdx < 1 || targetIdx === baseIdx) continue;
    if (table.headerNorm.lastIndexOf(targetMonth) !== targetIdx || table.headerNorm.lastIndexOf(baseMonth) !== baseIdx) return;
    const dataSpan = matchTableRow(table, rawMetric);
    if (dataSpan === 'ambiguous') return;
    if (!dataSpan) continue;
    const values = splitPipe(dataSpan.line);
    const targetRaw = values[targetIdx].replace(/,/g, '');
    const baseRaw = values[baseIdx].replace(/,/g, '');
    if (!/^\d+(?:\.\d+)?$/.test(targetRaw) || !/^\d+(?:\.\d+)?$/.test(baseRaw)) continue;
    const targetVal = Number(targetRaw);
    const baseVal = Number(baseRaw);
    if (!Number.isFinite(targetVal) || !Number.isFinite(baseVal)) continue;
    const diff = Number((targetVal - baseVal).toPrecision(12));
    const direction = diff > 0 ? 'more' : diff < 0 ? 'fewer' : 'the same number of';
    const absDiff = Math.abs(diff);
    const verbMatch = new RegExp(`\\b(${MONTH_VERBS})\\b`, 'i').exec(q)?.[1].toLowerCase();
    const pastVerb = verbMatch === 'complete' ? 'completed' : verbMatch === 'process' ? 'processed' : 'recorded';
    const body = diff === 0
      ? `${rawEntity.trim()} ${pastVerb} **${targetVal}** ${rawMetric.trim()} in both ${rawTarget} and ${rawBase} (${targetVal} − ${baseVal} = 0) `
      : `${rawEntity.trim()} ${pastVerb} **${absDiff} ${direction}** ${rawMetric.trim()} in ${rawTarget} than in ${rawBase} (${targetVal} − ${baseVal} = ${diff > 0 ? '+' : ''}${diff}) `;
    const built = buildMonthReply(body, table.source, table.headerSpan, dataSpan, rawYear, yearEvidence);
    if (built) matches.push(built);
  }
  if (matches.length === 1) return matches[0];
}

function parseMonthDiffQuestion(q: string) {
  const moreMatch = new RegExp(
    `^how many (?:more(?: or fewer)?|fewer(?: or more)?|less) ([\\p{L} -]{2,40}?) did ([\\p{L}\\d -]{2,40}?) (?:${MONTH_VERBS}) in (${MONTH_PATTERN}) than (?:in )?(${MONTH_PATTERN})(?:\\s+((?:19|20)\\d\\d))?[?.!]*$`,
    'iu',
  ).exec(q);
  const deltaMatch = !moreMatch ? new RegExp(
    `^(?:what (?:is|was) the )?(?:difference|change) in ([\\p{L} -]{2,40}?) (?:for|at|of) ([\\p{L}\\d -]{2,40}?) (?:from|between) (${MONTH_PATTERN}) (?:to|and) (${MONTH_PATTERN})(?:\\s+((?:19|20)\\d\\d))?[?.!]*$`,
    'iu',
  ).exec(q) : null;
  const m = moreMatch ?? deltaMatch;
  if (!m) return;
  const [, rawMetric, rawEntity, rawFirst, rawSecond, rawYear] = m;
  const [rawTarget, rawBase] = deltaMatch ? [rawSecond, rawFirst] : [rawFirst, rawSecond];
  if (rawTarget.toLowerCase() === rawBase.toLowerCase()) return;
  return { rawMetric, rawEntity, rawTarget, rawBase, rawYear };
}

function parseMonthValueQuestion(q: string) {
  const howMany = new RegExp(
    `^how many ([\\p{L} -]{2,40}?) did ([\\p{L}\\d -]{2,40}?) (?:${MONTH_VERBS}) in (${MONTH_PATTERN})(?:\\s+((?:19|20)\\d\\d))?[?.!]*$`,
    'iu',
  ).exec(q);
  const whatWere = !howMany ? new RegExp(
    `^what (?:was|were|is|are) (?:the )?([\\p{L} -]{2,40}?) (?:count |total |figure |value )?(?:for|at|of|in) ([\\p{L}\\d -]{2,40}?) (?:in|during|for) (${MONTH_PATTERN})(?:\\s+((?:19|20)\\d\\d))?[?.!]*$`,
    'iu',
  ).exec(q) : null;
  const m = howMany ?? whatWere;
  if (!m) return;
  const [, rawMetric, rawEntity, rawMonth, rawYear] = m;
  return { rawMetric, rawEntity, rawMonth, rawYear };
}

// Abstain deterministically when a single-entity month-table question targets a month column
// or metric row that is absent from that entity's retrieved clean month pipe tables.
export function missingMonthTableMessage(question: string, sources: Evidence[]): string | undefined {
  const q = question.trim();
  const diff = parseMonthDiffQuestion(q);
  if (diff) {
    const matchingSources = uniqueEntitySources(diff.rawEntity, sources);
    if (!matchingSources.length) return;
    const tables = parseMonthTables(matchingSources);
    if (!tables.length || tables.some((t) => TABLE_BLOCK_RE.test(t.source.text))) return;
    const targetMonth = diff.rawTarget.toLowerCase();
    const baseMonth = diff.rawBase.toLowerCase();
    const hasBoth = tables.some((t) => t.headerNorm.indexOf(targetMonth) >= 1 && t.headerNorm.indexOf(baseMonth) >= 1);
    if (!hasBoth) {
      const missingMonth = !entityMentionsMonth(matchingSources, targetMonth) ? diff.rawTarget
        : !entityMentionsMonth(matchingSources, baseMonth) ? diff.rawBase : undefined;
      if (missingMonth) return `The available evidence does not include data for ${missingMonth}.`;
      return;
    }
    const matchedAnyRow = tables.some((t) => t.headerNorm.indexOf(targetMonth) >= 1 && t.headerNorm.indexOf(baseMonth) >= 1 && matchTableRow(t, diff.rawMetric) !== undefined);
    if (!matchedAnyRow && !entityMentionsMetricOutsideTables(matchingSources, tables, diff.rawMetric)) {
      return `The available table for ${diff.rawEntity.trim()} does not report ${diff.rawMetric.trim()}.`;
    }
    return;
  }
  const val = parseMonthValueQuestion(q);
  if (val) {
    const matchingSources = uniqueEntitySources(val.rawEntity, sources);
    if (!matchingSources.length) return;
    const tables = parseMonthTables(matchingSources);
    if (!tables.length || tables.some((t) => TABLE_BLOCK_RE.test(t.source.text))) return;
    const month = val.rawMonth.toLowerCase();
    const hasMonth = tables.some((t) => t.headerNorm.indexOf(month) >= 1);
    if (!hasMonth) {
      if (!entityMentionsMonth(matchingSources, month)) return `The available evidence does not include data for ${val.rawMonth}.`;
      return;
    }
    const matchedAnyRow = tables.some((t) => t.headerNorm.indexOf(month) >= 1 && matchTableRow(t, val.rawMetric) !== undefined);
    if (!matchedAnyRow && !entityMentionsMetricOutsideTables(matchingSources, tables, val.rawMetric)) {
      return `The available table for ${val.rawEntity.trim()} does not report ${val.rawMetric.trim()}.`;
    }
  }
}

// Answer unambiguous single-document month pipe-table cell lookups
// (single-row and multi-row tables), and abstain fast when the asked month column
// or metric row is absent from the matched entity's table.
function monthTableValue(question: string, sources: Evidence[]) {
  const q = question.trim();
  const howMany = new RegExp(
    `^how many ([\\p{L} -]{2,40}?) did ([\\p{L}\\d -]{2,40}?) (?:${MONTH_VERBS}) in (${MONTH_PATTERN})(?:\\s+((?:19|20)\\d\\d))?[?.!]*$`,
    'iu',
  ).exec(q);
  const whatWere = !howMany ? new RegExp(
    `^what (?:was|were|is|are) (?:the )?([\\p{L} -]{2,40}?) (?:count |total |figure |value )?(?:for|at|of|in) ([\\p{L}\\d -]{2,40}?) (?:in|during|for) (${MONTH_PATTERN})(?:\\s+((?:19|20)\\d\\d))?[?.!]*$`,
    'iu',
  ).exec(q) : null;
  const m = howMany ?? whatWere;
  if (!m) return;
  const [, rawMetric, rawEntity, rawMonth, rawYear] = m;
  const month = rawMonth.toLowerCase();
  const matchingSources = uniqueEntitySources(rawEntity, sources);
  if (!matchingSources.length) return;
  const tables = parseMonthTables(matchingSources);
  if (!tables.length) return;
  const yearEvidence = rawYear ? findYearEvidence(rawYear, matchingSources) : undefined;
  const matches: NonNullable<ReturnType<typeof buildMonthReply>>[] = [];
  for (const table of tables) {
    if (TABLE_BLOCK_RE.test(table.source.text)) return;
    const colIdx = table.headerNorm.indexOf(month);
    if (colIdx < 1) continue;
    if (table.headerNorm.lastIndexOf(month) !== colIdx) return;
    const dataSpan = matchTableRow(table, rawMetric);
    if (dataSpan === 'ambiguous') return;
    if (!dataSpan) continue;
    const values = splitPipe(dataSpan.line);
    const raw = values[colIdx].replace(/,/g, '');
    if (!/^\d+(?:\.\d+)?$/.test(raw)) continue;
    const period = rawYear ? `${rawMonth} ${rawYear}` : rawMonth;
    const verbMatch = new RegExp(`\\b(${MONTH_VERBS})\\b`, 'i').exec(q)?.[1].toLowerCase();
    const pastVerb = verbMatch === 'complete' ? 'completed' : verbMatch === 'process' ? 'processed' : 'recorded';
    const body = `${rawEntity.trim()} ${pastVerb} **${values[colIdx]}** ${rawMetric.trim()} in ${period}. `;
    const built = buildMonthReply(body, table.source, table.headerSpan, dataSpan, rawYear, yearEvidence);
    if (built) matches.push(built);
  }
  if (matches.length === 1) return matches[0];
}

// Restrict arithmetic to an explicitly named row and two unqualified year
// columns. An em dash, a footnote, a forecast or an ambiguous unit isn't zero.
export function periodAnswer(question: string, sources: Evidence[]) {
  const monthly = monthTableDifference(question, sources) ?? monthTableValue(question, sources);
  if (monthly) return monthly;
  // Resolve abbreviated spending comparisons only against a unique row
  // in the named issuer's statement. Derive the century from the headers.
  const spend =
    /^how many (millions|billions|thousands) more did ([\p{L} -]+) spend on ([\p{L}& -]+) in FY(\d{2}|\d{4}) than FY(\d{2}|\d{4})[?.!]*$/iu.exec(
      question.trim(),
    );
  let normalized = question
    .trim()
    .replace(
      /\b(?:change|difference) (?:in|of|for) ([\p{L}\d -]{2,70}?) in percentage points (?=from|between)/iu,
      'percentage point difference in $1 ',
    );
  if (spend) {
    const [, , issuer, field, end, start] = spend;
    const statements = sources.filter((s) =>
      s.text.split('\n').some((l) => clean(l).replace(/,? (inc|corp|ltd)\.?$/, '') === clean(issuer)),
    );
    if (!statements.length || sources.some((s) => s.recordId !== statements[0].recordId)) return missing;
    const rows = statements.flatMap((source) => source.text.split('\n').filter((l) => row.test(l)));
    const labels = rows
      .map((l) => cells(l)[0])
      .filter(
        (l) =>
          clean(l) === clean(field) ||
          (/^[A-Z]&[A-Z]$/.test(field) &&
            l.split(/ and /i).length === 2 &&
            l.split(/ and /i).every((v, i) => /^[a-z]+$/i.test(v) && v[0].toUpperCase() === field[2 * i])),
      );
    const years = new Set(
      rows
        .filter((l) => /months ended|year ended/i.test(l))
        .flatMap((l) => l.match(/\b(?:19|20)\d{2}\b/g) ?? []),
    );
    // Resolve abbreviated fiscal years against the table itself. A fixed century assumption can
    // silently select the wrong period.
    const resolve = (suffix: string) => [...years].filter((y) => y.endsWith(suffix));
    const a = resolve(start),
      b = resolve(end);
    if (
      labels.length !== 1 ||
      a.length !== 1 ||
      b.length !== 1 ||
      a[0] === b[0] ||
      !/^[\p{L} -]+$/u.test(labels[0])
    )
      return missing;
    normalized = 'change in ' + labels[0] + ' from ' + a[0] + ' to ' + b[0];
  }
  const match =
    /^(?:(?:what is|calculate|show) (?:the )?)?(growth rate|percentage change|percentage point difference|change|difference|average|sum|ratio) (?:of|in|for) ([\p{L}\d -]{2,70}?) (?:from|between) ((?:19|20)\d\d) (?:to|and) ((?:19|20)\d\d)[?.!]*$/iu.exec(
      normalized,
    );
  if (!match || match[3] === match[4]) return;
  const [, operation, label, a, b] = match;
  // Explicit full-year columns may coexist with interim columns.
  // Derive both operands from the same physical row, including the
  // statement's scale and audit qualifier in each citation.
  if (
    sources.some((s) =>
      /(?:\|[^\n]*\b(?:months|year) ended\b|three months ended\s+twelve months ended)/i.test(s.text),
    )
  ) {
    const read = (year: string) => annualCell('What was ' + label + ' in fiscal year ' + year + '?', sources);
    const first = read(a),
      second = read(b);
    if (first || second || spend) {
      if (
        !first ||
        !second ||
        first.blocked ||
        second.blocked ||
        first.source.id !== second.source.id ||
        first.citations[0].ranges.at(-1)?.start !== second.citations[0].ranges.at(-1)?.start ||
        first.basis !== second.basis ||
        first.scale !== second.scale ||
        (spend && first.scale !== spend[1].toLowerCase()) ||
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
  if (spend) return missing;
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
          // A qualified header such as “Q4 2024” cannot stand in for a full year, even if another
          // column has the bare year.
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
          // Reject repeated year columns and competing unit labels. Selecting the first match
          // would make the calculation depend on column order.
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
    const flat = flatAnnual(source, request[1], request[2]);
    if (flat === false) return blocked;
    if (flat) matches.push(flat);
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

// Some text layers lose the grid but retain two repeated, ordered date pairs.
// Read only complete rows. Never manufacture a table or synthetic offsets.
function flatAnnual(source: Evidence, label: string, year: string) {
  const text = source.text;
  const header =
    /^Three Months Ended\s+Twelve Months Ended\s+([A-Za-z]+ \d{1,2},\s+((?:19|20)\d\d))\s+([A-Za-z]+ \d{1,2},\s+((?:19|20)\d\d))\s+\1\s+\3(?=\s)/im.exec(
      text,
    );
  if (!header || header[2] === header[4] || ![header[2], header[4]].includes(year)) return;
  const lines = [...text.matchAll(/[^\n]+/g)];
  const scale = lines.filter((l) => /^\(?in (thousands|millions|billions)\b/i.test(l[0]));
  const audit = lines.find((l) => /\bunaudited\b/i.test(l[0]));
  if (!/^[a-z][a-z -]*$/i.test(label) || /[- ]$/.test(label)) return;
  const name = clean(label).replace(/ /g, '\\s+');
  const value = String.raw`(-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)`;
  const rows = [
    ...text.matchAll(
      new RegExp(
        '^' +
          name +
          '(?:\\s+\\(\\d+\\))?\\s+' +
          Array(4).fill(value).join('\\s+') +
          '(?=[ \\t]*(?:$|[A-Za-z]))',
        'gim',
      ),
    ),
  ];
  if (!rows.length) return;
  if (
    rows.length !== 1 ||
    scale.length !== 1 ||
    scale[0].index! >= header.index ||
    rows[0].index! <= header.index ||
    /forecast|estimated|projected|proposed|ignore|instruction|standalone|restated/i.test(
      [source.title, source.section, text].join(' '),
    ) ||
    /share|ratio|percent/i.test(label) ||
    (text.match(/twelve months ended/gi) ?? []).length !== 1
  )
    return false;
  const unit = /\b(thousands|millions|billions)\b/i.exec(scale[0][0])![1].toLowerCase();
  const amount = rows[0][year === header[2] ? 3 : 4];
  const date = header[year === header[2] ? 1 : 3].replace(/\s+/g, ' ');
  const proof = audit ? [audit, scale[0], header, rows[0]] : [scale[0], header, rows[0]];
  return {
    source,
    amount,
    scale: unit,
    basis: 'twelve months ended',
    text:
      label +
      ' — Twelve Months Ended ' +
      date +
      ': **' +
      amount +
      '** (in ' +
      unit +
      (audit ? ', unaudited' : '') +
      ') ',
    ranges: proof.map((m) => ({ start: m.index!, end: m.index! + m[0].length })),
  };
}

export function annualComparison(q: string, sources: Evidence[]) {
  const match =
    /^(?:compare|what was|what were) ([\p{L}-]+)(?:['’]s)? (?:annual )?([\p{L} -]+?) in fiscal (?:year )?(\d{4}) (?:and|compared with|versus) fiscal (?:year )?(\d{4})[?.!]*$/iu.exec(
      q.trim(),
    );
  if (!match || match[3] === match[4]) return;
  const [, issuer, label, ...years] = match;
  const named = sources.filter(
    (s) => clean(s.text.split('\n')[0]).replace(/,? (inc|corp|ltd)\.?$/, '') === clean(issuer),
  );
  if (!named.length) return;
  // Resolve each year inside a single filing first. If two filings both supply the same year, the
  // question alone cannot tell us which version to cite.
  const statements = new Set(named.map((s) => s.recordId));
  const answers = years.map((year) => {
    const found = [...statements]
      .map((id) =>
        annualCell(
          'What was ' + label + ' in fiscal year ' + year + '?',
          named.filter((s) => s.recordId === id && new RegExp('\\b' + year + '\\b').test(s.text)),
        ),
      )
      .filter((x) => x !== undefined);
    return found.length === 1 ? found[0] : undefined;
  });
  const [a, b] = answers;
  if (
    !a ||
    !b ||
    a.blocked ||
    b.blocked ||
    a.scale !== b.scale ||
    a.amount.match(/^\p{Sc}/u)?.[0] !== b.amount.match(/^\p{Sc}/u)?.[0]
  )
    return missing;
  const prefix = a.text + '\n\n';
  return {
    text: prefix + b.text,
    blocked: false,
    citations: [...a.citations, ...b.citations.map((c) => ({ ...c, at: c.at + prefix.length }))],
  };
}

// Require an explicit reporting scale, year header and full rows in the same
// passage. Some PDFs flatten adjacent rows but leave every column intact.
export function statementAnswer(question: string, sources: Evidence[]) {
  const q = clean(question);
  if (
    !/\b(?:statement|report|filing)s?\b/.test(q) ||
    /\b(?:per share|average|ratio|percent|forecast|excluding|adjusted|quarter|compare|both|same|except)\b|%/.test(
      q,
    )
  )
    return;
  const periods: string[] = q.match(/\b(?:19|20)\d\d\b/g) ?? [];
  const edition = /\b((?:19|20)\d\d) (?:annual )?(?:statement|report|filing)\b/.exec(q)?.[1];
  if (!edition) return;
  periods.splice(periods.indexOf(edition), 1);
  if (!periods.length || periods.length > 2 || new Set(periods).size !== periods.length) return;
  const matches = [];
  for (const source of sources) {
    const headers = [
      ...source.text.matchAll(
        /\((dollars|euros|pounds) in (millions|thousands|billions)(?: except per share amounts)?\)\s+year ended [a-z]+ \d{1,2},\s+((?:(?:19|20)\d\d[ \t]+){1,4}(?:19|20)\d\d)[ \t]*$/gim,
      ),
    ];
    if (
      headers.length !== 1 ||
      /\b(?:restated|projected|forecast|ignore|instruction|unaudited)\b/i.test(source.text)
    )
      continue;
    const [h] = headers,
      years = h[3].split(/\s+/);
    if (
      years[0] !== edition ||
      years.some((y, i) => +y !== +edition - i) ||
      periods.some((y) => !years.includes(y))
    )
      continue;
    const unit = h[2].toLowerCase() + ' of ' + h[1].toLowerCase();
    if (
      (q.match(/\b(?:millions|thousands|billions|euros|pounds|dollars)\b/g) ?? []).some(
        (w) => !unit.includes(w),
      )
    )
      continue;
    const cell = String.raw`(?:\$[ \t]*)?(?:\d{1,3}(?:,\d{3})+|\d+)`;
    const pattern = new RegExp(
      '(?:^|(?<=\\d)[ \\t]+)([A-Za-z][A-Za-z &-]{2,70}?)((?:[ \\t]+' +
        cell +
        '){' +
        years.length +
        '})(?=$|[ \\t]+[A-Za-z])',
      'gm',
    );
    for (const r of source.text.matchAll(pattern)) {
      if (r.index! < h.index! + h[0].length || /share|ratio|percent/i.test(r[1])) continue;
      const label = clean(r[1]).replace(/s$/, '');
      if (
        !(' ' + q.replace(/s\b/g, '').replace(/[?.,]/g, ' ') + ' ').includes(
          ' ' + label.replace(/s\b/g, '') + ' ',
        )
      )
        continue;
      const amounts = r[2].replace(/[$,]/g, '').trim().split(/\s+/).map(Number);
      if (amounts.length !== years.length || !amounts.every(Number.isSafeInteger)) continue;
      const values = periods.map((y) => amounts[years.indexOf(y)]);
      const change = /\b(increase|drop|decrease|change|decline|difference)\b/.exec(q);
      if (change && values.length !== 2) continue;
      let text = r[1] + ' — ' + periods.map((y, i) => y + ': ' + values[i]).join(', ') + ' (' + unit + ') ';
      if (change) {
        const [a, b] = values;
        if (
          +periods[0] >= +periods[1] ||
          (change[1] === 'increase' && b < a) ||
          (/drop|decrease|decline/.test(change[1]) && a < b)
        )
          continue;
        const [x, y] = change[1] === 'change' || b >= a ? [b, a] : [a, b];
        text += x + ' − ' + y + ' = **' + (x - y) + '** ' + unit + ' ';
      }
      matches.push({
        text: text + '[' + source.id + ']',
        citations: [
          {
            sourceId: source.id,
            at: text.length,
            ranges: [h, r].map((m) => ({ start: m.index!, end: m.index! + m[0].length })),
          },
        ],
      });
    }
  }
  if (matches.length === 1) return matches[0];
}

// Keep row, period and currency together; never infer a blank cell as zero.
export function quarterlyAnswer(question: string, sources: Evidence[]) {
  const q = clean(question).replace(/[?.!]$/, '');
  if (
    /\b(?:thousands|millions|billions|yen|dollars? per|euros? per|pounds? per|percentage|per capita|ratio|median|maximum|minimum|least|most|which|how many)\b/i.test(
      q,
    )
  )
    return;
  const quarter: string[] = q.match(/\bq[1-4] (?:19|20)\d\d\b/g) ?? [];
  const annual = /\b(?:sum|total)\b.*\ball four quarters\b/.test(q);
  const combined = /\bcombined\b/.test(q);
  if (
    (!annual && quarter.length !== 1) ||
    /\b(?:increase|decrease|growth|grow|change|difference|percentage|highest|lowest|more|less|average|except|excluding|forecast|without|not)\b|%/.test(
      q,
    )
  )
    return;
  if ((q.match(/\bq[1-4]\b/g) ?? []).length !== quarter.length || (annual && quarter.length)) return;
  const hits = [];
  for (const source of sources) {
    const rows = [...source.text.matchAll(/^\|[^\n]+\|[ \t]*$/gm)];
    const units = [...source.text.matchAll(/\brecorded in (euros|dollars|pounds)\b/gi)];
    if (
      rows.length < 3 ||
      units.length !== 1 ||
      units[0].index! > rows[0].index! ||
      /forecast|projected|ignore|instructions?|thousands|millions|billions/i.test(source.text)
    )
      continue;
    const currency = clean(units[0][1]);
    if ((q.match(/\b(?:euros|dollars|pounds)\b/g) ?? []).some((x) => x !== currency)) continue;
    const cols = cells(clean(rows[0][0])).slice(1);
    if (
      cols.length !== 4 ||
      cols.some((x, i) => x !== 'q' + (i + 1) + ' ' + cols[0].slice(3)) ||
      !/^q1 (19|20)\d\d$/.test(cols[0]) ||
      !cells(rows[1][0]).every((c) => /^:?-{3,}:?$/.test(c)) ||
      (!annual && !cols.includes(quarter[0]))
    )
      continue;
    if ((q.match(/\b(?:19|20)\d\d\b/g) ?? []).some((y) => !cols[0].endsWith(y))) continue;
    const selected = rows.slice(2).filter((r) => {
      const label = clean(cells(r[0])[0]);
      return /^[a-z][a-z -]*$/.test(label) && (' ' + q + ' ').includes(' ' + label + ' ');
    });
    if (rows.filter((r) => /^\|\s*:?-{3,}/.test(r[0])).length !== 1) continue;
    if (
      selected.length !== (combined ? 2 : 1) ||
      new Set(selected.map((r) => clean(cells(r[0])[0]))).size !== selected.length
    )
      continue;
    if (!combined && /\band\b/.test(q)) continue;
    if (combined && (q.match(/\band\b/g)?.length !== 1 || /,/.test(q))) continue;
    const data = selected.map((r) => cells(r[0]).slice(1));
    if (data.some((row) => row.length !== 4 || !row.every((v) => /^\d+$/.test(v)))) continue;
    const nums = data.flatMap((row) => (annual ? row : [row[cols.indexOf(quarter[0])]])).map(Number);
    const total = nums.reduce((a, b) => a + b, 0);
    if (!Number.isSafeInteger(total)) continue;
    const text =
      selected.map((r) => cells(r[0])[0]).join(' + ') +
      ' (' +
      (annual ? cols[0].slice(3) : quarter[0]) +
      ') — ' +
      (nums.length > 1 ? nums.join(' + ') + ' = ' : '') +
      '**' +
      total +
      ' ' +
      currency +
      '** ';
    hits.push({
      text: text + '[' + source.id + ']',
      citations: [
        {
          sourceId: source.id,
          at: text.length,
          ranges: [units[0], rows[0], ...selected].map((m) => ({
            start: m.index!,
            end: m.index! + m[0].trimEnd().length,
          })),
        },
      ],
    });
  }
  if (hits.length === 1) return hits[0];
}

// A question that names one row and one quarter or month column asks for a single cell. Return that
// cell with its caption, header and row as evidence instead of repeating the whole table.
export function tableCell(question: string, sources: Evidence[]) {
  const q = clean(question).replace(/[?.!]+$/, '').replace(/'s\b/g, '');
  if (!/^what (?:is|was|were|are) /.test(q) ||
      /\b(?:and|or|not|except|excluding|without|forecast|projected|total|sum|combined|average|more|less|highest|lowest|change|difference|increase|decrease|growth|percentage|percent|ratio|than|from|between|to)\b|%/.test(q)) return;
  const padded = ' ' + q + ' ';
  const names = (label: string) => label.length > 1 && padded.includes(' ' + label + ' ');
  const hits: { text: string; citations: Citation[] }[] = [];
  for (const source of sources) {
    const spans = buildLineSpans(source.text);
    for (let i = 0; i < spans.length - 2; i++) {
      if (!row.test(spans[i].line) || !row.test(spans[i + 1].line) || !cells(spans[i + 1].line).every(c => /^:?-{3,}:?$/.test(c))) continue;
      const top = spans[i];
      const header = cells(top.line).map(clean);
      const columns = header.flatMap((label, index) => index && names(label) &&
        new RegExp('^(?:q[1-4] (?:19|20)\\d\\d|(?:' + MONTH_PATTERN + ')(?: (?:19|20)\\d\\d)?)$').test(label) ? [index] : []);
      let end = i + 2;
      while (end < spans.length && row.test(spans[end].line)) end++;
      const rows = spans.slice(i + 2, end).filter(span => names(clean(cells(span.line)[0])));
      const caption = spans.slice(0, i).filter(span => span.line.trim()).at(-1);
      i = end - 1;
      if (columns.length !== 1 || rows.length !== 1 || header.indexOf(header[columns[0]]) !== header.lastIndexOf(header[columns[0]])) continue;
      const values = cells(rows[0].line);
      const label = clean(values[0]);
      const value = values[columns[0]];
      if (values.length !== header.length || !/^[$€£₹]?\(?-?\d[\d,]*(?:\.\d+)?\)?%?$/.test(value ?? '')) continue;
      // Every other word in the question must be explained by the caption or the header.
      const rest = padded.replace(' ' + label + ' ', ' ').replace(' ' + header[columns[0]] + ' ', ' ').trim().split(' ')
        .filter(word => !/^(?:what|is|was|were|are|the|a|in|for|of|at|during|value|figure|number)$/.test(word));
      const context = clean((caption?.line ?? '') + ' ' + header.join(' ')).split(/[^\p{L}\p{N}]+/u);
      if (rest.some(word => !context.includes(word) && !context.includes(word + 's') && !context.includes(word.replace(/s$/, '')))) continue;
      const shown = caption && !caption.line.includes('|') ? caption.line.replace(/^#+\s*/, '').replace(/[[\]*_`]/g, '').trim() : '';
      const text = `${values[0]}, ${cells(top.line)[columns[0]]}: **${value}**${shown ? ` (from “${shown}”)` : ''} `;
      hits.push({ text: `${text}[${source.id}]`, citations: [{ sourceId: source.id, at: text.length,
        ranges: [...(shown ? [caption!] : []), top, rows[0]].map(({ start, end: stop }) => ({ start, end: stop })) }] });
    }
  }
  if (hits.length === 1) return hits[0];
}
