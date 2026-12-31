import type { Heading, List, Paragraph, PhrasingContent, Root, RootContent, Table, Text } from 'mdast';

const text = (value: string): Text => ({ type: 'text', value });
const title = (value: string, depth: Heading['depth'] = 2): Heading => ({ type: 'heading', depth, children: [text(value)] });
const plain = (p: Paragraph) => p.children.map(node => node.type === 'text' ? node.value : '·').join('');
const label = /^([\p{L}\d][\p{L}\d /()%-]{0,42}):[ \t]+/u;
const term = /^([\p{L}\d][\p{L}\d ./+()-]{0,52}?) (?=(?:is|are|was|were|means|stands for|refers to|uses|stores|costs|requires|wrote|created|invented|founded)\b)/iu;
const instruction = /^(?:first|next|then|finally|step \d+|open|check|verify|add|start|select|run|save|ensure|review|create|remove|install|place|set|use|turn|press|click|confirm|test|keep|carry|pack|choose|prepare|wash|connect|mix|write|read|record)\b/i;

function emphasize(p: Paragraph, topic: string) {
  const head = p.children[0];
  if (head?.type !== 'text') return;
  const prefix = label.exec(head.value) ?? term.exec(head.value);
  if (prefix && !/^(it|this|that|there|these|they|he|she|which|what|who|here|you|we)$/i.test(prefix[1]) &&
      !/\b(because|while|when|if|whereas|although|unless|however|whether|but|since)\b/i.test(prefix[1])) {
    const phrase = prefix[1];
    p.children.splice(0, 1, { type: 'strong', children: [text(phrase)] }, text(head.value.slice(phrase.length)));
    return;
  }
  if (topic !== 'Result') return;
  const amount = /(?<![\w.,+-])[-+−]?(?:[$€£₹]\d[\d,]*(?:\.\d+)?|\d[\d,]*(?:\.\d+)?%)(?![\w]|\.\d)/u.exec(head.value);
  if (amount) p.children.splice(0, 1, text(head.value.slice(0, amount.index)),
    { type: 'strong', children: [text(amount[0])] }, text(head.value.slice(amount.index + amount[0].length)));
}

// Expand an inline checklist only when each clause is an instruction. Avoid guessing
// boundaries in names, quantities, alternatives or attributed material.
function inlineChecklist(p: Paragraph) {
  const first = p.children[0];
  if (p.children.length !== 1 || first.type !== 'text' || /\[|\bor\b/i.test(first.value)) return;
  const prefix = /^[^:\n]{1,100}:\s+/.exec(first.value)?.[0] ?? '';
  const content = first.value.slice(prefix.length);
  const parts = content.split(/[,;]\s+(?=\p{L})/u);
  if (parts.length < 2) return;
  parts[parts.length - 1] = parts.at(-1)!.replace(/^and /i, '');
  if (parts.every(part => instruction.test(part))) {
    if (prefix) parts.unshift(prefix.trimEnd());
    return parts.map((part): Paragraph => ({ type: 'paragraph', children: [text(part)] }));
  }
}

// Split prose only inside plain text nodes. A cited paragraph is a single unit of evidence.
// Never split the quotation from its marker, or inspect punctuation inside code, links or math.
function sentences(p: Paragraph): Paragraph[] {
  if (p.children.some(n => n.type === 'link' && n.data?.hProperties?.dataInframindCitation ||
      n.type === 'text' && /\[\d+\]/.test(n.value))) return [p];
  const rows: Paragraph[] = [];
  let children: PhrasingContent[] = [];
  for (const node of p.children) {
    if (node.type !== 'text') { children.push(node); continue; }
    let start = 0;
    for (const match of node.value.matchAll(/(?<=[.!?])\s+(?=\p{Lu})|\n(?=[\p{L}\d][^:\n]{0,42}: )/gu)) {
      const part = node.value.slice(start, match.index);
      if (/(?:\b(?:Dr|Mr|Mrs|Ms|Prof|Fig|No|St|vs|etc)|\b[A-Z]|(?:\b\w\.)+\w)\.$/i.test(part)) continue;
      if (part) children.push(text(part));
      if (children.length) rows.push({ type: 'paragraph', children });
      children = [];
      start = match.index! + match[0].length;
    }
    if (start < node.value.length) children.push(text(node.value.slice(start)));
  }
  if (children.length) rows.push({ type: 'paragraph', children });
  return rows.length > 1 ? rows : [p];
}

function labeledTable(rows: Paragraph[]): Table | undefined {
  if (rows.length < 2) return;
  const cells = (left: string, right: PhrasingContent[]): Table['children'][number] => ({
    type: 'tableRow', children: [
      { type: 'tableCell', children: [text(left)] }, { type: 'tableCell', children: right },
    ],
  });
  const result = [cells('Item', [text('Details')])];
  for (const row of rows) {
    const [first, ...rest] = row.children;
    if (row.children.some(n => n.type === 'break' || (n.type === 'text' && n.value.includes('\n')))) return;
    if (first?.type === 'strong' && first.children.length === 1 && first.children[0].type === 'text' && rest[0]?.type === 'text') {
      const key = first.children[0].value;
      const separator = (key.endsWith(':') ? /^\s+/ : /^:\s+/).exec(rest[0].value);
      if (!separator || key.length > 42) return;
      const value = rest[0].value.slice(separator[0].length);
      if (!value && rest.length === 1) return;
      result.push(cells(key.replace(/:$/, ''), [text(value), ...rest.slice(1)]));
      continue;
    }
    if (first?.type !== 'text') return;
    const match = label.exec(first.value);
    if (!match) return;
    const value = first.value.slice(match[0].length);
    if (!value && !rest.length) return;
    result.push(cells(match[1], value ? [text(value), ...rest] : rest));
  }
  return { type: 'table', children: result };
}

function listName(node: List, procedure: boolean) {
  if (node.children.some(item => item.checked != null)) return 'Checklist';
  return node.ordered && procedure ? 'Steps' : 'Key points';
}

function sectionName(node: RootContent, procedure: boolean) {
  switch (node.type) {
    case 'list': return listName(node, procedure);
    case 'code': return 'Code';
    case 'math': return 'Formula';
    case 'table': return 'Details';
  }
}

function answerTitle(question: string) {
  if (/\b(?:compare|contrast|difference|vs\.?|versus)\b/i.test(question)) return 'Comparison';
  if (/\b(?:formula|equation)\b/i.test(question)) return 'Formula';
  if (/\b(?:calculate|compute|total|percentage|how much|how many)\b/i.test(question)) return 'Result';
  if (/^(?:define|what (?:is|are) (?!the )|what does .+ mean\b)/i.test(question)) return 'Definition';
  if (/^(?:why|how does|explain)\b/i.test(question)) return 'Explanation';
  if (/\b(?:summari[sz]e|summary|overview)\b/i.test(question)) return 'Summary';
  return question ? 'Quick answer' : 'Answer';
}

// This runs after citation verification. Move the same inline nodes, including occurrence-specific
// citation links, into new containers. Existing rich blocks and nested lists remain intact.
export function structureAnswer(tree: Root, question: string) {
  const checklist = /\b(?:check[ -]?list|check[ -]?boxes|task list)\b/i.test(question) &&
    !/^(?:what (?:is|are)|where|who|why)\b|\b(?:no|without) (?:a )?checklist\b/i.test(question);
  const procedure = /\b(?:steps?|walk me through|how (?:do|can|should|to)\b|instructions)\b/i.test(question);
  const topic = answerTitle(question);
  const blocks: RootContent[] = [];
  const titled = tree.children.some(n => n.type === 'heading');

  let section = false;
  function append(node: RootContent, name = node.type === 'table' && topic === 'Comparison' ? topic : sectionName(node, procedure)) {
    if (!titled && name && blocks.at(-1)?.type !== 'heading') {
      blocks.push(title(name, section ? 3 : 2));
      section = true;
    }
    blocks.push(node);
  }

  function layout(rows: Paragraph[]) {
    const table = labeledTable(rows);
    if (table && !checklist && !procedure) {
      append(table, topic === 'Comparison' ? topic : 'Details');
      return;
    }
    const action = (p: Paragraph) => instruction.test(plain(p));
    const intro = rows[0];
    const hasIntro = /:\s*$/.test(plain(intro)) && plain(intro).length <= 100;
    const tasks = checklist && rows.some(action);
    const steps = !tasks && (procedure || /^first\b/i.test(plain(intro))) && rows.some(action);
    const keepLead = tasks || steps ? !action(intro) : rows.length === 1 || (topic !== 'Comparison' && !titled);
    if (hasIntro && !titled) {
      rows.shift();
      blocks.push({ type: 'heading', depth: section ? 3 : 2, children: intro.children });
      section = true;
    } else if (keepLead || hasIntro) {
      rows.shift();
      emphasize(intro, topic);
      append(intro, !blocks.length && !hasIntro ? topic : undefined);
    }
    if (!rows.length) return;
    for (const row of rows) emphasize(row, topic);
    if (rows.length === 1 && !steps && !tasks && !hasIntro) {
      append(rows[0], /^(for example|for instance|example)\b/i.test(plain(rows[0])) ? 'Example' : 'Details');
      return;
    }
    const list: List = { type: 'list', ordered: steps, spread: false, children: rows.map(p => ({
      type: 'listItem', checked: tasks ? false : null, children: [p],
    })) };
    append(list, hasIntro ? '' : !blocks.length && topic === 'Comparison' ? topic : listName(list, steps));
  }

  const body = (node: RootContent) => node.type === 'paragraph' && /[\p{L}\p{N}]/u.test(plain(node));
  for (let i = 0; i < tree.children.length;) {
    const current = tree.children[i++];
    if (current.type === 'paragraph' && body(current)) {
      const rows = (checklist && inlineChecklist(current)) || sentences(current);
      while (i < tree.children.length && body(tree.children[i])) {
        rows.push(...sentences(tree.children[i++] as Paragraph));
      }
      layout(rows);
    } else if (current.type === 'list' && current.children.every(item =>
      item.children.length === 1 && item.children[0].type === 'paragraph' && item.checked == null)) {
      const rows = current.children.map(item => item.children[0] as Paragraph);
      const table = !current.ordered && !checklist && topic === 'Comparison' && labeledTable(rows);
      if (table) { append(table); continue; }
      if (checklist) {
        current.ordered = false;
        current.children.forEach(item => { item.checked = false; });
      }
      if (procedure && !checklist && rows.every(p => instruction.test(plain(p)))) current.ordered = true;
      for (const row of rows) emphasize(row, topic);
      append(current);
    } else {
      append(current);
    }
  }
  if (!titled && blocks.length && !blocks.some(node => node.type === 'heading')) blocks.unshift(title(topic));
  tree.children = blocks;
}
