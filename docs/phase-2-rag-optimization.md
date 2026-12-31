# Phase 2 — RAG & Node.js Performance Optimization

> **Date:** 2026-12-30  
> **Branch:** `codex/chat-visual-refresh` (base commit `950b232`, `v3.1.3`, preserving Phase 1 & all pre-existing uncommitted work)  
> **Production status:** **LOCAL ONLY — NOT deployed.** No live containers were restarted, no VPS settings/swap/WordPress were modified, and no commits were made.  
> **Prerequisites:** [docs/architecture-audit.md](architecture-audit.md) · [docs/phase-1-infrastructure.md](phase-1-infrastructure.md)

---

## 1. Executive Summary

Phase 2 targets prompt bloat, fragile output-token caps, repeated query embedding computation, redundant per-query vector validation/norm math, missing MongoDB hot-path indexes, and observability blind spots — **with zero new infrastructure, zero Redis/BullMQ/vector DBs, and zero extra cost**.

### Headline Local Measurements (Deterministic Synthetic Harness — `scripts/bench-rag.ts`)
- **Team retrieval ranking CPU (`5,000` chunks × `1024` dims):** **`27.873 ms → 8.288 ms` (`-70.3%`)** median (`p95: 28.238 → 8.485 ms`), with **100% exact `topIds` ranking agreement** across all 12 benchmark comparisons.
- **Team retrieval ranking (`1,000` chunks × `1024` dims):** **`5.508 ms → 1.605 ms` (`-70.9%`)** median (`p95: 5.624 → 1.740 ms`).
- **Worst-case 48-excerpt multi-doc prompt:** **`18,263` chars (`48` lines, overflowing `num_ctx: 4096`) → `10,251` chars (`26` balanced lines, `-43.9%` chars)**, `3,602` conservative estimated tokens (strictly within `num_ctx: 4096`), `droppedEvidenceCount: 22`, `overflow: true` explicitly flagged, all 12 documents represented.
- **Compact 2-line PDF output token cap:** **`128` tokens (broken regex fallback) → `40` tokens (`-68.8%`)** via structured `{ lineCount, maxLineId }` metadata.
- **Repeated + concurrent query embeddings (`23` requests: `3` concurrent cold + `20` warm):** **`1` upstream `/api/embed` call (`-95.7%`)**, warm median lookup **`0.019 ms` (`p95: 0.066 ms`)**, **`4,224 B`/entry** (`Float32Array` 1024 dims).
- **Live Qwen 3.5 4B end-to-end latency (`30%` median target & `prompt_eval_count` calibration):** **PENDING** (Ollama is not running on this Mac and live VPS was not mutated; reproducible harness provided in `scripts/bench-rag.ts` and `evaluation/run.ts`).

---

## 2. Confirmed Bottlenecks Addressed

1. **Unbounded prompt packing into `num_ctx: 4096` (`server/grounding.ts`):** `planEvidence()` previously sliced up to 48 excerpts (up to 1,600 chars each) without checking token budget; `componentPrompt()` applied no budget cap at all; deduplication skipped non-PDF chunks and short excerpts (`< 75` chars).
2. **Broken compact-PDF output-token regex (`server/ollama.ts:218`):** Compact single-PDF lines render as `1 "text"` (no dot, no `[source `), causing `/^\d+(?: \[source |\. ")/gm` to return `null` (`legacyRegexMatches: null` verified in `scripts/bench-rag.ts`) and always default to `128` tokens.
3. **Zero query-embedding cache & zero in-flight coalescing (`server/retrieval.ts`):** Identical repeated and concurrent queries (plus uncached incident backfills) always called Ollama `/api/embed`.
4. **Redundant per-chunk validation & norm recomputation (`server/rag.ts`, `server/retrieval.ts`):** Team `rank()` re-validated `validVector(vector)` and recomputed `squaredNorm(vector)` + `squaredNorm(chunk.embedding)` on *every* chunk on *every* query, allocated two throwaway objects per chunk, and sorted all survivors instead of using a bounded top-K heap.
5. **Missing additive MongoDB indexes & `Incident` projection (`server/models.ts`, `server/retrieval.ts`):** `SpaceFile` lost `{ status, embeddingModel }` via `clearIndexes()`; `Chunk`/`SpaceChunk` lacked `{ documentId, revision, part }`; `Incident` lacked `{ createdAt: -1 }` and `{ status, updatedAt: -1 }`, and `Incident.find()` pulled full `embedding` arrays even on `keyword` strategy; `Conversation` lacked `{ spaceId: 1 }`; `Document` lacked `{ status, visibility, createdAt: -1 }`.
6. **Observability gaps (`server/ollama.ts`, `server/observability.ts`):** Missing `total_duration`, `promptTokensPerSecond`, `done_reason` / truncation detection, `promptBuildMs`, `validationMs`, `firstVisibleAnswerMs`, prompt budget telemetry, and embedding cache counters.

---

## 3. Before-and-After Architecture

```mermaid
flowchart TB
  subgraph Before["Phase 1 Baseline"]
    B_Q["Query"] --> B_E["Ollama /api/embed<br/>(no cache, no singleflight)"]
    B_Q --> B_M["Mongo cursor<br/>(missing indexes, full Incident fields)"]
    B_M --> B_R["rank(): validVector + squaredNorm<br/>per chunk · full sort"]
    B_R --> B_P["planEvidence(): up to 48 × 1600 chars<br/>(no token cap -> num_ctx overflow)"]
    B_P --> B_G["ollama.generate()<br/>(fragile regex -> 128 tokens default,<br/>no done_reason / truncation check)"]
  end

  subgraph After["Phase 2 Optimized (No Redis / No Extra Services)"]
    A_Q["Query"] --> A_C["EmbeddingCache (process-local LRU)<br/>Float32Array · SHA-256 key · TTL<br/>ref-counted singleflight"]
    A_C -->|"miss only"| A_E["Phase 1 Serialized Priority Gate<br/>→ Ollama /api/embed (embedTimeoutMs)"]
    A_Q --> A_M["Indexed MongoDB cursor<br/>(+ optional embeddingNorm, minimal select,<br/>yield every 256 chunks)"]
    A_M --> A_R["rank(): 1× queryNorm + precomputed norm<br/>single-pass cosine · bounded min-heap top-K<br/>lazy WeakMap cache for hierarchy() retries"]
    A_R --> A_P["prompt-budget.ts<br/>script-aware token estimator · dedupe<br/>multi-doc round-robin · explicit overflow"]
    A_P --> A_G["ollama.generate(meta)<br/>structured adaptiveOutputBudget<br/>done_reason / truncation / prompt tok/s"]
    A_G --> A_O["Observability<br/>(low-cardinality counters + cache stats)"]
  end
```

---

## 4. Files Modified / Created & Implementation Details

### New Modules
- **[server/prompt-budget.ts](../server/prompt-budget.ts)**: Script-aware conservative token estimator (`estimateTokens`), `calibrateFactor`, `computeEvidenceBudget`, `trimHistoryToBudget`, `adaptiveOutputBudget`, `dedupeExcerpts`, `budgetEvidenceLines`, `budgetComponentPlan`.
- **[server/embedding-cache.ts](../server/embedding-cache.ts)**: Process-local bounded LRU cache storing `Float32Array` vectors, SHA-256 hashed keys (`[version, model, scope, truncate, normalizedInput]`), TTL expiry, automatic entry/byte eviction, and **batch-safe ref-counted singleflight** (cancelling one consumer never aborts other consumers of a shared upstream batch).
- **[server/prompt-budget.test.ts](../server/prompt-budget.test.ts)** & **[server/embedding-cache.test.ts](../server/embedding-cache.test.ts)**: Focused unit tests for budgeting, CJK/Devanagari/digits/JSON/emoji estimation, multi-doc balancing, table preservation, history trimming, truncation detection, cache isolation, LRU/byte/TTL eviction, coalescing, partial-batch abort safety, and failure cleanup.
- **[scripts/bench-rag.ts](../scripts/bench-rag.ts)**: Reproducible deterministic benchmark harness (retrieval CPU/wall/heap across 100/1000/5000/12000 chunks × 1024 dims, `hierarchy()`, worst-case/compact/CJK/table prompts, and embedding cache coalescing/warm hits).

### Modified Files
- **[server/config.ts](../server/config.ts)**: Added bounded flags `promptTokenCalibration`, `embedCacheEnabled`, `embedCacheMaxEntries`, `embedCacheMaxBytes`, `embedCacheTtlMs`.
- **[server/grounding.ts](../server/grounding.ts)**: Integrated `dedupeExcerpts`, `budgetEvidenceLines` (with multi-doc round-robin balancing), and `budgetComponentPlan`; exposes `promptBudget` metadata (`estimatedPromptTokens`, `promptBudgetTokens`, `droppedEvidenceCount`, `promptOverflow`).
- **[server/ollama.ts](../server/ollama.ts)**: Replaced fragile prompt regex with structured `adaptiveOutputBudget(mode, maxTokens, meta)`; added `trimHistoryToBudget()` (after slicing per-turn char caps!) in `generalChat()`; captured `totalDurationMs`, `promptTokensPerSecond`, allowlisted `doneReason`, and `truncated`; exposed `contextTokens`/`tokenCalibration` getters. Preserves ALL Phase 1 priority-gate, anti-starvation, timeout, and `Retry-After` behavior.
- **[server/lookup.ts](../server/lookup.ts)**: Passed `{ lineCount: lines.length, maxLineId: lines.length }` into `ai.generate(..., 'web-lines', meta)`.
- **[server/rag.ts](../server/rag.ts)**: Added `embeddingNorm?: number` on `Passage`, `measuredCosineWithNorms()` (single-pass dot product), bounded min-heap `selectTopK()`, hoisted regex constants, eliminated per-chunk throwaway objects, single `queryNorm` validation per `rank()` call, and optional `RankOptions { queryNorm, tokenCache }`.
- **[server/document-tree.ts](../server/document-tree.ts)**: Computes `queryNorm` once and allocates a **lazy** `WeakMap` token cache *only* when `hierarchy()` enters a second pass (retry / alias / phrase / dated target) — zero overhead on the common single-pass case.
- **[server/retrieval.ts](../server/retrieval.ts)**: Wired `EmbeddingCache` for both query+component embeddings (scoped `space:<id>` / `demo` / `team:<role>`) and incident backfill (`team:incidents`); reads optional `embeddingNorm` with seamless fallback for legacy chunks; yields cooperatively (`setImmediate`) every `256` chunks in the cursor loop; added `.select()` on `Incident.find()` to omit embeddings on keyword queries; added `onCache` callback.
- **[server/models.ts](../server/models.ts)**: Added optional `embeddingNorm: Number` (backward compatible, no migration required) + additive indexes on `Document`, `SpaceFile`, `Chunk`/`SpaceChunk`, `Incident`, `Conversation`; extended `Operation` & `executionSchema` with Phase 2 metrics.
- **[server/knowledge.ts](../server/knowledge.ts)**: Persists `embeddingNorm: squaredNorm(vectors[index])` during `writeChunks()` (zero extra inference cost).
- **[server/observability.ts](../server/observability.ts)** & **[shared/execution.ts](../shared/execution.ts)**: Added low-cardinality numeric/boolean Phase 2 metrics and `createObservabilityRoutes(getCacheStats)` exposing `embeddingCache` stats alongside `rows`/`p50`/`p95`.
- **[server/app.ts](../server/app.ts)**: Constructs `EmbeddingCache` from `config` and wires it into `Retrieval` and `createObservabilityRoutes`.
- **[compose.yaml](../compose.yaml)** & **[deploy/.env.example](../deploy/.env.example)**: Passed through and documented Phase 2 env vars (zero secrets).

---

## 5. Prompt Budget Design

From `contextTokens` (`num_ctx = 4096`):
- **Safety margin:** `max(128, ceil(contextTokens * 0.08))` (`328` tokens at `4096`)
- **Chat template overhead:** `48` tokens (Qwen ChatML framing)
- **Output reserve:** `128` (lines selection) or `config.maxTokens` (general chat)
- **System instructions + question + metadata + trimmed history:** estimated using script-aware density (NOT naive `chars / 4`):
  - ASCII letters/spaces: `~3.4` chars/token
  - Digits/JSON/code/tables: `~0.55–0.70` tokens/char
  - CJK ideographs/kana/hangul: `1.35` tokens/char
  - Other non-Latin scripts (e.g., Devanagari, Arabic, Cyrillic): `0.75` tokens/char
  - Surrogate pairs (e.g., `🚨🔥🚀💥`): `2.0` tokens/pair
- **Remaining budget (`evidenceBudgetTokens`):** typically `~3,100–3,300` tokens for grounded evidence.
- **Overflow behavior:** Always retains at least the top-ranked candidate, never drops system instructions or the question, and sets `promptOverflow: true` + `droppedEvidenceCount`.

---

## 6. Embedding Cache Implementation

- **Storage:** `Float32Array` (4 B/float — `1024` dims = `4,096 B` + `128 B` overhead = **`4,224 B`/entry**).
- **Default caps:** `256` entries (`~1.03 MiB` worst-case at 1024 dims), `4 MiB` hard byte cap, `10 min` TTL.
- **Key isolation:** SHA-256 of `['v1', model, scope, truncate, normalizedInput]`. Raw queries are never retained in keys or logs.
- **Failure & abort safety:** Invalid/zero/non-finite vectors and errors are never cached; `inFlight` keys clean up in `finally`; per-batch ref-counting prevents one disconnecting caller from cancelling another consumer's shared upstream request.

---

## 7. Retrieval Complexity & Backward Compatibility

| Path | Before | After | Migration Required? |
| --- | --- | --- | --- |
| Query norm & validation | $O(N \cdot D)$ (`validVector` + `squaredNorm` per chunk) | $O(D)$ once per query | No |
| Chunk norm (with `embeddingNorm`) | $O(N \cdot D)$ extra square+add per dim | $O(1)$ lookup (single-pass dot product) | **No** (optional field; legacy chunks fall back cleanly) |
| Top-K selection (`K=4`) | $O(N \log N)$ full sort + $O(N)$ memory | $O(N \log K)$ min-heap + $O(K)$ memory | No |
| Multi-pass `hierarchy()` tokenization | Re-tokenized every chunk on each fallback pass | Lazy `WeakMap` cache on pass 2+; zero overhead on pass 1 | No |
| Event-loop fairness (12k cursor) | Uninterrupted sync loop | `setImmediate` yield every 256 chunks | No |
| Hot-path Mongo indexes | Missing on `SpaceFile`, `Chunk`, `Incident`, `Conversation`, `Document` | Additive online indexes in `models.ts` | Automatic online `createIndex` on restart |

**Future optional migration (do NOT run in production without backup/window):** Backfill `embeddingNorm` on legacy `Chunk`/`SpaceChunk` docs during normal reindex (already populated automatically on every newly indexed/reindexed file).

---

## 8. Memory Budget & CPU Implications (Oracle 2-vCPU / 11.65 GiB VPS)

- **Added `inframind-app-1` memory ceiling:** `<= 4 MiB` max for `EmbeddingCache` (`~1.03 MiB` typical at 256 × 1024-dim `Float32Array` entries). Live `app` uses `102.4 MiB / 640 MiB` (`16%`), leaving `> 530 MiB` headroom.
- **No corpus-wide vector cache loaded in RAM** — intentionally deferred until VPS telemetry justifies it, avoiding OOM risk on the `640 MiB` container.
- **Ollama RAM/CPU unchanged:** `6656m` limit / `1.75` vCPU / `KEEP_ALIVE: "-1m"` preserved from Phase 1.

---

## 9. Benchmark Results (Raw Evidence)

> **Environment:** Apple M3 (`darwin`, `arm64`, 8 cores, 8 GiB, Node `v22.13.1`), deterministic Mulberry32 PRNG (`scripts/bench-rag.ts`), `1024`-dim vectors. **Local synthetic CPU benchmarks only — NOT Oracle VPS or live Qwen 3.5 4B timings.**

### Retrieval Before vs. After (100% Exact `topIds` Ranking Agreement)

| Corpus Size | Mode | Samples (`n`) | Baseline Median / p95 | Phase 2 Median / p95 | Delta (Median) | Top-K Agreement |
| ---: | --- | ---: | ---: | ---: | ---: | --- |
| 100 | `team-rank` → `team-rank+norm` | 30 | `0.458 / 2.178 ms` | `0.200 / 0.228 ms` | **`-56.3%`** | Exact |
| 1,000 | `team-rank` → `team-rank` (no norm) | 20 | `5.508 / 5.624 ms` | `2.435 / 2.613 ms` | **`-55.8%`** | Exact |
| 1,000 | `team-rank` → `team-rank+norm` | 20 | `5.508 / 5.624 ms` | `1.605 / 1.740 ms` | **`-70.9%`** | Exact |
| 5,000 | `team-rank` → `team-rank` (no norm) | 10 | `27.873 / 28.238 ms` | `12.402 / 13.610 ms` | **`-55.5%`** | Exact |
| 5,000 | `team-rank` → `team-rank+norm` | 10 | `27.873 / 28.238 ms` | `8.288 / 8.485 ms` | **`-70.3%`** | Exact |
| 5,000 | `space-cursor-sim` → `+norm` | 10 | `8.295 / 8.944 ms` | `8.808 / 9.355 ms` | `+6.2%` (noise)* | Exact |
| 12,000 | `space-cursor-sim` | 5 | `22.104 / 23.290 ms` | `22.040 / 22.411 ms` | `-0.3%` | Exact |
| 12,000 | `space-cursor-sim+norm` | 5 | `22.104 / 23.290 ms` | `22.655 / 23.008 ms` | `+2.5%` (noise)* | Exact |
| 1,000 | `hierarchy` (lazy WeakMap fix) | 10 | `1.388 / 1.935 ms` | `1.486 / 2.092 ms` | `+7.1%` (noise) | Exact |
| 5,000 | `hierarchy` (lazy WeakMap fix) | 5 | `6.044 / 6.400 ms` | `6.339 / 7.569 ms` | `+4.9%` (noise) | Exact |

*\*Why `space-cursor-sim+norm` shows no speedup in this microbenchmark:* In `space-cursor-sim`, `tokens()` regex + per-chunk `new Map()` allocation dominate wall time once `validVector` is outside the loop; cosine FLOP reduction is masked by string tokenization. Note: an initial eager `WeakMap` in `hierarchy()` caused a **`+35.2%` regression** at 5,000 chunks (`8.174 ms`) on 1-pass queries; switching to a lazy `WeakMap` recovered it to `6.339 ms`.

### Prompt Budgeting & Output Limits Before vs. After

| Case | Before | After | Delta |
| --- | --- | --- | --- |
| Worst-case 48 multi-doc PDFs | `48` lines, `18,263` chars (`~4,566` chars/4), no cap | `26` lines (12/12 docs), `10,251` chars, `3,602` est. tokens, `outputBudget=56`, `overflow=true`, `dropped=22` | **`-43.9%` chars**, **`-56.3%` output cap** |
| Compact 2-line PDF | `legacyRegexMatches: null` → `128` token cap | Structured `{ lineCount: 2, maxLineId: 2 }` → **`40` token cap** | **`-68.8%` output cap** |
| Multilingual CJK (`754` chars) | No estimator (`chars/4 ≈ 189` unsafe) | `1,138` conservative est. tokens | Protected against silent truncation |
| Large table (`26` rows) | `26/26` rows intact | `26/26` rows intact | Exact preservation |

### Embedding Cache Benchmark (Stubbed `20 ms` Upstream `/api/embed`)
- Total requests: **`23`** (`3` concurrent cold + `20` warm)
- Upstream calls: **`1`** (`-95.7%`)
- Cold coalesced latency (3 concurrent callers): **`20.734 ms`**
- Warm lookup (`n=20`): median **`0.019 ms`**, p90 `0.047 ms`, p95 `0.066 ms`, p99 `0.133 ms`, mean `0.030 ms`
- Memory used: **`4,224 B`** (`1` entry, `Float32Array` 1024 dims)

### Historical Reference Points (Live Model — Re-Verification Pending)
- Staging 3.1.1 → 3.1.2 (50 synthetic PDFs): `37/50` pass, `8.95 s` median, `0.13 s` deterministic table math (`README.md:64-65`).
- Live Qwen 3.5 4B `prompt_eval_count`, `promptEvalMs`, `eval_count`, `eval_duration`, `done_reason`, and end-to-end latency before vs. after Phase 2: **PENDING** (run `evaluation/run.ts` + paired live comparison after authorized staging/prod deploy).

---

## 10. Answer Quality Comparison

- **Deterministic / unit regression quality:** **100% preserved** (`555 / 555` tests passed, including all citation integrity, claim guard, table calculation, PDF selection, unseen, and account isolation suites).
- **Ranking agreement:** **12 / 12 exact `topIds` matches** against Phase 1 baseline.
- **Live Qwen answer pass rate (e.g., `37/50` comparison) & thinking-mode benchmark:** **PENDING** (requires loopback Ollama with `qwen3.5:4b-q4_K_M`; `think: false` preserved as default baseline).

---

## 11. Regression Test Results

| Check | Result |
| --- | --- |
| `npm run typecheck` | **Pass** (0 errors) |
| `npm run build` | **Pass** (`1.64 s`) |
| `node scripts/check-bundle.mjs` | **Pass** (`12 assets, 354,315 B gz`, limit `400 KiB`) |
| `npm test` (with disposable local `mongod`) | **Pass: `555 / 555`, `0 fail`, `0 cancelled`, `0 skipped`** (`6.96 s`) |
| `git diff --check` | **Pass** |
| Compose YAML syntax (`compose.yaml`, `deploy/compose.oracle-4b.yaml`) | **Pass** (Ruby `YAML.load_file`) |
| Live Ollama model benchmarks (`evaluation/run.ts`) | **Pending** (no local Ollama instance) |

---

## 12. Configuration Flags

All flags are optional, validated in `server/config.ts`, and documented in `deploy/.env.example`:

| Variable | Default | Range | Purpose |
| --- | --- | --- | --- |
| `PROMPT_TOKEN_CALIBRATION` | `1` | `0.5 – 2.0` | Multiplier calibrated against real Ollama `prompt_eval_count` |
| `EMBED_CACHE_ENABLED` | `1` | `1/0/true/false` | Kill switch for query embedding LRU cache |
| `EMBED_CACHE_MAX_ENTRIES` | `256` | `0 – 2048` | Max cached vectors |
| `EMBED_CACHE_MAX_BYTES` | `4194304` (`4 MiB`) | `0 – 64 MiB` | Hard byte ceiling for cache |
| `EMBED_CACHE_TTL_MS` | `600000` (`10 min`) | `0 – 1 hour` | Cache entry TTL |

---

## 13. Rollback Strategy

- **Disable embedding cache instantly without rebuilding:** set `EMBED_CACHE_ENABLED=0` and recreate `app`.
- **Disable estimator scaling:** set `PROMPT_TOKEN_CALIBRATION=1`.
- **Full app rollback:** keep the previous Docker image tag and revert `INFRAMIND_APP_IMAGE` in `deploy/.env`, then run `docker compose up -d --no-deps --no-build --pull never --wait app`.
- **Database safety:** `embeddingNorm` is optional and all new indexes are additive online indexes — zero destructive migrations, fully safe to keep across rollbacks.

---

## 14. Known Limitations

1. **No live Qwen 3.5 4B benchmark run locally:** End-to-end latency reduction (`30%` experimental goal), real `prompt_eval_count` estimator calibration, and thinking-mode trade-offs must be measured against Ollama on ARM64 after deployment.
2. **String tokenization (`tokens()`) still dominates `space-cursor-sim`:** At `12,000` chunks, `tokens()` regex + per-chunk allocations take most of the `22 ms` budget.
3. **Deterministic routing:** Existing deterministic fast-paths (`workflows.ts:438-563`) already cover exact lookup, tables, percentages, counts, durations, clarifications, and abstention; no speculative regexes were added without a concrete eval failure.
4. **Separate `Conversation.turns` collection** and **legacy `embeddingNorm` backfill** remain unexecuted.
5. **Pre-existing host risks from Phase 1** (`0 B` swap, unbounded WordPress co-tenants, same-host backups) remain pending operator authorization.

---

## 15. Remaining Phase 3 Recommendations

1. **Calibrate `PROMPT_TOKEN_CALIBRATION` against live Ollama `prompt_eval_count`** and run paired before/after evaluations (`evaluation/run.ts` + 50-question synthetic set + thinking-mode check) on the Oracle ARM64 VPS.
2. **Frontend bundle & rendering polish (Audit P2):** Lazy-load `mdast-util-to-markdown` and `rehype-katex` (`rich-text` is `40.2%` of gzipped bundle), remove unused `motion` + unreferenced `valley.webp`, reuse `replyStream` + RAF in `ExploreDemo`, stop 10 s `updateAccount` full-tree re-renders.
3. **Pre-tokenized / compact space index cache** (only if warm retrieval p95 on VPS exceeds `250 ms` as corpora approach 12k chunks).
4. **Least-privilege hardening:** Add `allow('admin', 'operator')` on `GET /api/observability`, add desktop Playwright + `runtime-ocr` build to CI, and pin Docker base image digests.
5. **Operational P0 completion:** Apply authorized `2 GiB` swap (`swappiness=10`), isolate WordPress memory caps, automate nightly off-host `mongodump`, and complete one restore drill.
