// The server validates these IDs. Change labels in styleNames to keep existing requests valid.
export const answerStyles = [
  'auto', 'steps', 'detailed', 'direct', 'brief', 'paragraphs',
  'checklist', 'bullets', 'numbered', 'outline', 'table', 'quotes', 'sources', 'code',
] as const;
export type AnswerStyle = typeof answerStyles[number];

export const styleNames: Record<AnswerStyle, string> = {
  auto: 'Auto style', steps: 'Step by step', detailed: 'Detailed',
  direct: 'Direct', checklist: 'Checklist', bullets: 'Bullet points',
  brief: 'Briefing', paragraphs: 'Paragraphs', numbered: 'Numbered list', outline: 'Outline',
  table: 'Table', quotes: 'Quotes', sources: 'By source', code: 'Code first',
};

export const styleGroups = [
  { name: 'Responses', options: ['auto', 'steps', 'direct', 'detailed', 'brief', 'paragraphs'] },
  { name: 'Lists', options: ['checklist', 'bullets', 'numbered', 'outline'] },
  { name: 'Reference', options: ['table', 'quotes', 'sources', 'code'] },
] as const satisfies readonly { name: string; options: readonly AnswerStyle[] }[];
