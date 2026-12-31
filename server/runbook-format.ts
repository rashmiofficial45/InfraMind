import type { RootContent } from 'mdast';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { findFlattenedTables } from '../shared/runbook-tables.js';

const markdown = unified().use(remarkParse).use(remarkGfm).freeze();

interface Span {
  start: number;
  end: number;
}

function nodeSpan(text: string, node: Pick<RootContent, 'position'>): Span {
  const start = node.position!.start.offset!;
  // Include indentation when it belongs to the block. Starting at the first visible character can
  // change list nesting, while backing over non-whitespace would quote unrelated text.
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  return { start: /^[\t ]*$/.test(text.slice(lineStart, start)) ? lineStart : start, end: node.position!.end.offset! };
}

export function runbookBlocks(text: string) {
  return markdown.parse(text).children.map(node => ({ ...nodeSpan(text, node), node }));
}

export function runbookListItems(text: string, list: Extract<RootContent, { type: 'list' }>) {
  return list.children.map(item => nodeSpan(text, item));
}

export function runbookTableRows(text: string, table: Extract<RootContent, { type: 'table' }>) {
  return table.children.slice(1).map(row => nodeSpan(text, row));
}

export function fencedRunbookCode(text: string) {
  const lineEnd = text.indexOf('\n');
  const opening = lineEnd === -1 ? text : text.slice(0, lineEnd);
  const fence = /^ {0,3}(`{3,}|~{3,})/.exec(opening)?.[1];
  if (!fence) return undefined;
  const endStart = text.lastIndexOf('\n') + 1;
  const closing = endStart > 0 && new RegExp(`^ {0,3}${fence[0]}{${fence.length},}[\t ]*$`).test(text.slice(endStart));
  return { opening, fence, start: lineEnd === -1 ? text.length : lineEnd + 1, end: closing ? endStart : text.length, closing };
}

function hasFormatting(node: RootContent) {
  return node.type !== 'paragraph' || node.children.some(child => child.type !== 'text');
}

// Only promote standalone code. Never synthesize a command from prose.
export function snippetLanguage(text: string) {
  if (/^(?:npm (?:run|test|install)\b|pnpm (?:run|test|install)\b|git (?:status|log|diff)\b|ls -|df -|dig |curl -)[^\n]*$/.test(text)) return 'sh';
  // A following line of prose must not become part of a copyable command.
  if (/^(?:async +)?def |^print\(|^(?:(?:export |async )*function |(?:const|let|var) |console\.)/.test(text)
    && text.split('\n').slice(1).some(line => /^[A-Za-z]+ +[A-Za-z ]+[.?!]$/.test(line))) return;
  if (/^(?:async +)?def \w+\(.*\).*:|^print\(.*\)$/.test(text)) return 'python';
  if (/^(?:(?:export |async )*function \w+\s*\(|(?:const|let|var) [\w$]+ *= |console\.(?:log|error)\()/.test(text)) return 'javascript';
  if (/^SELECT\b[\s\S]+\bFROM\s+\w/i.test(text) && /;\s*$/.test(text)) return 'sql';
  if (/^[{[]/.test(text)) {
    try { JSON.parse(text); return 'json'; } catch { return; }
  }
}

export function quoteRunbook(text: string) {
  const blocks = runbookBlocks(text);
  if (blocks.length <= 1 && !blocks.some(block => hasFormatting(block.node)) && !/ {2,}\n|\\\n/.test(text)) return undefined;

  const protectedSpans: Span[] = [];
  function protectLiterals(node: RootContent) {
    if (node.type === 'code' || node.type === 'inlineCode' || node.type === 'link' || node.type === 'linkReference') {
      protectedSpans.push(nodeSpan(text, node));
    } else if ('children' in node) node.children.forEach(protectLiterals);
  }
  blocks.forEach(block => protectLiterals(block.node));
  const neutralize = (value: string) => value.replace(/\[(\d+)\]/g, '($1)');
  let quote = '';
  let cursor = 0;
  for (const { start, end } of protectedSpans) {
    quote += neutralize(text.slice(cursor, start)) + text.slice(start, end);
    cursor = end;
  }
  quote += neutralize(text.slice(cursor));

  // Close an open fence so the citation renders outside the excerpt.
  const last = blocks.at(-1);
  const code = last?.node.type === 'code' ? fencedRunbookCode(text.slice(last.start, last.end)) : undefined;
  return {
    text: code && !code.closing ? `${quote}\n${code.fence}` : quote,
    block: blocks.length !== 1 || blocks[0].node.type !== 'paragraph',
  };
}

const inlineCode = /(?<!`)(`{1,2})(?!`)[^`\n]+\1(?!`)/g;
const collapsedFence = /(?:^|[ \t]+)(`{3,}|~{3,}).*?\1(?=[ \t]|$)/g;
const orphanRows = /^\\?\|[ \t]+(?:(?:(?![.!?][ \t])[^|\n])*\|)+/;
const sectionMarker = /[ \t]+(?=#{2,6}[ \t]+|>[ \t]+)|[ \t]+---[ \t]+/g;
const sentenceEnd = /[.!?](?:\*\*|__)?$/;

function withoutInlineCode(text: string) {
  return text.replace(inlineCode, code => 'x'.repeat(code.length));
}

function splitOutsideCode(text: string, separator: RegExp) {
  let start = 0;
  const parts: string[] = [];
  for (const match of withoutInlineCode(text).matchAll(separator)) {
    parts.push(text.slice(start, match.index));
    start = match.index + match[0].length;
  }
  return [...parts, text.slice(start)];
}

function legacySentences(text: string) {
  return splitOutsideCode(text, sectionMarker).flatMap(section => {
    const fragment = section.trim();
    const rows = orphanRows.exec(withoutInlineCode(fragment));
    const body = fragment.slice(rows?.[0].length ?? 0).trim().replace(/^>[ \t]+/, '');
    const heading = /^#{1,6}[ \t]+/.test(body);
    const intro = heading ? /[ \t]+(?=(?:\*\*|__)\S.*?[.!?](?:\*\*|__)(?:[ \t]|$))/.exec(body) : null;
    if (!heading && body.startsWith('|')) return [];
    const sentences = splitOutsideCode(intro ? body.slice(intro.index + intro[0].length) : body,
      /(?<=[.!?](?:\*\*|__)?)[ \t]+/g);
    // A collapsed heading cannot be reliably separated from prose on the same line
    // until a marked introduction or the next complete sentence.
    if (heading && !intro) sentences.shift();
    return sentences.filter(sentence => sentenceEnd.test(sentence) && !withoutInlineCode(sentence).includes('|'));
  });
}

function legacyExcerpts(text: string) {
  const tables = findFlattenedTables(text);
  const masked = withoutInlineCode(text);
  const embeddedHeadings = masked.match(/[ \t]+#{2,6}[ \t]+/g)?.length ?? 0;
  const collapsedHeadings = embeddedHeadings > 1 || (embeddedHeadings === 1 && /^#{1,6}[ \t]+/.test(masked));
  if (!tables.length && !orphanRows.test(masked.trim()) && !collapsedHeadings) return undefined;
  const excerpts: string[] = [];
  let cursor = 0;
  for (const table of tables) {
    const prefix = text.slice(cursor, table.start).trimEnd();
    const heading = /(?:^|[ \t]+)(#{1,6}[ \t]+[^#|>`]{1,100})$/.exec(prefix);
    const start = heading ? cursor + prefix.length - heading[1].length : table.start;
    excerpts.push(...splitOutsideCode(text.slice(cursor, start), collapsedFence).flatMap(legacySentences));
    excerpts.push(text.slice(start, table.end));
    cursor = table.end;
  }
  excerpts.push(...splitOutsideCode(text.slice(cursor), collapsedFence).flatMap(legacySentences));
  return excerpts;
}

export function structuredExcerpts(text: string, limit: number) {
  const blocks = runbookBlocks(text);
  if (!text.includes('\n')) {
    if (snippetLanguage(text)) return [text];
    const legacy = legacyExcerpts(text);
    if (legacy) return legacy;
    if (!blocks.some(block => hasFormatting(block.node))) return undefined;
  }
  const excerpts: string[] = [];
  let headingStart: number | undefined;
  for (const block of blocks) {
    if (block.node.type === 'heading') {
      headingStart ??= block.start;
      continue;
    }
    if (block.node.type === 'definition' || block.node.type === 'thematicBreak' || block.node.type === 'html') {
      headingStart = undefined;
      continue;
    }
    const withHeading = headingStart !== undefined && block.end - headingStart <= limit;
    if (block.node.type === 'paragraph' && snippetLanguage(text.slice(block.start, block.end))) {
      excerpts.push(text.slice(block.start, block.end));
    } else if (hasFormatting(block.node)) {
      excerpts.push(text.slice(withHeading ? headingStart : block.start, block.end));
    } else {
      excerpts.push(...text.slice(block.start, block.end).trim().split(/(?<!\b[A-Z]\.)(?<=[.!?])\s+/));
    }
    headingStart = undefined;
  }
  return excerpts;
}
