const blockPrefixes = {
  title: '# ',
  subtitle: '## ',
  heading: '### ',
  bullet: '- ',
  checklist: '- [ ] ',
  quote: '> ',
};

const inlineMarkers = { bold: '**', italic: '*', code: '`' };
export type RunbookFormat = keyof typeof blockPrefixes | 'numbered' | keyof typeof inlineMarkers;

type Edit = { value: string; start: number; end: number };
type EmphasisSpan = { start: number; end: number; contentStart: number; contentEnd: number; wrapped: boolean };

const blockMarker = /^(?:#{1,6}(?=\s|$)|(?:[-*+]|\d+[.)])(?=\s|$)(?:[ \t]+\[[ xX]\](?=\s|$))?|>)[ \t]?/;
const taskMarker = /^([ \t]*(?:>[ \t]*)*(?:[-*+]|\d+[.)])[ \t]+\[)[ xX](\](?=\s|$))/;
const continuationTaskMarker = /^((?:[ \t]*>[ \t]*)*[ \t]+\[)[ xX](\](?=\s|$))/;
const emphasisBlockPrefix = /^(?:>[ \t]*)*(?:(?:#{1,6}|(?:[-*+]|\d+[.)])(?:[ \t]+\[[ xX]\])?)[ \t]+)?/;

function emphasisSpan(value: string, start: number, end: number, marker: string): EmphasisSpan {
  // Selection edges may include a delimiter or sit just inside it.
  const enoughSelected = end - start >= marker.length;
  const includesOpening = enoughSelected && value.startsWith(marker, start) && value[start + marker.length] !== '*';
  const includesClosing = enoughSelected && value.slice(end - marker.length, end) === marker && value[end - marker.length - 1] !== '*';
  const contentStart = start + (includesOpening ? marker.length : 0);
  const contentEnd = end - (includesClosing ? marker.length : 0);
  const outerStart = contentStart - marker.length;
  const outerEnd = contentEnd + marker.length;

  if (contentStart <= contentEnd && outerStart >= 0
    && value.slice(outerStart, contentStart) === marker && value.slice(contentEnd, outerEnd) === marker
    && value[outerStart - 1] !== '*' && value[outerEnd] !== '*'
    && !value.slice(contentStart, contentEnd).includes(marker)) {
    return { start: outerStart, end: outerEnd, contentStart, contentEnd, wrapped: true };
  }
  return { start, end, contentStart: start, contentEnd: end, wrapped: false };
}

function formatEmphasis(value: string, start: number, end: number, marker: string): Edit {
  const spans: EmphasisSpan[] = [];
  if (start === end) spans.push(emphasisSpan(value, start, end, marker));

  for (const line of value.slice(start, end).matchAll(/[^\n]+/g)) {
    const trimmed = line[0].trimStart();
    const lineStart = start + line.index;
    const beginsLine = lineStart === 0 || value[lineStart - 1] === '\n';
    const blockPrefix = beginsLine ? emphasisBlockPrefix.exec(trimmed)?.[0] ?? '' : '';
    const contentStart = lineStart + line[0].length - trimmed.length + blockPrefix.length;
    const contentEnd = lineStart + line[0].trimEnd().length;
    if (contentStart < contentEnd) spans.push(emphasisSpan(value, contentStart, contentEnd, marker));
  }

  const remove = spans.every(span => span.wrapped);
  if (!spans.length) return { value, start, end };
  const delimiter = remove ? '' : marker;
  const parts: string[] = [];
  let lastEnd = 0;
  let nextStart = start;
  let nextEnd = end;

  for (const span of spans) {
    if (!remove && span.wrapped) continue;
    const content = value.slice(span.contentStart, span.contentEnd);
    const replacement = delimiter + content + delimiter;
    parts.push(value.slice(lastEnd, span.start), replacement);
    lastEnd = span.end;

    function shift(position: number) {
      if (position < span.start) return 0;
      if (position > span.end) return replacement.length - (span.end - span.start);
      const contentOffset = Math.min(content.length, Math.max(0, position - span.contentStart));
      return span.start + delimiter.length + contentOffset - position;
    }

    nextStart += shift(start);
    nextEnd += shift(end);
  }

  parts.push(value.slice(lastEnd));
  return { value: parts.join(''), start: nextStart, end: nextEnd };
}

export function formatRunbookSelection(value: string, start: number, end: number, format: RunbookFormat): Edit {
  if (format === 'bold' || format === 'italic') return formatEmphasis(value, start, end, inlineMarkers[format]);

  if (format === 'code') {
    const selected = value.slice(start, end);
    let longestRun = 0;
    for (const match of selected.matchAll(/`+/g)) longestRun = Math.max(longestRun, match[0].length);
    const marker = '`'.repeat(longestRun + 1);
    const padding = selected.startsWith('`') || selected.endsWith('`') ? ' ' : '';
    const opening = marker + padding;
    const closing = padding + marker;
    const markerStart = start - opening.length;
    const markerEnd = end + closing.length;
    if (markerStart >= 0 && value.slice(markerStart, start) === opening && value.slice(end, markerEnd) === closing
      && value[markerStart - 1] !== marker[0] && value[markerEnd] !== marker[0]) {
      return {
        value: value.slice(0, markerStart) + selected + value.slice(markerEnd),
        start: markerStart,
        end: end - opening.length,
      };
    }

    return {
      value: value.slice(0, start) + opening + selected + closing + value.slice(end),
      start: start + opening.length,
      end: end + opening.length,
    };
  }

  const firstLineStart = start === 0 ? 0 : value.lastIndexOf('\n', start - 1) + 1;
  // A selection ending just after a newline stops at the next line’s first column. Keep that
  // untouched line out of the formatting operation.
  const lastSelected = end > start && value[end - 1] === '\n' ? end - 1 : end;
  const followingLine = value.indexOf('\n', lastSelected);
  const lastLineEnd = followingLine === -1 ? value.length : followingLine;
  const lines = value.slice(firstLineStart, lastLineEnd).split('\n');
  let number = 0;
  let nextStart = start;
  let nextEnd = end;
  let lineStart = firstLineStart;

  const updated = lines.map(line => {
    const indent = line.match(/^[ \t]*/)?.[0] ?? '';
    const content = line.slice(indent.length);
    const existing = blockMarker.exec(content)?.[0] ?? '';
    const prefix = lines.length > 1 && !content.trim() ? ''
      : format === 'numbered' ? `${++number}. `
      : format === 'checklist' && taskMarker.test(line) ? existing
      : blockPrefixes[format];
    const delta = prefix.length - existing.length;
    const markerStart = lineStart + indent.length;
    const markerEnd = markerStart + existing.length;

    // Positions inside the old marker move to the start of the affected text.
    if (start >= markerStart) nextStart += start < markerEnd ? markerStart + prefix.length - start : delta;
    if (end >= markerStart) nextEnd += end < markerEnd ? markerStart + prefix.length - end : delta;
    lineStart += line.length + 1;
    return indent + prefix + content.slice(existing.length);
  }).join('\n');

  return { value: value.slice(0, firstLineStart) + updated + value.slice(lastLineEnd), start: nextStart, end: nextEnd };
}

export function hasRunbookTaskMarker(line: string) {
  return taskMarker.test(line) || continuationTaskMarker.test(line);
}

export function toggleRunbookTask(value: string, line: number, checked: boolean) {
  const lines = value.split('\n');
  if (!Number.isInteger(line) || line < 1 || line > lines.length) return value;
  const text = lines[line - 1];
  const marker = taskMarker.test(text) ? taskMarker : continuationTaskMarker;
  lines[line - 1] = text.replace(marker, `$1${checked ? 'x' : ' '}$2`);
  return lines.join('\n');
}
