import remarkParse from 'remark-parse';
import { unified } from 'unified';
import type { Root, RootContent } from 'mdast';
import { formatRunbookTables } from '../../shared/runbook-tables';

const markdownParser = unified().use(remarkParse).freeze();
const headingMarker = /(?:^|[ \t]+)#{1,6}[ \t]+(?=\S)/g;
const inlineCode = /(`+)([^`\n]*?)\1(?!`)/g;
const packedFence = /(?:^|[ \t]+)(`{3,}|~{3,})([\w+-]+)?[ \t]+(\S[^\n]*?)[ \t]+\1(?=[ \t]|$)[ \t]*/g;

function restoreLinkList(line: string) {
  // Some older excerpts start partway through the first link of a collapsed list.
  const clippedLink = /^(\s*(?:-\s+)?)([^\[\]\n]{1,160})\]\((?=https?:\/\/)/;
  const separator = /\)\s+-\s+(?=\[[^\]\n]+\]\(https?:\/\/)/g;
  if (line.includes('`') || !separator.test(line)) return line;
  const first = line.replace(clippedLink, '$1[$2](');
  if (first === line) return line;
  const list = first.replace(separator, ')\n- ');
  return /^\s*-\s/.test(list) ? list : '- ' + list.trimStart();
}

function restoreHeaderlessRows(line: string) {
  const fragments = line.split(/(?<=\|)[ \t]+(?=\|)/);
  if (fragments.length < 2) return line;

  const end = fragments.at(-1)!.lastIndexOf('|');
  const prose = fragments.at(-1)!.slice(end + 1).trim();
  fragments[fragments.length - 1] = fragments.at(-1)!.slice(0, end + 1);
  const rows = fragments.map(row => row.replace(/^\\?\|/, '').split('|').slice(0, -1).map(cell => cell.trim()));
  const [partial, ...complete] = rows;
  const width = complete[0].length;
  if (width < 2 || partial.length >= width || rows.some(row => !row.length || row.some(cell => !cell)) ||
      complete.some(row => row.length !== width)) return line;

  // These rows have no visible header, so retain the complete cells without guessing it.
  return ['*The source excerpt starts mid-table.*', complete.map(row => `- ${row.join(' · ')}`).join('\n'), prose]
    .filter(Boolean).join('\n\n');
}

function restoreBlocks(line: string, continues: boolean) {
  // Mask code while finding explicit Markdown delimiters. Its original characters are retained below.
  const masked = line.replace(inlineCode, code => 'x'.repeat(code.length));
  const headings = [...masked.matchAll(headingMarker)];
  const hasFence = [...line.matchAll(packedFence)].length > 0;
  // Literal hash markers and inline code can be valid on their own. Require both heading and block cues.
  const hasFlattenedBlocks = headings.length >= 2 && (hasFence || /[ \t]---[ \t]|^# .+ > /.test(masked));
  if (!hasFlattenedBlocks) return restoreLinkList(line);

  const sections: string[] = [];
  let cursor = 0;
  for (const heading of headings) {
    if (heading.index === 0) continue;
    sections.push(line.slice(cursor, heading.index).trimEnd());
    cursor = heading.index;
  }
  sections.push(line.slice(cursor).trim());

  const result: string[] = [];
  for (const [index, input] of sections.entries()) {
    let section = input.trim();
    if (!section) continue;
    section = restoreHeaderlessRows(section)
      .replace(/^(# [^>\n]+?)[ \t]+>[ \t]+(?=\S)/, '$1\n\n> ')
      .replace(/^(#{1,6} [^*\n]+?)[ \t]+(?=\*\*[^*\n]+[.!?]\*\*(?:[ \t]|$))/, '$1\n\n')
      .replace(/^(#{2,6} [^\n]+?[a-z\d])[ \t]+(?=(?:The|When|You|If|This) (?:[a-z]|`))/, '$1\n\n')
      .replace(/:[ \t]+>[ \t]+([^.!?\n]+[.!?])(?=[ \t]|$)[ \t]*/, ':\n\n> $1\n\n')
      .replace(packedFence, '\n\n$1$2\n$3\n$1\n\n')
      .replace(/[ \t]+(---)$/, '\n\n$1');
    const isLast = index === sections.length - 1;
    // Earlier chunks could end just after the start of a heading, before any associated content.
    if (isLast && !continues && headings.length > 1 && /^#{1,6} [^\n]+$/.test(section)) continue;
    result.push(section.trim());
  }
  return result.join('\n\n');
}

function repair(text: string) {
  const withTables = formatRunbookTables(text);
  const lines = withTables.split('\n');
  const opening = lines[0];
  let continues = false;
  let hasRecoveredBlocks = false;
  for (let i = lines.length - 1; i >= 0; i--) {
    const raw = lines[i];
    lines[i] = restoreBlocks(raw, continues);
    if (lines[i] !== raw) hasRecoveredBlocks = true;
    if (raw.trim()) continues = !/^\s*\[\d+\]\s*$/.test(raw);
  }
  if (hasRecoveredBlocks && withTables !== text && lines[0] === opening && lines[1] === '') {
    lines[0] = restoreHeaderlessRows(opening);
  }
  return lines.join('\n');
}

/** Repair collapsed Markdown for display only. Stored source offsets refer to the input. */
export function restoreLegacyFormatting(text: string) {
  if (!/\|[ \t]+\|[ \t]*:?-{3,}|\)[ \t]+-[ \t]+\[|[ \t]#{1,6}[ \t]+|(?:`{3,}|~{3,})[\w+-]*[ \t]+\S/.test(text)) return text;

  // Never normalize the contents of a real Markdown code block.
  let result = '';
  let cursor = 0;
  function keepCode(node: Root | RootContent) {
    if (node.type === 'code') {
      const { start, end } = node.position ?? {};
      if (start?.offset === undefined || end?.offset === undefined) return;
      result += repair(text.slice(cursor, start.offset)) + text.slice(start.offset, end.offset);
      cursor = end.offset;
    } else if ('children' in node) node.children.forEach(keepCode);
  }
  keepCode(markdownParser.parse(text));
  return result + repair(text.slice(cursor));
}
