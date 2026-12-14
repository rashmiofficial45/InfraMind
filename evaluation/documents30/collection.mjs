import { readFileSync, existsSync } from 'node:fs';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApp } from '../dist-server/server/app.js';
import { bootstrapAdmin } from '../dist-server/server/auth.js';
import { readConfig } from '../dist-server/server/config.js';
import { SpaceChunk, SpaceFile } from '../dist-server/server/models.js';
const controlsOnly = process.argv.includes('--controls-only');
const base = process.env.OLLAMA_URL;
if (base !== 'http://inframind-ollama-1:11434' || process.platform !== 'linux')
  throw Error('Oracle staging only');
const config = readConfig({ OLLAMA_URL: base, KEEP_ALIVE: '30m' });
const log = (x) => console.log('RESULT ' + JSON.stringify(x));
await mongoose.connect('mongodb://127.0.0.1:27930/' + (controlsOnly ? 'im30_controls' : 'im30_bulk'), {
  serverSelectionTimeoutMS: 5000,
});
const email = 'testing@inframind.example',
  password = randomUUID();
await bootstrapAdmin({ INFRAMIND_ADMIN_EMAIL: email, INFRAMIND_ADMIN_PASSWORD: password });
const server = createApp(config).listen(0, '127.0.0.1');
await once(server, 'listening');
let cookie = '';
async function post(path, data) {
  const form = data instanceof FormData;
  const r = await fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
    method: 'POST',
    body: form ? data : JSON.stringify(data),
    headers: {
      cookie,
      ...(controlsOnly && form && { Accept: 'application/x-ndjson' }),
      ...(!form && { 'Content-Type': 'application/json' }),
    },
    signal: AbortSignal.timeout(1800000),
  });
  if (r.status === 429) {
    await r.text();
    await sleep(61000);
    return post(path, data);
  }
  if (!r.ok) throw Error(r.status + ' ' + (await r.text()).slice(0, 140));
  if (path === 'auth/login') cookie = r.headers.get('set-cookie').split(';')[0];
  if (r.headers.get('content-type')?.includes('application/x-ndjson')) {
    const events = (await r.text())
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    if (events.at(-1).type !== 'done') throw Error('Stream interrupted');
    log({ type: 'progress', events: events.filter((e) => e.type === 'progress').map((e) => e.completed) });
    return events.at(-1).record;
  }
  if (path !== 'chat') return r.json();
  const stream = await r.text();
  const frames = stream
    .split('\n')
    .filter((l) => l.startsWith('data: '))
    .map((l) => JSON.parse(l.slice(6)));
  const last = frames.at(-1);
  if (last?.type !== 'done') throw Error('stream ' + last?.type);
  const sources = frames.find((x) => x.type === 'sources')?.sources ?? [];
  return {
    answer: last.answer,
    state: last.state,
    conversationId: last.conversationId,
    streamOK:
      frames
        .filter((x) => x.type === 'token')
        .map((x) => x.text)
        .join('') === last.answer,
    retrieved: sources.map((s) => s.title),
    model: last.execution?.model,
    citations: last.citations.map((c) => {
      const s = last.sources.find((x) => x.id === c.sourceId);
      return {
        title: s?.title,
        page: s?.page,
        section: s?.section,
        marker: last.answer.slice(c.at).startsWith('[' + c.sourceId + ']'),
        quotes: c.ranges.map((r) => s.text.slice(r.start, r.end)),
      };
    }),
  };
}
try {
  await post('auth/login', { email, password });
  const { readdirSync } = await import('node:fs');
  const { benchmarkPdf } = await import('./benchmark-fixtures.mjs');
  const spaceId = (await post('spaces', { name: 'Scale' }))._id;
  const names = readdirSync('/pdf')
    .filter((n) => /^monetary\d+a1.pdf$/.test(n))
    .sort();
  let count = 0;
  async function upload(name, data, scope = spaceId) {
    const body = new FormData();
    body.set(
      'file',
      new Blob([data], { type: name.endsWith('.pdf') ? 'application/pdf' : 'text/markdown' }),
      name,
    );
    return post('spaces/' + scope + '/files', body);
  }
  const fixture = (n) =>
    Buffer.from(
      benchmarkPdf(1)
        .toString()
        .replaceAll('Facility 1 ', 'Site ' + String(n).padStart(5, '0') + ' ')
        .replace('facility 1 ', 'Hub  ' + String(n).padStart(5, '0') + ' ')
        .replace('21 days', String(20 + (n % 70)) + ' days'),
    );
  if (!controlsOnly) {
    // Preserve PDF stream lengths and cross-reference offsets.
    for (let i = 1; i <= 120 && count < 100; i++) {
      const real = i % 2 === 0 && names.length;
      const name = real ? names.shift() : 'audit-' + i + '.pdf';
      const data = real ? readFileSync('/pdf/' + name) : fixture(i);
      const start = Date.now();
      try {
        const x = await upload(name, data);
        count++;
        log({
          type: 'file',
          count,
          name,
          ms: Date.now() - start,
          parts: x.parts,
          pages: x.pages,
          bytes: data.length,
        });
      } catch (e) {
        log({ type: 'error', name, error: e.message });
        if (i - count > 3) break;
        continue;
      }
      if ([10, 50, 100].includes(count)) {
        log({
          type: 'scale',
          count,
          size: (await mongoose.connection.db.stats()).dataSize,
          rss: process.memoryUsage().rss,
        });
        for (const query of [
          'What is the audit interval for Hub 00007?',
          'What target range for the federal funds rate was announced January 27, 2021?',
        ]) {
          await Promise.all(
            ['keyword', 'semantic', 'hybrid'].map(async (strategy) => {
              const start = Date.now();
              try {
                const x = await post('retrieve', { query, spaceId, strategy });
                log({
                  type: 'search',
                  count,
                  query,
                  strategy,
                  ms: Date.now() - start,
                  files: x.sources.map((s) => s.title),
                });
              } catch (e) {
                log({ type: 'search', count, query, strategy, error: e.message });
              }
            }),
          );
        }
      }
    }
    try {
      const dup = await upload('copy.pdf', fixture(1));
      log({ type: 'duplicate', after: await SpaceFile.countDocuments({ spaceId }), parts: dup.parts });
    } catch (e) {
      log({ type: 'duplicate', error: e.message });
    }
  }
  const controls = (await post('spaces', { name: 'Controls' }))._id;
  for (const [name, data] of [
    [
      'accounts.md',
      '# Annual results\n\n| Item | 2022 | 2023 |\n| --- | --- | --- |\n| Revenue | $1,000 | $1,250 |\n| Margin | 18% | 21% |',
    ],
    ['north.md', 'The approved fiscal budget for Cedar is $850.'],
    ['south.md', 'The approved fiscal budget for Cedar is $780.'],
  ]) {
    await upload(name, data, controls);
  }
  for (const question of [
    'What is the growth rate of Revenue from 2022 to 2023?',
    'What is the change in Margin in percentage points from 2022 to 2023?',
    'What is the growth rate of Revenue from 2023 to 2024?',
    'Do both documents agree about the approved fiscal budget for Cedar?',
  ]) {
    const start = Date.now();
    try {
      const { conversationId, ...result } = await post('chat', {
        question,
        spaceId: controls,
        mode: 'private',
      });
      log({ type: 'control', question, ...result, ms: Date.now() - start });
    } catch (e) {
      log({ type: 'control', question, error: e.message });
    }
  }
  {
    const start = Date.now();
    try {
      const x = await upload('long.pdf', benchmarkPdf(150), controls);
      log({ type: 'long', pages: x.pages, parts: x.parts, ms: Date.now() - start, missed: x.unindexedPages });
      const t = Date.now();
      const { conversationId, ...result } = await post('chat', {
        spaceId: controls,
        fileId: x._id,
        mode: 'private',
        question: 'What is the facility 143 audit interval?',
      });
      log({ type: 'longCase', ...result, ms: Date.now() - t });
    } catch (e) {
      log({ type: 'longError', error: e.message });
    }
  }
  log({ type: 'end', count });
} finally {
  server.close();
  await mongoose.disconnect();
}
