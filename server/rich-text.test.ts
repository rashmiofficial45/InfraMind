import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RichText } from '../client/src/rich-text.js';
import type { Evidence } from '../shared/contracts.js';

const source: Evidence = {
  id: 1, recordId: 'example', kind: 'document', title: 'DNS guide', part: 32,
  text: '', score: 1, keyword: 1, semantic: 1,
};

test('a saved flattened reference list renders labeled links and a distinct evidence button', () => {
  const html = renderToStaticMarkup(createElement(RichText, {
    text: 'Set up a custom domain](https://example.test/setup) - [CNAME records](https://example.test/cname) [1]',
    sources: [source], select: () => undefined,
  }));
  assert.match(html, /<ul>\s*<li><a[^>]*>Set up a custom domain<\/a><\/li>/);
  assert.match(html, /<li><a[^>]*>CNAME records<\/a>\u00a0<button[^>]*aria-label="Source 1: DNS guide"/);
});

test('standard Markdown keeps headings, ordered lists, and inline code', () => {
  const html = renderToStaticMarkup(createElement(RichText, { text: '## DNS\n\n1. Open **Settings**.\n2. Run `dig`.' }));
  assert.match(html, /<h2>DNS<\/h2>/);
  assert.match(html, /<ol>/);
  assert.match(html, /<strong>Settings<\/strong>/);
  assert.match(html, /<code>dig<\/code>/);
});

test('runbook headings and checklists render in previews, answers and evidence', () => {
  const text = '# DNS recovery\n## Lab workspace\n\n### Verification\n\n- [ ] Check the **alias**\n- [x] Record the expected target\n\n> Confirm the result with a second resolver.';
  for (const variant of ['document', 'answer', 'evidence'] as const) {
    const html = renderToStaticMarkup(createElement(RichText, { text, variant, onToggleTask() {} }));
    assert.match(html, /<h1>DNS recovery<\/h1>[\s\S]*<h2>Lab workspace<\/h2>[\s\S]*<h3>Verification<\/h3>/);
    assert.match(html, /class="contains-task-list"/);
    assert.match(html, /aria-label="Check the alias"/);
    assert.match(html, /aria-label="Record the expected target"[^>]*\bchecked=""/);
    assert.equal(/\bdisabled=""/.test(html), variant !== 'document');
    assert.match(html, /<blockquote>/);
  }
});

test('a saved comparison split at a question mark renders complete rows and a single evidence button', () => {
  const answer = '### A vs CNAME | Feature | A | CNAME | | --- | --- | --- | | Maps to | IPv4 address | Another hostname | | Example name | `@` | `www` | | Typical purpose | Root domain or server with a stable IP | Subdomain or managed cloud service | | Can be used at zone apex? [1]\n\n| Yes | Not as a conventional CNAME | | If destination [1]';
  const html = renderToStaticMarkup(createElement(RichText, { text: answer, sources: [source], select() {} }));
  assert.match(html, /<h3>A vs CNAME<\/h3>/);
  assert.match(html, /<th>Feature<\/th>/);
  assert.match(html, /<td>Can be used at zone apex\?<\/td>\s*<td>Yes<\/td>\s*<td>Not as a conventional CNAME<\/td>/);
  assert.doesNotMatch(html, /If destination/);
  assert.equal((html.match(/aria-label="Source 1: DNS guide"/g) ?? []).length, 1);
});

test('a standard Markdown table renders without reconstruction', () => {
  const html = renderToStaticMarkup(createElement(RichText, { text: '| Feature | Value |\n| --- | --- |\n| TTL | 300 |' }));
  assert.match(html, /<table>/);
  assert.match(html, /<td>300<\/td>/);
});

test('legacy formatting recovery preserves valid native links and literal fenced code', () => {
  const text = '[DNS reference](https://example.test/dns) - [TLS reference](https://example.test/tls)\n\n```text\n| a | b | | --- | --- | | x | y |\n```';
  const html = renderToStaticMarkup(createElement(RichText, { text, variant: 'evidence' }));
  assert.match(html, /<p><a[^>]*>DNS reference<\/a> - <a[^>]*>TLS reference<\/a><\/p>/);
  assert.match(html, /<code[^>]*>\| a \| b \| \| --- \| --- \| \| x \| y \|\n<\/code>/);
});

test('the saved DNS guide renders complete blocks, marks a partial table, and groups matching citations', () => {
  const text = [
    '# 🌐 DNS, Domains & Deployment — Complete Practical Guide > A beginner-to-developer reference for connecting web apps to a custom domain. ## 📌 1. The short answer **DNS connects hostnames to infrastructure.** You do **not** need to change DNS every time you deploy. --- ## 🧾 2. My actual setup | Item | Configuration | | --- | --- | | Registered domain | `portfolio.example.test` | | Registrar | Example registrar | | DNS provider | Example registrar |',
    '[1]',
    '| `api` | `203.0.113.10` | | CNAME | `docs` | `docs-host.example.com` | The example.com hostnames are for documentation. Each service must accept its custom hostname. ### Case C — Redeploying my portfolio ```text Git push → Build and deployment → Existing domain serves the new release ``` This is the typical flow. DNS stays unchanged because the hostname is assigned to the same project. ### Case D — Connecting external',
    '[2]',
    'Adding a domain inside a hosting platform associates it with a project. [3]',
    'It does not automatically change a DNS zone managed by your registrar. [3]',
  ].join('\n\n');
  const html = renderToStaticMarkup(createElement(RichText, {
    text, sources: [source, { ...source, id: 2 }, { ...source, id: 3 }], select() {},
  }));
  assert.match(html, /<h1>🌐 DNS, Domains &amp; Deployment — Complete Practical Guide<\/h1>/);
  assert.match(html, /<blockquote>\s*<p>A beginner-to-developer reference/);
  assert.match(html, /<h2>📌 1\. The short answer<\/h2>\s*<p><strong>DNS connects hostnames to infrastructure\.<\/strong>/);
  assert.match(html, /<h2>🧾 2\. My actual setup<\/h2>[\s\S]*<td>Registered domain<\/td>/);
  assert.match(html, /<li>CNAME · <code>docs<\/code> · <code>docs-host\.example\.com<\/code><\/li>/);
  assert.match(html, /<h3>Case C — Redeploying my portfolio<\/h3>\s*<div class="code-frame"><div class="code-toolbar">.*?aria-label="Copy code".*?<\/div><pre><code[^>]*>Git push → Build/);
  assert.doesNotMatch(html, /Case D — Connecting external|203\.0\.113\.10/);
  assert.equal((html.match(/aria-label="Source \d: DNS guide"/g) ?? []).length, 3);
});

test('legacy recovery keeps valid literal heading characters and native empty table cells', () => {
  const text = '# DNS > TLS\n\n## Markdown ### literals\n\nUse `## marker` in Markdown. A delimiter can make inline code: ``` a literal ``` in prose.\n\n| Name | Data |\n| --- | --- |\n| A | |';
  const html = renderToStaticMarkup(createElement(RichText, { text, variant: 'evidence' }));
  assert.match(html, /<h1>DNS &gt; TLS<\/h1>/);
  assert.match(html, /<h2>Markdown ### literals<\/h2>/);
  assert.match(html, /<code>## marker<\/code>/);
  assert.match(html, /<code>a literal<\/code> in prose/);
  assert.match(html, /<td>A<\/td>\s*<td><\/td>/);
  assert.doesNotMatch(html, /mid-table|<pre>/);
});

test('a partial row cannot hide a later complete table in legacy evidence', () => {
  const text = 'missing the first columns | | Alert | `ops.example.test` | ### Setup examples ```text Deploy ``` ### More examples | Type | Name | Target | | --- | --- | --- | | CNAME | `docs` | `docs-host.example.com` | | A | `api`';
  const html = renderToStaticMarkup(createElement(RichText, { text, variant: 'evidence' }));
  assert.match(html, /<th>Type<\/th>\s*<th>Name<\/th>\s*<th>Target<\/th>/);
  assert.match(html, /<td>CNAME<\/td>\s*<td><code>docs<\/code><\/td>/);
  assert.match(html, /<li>Alert · <code>ops\.example\.test<\/code><\/li>/);
  assert.match(html, /The source excerpt ends mid-row\./);
  assert.doesNotMatch(html, /\| A \|/);
});
