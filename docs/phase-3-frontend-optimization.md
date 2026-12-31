# Phase 3 frontend performance

Measured on 30 December 2026 with local production builds in headless Chrome. The baseline was the existing build saved before rebuilding this working tree. It was not verified against a deployed revision. Two runs per build used the same benchmark with a fresh browser context per scenario, loopback gzip delivery and simulated API responses. Some runs overlapped local test processes. Treat timings as directional.

## What changed

- The landing page renders while the team session check runs. Direct workspace links keep their authentication gate. A fresh team session now avoids a second immediate session lookup.
- The walkthrough reserves the scroll track and loads the 3D scene within 160 pixels of the viewport. Direct links, short windows without a pinned track, and browsers without IntersectionObserver load it immediately.
- The demo batches incoming text per animation frame and switches to a timer for background updates. It initializes the Markdown renderer during streaming and waits for the final answer to parse rich text.
- Math rendering and structured Markdown export load separately. Ordinary answers avoid the KaTeX chunk. A failed math load leaves the formula readable and allows a retry on remount.
- Polls wait for completion, back off on errors and slow down in hidden tabs. Unchanged account and health results reuse their previous state. A failed health check no longer masks a concurrent session expiry.

## Measurements

| Scenario | Saved build | Updated build |
| --- | ---: | ---: |
| Landing JS, gzip bytes | 113,062 | 105,896 |
| Initial fonts, bytes | 51,528 | 29,400 |
| Rich text JS chunk, gzip bytes | 142,563 | 59,601 |
| All JS and CSS, gzip bytes | 354,315 | 358,898 |
| Largest contentful paint, ms | 216 / 204 | 136 / 140 |
| Guest demo through final formatted token, ms | 864 / 872 | 557 / 543 |
| Guest demo DOM mutations | 80 / 80 | 50 / 50 |
| Unchanged poll DOM mutations | 12 / 12 | 0 / 0 |
| 50-turn typing scenario, ms | 338 / 335 | 374 / 352 |

The landing page transferred 6.3% less JavaScript. The full chunk inventory grew 1.3%, including optional math and export code. Both builds recorded zero blocking time in the observation window and at most 0.0025 cumulative layout shift. The guest demo fixture emits 60 tokens at 8 ms intervals. Completion requires the last token in the rendered article. This measures browser work and simulated delivery, with no model inference.

The typing scenario includes a click, 12 synthetic keystrokes and a fixed wait. The longer transcript was slower in these samples. Both 8-turn and 50-turn histories showed zero answer mutations while typing in both builds. DOM mutation counts do not measure React render counts or real-user interaction latency.

The unchanged poll still made one health request and one session request in 10.8 seconds. The landing page had no horizontal overflow in either theme at widths of 320, 375, 390, 430, 768, 1024, 1440 and 1920 pixels.

## Reproduction

Save the baseline build outside the project before rebuilding. Use Chrome or Playwright Chromium for automated tests. Set INFRAMIND_BROWSER_EXECUTABLE if Chrome is installed in a nonstandard location.

```sh
baseline=$(mktemp -d)
cp -R dist "$baseline/dist"
BENCH_DIST="$baseline/dist" BENCH_LABEL=before node scripts/bench-frontend.mjs > "$baseline/before.json"
npm run typecheck
npm run build
node scripts/check-bundle.mjs
BENCH_LABEL=after node scripts/bench-frontend.mjs > "$baseline/after.json"
```

Run npm test and npm run test:e2e with INFRAMIND_TEST_MONGODB_URI pointing at a disposable loopback MongoDB instance. The real embedding test also needs INFRAMIND_BROWSER_OLLAMA_URL and the configured model. Production traffic, authenticated Clerk behavior and live model latency remain unmeasured.

## Verification

Type checking, production build and both bundle budgets passed. All 560 Node tests passed with isolated MongoDB. The browser suite passed 26 tests, including reverse scrolling with reduced and standard motion, 3D keyboard and pointer controls, citations, math, and a session expiry during a health outage. One real Ollama reindex test was skipped because local Ollama was unavailable.
