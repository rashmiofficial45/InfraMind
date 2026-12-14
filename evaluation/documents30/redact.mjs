// Accept only an isolated evaluation stream, never production logs.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const digest = (str) => createHash('sha256').update(str).digest('hex');
const rows = [];
for (const [run, file] of [
  ['public', process.argv[2]],
  ['collection', process.argv[3]],
  ['replay', process.argv[4]],
  ['retry', process.argv[5]],
  ['compare', process.argv[6]],
]) {
  if (!file) continue;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.startsWith('RESULT ')) continue;
    const { answer, samples, citations, error, ...rest } = JSON.parse(line.slice(7));
    rows.push({
      run,
      ...rest,
      error: error?.replace(/"requestId":"[^"]+"/g, '"requestId":"removed"'),
      answerHash: answer && digest(answer),
      citations: citations?.map(({ title, page, marker, quotes }) => ({
        title,
        page,
        marker,
        ranges: quotes.map((text) => ({ length: text.trim().length, sha256: digest(text) })),
      })),
    });
  }
}
console.log(JSON.stringify(rows, null, 2));
