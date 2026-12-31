export const demoQuestions = [
  { label: 'Resolver cache', mode: 'private', question: 'How do I check the Cobalt resolver cache?' },
  { label: 'Region owners', mode: 'private', question: 'Compare Harbor east ownership with Harbor west ownership.' },
  { label: 'Maintenance', mode: 'private', question: 'Which Harbor region has the longer maintenance window, and by how many minutes?' },
  { label: 'Deploy schedule', mode: 'private', question: 'Who owns Harbor east and when does it deploy?' },
  { label: 'Pool comparison', mode: 'private', question: 'What about the other one?', history: [
    'Compare the Fern database connection pool size with the Pine database connection pool size.',
    'What is the Pine database connection pool size?',
  ] },
  { label: 'West owner', mode: 'private', question: 'Who owns Harbor west?' },
  { label: 'Pool size', mode: 'private', question: 'What is the Pine database connection pool size?' },
  { label: 'East owner', mode: 'private', question: 'Who owns Harbor east?' },
  { label: 'Clarification', mode: 'private', question: 'Is it broken?' },
] as const;

// Keep request IDs stable when changing which question visitors see first.
export const comparisonDemoIndex = 2;
