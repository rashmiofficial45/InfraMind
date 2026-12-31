import { defaultHandlers, toMarkdown, type Options } from 'mdast-util-to-markdown';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { answerMarkdown } from './answer-actions';
import { attachCitations, citeStepsInline, decorateAnswer, joinSteps } from './answer-polish';
import { structureAnswer } from './structured-answer';
import { answerText, markCitations, prepareCitationText } from './rich-text-helpers';
import type { Turn } from '../../shared/contracts';

const exportParser = unified().use(remarkParse).use(remarkGfm).use(remarkMath, { singleDollarTextMath: false }).freeze();

// Notion accepts headings up to level three. A nested answer sits below its question's heading.
export function structuredMarkdown(turn: Turn, nested = false) {
  const prepared = prepareCitationText(turn.answer, turn.citations);
  const tree = exportParser.parse(answerText(prepared.text));
  markCitations(new Set(turn.sources.map(source => source.id)), prepared.markers)(tree);
  structureAnswer(tree, turn.question);
  attachCitations(tree);
  joinSteps(tree);
  citeStepsInline(tree);
  decorateAnswer(tree, turn.question);
  for (const node of tree.children) {
    if (node.type === 'heading') node.depth = Math.min(3, node.depth + (nested ? 1 : 0)) as typeof node.depth;
  }
  const answer = toMarkdown(tree, {
    extensions: (exportParser.data() as { toMarkdownExtensions: Options[] }).toMarkdownExtensions,
    bullet: '-',
    listItemIndent: 'one',
    handlers: {
      link(node, parent, state, info) {
        const id = node.data?.hProperties?.dataInframindCitation;
        return typeof id === 'number' ? '[' + id + ']' : defaultHandlers.link(node, parent, state, info);
      },
    },
  }).trimEnd();
  return answerMarkdown({ ...turn, answer }, nested ? '### 📚 Sources' : '## 📚 Sources');
}
