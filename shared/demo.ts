export const demoQuestions = [
  { mode: 'private', question: 'How do I check the Cobalt resolver cache?' },
  { mode: 'private', question: 'Compare Harbor east ownership with Harbor west ownership.' },
  { mode: 'private', question: 'Which Harbor region has the longer maintenance window, and by how many minutes?' },
  { mode: 'private', question: 'Who owns Harbor east and when does it deploy?' },
  { mode: 'private', question: 'What about the other one?', history: [
    'Compare the Fern database connection pool size with the Pine database connection pool size.',
    'What is the Pine database connection pool size?',
  ] },
  { mode: 'private', question: 'Who owns Harbor west?' },
  { mode: 'private', question: 'What is the Pine database connection pool size?' },
  { mode: 'private', question: 'Who owns Harbor east?' },
  { mode: 'private', question: 'Is it broken?' },
] as const;
