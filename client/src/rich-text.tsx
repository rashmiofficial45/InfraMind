import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import Markdown from 'react-markdown';
import remarkMath from 'remark-math';
import remarkGfm from 'remark-gfm';
import type { CSSProperties } from 'react';
import type { PluggableList } from 'unified';
import { answerMarkdown, CopyButton, DownloadButton } from './answer-actions';
import { attachCitations, decorateAnswer, frameCitedCode, joinSteps, labelCitations } from './answer-polish';
import { CitationChip } from './citation';
import { structureAnswer } from './structured-answer';
import { hasRunbookTaskMarker } from './runbook-format';
import { restoreLegacyFormatting } from './legacy-runbook';
import { answerText, markCitations, prepareCitationText } from './rich-text-helpers';
import type { Components, ExtraProps } from 'react-markdown';
import type { Root } from 'mdast';
import type { Citation, Evidence, Turn } from '../../shared/contracts';

type SelectCitation = (source: Evidence, citation?: Citation) => void;
type KatexPlugin = typeof import('rehype-katex').default;

// Load KaTeX only when an answer actually contains math delimiters so plain Markdown never pays
// its ~270 KB raw / ~78 KB gzipped parse & transfer cost.
let cachedKatex: KatexPlugin | null = null;
let katexLoading: Promise<KatexPlugin> | null = null;
export function loadKatex(): Promise<KatexPlugin> {
  if (cachedKatex) return Promise.resolve(cachedKatex);
  if (!katexLoading) {
    katexLoading = import('rehype-katex').then(mod => {
      cachedKatex = mod.default;
      return cachedKatex;
    }).finally(() => { katexLoading = null; });
  }
  return katexLoading;
}

const Citations = createContext<{ sources?: Evidence[]; citations?: Citation[]; select?: SelectCitation }>({});
const TaskEditor = createContext<{ lines: string[]; toggle: (line: number, checked: boolean) => void } | undefined>(undefined);
const TaskItem = createContext<{ line?: number; label: string } | undefined>(undefined);

// Exclude nested lists from a parent checkbox’s accessible name. Each child task has its own
// label, and a citation chip is announced by its own button.
function taskLabel(node: NonNullable<ExtraProps['node']>): string {
  const parts = node.children.map(child => {
    if (child.type === 'text') return child.value;
    if (child.type === 'element' && child.tagName !== 'ul' && child.tagName !== 'ol' &&
      child.properties.dataInframindCitation === undefined) return taskLabel(child);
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
    // Two claims can cite different ranges in the same passage. The occurrence index identifies
    // which excerpt to open.
    const index = node?.properties.dataInframindCitationIndex;
    const citation = typeof index === 'number' ? citations?.[index] : undefined;
    const source = sources?.find(item => item.id === id);
    if (source && select) return <CitationChip source={source} citation={citation} select={select}
      repeat={Boolean(node?.properties.dataInframindCitationRepeat)}/>;
    return href && /^https?:\/\//i.test(href)
      ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
      : <>{children}</>;
  },
  table: ({ children }) => <div className="rich-table-scroll" role="region" aria-label="Comparison table" tabIndex={0}>
    <table>{children}</table>
  </div>,
  img: ({ alt }) => alt ? <span>{alt}</span> : null,
  // CSS counters draw the step numbers, so they need the first number of a list that continues.
  ol: ({ node: _node, children, start, ...props }) => <ol {...props} start={start}
    style={start != null && start !== 1 ? { '--first-step': start - 1 } as CSSProperties : undefined}>{children}</ol>,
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

export async function structuredMarkdown(turn: Turn, nested = false) {
  const mod = await import('./rich-text-export');
  return mod.structuredMarkdown(turn, nested);
}

export function AnswerCopy({ turn, structured }: { turn: Turn; structured: boolean }) {
  return <CopyButton kind="answer" text={() => structured ? structuredMarkdown(turn) : answerMarkdown(turn)} />;
}

export function AnswerDownload({ turn, structured }: { turn: Turn; structured: boolean }) {
  return <DownloadButton name={turn.question} text={async () => {
    const text = structured ? await structuredMarkdown(turn) : answerMarkdown(turn);
    // Notion names an imported page after its first heading.
    return (/^# /.test(text) ? text : `# ${turn.question.replace(/\s+/g, ' ').trim()}\n\n${text}`) + '\n';
  }}/>;
}

interface RichTextProps {
  structured?: boolean;
  question?: string;
  text: string;
  sources?: Evidence[];
  citations?: Citation[];
  select?: SelectCitation;
  variant?: 'answer' | 'document' | 'evidence' | 'tool';
  onToggleTask?: (line: number, checked: boolean) => void;
}

const emptyPlugins: PluggableList = [];
const mathRemarkPlugin: PluggableList[number] = [remarkMath, { singleDollarTextMath: false }];

export function RichText({ structured, question = '', text, sources, citations, select, variant = 'answer', onToggleTask }: RichTextProps) {
  // A draft preview uses original line numbers so checkbox edits target the right task.
  const activeCitations = select ? citations : undefined;
  const prepared = useMemo(() => prepareCitationText(text, activeCitations), [text, activeCitations]);
  const markdown = useMemo(() => variant === 'answer' ? answerText(prepared.text) :
    variant === 'evidence' ? restoreLegacyFormatting(prepared.text) : text, [variant, text, prepared.text]);
  const needsMath = markdown.includes('$$');
  const [katex, setKatex] = useState<KatexPlugin | null>(() => cachedKatex);

  useEffect(() => {
    if (!needsMath || katex) return;
    let active = true;
    void loadKatex().then(plugin => {
      if (active) setKatex(() => plugin);
    }).catch(() => { /* Keep the readable formula and allow a later mount to retry. */ });
    return () => { active = false; };
  }, [needsMath, katex]);

  const citationValue = useMemo(() => ({ sources, citations, select }), [sources, citations, select]);
  const editorValue = useMemo(
    () => variant === 'document' && onToggleTask ? { lines: text.split(/\r\n?|\n/), toggle: onToggleTask } : undefined,
    [variant, text, onToggleTask],
  );
  const rehypePlugins = useMemo<PluggableList>(
    () => needsMath && katex ? [[katex, { trust: false, maxExpand: 200, maxSize: 10, output: 'mathml' }]] : emptyPlugins,
    [needsMath, katex],
  );
  const hasSelect = Boolean(select);
  const remarkPlugins = useMemo<PluggableList>(() => [
    remarkGfm,
    ...(needsMath ? [mathRemarkPlugin] : []),
    ...(hasSelect ? [() => markCitations(new Set(sources?.map(source => source.id)), prepared.markers)] : []),
    ...(variant === 'answer' ? [() => (tree: Root) => {
      if (structured) structureAnswer(tree, question);
      attachCitations(tree);
      if (structured) {
        joinSteps(tree);
        decorateAnswer(tree, question);
      }
      frameCitedCode(tree);
      labelCitations(tree, sources);
    }] : []),
  ], [needsMath, hasSelect, sources, prepared.markers, structured, question, variant]);

  return <div data-structured={structured} className={`rich-text rich-text--${variant}`}>
    <Citations.Provider value={citationValue}>
      <TaskEditor.Provider value={editorValue}>
        <Markdown skipHtml components={variant === 'answer' ? answerComponents : variant === 'tool' ? publicComponents : components}
          rehypePlugins={rehypePlugins}
          remarkPlugins={remarkPlugins}>
          {markdown}
        </Markdown>
      </TaskEditor.Provider>
    </Citations.Provider>
  </div>;
}
