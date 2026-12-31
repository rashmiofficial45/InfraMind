import { createServer } from 'node:http';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright';

const distDir = resolve(process.env.BENCH_DIST || 'dist');
const localChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const chromePath = process.env.INFRAMIND_BROWSER_EXECUTABLE || (existsSync(localChrome) ? localChrome : undefined);
if (chromePath && /ardia(?:\.app)?$/i.test(chromePath)) throw new Error('Use Chrome or Chromium for isolated tests.');
const phaseLabel = process.env.BENCH_LABEL || 'local-build';

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml',
};

function startStaticServer() {
  return new Promise(resolveServer => {
    const server = createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      if (urlPath.startsWith('/api/')) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end('{}');
        return;
      }
      let filePath = join(distDir, urlPath === '/' ? 'index.html' : urlPath);
      if (!filePath.startsWith(distDir + '/')) return res.writeHead(403).end();
      if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
        filePath = join(distDir, 'index.html');
      }
      const data = readFileSync(filePath);
      const ext = extname(filePath);
      const headers = { 'Content-Type': mimeTypes[ext] || 'application/octet-stream' };
      if (urlPath.startsWith('/assets/') && ['.js', '.css', '.woff2', '.woff'].includes(ext)) {
        headers['Cache-Control'] = 'public, max-age=31536000, immutable';
      } else if (ext === '.html') {
        headers['Cache-Control'] = 'public, max-age=0, must-revalidate';
      }
      // Serve gzip for realistic compressed transfer measurement when client accepts gzip.
      if (/\bgzip\b/.test(req.headers['accept-encoding'] || '') && ['.html', '.js', '.css', '.svg', '.json'].includes(ext)) {
        const gz = gzipSync(data, { level: 9 });
        headers['Content-Encoding'] = 'gzip';
        res.writeHead(200, headers);
        res.end(gz);
        return;
      }
      res.writeHead(200, headers);
      res.end(data);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolveServer({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function collectBundleInventory() {
  const assetsDir = join(distDir, 'assets');
  const files = readdirSync(assetsDir).filter(f => /\.(?:m?js|css)$/.test(f));
  let totalRaw = 0;
  let totalGz = 0;
  const items = files.map(name => {
    const buf = readFileSync(join(assetsDir, name));
    const gz = gzipSync(buf, { level: 9 }).length;
    totalRaw += buf.length;
    totalGz += gz;
    return { name, rawBytes: buf.length, gzipBytes: gz };
  }).sort((a, b) => b.gzipBytes - a.gzipBytes);
  const publicFiles = readdirSync(distDir)
    .filter(f => /\.(?:webp|png|jpe?g|svg)$/i.test(f))
    .map(name => ({ name, bytes: statSync(join(distDir, name)).size }));
  return { count: items.length, totalRaw, totalGz, items, publicFiles };
}

function makeRichTurns(count) {
  return Array.from({ length: count }, (_, i) => ({
    question: `Runbook check #${i + 1}: how should we verify cache and failover latency?`,
    answer: `For check **#${i + 1}**, review the Harbor east maintenance window (**35 minutes**) [1] and Harbor west (**50 minutes**) [2].\n\n| Region | Window | Owner |\n| --- | --- | --- |\n| Harbor east | 35 min | Cedar |\n| Harbor west | 50 min | Maple |\n\n\`\`\`bash\ncurl -fsS http://127.0.0.1:3001/api/readyz\n\`\`\``,
    state: 'answered',
    sources: [
      { id: 1, recordId: 'e', kind: 'document', title: 'Harbor-east.md', part: 1, text: 'East maintenance lasts 35 minutes. Owner: Cedar.' },
      { id: 2, recordId: 'w', kind: 'document', title: 'Harbor-west.md', part: 1, text: 'West maintenance lasts 50 minutes. Owner: Maple.' },
    ],
    citations: [
      { sourceId: 1, at: 73, ranges: [{ start: 0, end: 33 }] },
      { sourceId: 2, at: 109, ranges: [{ start: 0, end: 33 }] },
    ],
  }));
}

async function main() {
  const { server, baseUrl } = await startStaticServer();
  const browser = await chromium.launch({
    executablePath: chromePath,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  try {
    const bundle = collectBundleInventory();

    // 1. Cold landing page load + initial route payload + CWV observers + heap
    const coldCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const coldPage = await coldCtx.newPage();
    const cdp = await coldCtx.newCDPSession(coldPage);
    await cdp.send('Performance.enable');
    await coldPage.addInitScript(() => {
      window.__perf = { lcp: 0, cls: 0, longTasks: [], firstPaint: 0 };
      try {
        new PerformanceObserver(list => {
          for (const e of list.getEntries()) window.__perf.lcp = Math.max(window.__perf.lcp, e.startTime);
        }).observe({ type: 'largest-contentful-paint', buffered: true });
        new PerformanceObserver(list => {
          for (const e of list.getEntries()) if (!e.hadRecentInput) window.__perf.cls += e.value;
        }).observe({ type: 'layout-shift', buffered: true });
        new PerformanceObserver(list => {
          for (const e of list.getEntries()) window.__perf.longTasks.push(e.duration);
        }).observe({ type: 'longtask', buffered: true });
      } catch {}
    });

    let authSession401s = 0;
    const loadedResources = [];
    coldPage.on('response', res => {
      if (res.url().includes('/api/auth/session') && res.status() === 401) authSession401s++;
      const url = res.url().replace(baseUrl, '');
      loadedResources.push({ url, status: res.status(), type: res.request().resourceType() });
    });
    await coldPage.route('**/api/auth/session', route => route.fulfill({ status: 401, json: { error: 'Sign in' } }));
    await coldPage.route('**/api/sign-in', route => route.fulfill({ status: 200, json: {} }));

    const tStart = Date.now();
    await coldPage.goto(baseUrl + '/', { waitUntil: 'networkidle' });
    await coldPage.waitForSelector('#im-title');
    const coldWallMs = Date.now() - tStart;
    await coldPage.waitForTimeout(300);

    const coldPerf = await coldPage.evaluate(() => {
      const nav = performance.getEntriesByType('navigation')[0];
      const resources = performance.getEntriesByType('resource').map(r => ({
        name: new URL(r.name).pathname,
        initiator: r.initiatorType,
        transferSize: r.transferSize,
        encodedBodySize: r.encodedBodySize,
        decodedBodySize: r.decodedBodySize,
        duration: Math.round(r.duration),
      }));
      const tbt = (window.__perf?.longTasks || []).reduce((sum, d) => sum + Math.max(0, d - 50), 0);
      return {
        domContentLoadedMs: Math.round(nav?.domContentLoadedEventEnd || 0),
        loadEventMs: Math.round(nav?.loadEventEnd || 0),
        lcpMs: Math.round(window.__perf?.lcp || 0),
        cls: Number((window.__perf?.cls || 0).toFixed(4)),
        tbtMs: Math.round(tbt),
        longTaskCount: (window.__perf?.longTasks || []).length,
        initialJsGz: resources.filter(r => r.name.endsWith('.js')).reduce((s, r) => s + r.encodedBodySize, 0),
        initialJsDecoded: resources.filter(r => r.name.endsWith('.js')).reduce((s, r) => s + r.decodedBodySize, 0),
        initialCssGz: resources.filter(r => r.name.endsWith('.css')).reduce((s, r) => s + r.encodedBodySize, 0),
        initialFontBytes: resources.filter(r => /\.(woff2?|ttf)$/.test(r.name)).reduce((s, r) => s + r.encodedBodySize, 0),
        initialImgBytes: resources.filter(r => /\.(webp|png|svg|jpe?g)$/.test(r.name)).reduce((s, r) => s + r.encodedBodySize, 0),
        loadedJs: resources.filter(r => r.name.endsWith('.js')).map(r => ({ name: r.name, gz: r.encodedBodySize, raw: r.decodedBodySize })),
        loadedCss: resources.filter(r => r.name.endsWith('.css')).map(r => ({ name: r.name, gz: r.encodedBodySize, raw: r.decodedBodySize })),
      };
    });
    const cdpMetrics = await cdp.send('Performance.getMetrics');
    const metricMap = Object.fromEntries(cdpMetrics.metrics.map(m => [m.name, m.value]));
    await coldCtx.close();

    // 2. Guest demo streaming benchmark (60 tokens, counting mutations inside #explore)
    const demoCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const demoPage = await demoCtx.newPage();
    await demoPage.route('**/api/auth/session', route => route.fulfill({ status: 401, json: {} }));
    await demoPage.route('**/api/sign-in', route => route.fulfill({ status: 200, json: {} }));
    await demoPage.goto(baseUrl + '/#explore', { waitUntil: 'networkidle' });
    await demoPage.waitForSelector('.im-demo-run');

    const streamMetrics = await demoPage.evaluate(async () => {
      const target = document.querySelector('#explore');
      let mutations = 0;
      let streamShellMutations = 0;
      const obs = new MutationObserver(list => {
        mutations += list.length;
        for (const m of list) {
          if ((m.target instanceof Element ? m.target : m.target.parentElement)?.closest('.wb-sidebar, .wb-attach-list')) streamShellMutations++;
        }
      });
      obs.observe(target, { childList: true, subtree: true, characterData: true });
      const origFetch = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input.url;
        if (url.includes('/api/demo/chat')) {
          const enc = new TextEncoder();
          const answer = Array.from({ length: 60 }, (_, i) => `token${i} `).join('') + 'Harbor west is longer by 15 min [1].';
          const stream = new ReadableStream({
            async start(controller) {
              for (let i = 0; i < 60; i++) {
                controller.enqueue(enc.encode(`data: ${JSON.stringify({ type: 'token', text: `token${i} ` })}\n\n`));
                await new Promise(r => setTimeout(r, 8));
              }
              const done = {
                type: 'done',
                state: 'answered',
                answer,
                sources: [{ id: 1, recordId: 'w', kind: 'document', title: 'Harbor west', part: 1, text: 'West maintenance lasts 50 minutes.' }],
                citations: [{ sourceId: 1, at: answer.indexOf('[1]'), ranges: [{ start: 0, end: 34 }] }],
                execution: { elapsedMs: 480, firstTextMs: 20, evidenceCount: 2, requestedParts: 1, coveredParts: 1, toolCalls: 0, stages: [] },
              };
              controller.enqueue(enc.encode(`data: ${JSON.stringify(done)}\n\n`));
              controller.close();
            },
          });
          return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
        }
        return origFetch(input, init);
      };
      const t0 = performance.now();
      document.querySelector('.im-demo-run').click();
      await new Promise((resolve, reject) => {
        const check = setInterval(() => {
          if (performance.now() - t0 > 10000) { clearInterval(check); reject(new Error('Demo did not finish')); }
          if (document.querySelector('#explore article')?.textContent.includes('token59')) { clearInterval(check); resolve(); }
        }, 10);
      });
      const elapsedMs = Math.round(performance.now() - t0);
      obs.disconnect();
      return { elapsedMs, mutations, streamShellMutations };
    });
    await demoCtx.close();

    // 3. Authenticated workspace typing (8 & 50 turns) + health poll mutation count
    const wsBench = {};
    for (const turnCount of [8, 50]) {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await ctx.newPage();
      const turns = makeRichTurns(turnCount);
      const convId = 'aaaaaaaaaaaaaaaaaaaaaaaa';
      let healthCalls = 0;
      let sessionCalls = 0;
      await page.route('**/api/auth/session', route => {
        sessionCalls++;
        return route.fulfill({ json: { _id: '111111111111111111111111', email: 'bench@example.test', role: 'admin' } });
      });
      await page.route('**/api/health', route => {
        healthCalls++;
        return route.fulfill({ json: { database: true, ollama: true, chatReady: true, embeddingReady: true, busy: false, model: 'qwen3.5:4b-q4_K_M', embedding: 'qwen3-embedding:0.6b', searchProvider: 'Wikipedia' } });
      });
      await page.route('**/api/conversations/' + convId, route => route.fulfill({ json: { _id: convId, title: 'Bench thread', turns } }));
      await page.route('**/api/conversations?*', route => route.fulfill({ json: [{ _id: convId, title: 'Bench thread', updatedAt: new Date().toISOString(), pinned: false }] }));
      await page.route('**/api/conversations', route => route.fulfill({ json: [{ _id: convId, title: 'Bench thread', updatedAt: new Date().toISOString(), pinned: false }] }));
      await page.route('**/api/sign-in', route => route.fulfill({ json: {} }));
      await page.route('**/api/spaces', route => route.fulfill({ json: [] }));
      await page.goto(baseUrl + `/team#copilot/${convId}`, { waitUntil: 'networkidle' });
      await page.waitForSelector('#copilot-question-input');
      await page.waitForFunction(count => document.querySelectorAll('.chat-messages .message-answer').length === count, turnCount, { timeout: 5000 });
      await page.waitForTimeout(300);

      // Measure typing 12 characters
      const textarea = page.locator('#copilot-question-input');
      const beforeMut = await page.evaluate(() => {
        window.__msgMuts = 0;
        const log = document.querySelector('.chat-messages, .message-list, main');
        window.__obs = new MutationObserver(list => {
          for (const m of list) {
            if ((m.target instanceof Element ? m.target : m.target.parentElement)?.closest('.message-answer')) window.__msgMuts++;
          }
        });
        if (log) window.__obs.observe(log, { childList: true, subtree: true, characterData: true, attributes: true });
        return performance.now();
      });
      await textarea.click();
      await page.keyboard.type('hello world!', { delay: 10 });
      await page.waitForTimeout(150);
      const typingStats = await page.evaluate(start => {
        window.__obs?.disconnect();
        return { elapsedMs: Math.round(performance.now() - start), messageAnswerMutations: window.__msgMuts };
      }, beforeMut);

      wsBench[`turns_${turnCount}`] = { typingStats, initialHealthCalls: healthCalls, initialSessionCalls: sessionCalls };
      await ctx.close();
    }

    // 3b. Measure unchanged health polling rerender behavior on /team (11s window = 1+ poll tick)
    const pollCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const pollPage = await pollCtx.newPage();
    let pollHealthCalls = 0;
    let pollSessionCalls = 0;
    await pollPage.route('**/api/auth/session', route => {
      pollSessionCalls++;
      return route.fulfill({ json: { _id: '111111111111111111111111', email: 'bench@example.test', role: 'admin' } });
    });
    await pollPage.route('**/api/health', route => {
      pollHealthCalls++;
      return route.fulfill({ json: { database: true, ollama: true, chatReady: true, embeddingReady: true, busy: false, model: 'qwen3.5:4b-q4_K_M', embedding: 'qwen3-embedding:0.6b', searchProvider: 'Wikipedia' } });
    });
    await pollPage.route('**/api/overview', route => route.fulfill({ json: { documents: 4, chunks: 12, openIncidents: 1 } }));
    await pollPage.route('**/api/spaces', route => route.fulfill({ json: [] }));
    await pollPage.route('**/api/conversations*', route => route.fulfill({ json: [] }));
    await pollPage.goto(baseUrl + '/team#overview', { waitUntil: 'networkidle' });
    await pollPage.waitForSelector('h1');
    await pollPage.waitForTimeout(300);
    const pollBefore = { h: pollHealthCalls, s: pollSessionCalls };
    const pollResult = await pollPage.evaluate(async () => {
      let muts = 0;
      const obs = new MutationObserver(list => { muts += list.length; });
      obs.observe(document.querySelector('#root'), { childList: true, subtree: true, attributes: true, characterData: true });
      await new Promise(r => setTimeout(r, 10800));
      obs.disconnect();
      return { domMutationsDuringPoll: muts };
    });
    const healthPoll = {
      healthCallsDelta: pollHealthCalls - pollBefore.h,
      sessionCallsDelta: pollSessionCalls - pollBefore.s,
      ...pollResult,
    };
    await pollCtx.close();

    // 4. Responsive overflow sweep across all 8 viewports (light + dark)
    const viewports = [320, 375, 390, 430, 768, 1024, 1440, 1920];
    const responsive = [];
    for (const width of viewports) {
      const ctx = await browser.newContext({ viewport: { width, height: 844 } });
      const page = await ctx.newPage();
      await page.route('**/api/auth/session', route => route.fulfill({ status: 401, json: {} }));
      await page.route('**/api/sign-in', route => route.fulfill({ status: 200, json: {} }));
      await page.goto(baseUrl + '/', { waitUntil: 'networkidle' });
      await page.waitForSelector('#im-title');
      const lightOverflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      await page.locator('.im-mode').click();
      const darkOverflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      responsive.push({ width, lightOverflow, darkOverflow });
      await ctx.close();
    }

    const report = {
      phase: phaseLabel,
      timestamp: new Date().toISOString(),
      bundle,
      coldLoad: {
        wallMs: coldWallMs,
        authSession401s,
        ...coldPerf,
        scriptDurationMs: Number(((metricMap.ScriptDuration || 0) * 1000).toFixed(2)),
        taskDurationMs: Number(((metricMap.TaskDuration || 0) * 1000).toFixed(2)),
        jsHeapUsedMiB: Number(((metricMap.JSHeapUsedSize || 0) / (1024 * 1024)).toFixed(2)),
      },
      guestDemoStream: streamMetrics,
      workspace: wsBench,
      healthPoll,
      responsive,
    };
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
