import type { AnswerStyle } from '../shared/answer-style.js';
import { formatGroundedAnswer, requestedAnswerFormat, simpleListRows, type AnswerFormat } from './answer-format.js';
import { runbookBlocks } from './runbook-format.js';

export const maxSelections = 8;
const preferredFormat: Partial<Record<AnswerStyle, AnswerFormat>> = {
  checklist: 'checklist', bullets: 'bulleted list', numbered: 'ordered list', table: 'table',
  paragraphs: 'prose', brief: 'briefing', outline: 'outline', sources: 'by source', quotes: 'quotes', code: 'code block',
};
export interface Presentation {
  style: 'direct' | 'detailed' | 'steps';
  format?: AnswerFormat;
  title?: string;
  emoji: boolean;
}

export function presentationFor(question: string, preference: AnswerStyle = 'auto'): Presentation {
  const explicit = requestedAnswerFormat(question);
  const concise = /\b(?:direct (?:answer|reply)|(?:answer|tell me) directly|just (?:tell me|the (?:answer|value|command|number))|briefly|be brief|in short|short answer|one[ -](?:line|sentence)|no explanation|tl;?dr)\b/i.test(question);
  const guided = /\b(?:step[ -]by[ -]step|walk me through|each step|list the steps)\b/i.test(question);
  const detailed = /\b(?:in detail|detailed|thoroughly|explain|comprehensive|give (?:me )?more detail)\b/i.test(question);
  const procedure = /^(?:please )?(?:how (?:do|can|should|would|to)\b|what (?:should|do|can) (?:we|i) (?:do|check|try)\b|troubleshoot\b|guide me\b|help me\b)/i.test(question);
  const fact = /^(?:how (?:often|many|long|much|soon)|when|where|who|what (?:time|date|port|value|version|number)|is|does|did|are)\b/i.test(question);
  const style = concise ? 'direct' : guided ? 'steps'
    : preference === 'direct' || preference === 'steps' ? preference
    : preference !== 'auto' || explicit || detailed ? 'detailed' : procedure ? 'steps' : fact ? 'direct' : 'detailed';
  const format = explicit ?? (style === 'direct' || guided ? undefined : preferredFormat[preference]);
  return { style, format, emoji: /\b(?:with|use|include|add) (?:some )?emojis?\b/i.test(question) };
}

export function selectionGoal({ style, format }: Presentation) {
  const goal = style === 'direct' ? 'Give the direct answer only. Pick the shortest complete support for each requested fact.'
    : style === 'steps' ? 'Select the complete procedure in execution order, including prerequisites, code, verification and caveats when documented.'
    : 'Select the main answer and distinct supporting details, explanations, examples and limitations when documented.';
  const focus = format === 'code block' ? ' Prioritize relevant code or command lines. Never invent code.'
    : format === 'briefing' ? ' Start with the main point and select up to three essential supporting lines.'
    : format === 'table' ? ' Include complete matching rows, labels and values.'
    : format === 'by source' ? ' Include support from each relevant source.' : '';
  return goal + focus +
    (format ? '\nRequested answer format: ' + format : '');
}

// A plain-text heading must never introduce a link, fake citation or additional Markdown block.
export function plainTitle(title: string) {
  return title.replace(/\s+/g, ' ').replace(/\.(?:pdf|md|txt|csv|log|json)$/i, '')
    .replace(/\s+[—-] synthetic runbook$/i, '').replace(/[_-]+/g, ' ').replace(/[^\p{L}\p{N} .+()&,'’/–—]/gu, '')
    .trim().slice(0, 90).trim();
}

type Part = { excerpt: string; block: boolean; handle: string; source?: string };
const label = /^([\p{L}\d][\p{L}\d /-]{1,38}):\s+/u;
const warning = /^(?:note|important|caution|warning|remember|tip)\s*:/i;
const background = /^(?:[^.!?\n]{1,50})\s+(?:is|are|means|refers to|requires|allows)\s/i;
const verification = /^(?:verify|confirm|validate|make sure|ensure)\b/i;
const number = /(?<![\d,./])\b(?:\d+[ -])?\d+(?:,\d{3})*(?:\.\d+|\/\d+)?(?:\s+(?:seconds?|minutes?|hours?|days?|milliseconds?|ms|[KMG]i?B|percent)\b|%)/i;

// Only decorate plain, single-line excerpts. Extra emphasis delimiters inside code or links can
// change how the Markdown parser interprets the original quote.
function emphasis(text: string) {
  if (/[`*_<>[\]\\]/.test(text) || text.includes('\n')) return text;
  if (warning.test(text)) return '*' + text + '*';
  if (label.test(text)) return text.replace(label, '**$1**: ');
  if (number.test(text)) return text.replace(number, '**$&**');
  return background.test(text) && !verification.test(text)
    ? text.replace(/^([\p{L}][\p{L}\p{N} .+-]{1,34}?) (is|are|means|refers to) /u, '**$1** $2 ') : text;
}

function nativeKind(text: string) {
  const node = runbookBlocks(text).find(({ node }) => node.type !== 'heading')?.node;
  if (node?.type === 'code') return 'Code';
  if (node?.type === 'table') return 'Reference';
  if (node?.type === 'list') return node.children.some(item => item.checked != null) ? 'Checklist' : node.ordered ? 'Steps' : 'Key points';
}

const headings = { 'ordered list': 'Steps', checklist: 'Checklist', 'bulleted list': 'Key points' } as const;

function raw(item: Part) {
  return item.excerpt + (item.handle ? (item.block ? '\n\n' : ' ') + item.handle : '');
}

// Pipes in a literal (including inline code) must not create extra GFM cells.
function cell(text: string) {
  return text.replace(/(?<!\\)(?:\\\\)*\|/g, value => value.slice(0, -1) + '\\|').replace(/\s*\n\s*/g, ' ');
}

function renderTable(entries: Part[]) {
  const labeled = entries.every(entry => label.test(entry.excerpt));
  const header = labeled ? '| Field | Value |' : '| # | Detail |';
  const rows = entries.map((entry, index) => {
    const key = labeled ? label.exec(entry.excerpt)![1] : String(index + 1);
    const value = labeled ? entry.excerpt.replace(label, '') : entry.excerpt;
    return '| ' + cell(key) + ' | ' + cell(value) + (entry.handle ? ' ' + entry.handle : '') + ' |';
  });
  return [header, '| --- | --- |', ...rows].join('\n');
}

function referenceSections(parts: Part[], format: AnswerFormat) {
  const sections: string[] = [];
  let source = '';
  let item = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (format === 'by source' && source !== part.source) {
      source = part.source || 'Source';
      sections.push('## ' + (plainTitle(source) || 'Source'));
    }
    if (format === 'quotes') {
      // Quote only the evidence. The citation remains outside its block.
      sections.push(part.excerpt.split('\n').map(line => '> ' + line).join('\n') +
        (part.handle ? '\n\n' + part.handle : ''));
    } else if (part.block) {
      const rows = format === 'table' && simpleListRows(part.excerpt);
      if (rows && rows.length) {
        sections.push(renderTable(rows.map(excerpt => ({ excerpt, handle: '', block: false }))));
        if (part.handle) sections.push(part.handle);
      } else sections.push(raw(part).replace(/^# /, '## '));
    } else if (format === 'table') {
      const start = i;
      while (parts[i + 1] && !parts[i + 1].block) i++;
      sections.push(renderTable(parts.slice(start, i + 1)));
    } else if (format === 'outline') {
      const category = label.exec(part.excerpt)?.[1];
      const heading = category || (verification.test(part.excerpt) ? 'Verification' : '');
      const prefix = '## ' + (++item) + '. ';
      if (!heading && part.excerpt.length <= 85 && !part.excerpt.includes('\n')) {
        sections.push(prefix + raw(part));
      } else {
        sections.push(prefix + (heading || 'Key point'));
        sections.push(raw({ ...part, excerpt: category ? part.excerpt.replace(label, '') : emphasis(part.excerpt) }));
      }
    } else if (format === 'briefing' && i === 0) {
      sections.push('> ' + raw({ ...part, excerpt: emphasis(part.excerpt) }).replace(/\n/g, '\n> '));
    } else {
      const start = i;
      while (parts[i + 1] && !parts[i + 1].block && (format !== 'by source' || parts[i + 1].source === source)) i++;
      sections.push(parts.slice(start, i + 1).map(p =>
        '- ' + raw({ ...p, excerpt: emphasis(p.excerpt) }).replace(/\n/g, '\n  ')).join('\n'));
    }
  }
  return sections;
}

// Input is already validated against the source. All placeholders must survive
// exactly once, in order. assembleAnswer calculates offsets after this pass.
export function layoutAnswer(parts: Part[], plan: Presentation) {
  const { format, style } = plan;
  if (style === 'direct' || format === 'prose') return formatGroundedAnswer(parts.map(raw).join('\n\n'), format);
  const sections: string[] = [];
  const first = parts[0].excerpt;
  const title = plainTitle(plan.title ?? '');
  if (format && ['table', 'outline', 'briefing', 'quotes', 'by source'].includes(format)) {
    const heading = format === 'by source' ? 'By source' : title;
    if (heading) sections.push('# ' + (plan.emoji ? '📘 ' : '') + heading);
    return sections.concat(referenceSections(parts, format)).join('\n\n');
  }
  const promoteTitle = !!title && first.startsWith('## ' + title + '\n');
  const alreadyTitled = /^#\s/.test(first) || promoteTitle;
  if (!alreadyTitled && title) sections.push('# ' + (plan.emoji ? '📘 ' : '') + title);

  let hasSection = false;
  let lastHeading = '';
  let nextStep = 1;
  const line = (entry: Part) => emphasis(entry.excerpt) + (entry.handle ? ' ' + entry.handle : '');
  function heading(name: string) {
    if (name === lastHeading || (name.toLowerCase() === title.toLowerCase() && !hasSection)) return;
    lastHeading = name;
    const nested = hasSection && (name === 'Code' || name === 'Verification' || name === 'Checklist');
    const icon = plan.emoji ? (name === 'Checklist' ? '✅ ' : name === 'Steps' ? '📋 ' : '🔎 ') : '';
    sections.push((nested ? '### ' : '## ') + icon + name);
    hasSection = true;
  }

  for (let i = 0; i < parts.length;) {
    const part = parts[i];
    if (part.block) {
      let body = formatGroundedAnswer(raw(part), format ?? (style === 'steps' && nativeKind(part.excerpt) === 'Key points' ? 'ordered list' : undefined));
      if (/^#{1,6}\s/.test(body)) {
        if (i > 0) body = body.replace(/^#\s+/, '## ');
        else if (promoteTitle) body = body.slice(1);
        lastHeading = '';
        if (/^##\s/m.test(body)) hasSection = true;
      } else {
        const kind = nativeKind(body);
        if (kind && (parts.length > 1 || kind === 'Code')) heading(kind);
      }
      sections.push(body);
      i++;
      continue;
    }

    const list = format === 'checklist' || format === 'ordered list' || format === 'bulleted list' ? format
      : style === 'steps' ? 'ordered list' : undefined;
    const steps = list === 'ordered list' && !format;
    if (steps && (warning.test(part.excerpt) || (i === 0 && background.test(part.excerpt)))) {
      sections.push(line(part));
      i++;
      continue;
    }
    const start = i++;
    while (i < parts.length && !parts[i].block && !(steps && warning.test(parts[i].excerpt))) i++;
    const entries = parts.slice(start, i);
    if ((!list || (parts.length === 1 && !format)) && start === 0) sections.push(line(entries.shift()!));
    if (!entries.length) continue;
    if (!list && entries.length === 1) {
      sections.push(line(entries[0]));
      continue;
    }
    const shape = list ?? 'bulleted list';
    const last = entries.at(-1)!;
    const verify = steps && (entries.length >= 3 || start > 0) && verification.test(last.excerpt);
    if (verify) entries.pop();
    if (entries.length) {
      heading(shape === 'ordered list' && nextStep > 1 ? 'Next steps' : headings[shape]);
      sections.push(entries.map(entry => {
        const prefix = shape === 'ordered list' ? nextStep++ + '. ' : shape === 'checklist' ? '- [ ] ' : '- ';
        return prefix + line(entry).replace(/\n/g, '\n  ');
      }).join('\n'));
    }
    if (verify) {
      heading('Verification');
      sections.push('- [ ] ' + line(last));
    }
  }
  return sections.join('\n\n');
}
