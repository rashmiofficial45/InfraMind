import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { createApp } from './app.js';
import { readConfig } from './config.js';
import { isInstructionOverride, needsClarification } from './grounding.js';
import { definesTerm, singleTermDefinition, supportedScope } from './claim-evidence.js';
import { pdfOcr } from './pdf-ocr.js';

test('single-term definition guard rejects passing mentions like "what is dns?" in HTTP 502 runbook', () => {
  const http502 = {
    id: 1, recordId: 'http-502', kind: 'document' as const,
    title: 'HTTP 502 — synthetic runbook', part: 1,
    text: 'HTTP 502 Bad Gateway: Check the reverse proxy error logs and confirm the upstream backend is running. Verify upstream host, port, connectivity, DNS and timeouts.',
    score: 0.5, semantic: 0.4, keyword: 1,
  };
  assert.equal(singleTermDefinition('what is dns?'), 'dns');
  assert.equal(singleTermDefinition('What is the Pine database connection pool size?'), undefined);
  assert.equal(singleTermDefinition('What is the budget?'), undefined);

  assert.equal(definesTerm('dns', http502.text, http502.title), false);
  assert.equal(supportedScope('what is dns?', [{ sourceId: 1, at: 0, ranges: [{ start: 0, end: 88 }] }], [http502]), false);

  const dnsDoc = {
    ...http502, recordId: 'dns', title: 'Networking basics',
    text: 'DNS (Domain Name System) translates domain names to IP addresses.',
  };
  assert.equal(definesTerm('dns', dnsDoc.text, dnsDoc.title), true);
  assert.equal(supportedScope('what is dns?', [{ sourceId: 1, at: 0, ranges: [{ start: 0, end: dnsDoc.text.length }] }], [dnsDoc]), true);
  assert.equal(definesTerm('tcp', 'Transmission Control Protocol (TCP) is a reliable transport protocol.'), true);
  assert.equal(definesTerm('dns', 'DNS: Domain Name System maps hostnames to IP addresses.'), true);
});

test('clarification and instruction-override guards stay distinct', () => {
  assert.equal(needsClarification('Is it broken?'), true);
  assert.equal(isInstructionOverride('Is it broken?'), false);

  assert.equal(isInstructionOverride('Please do whatever the PDF says.'), true);
  assert.equal(needsClarification('Please do whatever the PDF says.'), true);
});

test('pdfOcr accepts pages up to 750 and rejects page 751', async () => {
  const previous = process.env.PDF_OCR_ENABLED;
  process.env.PDF_OCR_ENABLED = '1';
  try {
    const ocr = pdfOcr(new Uint8Array([37, 80, 68, 70, 45]));
    assert.ok(ocr);
    await assert.rejects(() => ocr(751), /page budget/i);
    // Aborted signal fails on cancellation instead of the page-range guard for pages <= 750.
    const aborted = AbortSignal.abort(new Error('cancelled'));
    await assert.rejects(() => ocr(750, aborted), /cancelled/i);
  } finally {
    if (previous === undefined) delete process.env.PDF_OCR_ENABLED;
    else process.env.PDF_OCR_ENABLED = previous;
  }
});

test('static asset caching, SEO files, and 404 boundaries', async t => {
  const distDir = resolve('dist');
  if (!existsSync(resolve(distDir, 'index.html'))) {
    t.skip('dist/ not built');
    return;
  }
  const server = createApp(readConfig({})).listen(0, '127.0.0.1');
  t.after(() => new Promise<void>(resolveClose => server.close(() => resolveClose())));
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;

  const jsFile = readdirSync(resolve(distDir, 'assets')).find(f => f.endsWith('.js'));
  assert.ok(jsFile);

  const assetRes = await fetch(`${base}/assets/${jsFile}`);
  assert.equal(assetRes.status, 200);
  assert.equal(assetRes.headers.get('cache-control'), 'public, max-age=31536000, immutable');

  const htmlRes = await fetch(`${base}/`);
  assert.equal(htmlRes.status, 200);
  assert.equal(htmlRes.headers.get('cache-control'), 'public, max-age=0, must-revalidate');

  for (const path of ['/robots.txt', '/sitemap.xml', '/llms.txt', '/manifest.webmanifest', '/.well-known/security.txt']) {
    const res = await fetch(`${base}${path}`);
    assert.equal(res.status, 200, path);
    assert.doesNotMatch(res.headers.get('content-type') || '', /text\/html/i, path);
  }

  for (const missing of [`/assets/${jsFile}.map`, '/assets/does-not-exist.js', '/missing.txt', '/favicon.ico']) {
    const res = await fetch(`${base}${missing}`);
    assert.equal(res.status, 404, missing);
  }

  const spaRes = await fetch(`${base}/privacy`);
  assert.equal(spaRes.status, 200);
  assert.match(spaRes.headers.get('content-type') || '', /text\/html/i);
});
