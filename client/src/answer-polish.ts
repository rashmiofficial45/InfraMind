import type { Blockquote, Heading, Link, List, ListItem, Paragraph, PhrasingContent, Root, RootContent, Text } from 'mdast';
import type { Evidence } from '../../shared/contracts';

// Presentation passes that run on the parsed answer, after citation verification. They move or
// decorate nodes. They never rewrite the words of an answer or change which passage a citation opens.

export function citationId(node: RootContent | PhrasingContent | undefined) {
  const id = node?.type === 'link' ? node.data?.hProperties?.dataInframindCitation : undefined;
  return typeof id === 'number' ? id : undefined;
}

export function plainText(node: RootContent | PhrasingContent): string {
  if (citationId(node) !== undefined) return '';
  if ('value' in node) return node.value;
  return 'children' in node ? node.children.map(plainText).join('') : '';
}

function isCitationRow(node: RootContent | undefined) {
  return node?.type === 'paragraph' && node.children.some(child => citationId(child) !== undefined) &&
    node.children.every(child => citationId(child) !== undefined || (child.type === 'text' && !child.value.trim()));
}

// The last line of readable text in a block. Tables and code have none, so their citation stays below.
function lastParagraph(node: RootContent | undefined): Paragraph | undefined {
  if (node?.type === 'paragraph') return node;
  if (node?.type === 'blockquote' || node?.type === 'list' || node?.type === 'listItem') return lastParagraph(node.children.at(-1));
}

// The server cites a whole block with a marker on a line of its own. Read it at the end of the block.
export function attachCitations(tree: Root) {
  const blocks: RootContent[] = [];
  for (const block of tree.children) {
    if (block.type === 'paragraph' && isCitationRow(block)) {
      const target = lastParagraph(blocks.at(-1));
      if (target) {
        target.children.push({ type: 'text', value: ' ' }, ...block.children);
        continue;
      }
      block.data = { ...block.data, hProperties: { className: ['citation-row'] } };
    }
    blocks.push(block);
  }
  tree.children = blocks;
}

// A procedure with commands arrives as "Steps", "Code", "Next steps", "Code". Those headings only
// separate block types, so put each command under its step and keep one numbered list.
export function joinSteps(tree: Root) {
  const blocks: RootContent[] = [];
  let steps: List | undefined;
  for (let i = 0; i < tree.children.length; i++) {
    const node = tree.children[i];
    const next = tree.children[i + 1];
    if (node.type === 'heading' && next?.type === 'code' && plainText(node) === 'Code') {
      if (!steps) continue;
      const item = steps.children.at(-1)!;
      item.children.push(next);
      i++;
      if (isCitationRow(tree.children[i + 1])) item.children.push(tree.children[++i] as Paragraph);
      continue;
    }
    const list = node.type === 'heading' && plainText(node) === 'Next steps' ? next : node;
    if (steps && list?.type === 'list' && list.ordered && list.start === (steps.start ?? 1) + steps.children.length) {
      steps.children.push(...list.children);
      if (list !== node) i++;
      continue;
    }
    steps = node.type === 'list' && node.ordered ? node : undefined;
    blocks.push(node);
  }
  tree.children = blocks;
}

const startsWithEmoji = /^\s*(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|[\d#*]\uFE0F?\u20E3)/u;
const headingEmoji: [RegExp, string][] = [
  [/\b(?:warnings?|cautions?|risks?|caveats?|limitations?|important)\b/i, '⚠️'],
  [/\b(?:verif\w+|checklist|checks?|validat\w+|confirm\w*|tests?|testing)\b/i, '✅'],
  [/\b(?:troubleshoot\w*|goes wrong|errors?|fail\w*|problems?|issues?|fix\w*|debug\w*|incidents?)\b/i, '🧯'],
  [/\b(?:security|block(?:s|ed)?|permissions?|access|secrets?|certificates?|tls|ssl|auth\w*|sign(?:ing|ed)|login)\b/i, '🔒'],
  [/\b(?:rollback|roll back|restore|recover\w*|backups?)\b/i, '🛟'],
  [/\b(?:deploy\w*|releas\w*|publish\w*|launch\w*|ship\w*|getting started|quick ?start)\b/i, '🚀'],
  [/\b(?:updat\w*|upgrad\w*|versions?|migrat\w*|refresh)\b/i, '🔄'],
  [/\b(?:steps?|procedure|instructions|how to|walkthrough|plan)\b/i, '📋'],
  [/\b(?:prerequisites?|requirements?|before you (?:start|begin)|you(?:’|')?ll need)\b/i, '🧰'],
  [/\b(?:install\w*|set ?up|config\w*|settings|environment)\b/i, '⚙️'],
  [/\b(?:compar\w+|versus|vs|differences?|trade-?offs?)\b/i, '⚖️'],
  [/\b(?:results?|metrics?|numbers|totals?|performance|usage)\b/i, '📊'],
  [/\b(?:formula|equation|calculat\w+)\b/i, '🧮'],
  [/\b(?:costs?|pric\w+|billing|budget)\b/i, '💰'],
  [/\b(?:schedule|timeline|dates?|maintenance|windows?|when)\b/i, '🗓️'],
  [/\b(?:owners?|contacts?|teams?|who)\b/i, '👥'],
  [/\b(?:database|storage|disk|cache|redis|mongo\w*|postgres\w*)\b/i, '🗄️'],
  [/\b(?:network\w*|dns|domains?|http\w*|proxy|ports?|website|urls?)\b/i, '🌐'],
  [/\b(?:commands?|code|scripts?|terminal|cli|app|mac|servers?|vps)\b/i, '💻'],
  [/\b(?:examples?|sample)\b/i, '🧪'],
  [/\b(?:definition|meaning|glossary|terms?)\b/i, '📖'],
  [/\b(?:explanation|why|how it works|reasons?)\b/i, '🧠'],
  [/\b(?:summary|overview|tl;?dr|quick answer|short answer|answer)\b/i, '✨'],
  [/\b(?:key points?|highlights?|takeaways?|details?)\b/i, '🔑'],
  [/\b(?:next|follow-?up)\b/i, '➡️'],
];

// A text node keeps the emoji in copied Markdown. Its hidden wrapper keeps screen readers on the words.
const icon = (value: string, className: string): Text => ({
  type: 'text', value: value + ' ', data: { hName: 'span', hProperties: { className: [className], ariaHidden: 'true' } },
});

function decorateHeading(node: Heading) {
  const words = plainText(node);
  if (!words.trim() || startsWithEmoji.test(words)) return;
  const match = headingEmoji.find(([pattern]) => pattern.test(words))?.[1];
  const emoji = node.depth === 1 ? (match === '🚀' ? match : '📘') : match ?? (node.depth === 2 ? '📌' : '🔹');
  node.children.unshift(icon(emoji, 'heading-emoji'));
}

const noteLabel = /^(note|tip|remember|important|caution|warning)\s*:/i;
const noteEmoji: Record<string, string> = { note: '📝', tip: '💡', remember: '💡', important: '⚠️', caution: '⚠️', warning: '⚠️' };

function callout(node: Paragraph | Blockquote): RootContent {
  const label = noteLabel.exec(plainText(node).trimStart())?.[1];
  const kind = label?.toLowerCase();
  let first = node.type === 'paragraph' ? node : node.children[0];
  if (first?.type !== 'paragraph' || (node.type === 'paragraph' && !kind)) return node;
  // The server italicizes an entire note. The callout already sets it apart.
  if (kind && first.children[0]?.type === 'emphasis') first.children.splice(0, 1, ...first.children[0].children);
  const head = first.children[0];
  if (label && head?.type === 'text') {
    const end = head.value.indexOf(':') + 1;
    first.children.splice(0, 1, { type: 'strong', children: [{ type: 'text', value: head.value.slice(0, end).trimStart() }] },
      { type: 'text', value: head.value.slice(end) });
  }
  if (!startsWithEmoji.test(plainText(first))) first.children.unshift(icon(kind ? noteEmoji[kind] : '💡', 'callout-emoji'));
  const box: Blockquote = node.type === 'blockquote' ? node : { type: 'blockquote', children: [node] };
  const tone = kind && noteEmoji[kind] === '⚠️' ? 'warning' : 'info';
  box.data = { ...box.data, hProperties: { className: ['callout'], dataTone: tone } };
  return box;
}

export function decorateAnswer(tree: Root, question: string) {
  // Someone who asked for exact quotes should get plain quotations.
  const quotes = /\b(?:quotes?|quotations?|verbatim)\b/i.test(question);
  tree.children = tree.children.map((node, index) => {
    // The last heading can still be streaming. Wait for its section before choosing an emoji.
    if (node.type === 'heading' && index < tree.children.length - 1) decorateHeading(node);
    return !quotes && (node.type === 'paragraph' || node.type === 'blockquote') ? callout(node) : node;
  });
}

// On screen, a command's citation sits in its toolbar instead of on a line below it.
export function frameCitedCode(node: Root | ListItem) {
  const children: RootContent[] = [];
  for (const child of node.children as RootContent[]) {
    if (child.type === 'list') child.children.forEach(frameCitedCode);
    const code = children.at(-1);
    if (code?.type === 'code' && child.type === 'paragraph' && isCitationRow(child)) {
      children[children.length - 1] = { type: 'blockquote', children: [code, child],
        data: { hName: 'div', hProperties: { className: ['cited-code'] } } };
    } else children.push(child);
  }
  (node as Root).children = children;
}

// In copied Markdown, a step cites its command on the step's own line. Never list one source twice there.
export function citeStepsInline(tree: Root) {
  for (const list of tree.children) {
    if (list.type !== 'list') continue;
    for (const item of list.children) {
      const text = item.children[0];
      if (text?.type !== 'paragraph' || isCitationRow(text)) continue;
      const cited = new Set(text.children.map(citationId));
      item.children = item.children.filter((child, index) => {
        if (child.type !== 'paragraph' || !isCitationRow(child) || item.children[index - 1]?.type !== 'code') return true;
        for (const link of child.children) {
          const id = citationId(link);
          if (id === undefined || cited.has(id)) continue;
          cited.add(id);
          text.children.push({ type: 'text', value: ' ' }, link);
        }
        return false;
      });
    }
  }
}

// Name a source the first time it supports a passage. Consecutive claims from the same passage only
// need a small marker, so a long list does not repeat one file name on every line.
export function labelCitations(tree: Root, sources: Evidence[] | undefined) {
  const known = new Set(sources?.map(source => source.id));
  let previous: number | undefined;
  function mark(link: Link, id: number) {
    link.data!.hProperties!.dataInframindCitationRepeat = id === previous;
    previous = id;
  }
  function walk(node: Root | RootContent | PhrasingContent) {
    if (!('children' in node)) return;
    node.children.forEach((child, index) => {
      const id = citationId(child);
      if (id === undefined || !known.has(id)) { walk(child); return; }
      mark(child as Link, id);
      // Keep the marker on the same line as the words it supports.
      const before = node.children[index - 1];
      if (before?.type === 'text') before.value = before.value.replace(/\s+$/, '\u00a0');
    });
  }
  walk(tree);
}
