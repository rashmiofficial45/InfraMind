import type { List, Paragraph } from 'mdast';
import { runbookBlocks } from './runbook-format.js';

export type AnswerFormat = 'table' | 'checklist' | 'ordered list' | 'bulleted list' | 'code block' | 'prose'
  | 'briefing' | 'outline' | 'quotes' | 'by source';

const requestedShapes: [AnswerFormat, string][] = [
  ['table', '(?:comparison |markdown )?table(?: (?:form|format))?'],
  ['checklist', 'checklists?|check[ -]?box(?:es)?|task list'],
  ['ordered list', '(?:numbered|ordered) list'],
  ['bulleted list', 'bullet(?:ed)?[ -](?:list|points?)|bullets|unordered list'],
  ['code block', 'fenced code(?: block)?|code (?:block|fence)'],
  ['prose', 'prose|(?:short )?paragraphs?'],
  ['briefing', '(?:executive )?(?:briefing|brief|summary)'],
  ['outline', '(?:structured )?outline'],
  ['quotes', '(?:direct |exact |verbatim )?(?:quotes?|quotations?|block ?quotes?)'],
  ['by source', '(?:sections? )?by (?:source|file|document)'],
];
const formatPrefix = /\b(?:(?:as|in|using|with)|(?:give|show|use|write|present|return|make|create|provide|format)(?:\s+(?:me|us|it|this|the answer))?)\s+(?:an?\s+)?/.source;
const explicitFormats = requestedShapes.map(([format, words]) => ({ format, pattern: new RegExp(`${formatPrefix}(?:${words})\\b`, 'i') }));

export function requestedAnswerFormat(question: string): AnswerFormat | undefined {
  const matches = explicitFormats.filter(({ pattern }) => pattern.test(question));
  if (matches.length) return matches.length === 1 ? matches[0].format : undefined;
  if (/\b(?:group|grouped|organize|organised|organized|sort|separate|break (?:it )?down) (?:the (?:results|answer) )?by (?:source|file|document)\b/i.test(question)) return 'by source';
  if (/\b(?:put|show|give|list|present|return) (?:the )?(?:code|commands?|script) first\b/i.test(question)) return 'code block';
  if (/\ba checklist\b|\bchecklist (?:of|for)\b/i.test(question) && !/^where\b/i.test(question)) return 'checklist';
  if (/\b(?:bullet points?|bulleted list)\b/i.test(question)) return 'bulleted list';
  if (/\b(?:show|give|copy|print|return)(?: me)? (?:the )?(?:code|command|script)\b/i.test(question)) return 'code block';
}

type TextFormat = 'prose' | 'checklist' | 'ordered list' | 'bulleted list';
type Entry = { text: string; checked?: boolean | null };
const visualMarker = /^[ \t]*([•◦▪‣☐☑☒]|&(?:#(?:8226|x2022)|bull);)[ \t]+(\S.*)$/i;
const hasCitation = /\S[ \t]+\[\d+\]$/;

function flatListEntries(answer: string, list: List): Entry[] | undefined {
  const entries: Entry[] = [];
  for (const item of list.children) {
    const paragraph = item.children[0];
    if (item.children.length !== 1 || paragraph?.type !== 'paragraph') return;
    const start = paragraph.position?.start.offset;
    const end = paragraph.position?.end.offset;
    if (start === undefined || end === undefined) return;
    entries.push({ text: answer.slice(start, end), checked: item.checked });
  }
  return entries;
}

function visualEntries(text: string): Entry[] | undefined {
  const entries: Entry[] = [];
  for (const line of text.split('\n')) {
    const match = visualMarker.exec(line);
    if (!match) return;
    entries.push({ text: match[2], checked: match[1] === '☐' ? false : ['☑', '☒'].includes(match[1]) ? true : undefined });
  }
  return entries;
}

// Keep one citation for the whole list. Never flatten nested content or
// discard completion status when turning a simple checklist into rows.
export function simpleListRows(text: string) {
  const [block, second] = runbookBlocks(text);
  if (!block || second) return;
  const rows = block.node.type === 'list' ? flatListEntries(text, block.node) :
    block.node.type === 'paragraph' ? visualEntries(text) : undefined;
  return rows?.map(row => (row.checked == null ? '' : row.checked ? '☑ ' : '☐ ') + row.text);
}

function renderEntries(entries: Entry[], format: TextFormat) {
  return entries.map(({ text, checked }, index) => {
    const status = typeof checked === 'boolean' ? `[${checked ? 'x' : ' '}] ` : '';
    if (format === 'prose') {
      const prose = `${status ? '\\' + status : ''}${text.replace(/\n[ \t]*/g, ' ')}`;
      return /[.!?]$/.test(prose) ? prose : `${prose}.`;
    }
    const marker = format === 'ordered list' ? `${index + 1}. ` : '- ';
    const checkbox = format === 'checklist' ? status || '[ ] ' : format === 'bulleted list' && status ? '\\' + status : status;
    return marker + checkbox + text.replace(/\n[ \t]*/g, '\n' + ' '.repeat(marker.length));
  }).join(format === 'prose' ? ' ' : '\n');
}

function standaloneCode(answer: string, paragraph: Paragraph) {
  const first = paragraph.children[0];
  if (first?.type !== 'inlineCode' || !first.value.trim()) return;
  const end = paragraph.position?.end.offset;
  const literalEnd = first.position?.end.offset;
  if (literalEnd === undefined || end === undefined) return;
  const trailing = answer.slice(literalEnd, end).trim();
  if (trailing && !/^\[\d+\]$/.test(trailing)) return;
  const fence = '`'.repeat(Math.max(3, ...[...first.value.matchAll(/`+/g)].map(match => match[0].length + 1)));
  return `${fence}\n${first.value}\n${fence}${trailing ? '\n\n' + trailing : ''}`;
}

// Reformat only the answer's already-selected evidence, leaving citation IDs on their original excerpts.
export function formatGroundedAnswer(answer: string, format?: AnswerFormat): string {
  if (!format || format === 'table' || format === 'briefing' || format === 'outline' || format === 'quotes' || format === 'by source') return answer;
  const blocks = runbookBlocks(answer);
  if (format !== 'prose' && format !== 'code block' && blocks.length > 1 && blocks.every(({ node, start, end }) => {
    const text = answer.slice(start, end);
    return node.type === 'paragraph' && !text.includes('\n') && hasCitation.test(text) && !visualMarker.test(text);
  })) {
    return renderEntries(blocks.map(({ start, end }) => ({ text: answer.slice(start, end) })), format);
  }

  let output = '';
  let cursor = 0;
  for (let index = 0; index < blocks.length; index++) {
    const { node, start, end } = blocks[index];
    let endOfReplacement = end;
    const original = answer.slice(start, end);
    let replacement: string | undefined;
    if (format === 'code block') {
      if (node.type === 'paragraph') replacement = standaloneCode(answer, node);
    } else if (node.type === 'list') {
      const alreadyMatches = format === 'ordered list' && node.ordered ||
        format === 'bulleted list' && !node.ordered && node.children.every(item => item.checked == null) ||
        format === 'checklist' && node.children.every(item => typeof item.checked === 'boolean');
      const entries = alreadyMatches ? undefined : flatListEntries(answer, node);
      if (entries) replacement = renderEntries(entries, format);
    } else if (node.type === 'paragraph') {
      const entries = visualEntries(original);
      if (entries) {
        for (let next = blocks[index + 1]; next?.node.type === 'paragraph'; next = blocks[index + 1]) {
          const more = visualEntries(answer.slice(next.start, next.end));
          if (!more) break;
          entries.push(...more);
          endOfReplacement = next.end;
          index++;
        }
        replacement = renderEntries(entries, format);
      }
    }
    if (replacement !== undefined) {
      output += answer.slice(cursor, start) + replacement;
      cursor = endOfReplacement;
    }
  }
  return output + answer.slice(cursor);
}
