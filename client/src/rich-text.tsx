import { createContext, useContext, useMemo } from 'react';
import Markdown from 'react-markdown';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import { CopyButton } from './answer-actions';
import { hasRunbookTaskMarker } from './runbook-format';
import { restoreLegacyFormatting } from './legacy-runbook';
import type { Components, ExtraProps } from 'react-markdown';
import type { PhrasingContent, Root, RootContent } from 'mdast';
import type { Citation, Evidence } from '../../shared/contracts';

type SelectCitation = (source: Evidence, citation?: Citation) => void;

function prepareCitationText(text: string, citations: Citation[] | undefined) {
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

function markCitations(ids: ReadonlySet<number>, markers: ReturnType<typeof prepareCitationText>['markers']) {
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

const Citations = createContext<{ sources?: Evidence[]; citations?: Citation[]; select?: SelectCitation }>({});
const TaskEditor = createContext<{ lines: string[]; toggle: (line: number, checked: boolean) => void } | undefined>(undefined);
const TaskItem = createContext<{ line?: number; label: string } | undefined>(undefined);

function taskLabel(node: NonNullable<ExtraProps['node']>): string {
  const parts = node.children.map(child => {
    if (child.type === 'text') return child.value;
    if (child.type === 'element' && child.tagName !== 'ul' && child.tagName !== 'ol') return taskLabel(child);
    return '';
  });
  return parts.join('');
}

function taskLine(node: NonNullable<ExtraProps['node']>, lines: string[]) {
  // GFM also recognizes tasks whose checkbox follows the list marker on the next line.
  const start = node.position?.start.line;
  const continuation = node.children.find(child => child.position)?.position?.start.line;
  return [start, continuation].find(line => line !== undefined && hasRunbookTaskMarker(lines[line - 1] ?? ''));
}

const components: Components = {
  a: function ReferenceLink({ href, children, node }) {
    const { sources, citations, select } = useContext(Citations);
    // Only the remark transform adds this property. Links from Markdown cannot add it.
    const id = node?.properties.dataInframindCitation;
    const index = node?.properties.dataInframindCitationIndex;
    const citation = typeof index === 'number' ? citations?.[index] : undefined;
    const source = sources?.find(item => item.id === id);
    if (source && select) return <button type="button" className="citation"
      aria-label={`Source ${source.id}: ${source.title}${source.page ? `, page ${source.page}` : ''}`}
      onClick={() => select(source, citation)}>{source.id}</button>;
    return href && /^https?:\/\//i.test(href)
      ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
      : <>{children}</>;
  },
  table: ({ children }) => <div className="rich-table-scroll" role="region" aria-label="Comparison table" tabIndex={0}>
    <table>{children}</table>
  </div>,
  img: ({ alt }) => alt ? <span>{alt}</span> : null,
  li: function ListItem({ node, children, className }) {
    const editor = useContext(TaskEditor);
    const task = node && className?.split(/\s+/).includes('task-list-item')
      ? { line: editor && taskLine(node, editor.lines), label: taskLabel(node).trim() || 'Checklist item' }
      : undefined;
    return <li className={className}><TaskItem.Provider value={task}>{children}</TaskItem.Provider></li>;
  },
  input: function ChecklistInput({ type, checked }) {
    const task = useContext(TaskItem);
    const editor = useContext(TaskEditor);
    if (type !== 'checkbox' || !task) return null;
    const line = task.line;
    return <input type="checkbox" className="rich-task-box" aria-label={task.label} checked={Boolean(checked)}
      disabled={!editor || line === undefined} onChange={event => {
        if (line !== undefined) editor?.toggle(line, event.currentTarget.checked);
      }} />;
  },
};

const answerComponents: Components = {
  ...components,
  pre: ({ children, node }) => {
    const code = node?.children.find(child => child.type === 'element' && child.tagName === 'code');
    if (code?.type !== 'element') return <pre>{children}</pre>;
    const name = /\blanguage-([\w#+.-]+)/.exec(String(code.properties.className ?? ''))?.[1];
    // mdast adds a closing newline when serializing a code node.
    const text = taskLabel(code).replace(/\n$/, '');
    return <div className="code-frame">
      <div className="code-toolbar"><span>{name || 'Code'}</span><CopyButton kind="code" text={text}/></div>
      <pre>{children}</pre>
    </div>;
  },
};
// A provider excerpt cannot create interactive links. Only validated results
// from the server are linked in the source row outside the Markdown.
const publicComponents: Components = { ...answerComponents, a: ({ children }) => <>{children}</> };

// Reuse parsed nodes, including verified citation links. Never rewrite a number,
 // mutate stored Markdown or request a second model response to change the layout.
function outline() {
  return (tree: Root) => {
    const blocks: RootContent[] = [];
    for (let i = 0; i < tree.children.length;) {
      const first = tree.children[i];
      if (first.type !== 'paragraph') { blocks.push(first); i++; continue; }
      const start = i++;
      while (tree.children[i]?.type === 'paragraph') i++;
      if (i - start === 1) { blocks.push(first); continue; }
      blocks.push({ type: 'list', ordered: false, spread: true,
        children: tree.children.slice(start, i).filter(p => p.type === 'paragraph').map(p => ({ type: 'listItem', children: [p] })) });
    }
    if (blocks.length && !blocks.some(item => item.type === 'heading')) {
      blocks.unshift({type: 'heading', depth: 2, children: [{type: 'text', value: 'Answer'}]});
    }
    tree.children = blocks;
  };
}

interface RichTextProps {
  structured?: boolean;
  text: string;
  sources?: Evidence[];
  citations?: Citation[];
  select?: SelectCitation;
  variant?: 'answer' | 'document' | 'evidence' | 'tool';
  onToggleTask?: (line: number, checked: boolean) => void;
}

export function RichText({ structured, text, sources, citations, select, variant = 'answer', onToggleTask }: RichTextProps) {
  // A draft preview uses original line numbers so checkbox edits target the right task.
  const activeCitations = select ? citations : undefined;
  const prepared = useMemo(() => prepareCitationText(text, activeCitations), [text, activeCitations]);
  const markdown = useMemo(() => variant === 'document' || variant === 'tool' ? text : restoreLegacyFormatting(prepared.text), [variant, text, prepared.text]);
  const editor = variant === 'document' && onToggleTask ? { lines: text.split(/\r\n?|\n/), toggle: onToggleTask } : undefined;
  return <div data-structured={structured} className={`rich-text rich-text--${variant}`}>
    <Citations.Provider value={{ sources, citations, select }}>
      <TaskEditor.Provider value={editor}>
        <Markdown skipHtml components={variant === 'answer' ? answerComponents : variant === 'tool' ? publicComponents : components}
          rehypePlugins={[[rehypeKatex, { trust: false, maxExpand: 200, maxSize: 10, output: 'mathml' }]]}
          remarkPlugins={[remarkGfm, [remarkMath, {singleDollarTextMath: false}],
            ...(select ? [() => markCitations(new Set(sources?.map(source => source.id)), prepared.markers)] : []),
            ...(structured ? [outline] : [])]}>
          {markdown}
        </Markdown>
      </TaskEditor.Provider>
    </Citations.Provider>
  </div>;
}
