import assert from 'node:assert/strict';
import test from 'node:test';
import { planDocumentQuestion } from './chat-plan.js';
import { exactPassages } from './grounding.js';
import type { Ollama } from './ollama.js';
import type { Passage } from './rag.js';
import { Retrieval } from './retrieval.js';
import { missingMonthTableMessage, periodAnswer } from './table-facts.js';

const SPACE = 'a'.repeat(24);
const WREN = 'b'.repeat(24);
const TERN = 'c'.repeat(24);

function passage(recordId: string, title: string, part: number, text: string, embedding: number[]): Passage {
  return { recordId, kind: 'document', title, part, page: 1, text, passageId: `${recordId}:${part}`, embedding };
}

const corpus = [
  passage(WREN, 'Wren.pdf', 1, '# Wren service\n\nReporting year: 2028.\n\nRelease owner: Ines.', [1, 0]),
  passage(WREN, 'Wren.pdf', 2, '## Monthly metrics\n\n| Metric | September | October |\n| --- | --- | --- |\n| Restarts | 31 | 45 |\n| Pages | 9 | 6 |', [0, 1]),
  passage(TERN, 'Tern.pdf', 1, '# Tern service\n\nReporting year: 2028.\n\nRelease owner: Omar.', [1, 0]),
  passage(TERN, 'Tern.pdf', 2, '## Monthly metrics\n\n| Metric | September | October |\n| --- | --- | --- |\n| Restarts | 12 | 17 |\n| Pages | 3 | 8 |', [0, 1]),
];

// The query vector matches prose only, so the table passage misses the relevance floor.
async function retrieve(question: string, fileId?: string, passages = corpus) {
  const retrieval = new Retrieval({ embed: async (inputs: string[]) => inputs.map(() => [1, 0]) } as unknown as Ollama, 'test');
  const asked: (string[] | undefined)[] = [];
  Object.assign(retrieval, { documents: async (_role: string, _strategy: string, ids?: string[]) => {
    asked.push(ids);
    return passages.filter(item => !ids || ids.includes(item.recordId))
      .map(item => ({ ...item, similarity: undefined }));
  } });
  const sources = await retrieval.retrieve(question, 'guest', 'hybrid', 'all', undefined, undefined, undefined, [], SPACE, fileId);
  return { sources, asked };
}

test('a tagged question sees the same sibling passage as an untagged one', async () => {
  // Only the file name and the year match, so the table alone misses both relevance floors.
  const question = 'How many incidents did Wren resolve in November 2028?';
  const parts = (sources: { recordId: string; part: number }[]) => sources.filter(s => s.recordId === WREN).map(s => s.part).sort();
  const untagged = await retrieve(question);
  assert.deepEqual(parts(untagged.sources), [1, 2]);
  const tagged = await retrieve(question, WREN);
  assert.deepEqual(tagged.asked, [[WREN]], 'the tag stays the only searched file');
  assert.ok(tagged.sources.every(source => source.recordId === WREN));
  assert.deepEqual(parts(tagged.sources), [1, 2]);
  assert.match(missingMonthTableMessage(question, tagged.sources) ?? '', /does not include data for November/);
});

test('a tag identifies the file when the question does not name it or compares two periods', async () => {
  for (const question of ['How many incidents were resolved by the service in November 2028?',
    'Compare service incidents between November and December 2028.']) {
    const { sources } = await retrieve(question, WREN);
    assert.deepEqual(sources.map(source => source.part).sort(), [1, 2], question);
    assert.ok(sources.every(source => source.recordId === WREN));
  }
});

test('sibling completion for a tagged file stays bounded and skips tables a fact question does not need', async () => {
  const fact = await retrieve('Who is the release owner?', WREN);
  assert.ok(fact.sources.every(source => !source.text.includes('| --- |')));
  const long = [1, 2, 3, 4, 5].map(part => passage(WREN, 'Wren.pdf', part, part === 1 ? corpus[0].text : 'Appendix ' + part, part === 1 ? [1, 0] : [0, 1]));
  assert.ok((await retrieve('How many restarts were there in October 2028?', WREN, long)).sources.length <= 4);
});

test('short follow-ups replace one month or one named file in the previous question', () => {
  const ask = (question: string, ...history: string[]) => planDocumentQuestion(question, history, 'auto').resolved;
  const table = 'How many restarts did Wren record in October 2028?';
  assert.equal(ask('What about September?', table), 'How many restarts did Wren record in September 2028?');
  assert.equal(ask('And in September 2027?', table), 'How many restarts did Wren record in September 2027?');
  assert.equal(ask('And Tern?', table), 'How many restarts did Tern record in October 2028?');
  assert.equal(ask('How about for Tern?', 'Who owns releases at Wren?'), 'Who owns releases at Tern?');
  assert.equal(ask('How many pages did it record in October 2028?', table), 'How many pages did Wren record in October 2028?');
  // A second follow-up builds on the first.
  assert.equal(ask('And September?', table, 'What about Tern?'), 'How many restarts did Tern record in September 2028?');
  // The resolved question reaches the exact routes.
  const sources = corpus.map(({ embedding: _embedding, ...item }, i) => ({ ...item, id: i + 1, keyword: 1, semantic: 1, score: 1 }));
  assert.match(periodAnswer(ask('And Tern?', table), sources)?.text ?? '', /\*\*17\*\*/);
  assert.equal(exactPassages(ask('What about Tern?', 'Who owns releases at Wren?'), sources)?.[0].text, 'Release owner: Omar.');
});

test('a follow-up is left alone when the replaced slot is not certain', () => {
  const ask = (question: string, ...history: string[]) => planDocumentQuestion(question, history, 'auto').resolved;
  const table = 'How many restarts did Wren record in October 2028?';
  for (const [question, previous] of [
    ['What about DNS?', 'How do I investigate HTTP 502?'],
    ['Tern?', table],
    ['And Why?', table],
    ['What about Tern?', 'Compare the release owners of Wren and Heron.'],
    ['What about September?', 'How many more restarts did Wren record in October than August?'],
    ['What about September?', 'Who owns releases at Wren?'],
    ['What about Tern?', 'What is the retry limit?'],
    ['What about Tern?', 'Who owns Wren? When does it deploy?'],
    ['How many pages did it record in October?', 'Compare Wren and Tern.'],
  ]) assert.equal(ask(question, previous), question, question + ' after ' + previous);
});
