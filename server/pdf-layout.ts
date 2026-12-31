import { getResolvedPDFJS } from 'unpdf';
import type { PDFDocumentProxy, PDFPageProxy, TextItem } from 'unpdf/pdfjs';
import type { PdfOcr } from './pdf-ocr.js';

export interface PdfPageResult {
  page: number;
  text: string;
  mode: 'text' | 'ocr' | 'unreadable';
  warning?: 'no-text-layer' | 'ocr-empty' | 'ocr-failed';
}

interface ExtractionOptions {
  signal?: AbortSignal;
  ocr?: PdfOcr;
}

interface Span {
  text: string;
  x: number;
  right: number;
  y: number;
  size: number;
  font: string;
  monospace: boolean;
}

interface Row {
  spans: Span[];
  cells: string[];
  columns: number[];
  text: string;
  x: number;
  y: number;
  right: number;
  size: number;
  monospace: boolean;
}

interface Shape {
  left: number;
  bottom: number;
  right: number;
  top: number;
  strokeOnly: boolean;
  closedOutline: boolean;
}

const alignment = 4;

function joinSpans(spans: Span[]) {
  let result = spans[0].text.trimStart();
  for (let i = 1; i < spans.length; i++) {
    const left = spans[i - 1];
    const right = spans[i];
    // A PDF can draw two words separately without encoding a space. Measure the gap relative to
    // the local font so large headings and small body text use comparable spacing.
    const gap = right.x - left.right;
    if (gap > Math.min(left.size, right.size) * .14 && !/\s$/.test(result) && !/^\s/.test(right.text)) result += ' ';
    result += right.text;
  }
  return result.trimEnd();
}

function makeRow(spans: Span[]): Row {
  const cells: Span[][] = [];
  for (const span of spans) {
    // A cell may contain several words. Require a wider gap for a column break than for an
    // ordinary word boundary.
    const last = cells.at(-1)?.at(-1);
    if (last && span.x - last.right < Math.max(span.size, last.size) * 1.45) cells.at(-1)!.push(span);
    else cells.push([span]);
  }
  return {
    spans, cells: cells.map(joinSpans), columns: cells.map(cell => cell[0].x), text: joinSpans(spans),
    x: spans[0].x, y: spans[0].y, right: spans.at(-1)!.right,
    size: spans.reduce((size, span) => Math.max(size, span.size), 0), monospace: spans.every(span => span.monospace),
  };
}

// Word processors draw a table as one box per cell, or as thin filled bars, instead of long lines.
// Return every drawn edge as a line so all of them count as table borders.
function borderLines(shapes: Shape[]) {
  return shapes.flatMap(shape => {
    const { left, bottom, right, top } = shape;
    if (right - left < 1.5 || top - bottom < 1.5) return shape.strokeOnly || Math.max(right - left, top - bottom) >= 8 ? [shape] : [];
    if (!shape.closedOutline || right - left < 16 || top - bottom < 8) return [];
    return [{ ...shape, top: bottom }, { ...shape, bottom: top }, { ...shape, right: left }, { ...shape, left: right }];
  });
}

// Tight ruled columns can sit closer together than ordinary word spacing allows. A drawn vertical
// rule between two spans is stronger evidence of a column break than the width of the gap.
function splitAtRules(row: Row, shapes: Shape[]): Row {
  const rules = borderLines(shapes).filter(shape => shape.right - shape.left < 1.5 &&
    shape.bottom <= row.y + 1 && shape.top >= row.y + row.size * .5);
  if (!rules.length) return row;
  const cells: Span[][] = [];
  for (const [i, span] of row.spans.entries()) {
    const before = row.spans[i - 1];
    const divided = before && rules.some(rule => rule.left >= before.right - .5 && rule.right <= span.x + .5);
    if (!before || divided || row.columns.includes(span.x)) cells.push([span]);
    else cells.at(-1)!.push(span);
  }
  return cells.length === row.cells.length ? row : { ...row, cells: cells.map(joinSpans), columns: cells.map(cell => cell[0].x) };
}

function textRows(spans: Span[]) {
  const rows: Span[][] = [];
  for (const span of spans) {
    const row = rows.at(-1);
    if (row && Math.abs(span.y - row[0].y) <= 1.8 && span.x >= row.at(-1)!.x - 1) row.push(span);
    else rows.push([span]);
  }
  // A separate font or paint pass can emit whole words after the paragraph.
  // Reinsert only disjoint fragments on the same baseline. Never globally
  // sort the page (that can interleave columns) or merge overprinted text.
  const baselines = new Map<number, Span[]>();
  const ordered: Span[][] = [];
  for (const row of rows) {
    const key = Math.round(row[0].y * 10);
    const prior = baselines.get(key);
    if (prior && row[0].x < prior.at(-1)!.right &&
        (row[0].x >= prior[0].x || Math.abs(row[0].right - prior[0].x) < row[0].size * .8)) {
      const merged = [...prior, ...row].sort((a,b) => a.x - b.x);
      if (merged.every((span,i) => !i || span.x >= merged[i-1].right - .5)) {
        prior.splice(0, prior.length, ...merged);
        continue;
      }
    }
    baselines.set(key, row);
    ordered.push(row);
  }
  return ordered.map(makeRow);
}

function bodyFontSize(rows: Row[]) {
  const sizes = new Map<number, number>();
  const prose = rows.filter(row => row.cells.length === 1 && !row.monospace);
  for (const row of prose.length > 1 ? prose : rows.filter(row => !row.monospace)) {
    // Group small variations in the same type size and weight by text length so a few short
    // headings do not dominate the body font estimate.
    const size = Math.round(row.size * 2) / 2;
    sizes.set(size, (sizes.get(size) ?? 0) + row.text.length);
  }
  return [...sizes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? rows[0]?.size ?? 11;
}

function isClosedOutline(path: ArrayLike<number> | undefined) {
  if (!path || path[0] !== 0) return false;
  // A compact PDF.js path encodes move, line, cubic, quadratic, and close with 0–4.
  const commandLengths = [3, 3, 7, 5, 1];
  for (let offset = 3; offset < path.length;) {
    const operation = path[offset];
    if (operation === 4) return offset === path.length - 1;
    if (operation === 0 || !commandLengths[operation]) return false;
    offset += commandLengths[operation];
  }
  return false;
}

async function pageShapes(page: PDFPageProxy, basis: number[]): Promise<Shape[]> {
  const [{ OPS, Util }, operators] = await Promise.all([getResolvedPDFJS(), page.getOperatorList()]);
  let matrix = basis;
  const stack: number[][] = [];
  const shapes: Shape[] = [];
  for (const [i, operation] of operators.fnArray.entries()) {
    const args = operators.argsArray[i];
    if (operation === OPS.save || operation === OPS.paintFormXObjectBegin) {
      stack.push(matrix);
      if (operation === OPS.paintFormXObjectBegin && args?.[0]) matrix = Util.transform(matrix, args[0]);
    } else if (operation === OPS.restore || operation === OPS.paintFormXObjectEnd) {
      matrix = stack.pop() ?? matrix;
    } else if (operation === OPS.transform && args) {
      matrix = Util.transform(matrix, args);
    } else if (operation === OPS.constructPath && args?.[2]?.length === 4 &&
        [OPS.stroke, OPS.closeStroke, OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke,
          OPS.closeFillStroke, OPS.closeEOFillStroke].includes(args[0])) {
      const bounds = [Infinity, Infinity, -Infinity, -Infinity];
      Util.axialAlignedBoundingBox(args[2], matrix, bounds);
      if (bounds.every(Number.isFinite)) {
        const [left, bottom, right, top] = bounds;
        const strokeOnly = args[0] === OPS.stroke || args[0] === OPS.closeStroke;
        shapes.push({ left, bottom, right, top, strokeOnly, closedOutline: strokeOnly && isClosedOutline(args[1]?.[0]) });
      }
    }
  }
  return shapes;
}

// Some statements write one text object per date, then right-align the
// amounts. Reconstruct only when each date has an unambiguous period and
// each amount has its own column. Never infer a missing value or a unit.
function periodGrid(rows: Row[], start: number) {
  const groups = rows[start].cells;
  if (groups.length < 2 || groups.length > 6 ||
      !groups.every(label => /\b(?:months?|weeks?|years?|quarters?) ended$/i.test(label))) return;
  const first = rows[start];
  const dates: { label: string; center: number }[] = [];
  let i = start + 1;
  while (i + 1 < rows.length && dates.length < 12) {
    const day = rows[i], year = rows[i + 1];
    if (!/^[A-Za-z]{3,10} \d{1,2},?$/.test(day.text) || !/^(19|20)\d\d$/.test(year.text)) break;
    const center = (day.x + day.right) / 2;
    if (Math.abs(center - (year.x + year.right) / 2) > alignment ||
        day.y <= year.y || day.y - year.y > first.size * 2 ||
        day.y >= first.y || first.y - day.y > first.size * 3 ||
        (dates.length && center - dates[dates.length - 1].center < first.size * 4)) return;
    dates.push({ label: day.text + ' ' + year.text, center });
    i += 2;
  }
  const width = dates.length / groups.length;
  if (width < 2 || !Number.isInteger(width)) return;
  for (let g = 0; g < groups.length; g++) {
    const center = (dates[g * width].center + dates[(g + 1) * width - 1].center) / 2;
    const spans = first.spans.filter(s => s.x >= first.columns[g] && s.x < (first.columns[g + 1] ?? Infinity));
    if (Math.abs(center - (spans[0].x + spans[spans.length - 1].right) / 2) > first.size) return;
  }
  const headers = dates.map((d, j) => groups[Math.floor(j / width)] + ' ' + d.label);
  if (new Set(headers).size !== headers.length) return;
  const grid = [['', ...headers], headers.concat('').map(() => '---')];
  let dataRows = 0;
  const half = Math.min(...dates.slice(1).map((d, j) => d.center - dates[j].center)) / 2;
  while (i < rows.length) {
    const line = rows[i];
    // Statements often have a blank baseline before a subtotal or a new
    // group. Keep the original column geometry and cell validation below.
    const gap = rows[i - 1].y - line.y;
    if (gap <= 0 || gap > first.size * (dataRows >= 2 ? 4 : 3)) break;
    const spans = [...line.spans];
    let next = i + 1;
    // Superscripts may split the label and the amounts across text rows.
    while (next < rows.length && Math.abs(rows[next].y - line.y) <= first.size * .45 &&
           rows[next].x >= spans[spans.length - 1].right - 1) spans.push(...rows[next++].spans);
    const label = spans.filter(s => s.right < dates[0].center - half);
    if (!label.length || !/\p{L}/u.test(label[0].text)) break;
    const values = dates.map(d => spans.filter(s => Math.abs((s.x + s.right) / 2 - d.center) < half));
    if (label.length + values.flat().length !== spans.length) break;
    const cells = values.map(v => v.length ? joinSpans(v) : '');
    const name = joinSpans(label);
    if (cells[0] && cells.at(-1) && cells.every(c => !c || /^[$€£₹]?\s*(?:\(?-?[\d,.]+%?\)?|[—–-])$/.test(c))) dataRows++;
    else if (!(name.endsWith(':') && cells.every(c => !c))) break;
    grid.push([name, ...cells]);
    i = next;
  }
  if (dataRows < 2) return;
  return { end: i, text: grid.map(r => '| ' + r.map(c => c.replaceAll('|', '\\|')).join(' | ') + ' |').join('\n') };
}

function tableEnd(rows: Row[], start: number, shapes: Shape[]) {
  const first = rows[start];
  if (first.cells.length < 2 || first.cells.length > 12 || first.cells.some(cell => cell.length > 80)) return start;
  const columns = first.columns;
  function aligns(index: number) {
    const row = rows[index];
    if (!row || row.columns.length !== columns.length) return false;
    const distance = rows[index - 1].y - row.y;
    return distance > 0 && distance <= Math.max(row.size, first.size) * 4.5 &&
      row.columns.every((value, column) => Math.abs(value - columns[column]) <= alignment);
  }
  if (!aligns(start + 1) || !aligns(start + 2)) return start;

  const headerFont = first.spans[0].font;
  const samples = rows.slice(start + 1, start + 3);
  const headerStylesDiffer = first.spans.every(span => span.font === headerFont) &&
    samples.every(row => row.spans.some(span => span.font !== headerFont));
  const proseColumns = samples.every(row => row.cells.every(cell => cell.split(/\s+/).length >= 7));
  const widestRow = Math.max(first.right, rows[start + 1].right, rows[start + 2].right);
  const lines = borderLines(shapes).filter(shape => shape.top - shape.bottom < 1.5);
  const horizontalRule = (top: number, bottom: number) => {
    // Cell borders may be short segments. Together they must span the row without a gap.
    let reached = first.x;
    const between = lines.filter(line => line.top < top && line.top > bottom).sort((a, b) => a.left - b.left);
    for (const line of between) if (line.left <= reached + 2) reached = Math.max(reached, line.right);
    return reached >= widestRow - alignment && reached > first.x;
  };
  const ruled = horizontalRule(first.y, rows[start + 1].y) && horizontalRule(rows[start + 1].y, rows[start + 2].y);
  // Equal x positions alone are also common in multi-column prose.
  // Without borders, a labelled grid of figures is still unambiguous: text headings over number columns.
  const figure = (cell: string) => /^[$€£₹]?\s*\(?[-−]?[$€£₹]?\d[\d,.]*\s*%?\)?$/.test(cell);
  const figures = columns.length >= 3 && first.cells.every(cell => /\p{L}|^(?:19|20)\d{2}$/u.test(cell)) &&
    samples.every(row => /\p{L}/u.test(row.cells[0]) && row.cells.slice(1).every(figure));
  if (!ruled && !figures && (!headerStylesDiffer || proseColumns)) return start;
  let end = start + 3;
  while (aligns(end)) end++;
  return end;
}

function renderTable(rows: Row[]) {
  const records = rows.map(row => row.cells.map(cell => cell.replaceAll('\\', '\\\\').replaceAll('|', '\\|')));
  records.splice(1, 0, rows[0].cells.map(() => '---'));
  return records.map(row => `| ${row.join(' | ')} |`).join('\n');
}

function positionOfBox(row: Row, shapes: Shape[]) {
  const outline = shapes.find(shape => {
    const width = shape.right - shape.left;
    const height = shape.top - shape.bottom;
    const center = (shape.top + shape.bottom) / 2;
    const gap = row.x - shape.right;
    return shape.closedOutline && width >= row.size * .45 && width <= row.size * 1.4 &&
      height >= width * .8 && height <= width * 1.2 && gap >= 0 && gap <= row.size * 1.5 &&
      center >= row.y && center <= row.y + row.size;
  });
  if (!outline) return undefined;
  // Never assume a status if the outline contains a separate visible mark.
  const marked = shapes.some(shape => shape !== outline && shape.left >= outline.left && shape.right <= outline.right &&
    shape.bottom >= outline.bottom && shape.top <= outline.top);
  return marked ? undefined : outline.left;
}

function textMarker(row: Row) {
  const task = /^(?:[-*+]\s+)?\[([ xX])\]\s+(.+)/.exec(row.text);
  if (task) return { prefix: task[1] === ' ' ? '- [ ] ' : '- [x] ', text: task[2] };
  const glyph = /^([☐□☑])\s+(.+)/u.exec(row.text);
  if (glyph) return { prefix: glyph[1] === '☑' ? '- [x] ' : '- [ ] ', text: glyph[2] };
  const number = /^(\d{1,8})[.)]\s+(.+)/.exec(row.text);
  if (number) return { prefix: number[1] + '. ', text: number[2] };
  const bullet = /^(?:[-*+•‣◦▪●]|&#(?:8226|x2022);|&bull;)\s+(.+)/iu.exec(row.text);
  return bullet ? { prefix: '- ', text: bullet[1] } : undefined;
}

function codeBlock(rows: Row[]) {
  const left = rows.reduce((value, row) => Math.min(value, row.x), Infinity);
  const body = rows.map(row => {
    const sample = row.spans.find(span => /^[\x20-\x7e]+$/.test(span.text) && span.right > span.x);
    const measured = sample ? (sample.right - sample.x) / sample.text.length : 0;
    const characterWidth = measured >= row.size * .2 && measured <= row.size ? measured : row.size * .6;
    const spaces = (distance: number) => ' '.repeat(Math.min(120, Math.max(0, Math.round(distance / characterWidth))));
    // PDF.js may return several adjacent spaces as one gap. Its geometry still carries their width.
    let right = left;
    let text = '';
    for (const span of row.spans) {
      text += spaces(span.x - right) + span.text;
      right = span.right;
    }
    return text;
  }).join('\n');
  let backticks = 2;
  for (const match of body.matchAll(/`+/g)) backticks = Math.max(backticks, match[0].length);
  const fence = '`'.repeat(backticks + 1);
  return `${fence}\n${body}\n${fence}`;
}

function flowingLine(previous: Row, next: Row, x = previous.x) {
  return Math.abs(next.x - x) <= alignment && Math.abs(next.size - previous.size) < 1 &&
    previous.y > next.y && previous.y - next.y <= previous.size * 1.7;
}

function columnSection(rows: Row[], start: number) {
  const first = rows[start];
  if (first.columns.length !== 2 || first.monospace) return undefined;
  const left: Row[] = [];
  const right: Row[] = [];
  const hasProse = (column: Row[]) => column.filter(row => row.text.split(/\s+/).length >= 6).length >= 3;
  let end = start;
  for (; end < rows.length; end++) {
    // Reject unconvincing candidates promptly instead of scanning their full extent at each row.
    if (end - start === 5 && (!hasProse(left) || !hasProse(right))) return undefined;
    const row = rows[end];
    if (row.columns.length !== 2 || row.monospace || !row.columns.every((x, i) => Math.abs(x - first.columns[i]) <= alignment)) break;
    if (end > start && (rows[end - 1].y <= row.y || rows[end - 1].y - row.y > row.size * 3)) break;
    const split = row.spans.findIndex(span => span.x >= row.columns[1]);
    if (split < 1 || row.columns[1] - row.spans[split - 1].right < row.size * 2.5) break;
    left.push(makeRow(row.spans.slice(0, split)));
    right.push(makeRow(row.spans.slice(split)));
  }
  // Short aligned rows could be a borderless table or a form. Reorder only sustained prose columns.
  return hasProse(left) && hasProse(right) ? { left, right, end } : undefined;
}

function listIndent(levels: { x: number; width: number }[], x: number, width: number, tolerance: number) {
  while (levels.length > 1 && x < levels.at(-1)!.x - tolerance) levels.pop();
  const current = levels.at(-1);
  if (!current || (x > current.x + tolerance && levels.length < 12)) levels.push({ x, width });
  else current.width = width;
  return levels.slice(0, -1).reduce((sum, level) => sum + level.width, 0);
}

function markdownRows(rows: Row[], bodySize: number, shapes: Shape[]) {
  const markdown: string[] = [];
  const boxes = rows.map(row => positionOfBox(row, shapes));
  const hasProse = rows.some(row => !row.monospace);
  const isHeading = (row: Row) => row.cells.length === 1 && row.text.length <= 140 && row.size >= bodySize * 1.13 && !row.monospace;
  function drawnCheck(index: number) {
    const box = boxes[index];
    if (box === undefined) return false;
    const row = rows[index];
    return [index - 1, index + 1, index - 2, index + 2].some(neighbor => {
      const otherBox = boxes[neighbor];
      return otherBox !== undefined && Math.abs(otherBox - box) <= alignment &&
        Math.abs(rows[neighbor].y - row.y) <= row.size * 4;
    }) || index > 0 && isHeading(rows[index - 1]) && /\bchecklist\b/i.test(rows[index - 1].text);
  }
  let previousKind = '';
  const listLevels: { x: number; width: number }[] = [];
  for (let index = 0; index < rows.length;) {
    const row = rows[index];
    const grid = periodGrid(rows, index);
    if (grid) {
      markdown.push(grid.text);
      previousKind = 'table';
      index = grid.end;
      continue;
    }
    const end = tableEnd(rows, index, shapes);
    if (end > index) {
      markdown.push(renderTable(rows.slice(index, end)));
      previousKind = 'table';
      index = end;
      continue;
    }
    const columns = columnSection(rows, index);
    if (columns) {
      markdown.push(markdownRows(columns.left, bodySize, shapes), markdownRows(columns.right, bodySize, shapes));
      previousKind = 'columns';
      index = columns.end;
      continue;
    }
    const drawn = drawnCheck(index);
    const marker = textMarker(row) ?? (drawn ? { prefix: '- [ ] ', text: row.text } : undefined);
    if (hasProse && row.monospace) {
      let next = index + 1;
      while (rows[next]?.monospace && rows[next - 1].y > rows[next].y && rows[next - 1].y - rows[next].y <= bodySize * 2) next++;
      markdown.push(codeBlock(rows.slice(index, next)));
      previousKind = 'code';
      index = next;
    } else if (marker) {
      const gutter = drawn ? row.x : row.spans.find(span => span.text.trim() && marker.text.startsWith(span.text.trim()))?.x;
      let next = index + 1;
      const parts = [marker.text];
      // A text baseline aligned with the first line's hanging indent belongs to the same item.
      while (gutter !== undefined && rows[next] && boxes[next] === undefined && !textMarker(rows[next]) &&
          !isHeading(rows[next]) && flowingLine(rows[next - 1], rows[next], gutter)) parts.push(rows[next++].text);
      if (previousKind !== 'list') listLevels.length = 0;
      const markerX = drawn ? boxes[index]! : row.x;
      const markerWidth = /^\d+\. /.exec(marker.prefix)?.[0].length ?? 2;
      const indent = listIndent(listLevels, markerX, markerWidth, Math.max(alignment, row.size * .7));
      const entry = ' '.repeat(indent) + marker.prefix + parts.join(' ');
      if (previousKind === 'list') markdown[markdown.length - 1] += '\n' + entry;
      else markdown.push(entry);
      previousKind = 'list';
      index = next;
    } else if (isHeading(row)) {
      const prefix = row.size >= bodySize * 1.6 ? '#' : '##';
      markdown.push(`${prefix} ${row.text}`);
      previousKind = 'heading';
      index++;
    } else {
      if (previousKind === 'prose' && flowingLine(rows[index - 1], row)) markdown[markdown.length - 1] += ' ' + row.text;
      else markdown.push(row.text);
      previousKind = 'prose';
      index++;
    }
  }
  return markdown.join('\n\n');
}

function plainPage(items: TextItem[]) {
  return items.map(item => item.str + (item.hasEOL ? '\n' : '')).join('')
    .replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function textBasis(items: TextItem[]) {
  if (!items.length) return undefined;
  const matrix = items[0].transform;
  const cos = Math.abs(matrix[0]) > Math.abs(matrix[1]) ? Math.sign(matrix[0]) : 0;
  const sin = cos === 0 ? Math.sign(matrix[1]) : 0;
  if (!cos && !sin) return undefined;
  for (const item of items) {
    const [a, b, c, d] = item.transform;
    if (item.dir !== 'ltr' || !Number.isFinite(item.width) || !item.transform.every(Number.isFinite) ||
        cos * a + sin * b < .1 || -sin * c + cos * d < .1 ||
        Math.abs(-sin * a + cos * b) > .1 || Math.abs(cos * c + sin * d) > .1) return undefined;
  }
  return [cos, -sin, sin, cos, 0, 0];
}

async function extractPage(page: PDFPageProxy) {
  const { items, styles } = await page.getTextContent();
  const text = items.filter((item): item is TextItem => 'str' in item);
  const visible = text.filter(item => item.str.trim());
  // Normalize consistently oriented quarter-turn text; retain the PDF's source order for mixed rotations or scripts.
  const basis = textBasis(visible);
  if (!basis) return plainPage(text);
  const [a, b, c, d] = basis;
  const rows = textRows(visible.map(item => {
    const x = a * item.transform[4] + c * item.transform[5];
    const y = b * item.transform[4] + d * item.transform[5];
    return {
      text: item.str, x, right: x + item.width, y,
      size: Math.hypot(item.transform[2], item.transform[3]) || item.height,
      font: item.fontName, monospace: /mono/i.test(styles[item.fontName]?.fontFamily ?? ''),
    };
  }));
  if (!rows.length) return '';
  const body = bodyFontSize(rows);
  const left = rows.reduce((x, row) => Math.min(x, row.x), Infinity);
  const needsShapes = rows.some(row => row.cells.length >= 2 || row.x - left > body * .8);
  const shapes = needsShapes ? await pageShapes(page, basis).catch(() => []) : [];

  const [leftEdge, bottomEdge, rightEdge, topEdge] = page.view;
  const verticalBounds = [b * leftEdge + d * bottomEdge, b * rightEdge + d * topEdge];
  const footerZone = Math.min(...verticalBounds) + Math.abs(verticalBounds[1] - verticalBounds[0]) * .05;
  const normal = rows.filter(row => row.y > footerZone || row.size > body * .85);
  const footer = rows.filter(row => row.y <= footerZone && row.size <= body * .85);
  return [markdownRows(normal.map(row => splitAtRules(row, shapes)), body, shapes), ...footer.map(row => row.text)].filter(Boolean).join('\n\n');
}

// Keep unreadable pages in the stream so callers can report gaps using the PDF’s original page
// numbers. Cancellation must still stop the entire import.
export async function* pageStream(pdf: PDFDocumentProxy, { signal, ocr }: ExtractionOptions = {}): AsyncGenerator<PdfPageResult> {

  const usable = (text: string) => /[\p{L}\p{N}]/u.test(text);
  for (let number = 1; number <= pdf.numPages; number++) {
    signal?.throwIfAborted();
    const page = await pdf.getPage(number);
    let text: string;
    try { text = await extractPage(page); }
    finally { page.cleanup(); }
    signal?.throwIfAborted();
    // A folio alone is not a searchable page, even in a partly scanned file.
    if (usable(text) && !/^(?:page\s*)?\d{1,5}(?:\s*(?:of|\/)\s*\d+)?$/i.test(text.trim())) yield ({ page: number, text, mode: 'text' });
    else if (!ocr) yield ({ page: number, text: '', mode: 'unreadable', warning: 'no-text-layer' });
    else {
      try {
        const recognized = await ocr(number, signal);
        signal?.throwIfAborted();
        if (usable(recognized)) yield ({ page: number, text: recognized, mode: 'ocr' });
        else yield ({ page: number, text: '', mode: 'unreadable', warning: 'ocr-empty' });
      } catch {
        signal?.throwIfAborted();
        yield ({ page: number, text: '', mode: 'unreadable', warning: 'ocr-failed' });
      }
    }
  }
}
export async function extractPdfPages(pdf: PDFDocumentProxy, options: ExtractionOptions = {}) {
  const pages: PdfPageResult[] = [];
  for await (const page of pageStream(pdf, options)) pages.push(page);
  return pages;
}

export async function extractPdfRunbook(pdf: PDFDocumentProxy) {
  return (await extractPdfPages(pdf)).flatMap(page => page.text || []).join('\n\n');
}
