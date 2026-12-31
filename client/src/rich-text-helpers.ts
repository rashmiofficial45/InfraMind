import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { restoreLegacyFormatting } from './legacy-runbook';
import type { PhrasingContent, Root, RootContent } from 'mdast';
import type { Citation } from '../../shared/contracts';

export function prepareCitationText(text: string, citations: Citation[] | undefined) {
  // Legacy turns lack offsets and use the numbered-marker fallback. An explicit empty array
  // disables that fallback so literal numbers like [1] stay plain text.
  if (citations === undefined) return { text, markers: undefined };
  // Use a per-render token so quoted content cannot create a marker via Markdown entity decoding.
  const salt = Array.from(crypto.getRandomValues(new Uint32Array(4)), value => value.toString(16).padStart(8, '0')).join('');
  const prefix = `InframindCitation${salt}X`;
  const markers = new Map<string, { sourceId: number; index: number }>();
  let cursor = 0;
  let markdown = '';
  for (const [index, citation] of citations.entries()) {
    const { at, sourceId } = citation;
    const printed = `[${sourceId}]`;
    // If a marker moved, searching for the next identical number could attach evidence to a
    // different claim. Only accept the printed marker at its original offset.
    if (!Number.isSafeInteger(at) || at < cursor || !Number.isSafeInteger(sourceId) || sourceId < 1 ||
      text.slice(at, at + printed.length) !== printed) continue;
    const marker = `${prefix}${index}Z`;
    markers.set(marker, { sourceId, index });
    markdown += text.slice(cursor, at) + marker;
    cursor = at + printed.length;
  }
  return { text: markdown + text.slice(cursor), markers: { values: markers, pattern: new RegExp(`(${prefix}\\d+Z)`, 'g') } };
}

function shortCitedParagraph(node: RootContent | undefined) {
  if (node?.type !== 'paragraph' || node.children.length !== 1 || node.children[0].type !== 'text') return undefined;
  const { value } = node.children[0];
  return /^([^\n]{12,280}[.!?]) \[(\d+)\]$/.exec(value);
}

export function markCitations(ids: ReadonlySet<number>, markers: ReturnType<typeof prepareCitationText>['markers']) {
  return (tree: Root) => {
    if (!markers) {
      const blocks: RootContent[] = [];
      for (const block of tree.children) {
        const previous = shortCitedParagraph(blocks.at(-1));
        const current = shortCitedParagraph(block);
        if (previous && current && previous[2] === current[2] && ids.has(Number(current[2]))) {
          blocks[blocks.length - 1] = { type: 'paragraph', children: [{ type: 'text', value: `${previous[1]} ${current[0]}` }] };
        } else blocks.push(block);
      }
      tree.children = blocks;
    }
    function walk(node: Root | RootContent | PhrasingContent) {
      if (node.type === 'link' || node.type === 'linkReference') return;
      if (node.type === 'paragraph' || node.type === 'heading' || node.type === 'strong' || node.type === 'emphasis' ||
          node.type === 'delete' || node.type === 'tableCell') {
        node.children = node.children.flatMap((child): PhrasingContent[] => {
          if (child.type !== 'text') {
            walk(child);
            return [child];
          }
          return child.value.split(markers?.pattern ?? /(\[\d+\])/g).filter(Boolean).map((value): PhrasingContent => {
            const verified = markers?.values.get(value);
            const id = markers ? verified?.sourceId : Number(/^\[(\d+)\]$/.exec(value)?.[1]);
            if (id && ids.has(id)) {
              return { type: 'link', url: '#', children: [{ type: 'text', value: String(id) }],
                data: { hProperties: { dataInframindCitation: id, dataInframindCitationIndex: verified?.index } } };
            }
            return { type: 'text', value: verified ? `[${verified.sourceId}]` : value };
          });
        });
      } else if ('children' in node) {
        node.children.forEach(walk);
      }
    }
    walk(tree);
  };
}

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMath, { singleDollarTextMath: false }).freeze();

// Qwen sometimes uses single dollars or TeX delimiters. Only normalize clear
// equations inside prose. Currency, escaped dollars, code and existing math stay literal.
export function answerText(input: string) {
  const markdown = restoreLegacyFormatting(input);
  const expression = /(?<![\\$])\$([^\s$\n][^$\n]{0,500}?)\$(?![\d$])|\\\(([^$\n]{1,500}?)\\\)|\\\[([^$]{1,500}?)\\\]/g;
  if (!expression.test(markdown)) return markdown;
  let cursor = 0;
  let result = '';
  function visit(node: Root | RootContent) {
    if (node.type === 'text' && node.position) {
      const { start, end } = node.position;
      const original = markdown.slice(start.offset, end.offset);
      const formatted = original.replace(expression, (match, dollars, inline, display) => {
        const body = (dollars ?? inline ?? display).trim();
        if (!body || /InframindCitation|\[\d+\]/.test(body)) return match;
        if (!/[=^_]|\\[a-z]+/i.test(body) || (dollars && /^\d[\d.,]*\s+[a-z]{2,}/i.test(body))) return match;
        return '$$' + body + '$$';
      });
      if (original !== formatted) {
        result += markdown.slice(cursor, start.offset) + formatted;
        cursor = end.offset!;
      }
    } else if ('children' in node && node.type !== 'link' && node.type !== 'linkReference') {
      node.children.forEach(visit);
    }
  }
  parser.parse(markdown).children.forEach(visit);
  return result + markdown.slice(cursor);
}
