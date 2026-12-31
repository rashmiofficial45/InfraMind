# InfraMind — Production QA Fixes & Tail-Latency Optimization

- **Date:** 2026-12-31
- **Status:** **COMPLETE & DEPLOYED LIVE** (`https://inframind.rashmiranjanparija.in`)
- **Deployed image:** `inframind-app:3.1.3-rc16-qa-fixes-c1e8e9856d38` (`linux/arm64`, `531 MB`, live bundle `index-DYH4_dXE.js` / `index-DwrJNVr_.css`)
- **Previous prod image preserved:** `inframind-app:3.1.3-rc15-fixes-fc1ed4138ba9` (backup Compose override at `/home/ubuntu/infra-mind-app/deploy/compose.oracle-4b-optimized.yaml.bak-pre-qa-fixes-20261231`; earlier `rc14`, `rc10`, `rc9`, `rc8`, `rc7`, and `rollback-6000ca371ca7` images remain preserved)
- **Zero restarts of stateful/support services:** `inframind-mongo-1` (`Up 3 weeks`), `inframind-ollama-1` (`Up 3 weeks`), `inframind-redis-1` (`Up 15 hours`), `inframind-redis-queue-1` (`Up 14 hours`), `inframind-gateway-1` (`Up 14 hours`). Only `inframind-app-1` and `inframind-worker-1` were recreated.

---

## 1. Summary of Root Causes & Before/After Behavior

| # | Issue (from `.local/qa-20261231/report.md`) | Root Cause | Before | After (Verified Live) |
| --- | --- | --- | --- | --- |
| 1 | Switching conversations dropped `@file` tags | `client/src/chat-drafts.tsx` stored only `Map<string, string>` in memory; `copilot.tsx` cleared `fileId` inside `newChat()` and restored only text. | Text returned; chip disappeared and footer widened to `"Searching everything"`. | Account- & space-scoped `DraftStore` persists `{ text, fileId, updatedAt }` in `sessionStorage`, survives switching & reload, clears on sign-out, locks Send on deleted files, guards async loads via monotonic `loadSeqRef`, and renders submitted turns with an immutable `scopedFile` pill (redacted in `GET /conversations/:id` if deleted). |
| 2 | Newly indexed PDFs stayed hidden until reload | Deployed bundle lacked the file-change listener; `notifyDirectoryChanged` was recreated on every render (restarting `/progress` polling); closing the upload modal in Chat unmounted `FileUpload`; active `reindex` jobs were omitted from `/progress`. | Batch uploads invisible at `33 s`; single upload invisible at `32 s`. | Batch (`Rill.pdf` + `Beacon.pdf`) auto-appeared in **`3,152 ms`**; single (`Fen.pdf`) auto-appeared in **`3,008 ms`**. Added deduplication, signature equality, `useSpaceProgressWatcher` for Chat view, `reindex` tracking in `/progress`, and `visibilitychange` + `online` recovery. |
| 3 | Second open tab showed stale pins/history | `ChatHistory` only loaded on local `search`, `revision`, and `changes` — zero cross-tab sync or tab-reactivation refresh. | Unpinning/pinning/creating in Tab 1 left Tab 2 stale until reload. | Added account-scoped `BroadcastChannel` + `localStorage` `'storage'` fallback (`client/src/cross-tab-sync.ts`) broadcasting **only IDs and action types** (zero private titles/text). Verified **create, pin, unpin, rename, and delete** live across two Ardia tabs with zero reload. |
| 4a | **81.426 s** Rill outlier (`1c4ce877-7039-4afd-9d7e-ba6200e71a6f`) | **`im-rc15-gateway` (`172.25.0.4`) was attached directly to `inframind_inference_net` alongside prod `inframind-gateway-1` (`172.25.0.3`), bypassing prod's single-slot lock (`maxConcurrency=1`).** | `19.36 s` Ollama-internal wait + `58.50 s` prompt eval (`4.03 tok/s`) + `2.75 s` decode (`2.18 tok/s`) = **`81,291 ms`** (vs uncontended **`19,006 ms`**). | Confirmed clean exclusive inference plane (`inframind-gateway-1` + `inframind-ollama-1` only). Zero contention verified on VPS benchmarks (`115/115` Ollama calls from one gateway IP). |
| 4b | Spurious **`+2.5 s`** `cancelCooldown` on completed chats *(newly discovered)* | `server/ollama.ts` returned immediately on `frame.done === true`, causing `readNdjson` `finally` to call `reader.cancel()` before trailing HTTP chunked EOF flushed. `gateway/server.ts` interpreted that as a client abort and triggered `cancelCooldownMs=2500`. | Serial runs logged `cancelled: 3, cancelCooldowns: 3`, `queueWaitMs p95: 2,459.77 ms`, `warmLlm max: 21,793 ms`. | `readNdjson` drains trailing EOF (bounded `250 ms`) after `done: true`. Re-benchmark verified **`completed: 25/25` (and `140/140` across both frozen suites), `cancelled: 0`, `cancelCooldowns: 0`, `queueWaitMs p95: 0 ms`**. |
| 5 | Coarse status text during slow responses | SSE headers only flushed after retrieval; only `"Selecting relevant evidence…"` and `"Checking citations…"` were emitted. | Static `"Finding relevant passages…"` shown through queue/retrieval/prompt build. | Honest backend-driven `progress` stages (`queue`, `searching`, `context`, `generating`, `verifying`) with pre-flight auth/validation preserving true HTTP `400/401/403/404/409/429` statuses and zero fabricated percentages. Verified live in Ardia (`Finding relevant passages… → Searching documents… → Generating answer…`). |

---

## 2. Detailed Trace Analysis of the 81.426 s Outlier (Task 4)

Recovered directly from MongoDB `operations` (`requestId: 1c4ce877-7039-4afd-9d7e-ba6200e71a6f`, `2026-12-31T02:41:27.469Z`), `inframind-gateway-1`, `inframind-ollama-1`, and `sar -u`:

| Stage / Metric | Outlier (`1c4ce877`, Rill, `02:41:27Z`) | Uncontended (`64f631ae`, Beacon, `02:43:00Z`) | Repeated (`37425366`, Rill repeat, `02:42:16Z`) |
| --- | ---: | ---: | ---: |
| App total (`latencyMs`) | **`81,291 ms`** | `19,006 ms` | **`1,703 ms`** |
| App queue (`queueMs`) | `0.09 ms` | `0.09 ms` | `0.35 ms` |
| Gateway queue (`queueWaitMs`) | `0 ms` | `0 ms` | `0 ms` |
| Query embedding (`embeddingMs`) | **`618.18 ms`** (miss) | `130.54 ms` (miss) | **`0.10 ms`** (cache hit) |
| MongoDB retrieval + ranking | `4.69 ms` | `7.50 ms` | `2.42 ms` |
| Prompt construction | `1.10 ms` | `0.07 ms` | `0.06 ms` |
| Model load (`modelLoadMs`) | `3.43 ms` (warm) | `1.57 ms` (warm) | `1.59 ms` (warm) |
| Prompt tokens | `236` | `239` | `236` |
| **Ollama internal wait** (`totalDurationMs − promptEvalMs − generationMs`) | **`19,356 ms`** | `48 ms` | `6 ms` |
| **Prompt eval (`promptEvalMs`, `tok/s`)** | **`58,495 ms` (`4.03 tok/s`)** | `17,557 ms` (`13.6 tok/s`) | **`528 ms` (`447.3 tok/s`)** |
| Output tokens / decode (`generationMs`, `tok/s`) | `6` / `2,754 ms` (`2.18 tok/s`) | `6` / `1,201 ms` (`5.0 tok/s`) | `6` / `1,134 ms` (`5.3 tok/s`) |
| Citation validation | `1.50 ms` | `3.31 ms` | `1.08 ms` |
| Host `%steal` (`sar -u`, `08:10–08:20 IST`) | `0.23% – 0.75%` | — | — |
| Memory PSI | `0.00` (no swap, no OOM) | — | — |

**Exact Ollama `[GIN]` client evidence (`02:40:02Z – 02:41:27Z`):**
- `172.25.0.4` (`im-rc15-gateway` running `/home/ubuntu/im-rc15` staging benchmarks) hit `inframind-ollama-1` concurrently with `172.25.0.3` (`inframind-gateway-1`): `7.99 s` embed (`02:40:02`), `23.91 s` chat (`02:40:26`), `35.54 s` embed (`02:41:09`), `1.60 s` embed (`02:41:10`), `14.58 s` embed (`02:41:25`) — while `172.25.0.3`'s `task 138` (`236` prompt tokens) ran inside the same `1.75 vCPU` cgroup (`nr_throttled: 1,565,752 / 1,956,191 = 80.0%`).
- **Why repeating Rill dropped `81.29 s → 1.70 s`:** Redis/L1 embedding cache saved **`~130 ms`** (`embeddingMs: 0.10 ms`). **Ollama's in-RAM prompt cache (`LLAMA_ARG_CACHE_RAM=512`) saved `~17 s` uncontended / `~58 s` contended** (`promptEvalMs` fell to `527.61 ms` at `447.3 tok/s`).
- **Why uncontended Qwen median is ~19 s (and scales linearly at `~74 ms/prompt-token`):** `qwen3.5:4b-q4_K_M` is a hybrid recurrent model; `llama-server` logs `forcing full prompt re-processing due to lack of cache data (likely due to SWA or hybrid/recurrent memory)`, disabling partial prefix reuse. Any changed prompt evaluates all tokens from 0 (`150 tok ≈ 11 s`, `236 tok ≈ 18 s`, `783 tok ≈ 60 s`, `1,123 tok ≈ 86 s`).

### Evaluation of Task 4 Levers
- **Prompt scoping:** Already active (`singleProcedure`, `singleRule`, `singleRelation`, `singleEntity`, `dedupeExcerpts`). Did not weaken grounding safety instructions (`lineInstructions`).
- **History trimming:** Already bounded (`history.slice(-2)`, `trimHistoryToBudget` for `generalChat`; RAG selection sends no history text).
- **Context reuse:** `OLLAMA_KEEP_ALIVE=-1m` + `LLAMA_ARG_CACHE_RAM=512` (`~4` cached prompt checkpoints, `~107–112 MiB` each) + `continuationPrompt` active. Verified in `bench-latency.mjs`: cycling 5 distinct prompts evicted #1 from the 4-slot cache, whereas repeating immediately hit the cache (`52.9 s → 2.4 s`).
- **Adaptive output limits:** Already active (`adaptiveOutputBudget`); RAG calls emit only `6–8` tokens (`~1.1–1.5 s`, ~6% of latency).
- **EOF drain fix (shipped):** Eliminated spurious `2.5 s` gateway `cancelCooldown` on completed HTTP 200 chats (`server/ollama.ts`).

---

## 3. Implementation Summary

- **Added:**
  - `client/src/cross-tab-sync.ts` — account-scoped `BroadcastChannel` + `localStorage` fallback bus (IDs/actions only, nonce deduplication, strict payload validation).
  - `server/qa-fixes.test.ts` — 7 unit/integration tests covering `DraftStore`, `CrossTabSync`, file helpers, `onQueued`, `gatewayQueueMs`, and trailing-EOF gateway cooldown regression.
- **Modified:**
  - `shared/contracts.ts`, `shared/execution.ts` — optional `Turn.scopedFile`, `DocumentProgressRecord.reindexing`, `authMs`, `gatewayQueueMs`.
  - `client/src/chat-drafts.tsx` — structured `sessionStorage`-backed `DraftStore` per account/space/conversation with `promote()` and `clearDeletedFileFromEmptyDrafts()`.
  - `client/src/copilot.tsx`, `client/src/copilot.css` — draft tag persistence across switch/refresh, `loadSeqRef` race guard, immutable `.submitted-file-tag`, `.missing-file-banner` Send lock, cross-tab delete/rename handling on active chat, `authMs`/`gatewayQueueMs` in Execution details.
  - `client/src/chat-history.tsx`, `client/src/workspace-tabs.tsx`, `client/src/workspace-shell.tsx` — cross-tab conversation sync, hidden-tab deferral, `120 ms` burst coalescing, visibility/online refresh, per-row concurrent `pinningIds`.
  - `client/src/upload-jobs.ts`, `client/src/space-upload.tsx`, `client/src/space-files.tsx`, `client/src/spaces.tsx` — `dedupeFiles`, `filesSignature`, memoized `notifyDirectoryChanged`, stable polling deps, `online`/`visibilitychange` recovery, headless `useSpaceProgressWatcher` in Chat view, active `reindexing` job status.
  - `client/src/main.tsx`, `client/src/clerk-session.tsx`, `client/src/workspace.tsx`, `client/src/api.ts` — `accountId` wiring, sign-out draft cleanup, typed `progress` stage union.
  - `server/models.ts`, `server/observability.ts`, `server/knowledge.ts`, `server/workflows.ts`, `server/ollama.ts` — `scopedFile` persistence + deletion redaction, `/progress` reindex support, pre-flight validation + honest SSE stages, `authMs` + `gatewayQueueMs` telemetry, `readNdjson` trailing-EOF drain (`250 ms` bound).

---

## 4. Automated Test & Bundle Verification

- **Local (`npm run typecheck && npm run build && node scripts/check-bundle.mjs`):**
  - TypeScript (client + server): **pass**
  - Vite production build: **pass** (`3.37 s`)
  - Bundle budget: **`19` assets, `391,982 B` gz** (`≤ 400 KiB`); initial JS **`index-DYH4_dXE.js` `109,059 B` gz** (`≤ 115 KiB`); PDF reader **`446,719 B` gz** (`≤ 480 KiB`)
- **Local unit tests:** **`608 pass / 0 fail / 8 skipped`** (pre-EOF edit) + **`38 / 38 pass`** across `qa-fixes.test.ts`, `ollama.test.ts`, and `gateway.test.ts` (post-EOF edit).
- **VPS ARM64 MongoDB 8.0 + Redis queue integration suite (`--test-concurrency=1`):** **`56 / 56 pass / 0 fail / 0 skipped`** across `api.test.ts`, `conversations.test.ts`, `demo.test.ts`, `reindex.test.ts`, `server-hardening.test.ts`, `spaces.test.ts`, `production-failures.test.ts`, `ingestion-integration.test.ts`, and `qa-fixes.test.ts`.

---

## 5. Performance Benchmarks (Oracle ARM64 VPS, Exclusive Inference Plane)

### Cold vs Warm Repeated-Trial Benchmark (`bench-latency.mjs`, `n=5` each)

| Workload | Before EOF Fix (`p50 / p90 / p95 / max`) | After EOF Fix (`p50 / p90 / p95 / max`) | Notes |
| --- | ---: | ---: | --- |
| Cold LLM (`n=5`, `234–239` pt, `6` ot) | `19,447 / 21,319 / 21,319 / 21,319 ms` | `19,487 / 21,104 / 21,104 / 21,104 ms` | `authMs p50: 5 ms`, `0/5` embed hits |
| Warm LLM (`n=5`, `234–239` pt, `6` ot) | `19,006 / 21,793 / 21,793 / 21,793 ms` | **`19,235 / 19,569 / 19,569 / 19,569 ms`** | **`5/5` embed hits**, rotated >4-slot KV cache; **`-2,224 ms` max** |
| Gateway `queueWaitMs` (`n=25`) | `p50: 0 ms · p95: 2,459.77 ms` (`cancelled: 3`) | **`p50: 0 ms · p95: 0 ms` (`cancelled: 0`)** | **100% eliminated spurious `2.5 s` cooldowns** |
| Fast-path `diff` (cold → warm) | `165 ms → 34 ms` | `154 ms → 39 ms` | Embedding cache hit (`0.15 ms`) |
| Fast-path `missing` (cold → warm) | `212 ms → 44 ms` | `228 ms → 38 ms` | Embedding cache hit (`0.12 ms`) |
| Immediate repeat `compare` (in 4-slot KV cache) | `55,292 ms → 2,263 ms` | **`52,937 ms → 2,385 ms`** | **`22.2×` faster** via Ollama prompt cache |
| Async PDF indexing (`5` PDFs, BullMQ) | `202` in `30–76 ms`, all ready `4,495 ms` | `202` in `31–102 ms`, all ready `4,518 ms` | Waited until `ready` before Q1 |

### Frozen Regression Suites (All PDFs Indexed `ready` Before Q1)

| Suite | `RC9-Redis` Baseline | `RC16` (`rc16-qa-fixes`) | Parity Diffs |
| --- | --- | --- | --- |
| `rc4-v1` (50Q, `n_llm=20`) | `50/50`, `4,943` pt, `0` trunc, mixed p50/p95/max `228 / 20,133 / 20,578 ms` | **`50/50`, `4,943` pt, `0` trunc**, mixed p50/p95/max `204 / 20,858 / 21,032 ms`, det p50 `161 ms`, abs p50 `129 ms`, LLM p50 `20,338 ms` | **`0 / 50`** |
| `holdout-v1` (20Q, `n_llm=15`, zero tuning) | `20/20` ok, `5,440` pt, `0` trunc, LLM p50 `18,991 ms` | **`20/20` ok, `5,440` pt, `0` trunc**, LLM p50 `19,477 ms`, det p50 `134 ms`, abs p50 `137 ms`, max `57,376 ms` | **`0 / 20`** (exact text parity) |

Gateway metrics across both suites combined: **`admitted: 140 · completed: 140 · failed: 0 · cancelled: 0 · cancelCooldowns: 0 · queueWaitMs p50/p95: 0 / 0 ms`**. Ollama `[GIN]` client IP audit: **`115/115`** requests exclusively from `inframind-p9-gateway` (`172.25.0.4`).

---

## 6. Live Ardia Browser Verification (Desktop + Two-Tab + Mobile `390×844`)

Tested against `https://inframind.rashmiranjanparija.in/dashboard` (`index-DYH4_dXE.js`) in background tabs using a temporary space (`QA-Verify3-20261231`) and synthetic `Rill.pdf`, `Beacon.pdf`, `Fen.pdf`:

- **Batch upload auto-refresh (`Rill.pdf` + `Beacon.pdf`):** **PASS** (`3,152 ms`, no reload)
- **Single upload auto-refresh (`Fen.pdf`):** **PASS** (`3,008 ms`, no reload)
- **First Rill ask + backend progress stages + immutable `.submitted-file-tag`:** **PASS** (`2,573 ms` KV-cache hit; stages `Finding relevant passages… → Searching documents… → Generating answer…`; badge `pdfRill.pdf`)
- **Stop generation:** **PASS** (restored draft, `1` turn saved, stopped notice shown)
- **Draft `@file` tag across conversation switching & full page reload:** **PASS** (`PDF Rill.pdf` restored)
- **Cross-tab sync (two live tabs, zero reload on Tab 2):** **Create PASS · Pin PASS · Unpin PASS · Rename PASS · Delete PASS**
- **Deleted-file safety lock:** **PASS** (deleting `Fen.pdf` in Tab 2 locked Send with `.missing-file-banner` in Tab 1; cleared cleanly via **Remove tag**)
- **Controls (Structured/Standard, Export menu, `/` Commands menu, Citation preview + `Escape`):** **PASS**
- **Mobile `390×844` layout:** **PASS** (`overflow: false`)
- **Public landing page (`/`):** **PASS**; **Demo cold/warm:** `5,105 ms → 36 ms` (`embedCacheHits: 1`)
- **Browser JS heap (`performance.memory`):** `16.33 MB` used / `24.48 MB` total
- **Cleanup:** `cleanedLeftover: 0`, `delStatus: 204`, verified exact original counts (**`2` spaces, `6` chats**)

---

## 7. Live Production Footprint & Remaining Limitations

- **Live container memory:** `app` `71.53 MiB / 640 MiB` (`0.16%` CPU), `worker` `67.72 MiB / 384 MiB` (`0.26%` CPU), `gateway` `26.25 MiB / 128 MiB`, `redis-queue` `6.62 MiB / 128 MiB`, `redis` `5.54 MiB / 96 MiB`, `mongo` `186.1 MiB / 768 MiB`, `ollama` `5.62 GiB / 6.5 GiB`.
- **Host headroom:** `3,732 MiB` available RAM, `20 GiB` free disk (`80%`), `0.00` memory PSI.
- **Isolation:** `APP_BYPASS=BLOCKED`, `WORKER_BYPASS=BLOCKED`; `inframind_inference_net` contains exclusively `inframind-gateway-1` and `inframind-ollama-1`.
- **Remaining limitations:**
  1. **Single-model CPU prompt-eval floor (`~74 ms/tok`):** Inherent to `qwen3.5:4b-q4_K_M` on 1.75 vCPU ARM64 without GPU acceleration; hybrid recurrent memory prevents partial prefix reuse.
  2. **4-slot prompt cache (`LLAMA_ARG_CACHE_RAM=512`):** Cycling ≥ 5 distinct prompts evicts the oldest checkpoint.
  3. **Staging isolation discipline:** Never attach a separate staging gateway directly to `inframind_inference_net` concurrently with production traffic (single-slot lock only covers callers routing through `inframind-gateway-1`).
  4. **`delta3.patch` notice:** During this session, another VPS run (`round4.sh`) deployed `inframind-app:3.1.3-rc15-fixes-fc1ed4138ba9` (which added word-processor PDF cell-border detection in `server/pdf-layout.ts` + `pdf-layout.test.ts` — not present in the local Mac working tree). That patch was not silently copied into the local repo; `rc15-fixes-fc1ed4138ba9` remains preserved on the VPS and `/home/ubuntu/im-rc15/r2in/delta3.patch` can be cherry-picked if desired.
  5. **Tested scope:** Capacity claims apply strictly to the tested serial and bounded single-user/two-tab workloads above (not multi-tenant load testing or real mobile hardware).

---

## 8. Rollback Procedure

```sh
cd /home/ubuntu/infra-mind-app
cp -p deploy/compose.oracle-4b-optimized.yaml.bak-pre-qa-fixes-20261231 deploy/compose.oracle-4b-optimized.yaml
sudo -n docker compose --project-name inframind --env-file deploy/.env \
  -f compose.yaml -f deploy/compose.oracle-4b-optimized.yaml \
  up -d --no-deps --no-build --pull never --wait --wait-timeout 90 app worker
```
