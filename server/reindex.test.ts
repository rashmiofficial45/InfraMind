import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as pause } from 'node:timers/promises';
import mongoose from 'mongoose';
import { createApp } from './app.js';
import { bootstrapAdmin } from './auth.js';
import { readConfig } from './config.js';
import { reconcileDocuments } from './knowledge.js';
import { Chunk, Document, Session, User } from './models.js';

const uri = process.env.INFRAMIND_TEST_MONGODB_URI;
const password = 'synthetic-reindex-test-password';

function twoPagePdf() {
  const contents = ['First page index metadata.', 'The resolver cache refreshes every 28 seconds.'];
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [4 0 R 6 0 R] /Count 2 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...contents.flatMap((text, index) => {
      const code = `BT /F1 11 Tf 52 740 Td (${text}) Tj ET`;
      return [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + index * 2} 0 R >>`,
        `<< /Length ${Buffer.byteLength(code)} >>\nstream\n${code}\nendstream`];
    }),
  ];
  let result = '%PDF-1.4\n';
  // PDF cross-reference entries store byte positions. String lengths diverge from those offsets as
  // soon as a fixture contains multibyte text.
  const offsets = objects.map((value, index) => {
    const offset = Buffer.byteLength(result);
    result += `${index + 1} 0 obj\n${value}\nendobj\n`;
    return offset;
  });
  const xref = Buffer.byteLength(result);
  result += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) result += `${String(offset).padStart(10, '0')} 00000 n \n`;
  return Buffer.from(result + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

test('source retention, duplicate scope and reindex replacement preserve the active index', {
  skip: !uri && 'Set INFRAMIND_TEST_MONGODB_URI to run with disposable MongoDB data.',
}, async t => {
  await mongoose.connect(uri!, {
    dbName: 'inframind_reindex_test_' + randomUUID().replace(/-/g, ''), serverSelectionTimeoutMS: 5000,
  });
  const config = readConfig({});
  const server = createApp(config).listen(0, '127.0.0.1');
  const originalFetch = globalThis.fetch;
  const previousOcrMode = process.env.PDF_OCR_ENABLED;
  // Swap the embedding response between phases while the application and its active index stay
  // alive. This lets a failed rebuild exercise the same read path as a successful one.
  let embed: (input: string[], signal?: AbortSignal | null) => Promise<Response> = async input =>
    Response.json({ embeddings: input.map(() => [1, 0]) });
  try {
    await once(server, 'listening');
    await Promise.all([User.init(), Session.init(), Document.init(), Chunk.init()]);
    await bootstrapAdmin({ INFRAMIND_ADMIN_EMAIL: 'admin@example.test', INFRAMIND_ADMIN_PASSWORD: password });
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    function request(path: string, method = 'GET', data?: object, cookie?: string, signal?: AbortSignal) {
      const isForm = data instanceof FormData;
      return originalFetch(`http://127.0.0.1:${address.port}/api${path}`, {
        method, signal,
        headers: { ...(data && !isForm ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
        body: isForm ? data : data ? JSON.stringify(data) : undefined,
      });
    }
    async function login(email: string) {
      const response = await request('/auth/login', 'POST', { email, password });
      assert.equal(response.status, 200);
      return response.headers.get('set-cookie')!.split(';')[0];
    }
    const admin = await login('admin@example.test');
    assert.equal((await request('/admin/users', 'POST', { email: 'operator@example.test', password, role: 'operator' }, admin)).status, 201);
    const operator = await login('operator@example.test');
    t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith('/api/embed')) return embed(JSON.parse(String(init?.body)).input, init?.signal);
      return originalFetch(url, init);
    });

    const legacy = await Document.create({ title: 'Legacy', parts: 1, status: 'ready', embeddingModel: config.embed });
    await Chunk.create({ documentId: legacy._id, title: legacy.title, part: 1, embeddingModel: config.embed, text: 'An original legacy passage.', embedding: [1, 0] });
    const legacyRow = (await (await request('/documents', 'GET', undefined, admin)).json())[0];
    assert.equal(legacyRow.indexState, 'unavailable');
    const unavailable = await request(`/documents/${legacy._id}/reindex`, 'POST', {}, admin);
    assert.equal(unavailable.status, 409);
    assert.match((await unavailable.json()).error, /Upload/);

    const text = 'The queue heartbeat runs every 90 seconds.';
    const source = { title: 'Queue heartbeat', text };
    const created = await request('/documents', 'POST', source, operator);
    assert.equal(created.status, 201);
    const document = await created.json();
    assert.equal(document.indexState, 'current');
    assert.ok(document.indexVersion > 0);
    assert.equal(document.sourceBytes, undefined);
    assert.equal(document.sourceDigest, undefined);
    const duplicate = await request('/documents', 'POST', { ...source, title: 'Another title' }, operator);
    assert.equal(duplicate.status, 200);
    assert.equal((await duplicate.json())._id, document._id);
    const privateDocument = await request('/documents', 'POST', { ...source, visibility: 'admin' }, admin);
    assert.equal(privateDocument.status, 201);
    const privateRecord = await privateDocument.json();
    assert.notEqual(privateRecord._id, document._id);
    assert.equal((await request(`/documents/${privateRecord._id}/reindex`, 'POST', {}, operator)).status, 404);

    const active = await Document.findById(document._id).lean();
    assert.ok(active?.activeRevision);
    await Document.updateOne({ _id: document._id }, { indexVersion: 0 });
    await Chunk.updateOne({ documentId: document._id, revision: active.activeRevision }, { text: 'The queue heartbeat usually takes 45 seconds.' });
    async function indexedRow() {
      return (await (await request('/documents', 'GET', undefined, operator)).json()).find((item: { _id: string }) => item._id === document._id);
    }
    async function keywordEvidence() {
      const response = await request('/retrieve', 'POST', { query: 'queue heartbeat', strategy: 'keyword', corpus: 'documents' }, operator);
      assert.equal(response.status, 200);
      return (await response.json()).sources.find((item: { recordId: string }) => item.recordId === document._id);
    }
    assert.equal((await indexedRow()).indexState, 'outdated');
    embed = async () => new Response(null, { status: 503 });
    const endpoint = `/documents/${document._id}/reindex`;
    assert.equal((await request(endpoint, 'POST', {}, operator)).status, 503);
    assert.equal((await indexedRow()).indexState, 'failed');
    assert.match((await keywordEvidence()).text, /45 seconds/);
    assert.equal(await Chunk.countDocuments({ documentId: document._id }), 1);

    let unblock!: () => void;
    let started!: () => void;
    const inProgress = new Promise<void>(resolve => { started = resolve; });
    const proceed = new Promise<void>(resolve => { unblock = resolve; });
    embed = async input => { started(); await proceed; return Response.json({ embeddings: input.map(() => [1, 0]) }); };
    const reindex = request(endpoint, 'POST', {}, operator);
    await inProgress;
    try {
      assert.equal((await indexedRow()).indexState, 'reindexing');
      assert.deepEqual((await indexedRow()).indexProgress, { completed: 0, total: 1 });
      assert.match((await keywordEvidence()).text, /45 seconds/);
    } finally { unblock(); }
    assert.equal((await reindex).status, 200);
    assert.equal((await indexedRow()).indexState, 'current');
    const updated = await Document.findById(document._id).lean();
    assert.notEqual(updated?.activeRevision, active.activeRevision);
    assert.equal((await keywordEvidence()).text, text);
    assert.equal(typeof (await keywordEvidence()).passageId, 'string');
    assert.equal(await Chunk.countDocuments({ documentId: document._id }), 1);

    const interrupted = 'interrupted-stage';
    await Document.updateOne({ _id: document._id }, { reindex: { revision: interrupted, completed: 1, total: 1 } });
    await Chunk.create({ documentId: document._id, title: source.title, revision: interrupted, part: 1,
      text: 'Unpublished queue heartbeat chunk.', embedding: [1, 0], embeddingModel: config.embed });
    await reconcileDocuments();
    assert.equal((await indexedRow()).indexState, 'failed');
    assert.equal((await keywordEvidence()).text, text);
    assert.equal(await Chunk.countDocuments({ documentId: document._id }), 1);

    let awaitingEmbedding!: () => void;
    const embeddingStarted = new Promise<void>(resolve => { awaitingEmbedding = resolve; });
    embed = async (_input, signal) => new Promise<Response>((_, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      awaitingEmbedding();
    });
    const cancel = new AbortController();
    const cancelled = assert.rejects(request(endpoint, 'POST', {}, operator, cancel.signal), { name: 'AbortError' });
    await embeddingStarted;
    cancel.abort();
    await cancelled;
    for (let n = 0; n < 100 && (await indexedRow()).indexState === 'reindexing'; n++) await pause(20);
    assert.equal((await indexedRow()).indexState, 'failed');
    assert.equal((await keywordEvidence()).text, text);
    assert.equal(await Chunk.countDocuments({ documentId: document._id }), 1);

    embed = async input => Response.json({ embeddings: input.map(() => [1, 0]) });
    const malformed = new FormData();
    malformed.append('file', new Blob(['Malformed PDF.']), 'malformed.pdf');
    const invalid = await request('/documents', 'POST', malformed, operator);
    assert.equal(invalid.status, 400);
    assert.match((await invalid.json()).error, /PDF header/);

    const originalPdf = twoPagePdf();
    const uploadPdf = new FormData();
    uploadPdf.append('file', new Blob([originalPdf]), 'cache.pdf');
    const pdfResponse = await request('/documents', 'POST', uploadPdf, operator);
    assert.equal(pdfResponse.status, 201);
    const pdf = await pdfResponse.json();
    assert.equal(pdf.pages, 2);
    assert.equal(pdf.parts, 2);
    const storedPdf = (await Document.findById(pdf._id).select('+sourceBytes'))?.sourceBytes;
    assert.ok(storedPdf && originalPdf.equals(storedPdf));
    // Simulate metadata from a PDF with skipped pages that was indexed before OCR was enabled.
    await Document.updateOne({ _id: pdf._id }, { ocrEnabled: false, unindexedPages: [2] });
    process.env.PDF_OCR_ENABLED = '1';
    const incompletePdf = (await (await request('/documents', 'GET', undefined, operator)).json()).find((row: { _id: string }) => row._id === pdf._id);
    assert.equal(incompletePdf.indexState, 'outdated');
    const reindexedPdf = await request(`/documents/${pdf._id}/reindex`, 'POST', {}, operator);
    assert.equal(reindexedPdf.status, 200);
    assert.equal((await reindexedPdf.json()).indexState, 'current');
    const pdfEvidence = await request('/retrieve', 'POST', { query: 'resolver cache refreshes', strategy: 'keyword', corpus: 'documents' }, operator);
    const page = (await pdfEvidence.json()).sources.find((item: { recordId: string }) => item.recordId === pdf._id);
    assert.equal(page.page, 2);
    assert.match(page.text, /28 seconds/);
  } finally {
    if (previousOcrMode === undefined) delete process.env.PDF_OCR_ENABLED;
    else process.env.PDF_OCR_ENABLED = previousOcrMode;
    await new Promise<void>(resolve => server.close(() => resolve()));
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
