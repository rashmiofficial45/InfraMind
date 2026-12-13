import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { createInterface } from 'node:readline';

const origin = new URL(process.env.INFRAMIND_REPLAY_ORIGIN ?? 'http://127.0.0.1:3001');
assert(['localhost', '127.0.0.1'].includes(origin.hostname) && !origin.username && !origin.password,
  'Replay expects an isolated loopback instance with working model access.');
const email = process.env.INFRAMIND_REPLAY_EMAIL;
const password = process.env.INFRAMIND_REPLAY_PASSWORD;
assert(email && password, 'Set the disposable account credentials in environment variables.');
const suite = process.env.INFRAMIND_REPLAY_SUITE ?? 'original';
assert(['original', 'unseen', 'research', 'refinement', 'adaptive', 'generalization', 'transfer'].includes(suite));
const dataset = new URL(suite === 'original' ? './' : '../' + suite + '/', import.meta.url);
const cases = JSON.parse(await readFile(new URL('./cases.json', dataset), 'utf8'));
const files = new URL(['generalization','transfer'].includes(suite) ? '../adaptive/fixtures/' : './fixtures/', dataset);
const chatIds = new Set();
let cookie;
let spaceId;

async function request(path, method = 'GET', body, retryStats) {
  const headers = cookie ? { cookie } : {};
  if (body && !(body instanceof FormData)) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(body);
  }
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(new URL('/api' + path, origin), {
      method, body, headers, redirect: 'error', signal: AbortSignal.timeout(300_000),
    });
    if (response.status !== 429 || attempt === 2) return response;
    const seconds = Number(response.headers.get('retry-after'));
    await response.body?.cancel();
    const start = performance.now();
    await delay((Number.isFinite(seconds) && seconds > 0 ? seconds + 1 : 61) * 1000);
    if (retryStats) {
      retryStats.retries++;
      retryStats.retryMs += performance.now() - start;
    }
  }
}
async function json(path, method, payload) {
  const response = await request(path, method, payload);
  assert(response.ok, method + ' ' + path + ' returned ' + response.status);
  return response.json();
}
const uploads = [];
try {
  const login = await request('/auth/login', 'POST', { email, password });
  assert(login.ok, 'Sign-in failed for the disposable account.');
  cookie = login.headers.get('set-cookie')?.split(';')[0];
  assert(cookie);
  spaceId = (await json('/spaces', 'POST', { name: 'Complex replay ' + randomUUID().slice(0, 8) }))._id;
  assert(spaceId);
  for (const name of (await readdir(files)).sort()) {
    const form = new FormData();
    form.set('file', new Blob([await readFile(new URL(name, files))], {
      type: name.endsWith('.pdf') ? 'application/pdf' : 'text/plain',
    }), name);
    const file = await json('/spaces/' + spaceId + '/files', 'POST', form);
    assert(file._id);
    uploads.push(file._id);
  }

  const conversations = {};
  for (const test of cases) {
    if (process.env.INFRAMIND_CONTROLLED === '1' && process.env.INFRAMIND_SMOKE_ID && test.id !== process.env.INFRAMIND_SMOKE_ID) continue;
    if ((suite === 'research' || suite === 'adaptive') && process.env.INFRAMIND_REPLAY_SPLIT && test.split !== process.env.INFRAMIND_REPLAY_SPLIT) continue;
    const started = performance.now();
    const retryStats = {retries: 0, retryMs: 0};
    const group = test.group ?? test.id[0];
    const { question, mode, style } = test;
    const response = await request('/chat', 'POST', {
      question, mode, style, spaceId, conversationId: conversations[group],
    }, retryStats);
    let done, error, firstTextMs, firstEventMs, verifiedMs, streamed = '';
    if (response.ok && response.body) {
      const input = createInterface({ input: Readable.fromWeb(response.body), crlfDelay: Infinity });
      for await (const line of input) {
        if (!line.startsWith('data: ')) continue;
        const event = JSON.parse(line.slice(6));
        firstEventMs ??= performance.now()-started;
        if (event.type === 'citations' && (event.citations?.length || event.tool?.links?.length)) verifiedMs ??= performance.now()-started;
        if (event.type === 'token') streamed += event.text;
        if (event.type === 'token') firstTextMs ??= performance.now() - started;
        if (event.type === 'done') done = event;
        if (event.type === 'error') error = event.code ?? 'STREAM_ERROR';
      }
    } else await response.body?.cancel();
    if (done?.conversationId) {
      conversations[group] = done.conversationId;
      chatIds.add(done.conversationId);
    }
    const validCitationRanges = (done?.citations ?? []).every(citation => {
      const source = done.sources.find(item => item.id === citation.sourceId);
      return source && done.answer.slice(citation.at).startsWith('[' + source.id + ']')
        && citation.ranges.length > 0 && citation.ranges.every(range =>
          range.start >= 0 && range.end > range.start && range.end <= source.text.length);
    });
    console.log(JSON.stringify({ controlled: process.env.INFRAMIND_CONTROLLED === '1', id: test.id, status: response.status, error, firstTextMs, firstEventMs, verifiedMs, streamMatches: done?.answer === streamed,
      validCitationRanges, citationCount: done?.citations?.length, ...retryStats,
      ...(done ? { quotes: done?.citations?.map(c => {
        const source = done.sources.find(s => s.id === c.sourceId);
        return c.ranges.map(r=>source?.text.slice(r.start,r.end));
      }) } : {}), elapsedMs: performance.now() - started, answer: done?.answer,
      sources: done?.sources?.map(({ title, page }) => ({ title, page })),
      tool: done?.tool, execution: done?.execution, state: done?.state ?? 'failed' }));
  }
} finally {
  const remove = async path => {
    const response = await request(path, 'DELETE');
    if (!response.ok && response.status !== 404) console.error('Replay fixture cleanup returned ' + response.status + ' for ' + path);
    await response.body?.cancel();
  };
  if (spaceId) {
    for (const id of chatIds) await remove('/conversations/' + id);
    for (const id of uploads) await remove('/spaces/' + spaceId + '/files/' + id);
    await remove('/spaces/' + spaceId);
  }
}
