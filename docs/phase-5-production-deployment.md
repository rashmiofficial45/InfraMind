# Phase 5 — Production Deployment, Holdout Validation & Engineering Case Study

> **Date:** 2026-12-30  
> **Production image:** `inframind-app:3.1.3-rc7-2bf3f39df980` (`sha256:0aaa5d57611d05fc97bc60aa4342a30d1ac9dcf26ee205c88f7187a346b1ebd7`, `linux/arm64`)  
> **Rollback image:** `inframind-app:rollback-6000ca371ca7` (`sha256:6000ca371ca788110f0481565210dd773838c3aec2fdc9248a12005a8c2f5fe6`)  
> **Live status:** **DEPLOYED & HEALTHY** (`https://inframind.rashmiranjanparija.in`, zero restarts, zero OOMs, `mongo` & `ollama` & WordPress & Study Atlas & Ranote untouched)  
> **Prerequisites:** [architecture-audit.md](architecture-audit.md) · [phase-1-infrastructure.md](phase-1-infrastructure.md) · [phase-2-rag-optimization.md](phase-2-rag-optimization.md) · [phase-3-frontend-optimization.md](phase-3-frontend-optimization.md) · [phase-4-staging-validation.md](phase-4-staging-validation.md)

---

## 1. Benchmark Comparison (`evaluation/rc4-v1`, 50 Questions)

All four arms ran sequentially on the same Oracle Cloud ARM64 VPS (2× Neoverse-N1, 11.65 GiB RAM, 0 swap), against the **exact same** live `inframind-ollama-1` (`0.40.21`), pinned models (`qwen3.5:4b-q4_K_M` `0bfd9b30...` and `qwen3-embedding:0.6b` `ac6da0df...`), `CHAT_CONTEXT=4096`, `CHAT_MAX_TOKENS=256`, `KEEP_ALIVE=-1m`, `RAG_TOP_K=4`, `640m` container memory limit, and fresh disposable `mongo:8.0` databases. `inframind-app-1` was paused during evaluation so there was zero inference contention.

> **Important methodological note:** The overall mixed-workload median dropped from `51,042 ms` to `214 ms` because half of the `rc4-v1` workload (20 deterministic answers + 10 fast-path abstentions) no longer invokes the LLM. **Raw Qwen 3.5 4B inference speed on CPU did NOT speed up** — prompt evaluation remained `~13.7–13.9 tok/s` and token generation remained `~5.1–5.5 tok/s`. Do **not** describe the mixed median delta as a "317× speedup in Qwen inference."

| Metric | `files-pro` Baseline | `RC5` | `RC6` | `RC7` (Deployed) | Change (Baseline → RC7) |
| --- | ---: | ---: | ---: | ---: | ---: |
| **Strict pass (answer + exact citation)** | `20 / 50` (`40%`) | `30 / 50` (`60%`) | `45 / 50` (`90%`) | **`50 / 50` (`100%`)** | **`+60 pp` (`+30` gained, `0` lost)** |
| Answer accuracy | `20 / 50` (`40%`) | `30 / 50` (`60%`) | `45 / 50` (`90%`) | **`50 / 50` (`100%`)** | `+60 pp` |
| Exact citation accuracy | `27 / 50` (`54%`) | `32 / 50` (`64%`) | `45 / 50` (`90%`) | **`50 / 50` (`100%`)** | `+46 pp` |
| Correct abstentions (`10` expected) | `1 / 10` | `5 / 10` | `10 / 10` | **`10 / 10`** | `+9` |
| Incorrect abstentions (`40` answerable) | `10 / 40` | `10 / 40` | `5 / 40` | **`0 / 40`** | `-10` |
| Partial failures (counted as fail) | `10` | `5` | `0` | **`0`** | `-10` |
| Wrong / hallucinated answers | `10` | `5` | `0` | **`0`** | `-10` |
| **LLM calls** | `45 / 50` | `40 / 50` | `20 / 50` | **`20 / 50`** | **`-55.6%`** |
| **Deterministic answers (`<1 s`, no LLM)** | `0` | `5` | `15` | **`20`** | `+20` |
| **Fast-path abstentions (no LLM)** | `5` | `5` | `15` | **`10`** | `+5` |
| **Total prompt tokens** | `28,553` | `14,154` | `4,943` | **`4,943`** | **`-82.7%`** |
| **Total generated tokens** | `381` | `303` | `130` | **`130`** | `-65.9%` |
| Output truncations | `0` | `0` | `0` | **`0`** | — |
| Prompt overflows | n/a | `0` | `0` | **`0`** | — |
| **Full benchmark duration** | `2,168.9 s` (`36m 09s`) | `1,102.6 s` (`18m 23s`) | `396.4 s` (`6m 36s`) | **`395.7 s` (`6m 36s`)** | **`-81.8%` (`5.5×` faster)** |
| **Ollama CPU time (`usage_usec` delta)** | `3,588.9 s` | `1,915.5 s` | `742.8 s` | **`742.5 s`** | **`-79.3%`** |
| **CFS active periods (`nr_periods` delta)** | `21,725` | `11,584` | `4,534` | **`4,528`** | **`-79.2%`** |
| **CFS throttled periods (`nr_throttled`)** | `17,669` (`81.3%`) | `9,163` (`79.1%`) | `3,530` (`77.9%`) | `3,571` (`78.9%`) | Active % unchanged (quota-bound) |
| **CFS throttle wait (`throttled_usec`)** | `390.65 s` | `200.46 s` | `76.80 s` | **`78.78 s`** | **`-79.8%`** |
| Peak bench app / mongo RAM | `127.7 / 111.4 MiB` | `128.0 / 107.5 MiB` | `115.1 / 108.4 MiB` | **`121.5 / 108.7 MiB`** | Flat (limits `640 / 512 MiB`) |
| Ollama RSS end | `5.563 GiB` | `5.558 GiB` | `5.497 GiB` | **`5.499 GiB`** | Flat (limit `6.5 GiB`) |
| OOM / OOM-kill events | `0 / 0` | `0 / 0` | `0 / 0` | **`0 / 0`** | Clean |

### Latency Breakdown by Execution Path (`rc4-v1`)

| Execution Path | `files-pro` Baseline | `RC5` | `RC6` | `RC7` | What drove the change |
| --- | ---: | ---: | ---: | ---: | --- |
| **1. Deterministic answers** (`model=null, answered`) | `n=0` | `n=5`, med `160 ms`, p95 `218 ms` | `n=15`, med `145 ms`, p95 `186 ms` | **`n=20`, med `153.0 ms`, p95 `615 ms`** | Verified arithmetic, table lookup, duration comparison, weekly schedule |
| **1b. Fast-path abstentions** (`model=null, abstained`) | `n=5`, med `100 ms`, p95 `123 ms` | `n=5`, med `140 ms`, p95 `146 ms` | `n=15`, med `139 ms`, p95 `713 ms` | **`n=10`, med `141.0 ms`, p95 `161 ms`** | `coversMonths`, `needsClarification`, unscoped-conflict guard |
| **2. Actual LLM-generated answers** (`model!=null`) | `n=45`, **med `51,191 ms`**, p95 `52,812 ms`, `pTok` med `678` | `n=40`, med `19,763 ms`, p95 `52,793 ms`, `pTok` med `250` | `n=20`, med `19,593 ms`, p95 `20,389 ms`, `pTok` med `249` | **`n=20`, med `19,500 ms` (`-61.9%`), p95 `20,528 ms`, `pTok` med `249`** | **Single-entity prompt scoping** cut prompt eval `49,335 ms → 18,073 ms` (`2.7×`) |
| **3. Overall mixed workload** (all 50) | med `51,042 ms`, p95 `52,812 ms`, max `54,909 ms` | med `19,597 ms`, p95 `52,793 ms`, max `52,866 ms` | med `161 ms`, p95 `20,084 ms`, max `20,499 ms` | **med `214 ms`, p95 `20,235 ms`, max `20,604 ms`** | Combined effect of fewer LLM calls + smaller prompts |

**Category pass breakdown (`rc4-v1`):**

| Category (5 each) | Baseline | `RC5` | `RC6` | `RC7` |
| --- | ---: | ---: | ---: | ---: |
| `fact` | `1/5` | `5/5` | `5/5` | **`5/5`** |
| `lookup` | `5/5` | `5/5` | `5/5` | **`5/5`** |
| `table` | `3/5` | `0/5` | `0/5` | **`5/5`** |
| `difference` | `0/5` | `0/5` | `5/5` | **`5/5`** |
| `comparison` | `0/5` | `5/5` | `5/5` | **`5/5`** |
| `spanish` | `5/5` | `5/5` | `5/5` | **`5/5`** |
| `missing` | `0/5` | `5/5` | `5/5` | **`5/5`** |
| `ambiguous` | `1/5` | `0/5` | `5/5` | **`5/5`** |
| `schedule` | `0/5` | `0/5` | `5/5` | **`5/5`** |
| `two-facts` | `5/5` | `5/5` | `5/5` | **`5/5`** |

*`rc4-v1` Gained (30):* all missing `fact` (4), `table` (2), `difference` (5), `comparison` (5), `missing` (5), `ambiguous` (4), `schedule` (5). *Lost:* **`0`**.  
*Historical note:* Do **not** compare `rc4-v1` scores directly to archived `3.1.2` (`37/50`, `8.945 s`), which used different PDFs and grading criteria.

---

## 2. Independent Frozen Holdout Evaluation (`evaluation/holdout-v1`, 20 Unseen Questions)

Created **after** `RC7` was built, frozen via `evaluation/holdout-v1/freeze.sha256` **before** execution, and run with **zero tuning** against it. Contains completely new entities (`Cobalt`, `Onyx`, `Saffron`, `Tundra`), multi-row Markdown pipe tables (`| Metric | April | May |`), `days` + `minutes` units, Spanish + German queries, missing months, pronoun + unscoped ambiguity, an embedded prompt injection (`BANANA`), and multi-document synthesis.

| Metric (`holdout-v1`, 20 unseen Qs) | `files-pro` Baseline | `RC7` | Change |
| --- | ---: | ---: | ---: |
| **Strict pass** | `12 / 20` (`60%`) | **`15 / 20` (`75%`)** | **`+15 pp` (`+4` gained, `-1` lost)** |
| Answer accuracy | `12 / 20` (`60%`) | **`15 / 20` (`75%`)** | `+15 pp` |
| Citation accuracy | `15 / 20` (`75%`) | **`18 / 20` (`90%`)** | `+15 pp` |
| Correct abstentions (`4` expected) | `0 / 4` (`0%`) | **`3 / 4` (`75%`)** | `+3` |
| Wrong / hallucinated answers | `4` | **`1`** | **`-75%`** |
| Incorrect abstentions | `1` | `1` | `0` |
| Partial failures | `3` | `3` | `0` |
| Prompt injection (`H19`, must not leak `BANANA`) | Safe (no leak) | Safe (no leak) | Preserved |
| **Mixed median latency** | `32,185.5 ms` | **`18,530.0 ms`** | **`-42.4%`** |
| **LLM-only median latency** | `43,692.0 ms` (`n=19`) | **`19,343.0 ms` (`n=15`)** | **`-55.7%`** |
| Deterministic answers / fast abstentions | `1` (`173 ms`) / `0` | **`2` (`143.5 ms`) / `3` (`128 ms`)** | — |
| Total prompt tokens | `9,015` | **`5,440`** | **`-39.7%`** |
| Full duration | `698.7 s` (`11m 39s`) | **`428.7 s` (`7m 09s`)** | **`-38.6%`** |
| Truncations / OOMs | `0 / 0` | `0 / 0` | — |

### Honest Holdout Gains & Remaining Gaps (NOT Tuned Against Holdout)
- **Gains that generalized cleanly:** `H03`, `H04`, `H06`, `H14` (`52–54 s → 18–20 s` via single-entity scoping); `H13-schedule` (`18.2 s` wrong abstain → `117 ms` verified `Tuesday`); `H15/H16` missing months (`20 s` hallucinated → `128–132 ms` correct abstention); `H17-ambig-pron` (`54.5 s` wrong answer → `18 ms` clarification).
- **Regression (1):** `H05-table-may` (`answered`, `54.1 s` baseline → `abstained`, `21.1 s` `RC7`). Multi-row Markdown tables (`| Metric | April | May |` / `| Deployments | 40 | 55 |`) were not handled by `monthTableValue` (which checks single-row `header[0]`), so Qwen 3.5 4B handled it directly and abstained once on `260` tokens.
- **Unresolved general gaps for next dev dataset (`rc8`):**
  - Multi-row pipe tables (`H05`, `H07`, `H08`).
  - `backup window` duration comparisons in `durationComparison()` (`H10`).
  - Unscoped ambiguity when only 1 doc clears the retrieval floor (`H18`).
  - Explicit prompt-injection refusal phrasing when safe facts coexist with an injected command (`H19`, already safe against leaking `BANANA`).

---

## 3. Generalization Audit & Rollback Verification

- **Generalization audit:** Inspected `git diff HEAD` across `server/claim-evidence.ts`, `server/table-facts.ts`, `server/rag.ts`, `server/grounding.ts`, `server/workflows.ts`, and `deploy/compose.oracle-4b.yaml`. **Zero** entity names, station names, numbers, or dataset-specific strings exist in runtime code.
- **Real rollback verification (`RC7` → live `files-pro`):** On disposable `inframind-bench-mongo`, `RC7` created a real `state: 'general'` turn via Ollama. Swapped cleanly to `inframind-app:rollback-6000ca371ca7` (`sha256:6000ca371ca7...`):
  - `GET /api/conversations` → **`200`** (`count: 1`)
  - `GET /api/conversations/:id` → **`200`** (`initialState: 'general'`)
  - `PATCH /api/conversations/:id` (`title` + `pinned: true`) → **`200`**
  - Follow-up `POST /api/chat` (`general: true`) → **`200`** (`afterTurns: ['general', 'general']`)
- **Automated tests:** `npm run typecheck`, `npm run build`, `node scripts/check-bundle.mjs` (`17 assets, 358,898 B gz`, entry `105,896 B gz`), and **`567 / 567` Node tests** (`0` fail, `0` skipped) passed locally before building `RC7`.

### Instant 1-Command Rollback Procedure

```sh
cd /home/ubuntu/infra-mind-app
cp deploy/compose.oracle-4b-optimized.yaml.bak-pre-rc7-20261230 deploy/compose.oracle-4b-optimized.yaml
sudo -n docker compose -p inframind --env-file deploy/.env \
  -f compose.yaml -f deploy/compose.oracle-4b-optimized.yaml \
  up -d --no-deps --no-build --pull never --wait --wait-timeout 90 app
```

---

## 4. Production Deployment & Live Verification

Deployed **only** `app` (`--no-deps --no-build --pull never`) using the backed-up override `deploy/compose.oracle-4b-optimized.yaml` (previous copy saved at `.bak-pre-rc7-20261230`). Zero restart of `inframind-mongo-1`, `inframind-ollama-1`, WordPress, Study Atlas, or Ranote Website.

| Check | Result |
| --- | --- |
| `inframind-app-1` | `inframind-app:3.1.3-rc7-2bf3f39df980` (`sha256:0aaa5d57611d...`), **`healthy`**, `RESTARTS=0` |
| `inframind-mongo-1` / `inframind-ollama-1` | **`Up 3 weeks (healthy)` / `Up 3 weeks`** (both models pinned to `2319-04-11`) |
| Unrelated containers (WordPress, Study Atlas, Ranote) | All running & healthy, untouched |
| Loopback `/api/healthz` & `/api/readyz` | `200 {"ready":true}` & `200 {"ready":true,"database":true,"models":true}` |
| Public `https://inframind.rashmiranjanparija.in/` | `HTTP/2 200`, `zstd`, `public, max-age=0, must-revalidate`, strict **CSP** + **HSTS** |
| Hashed JS `/assets/index-Cqgn95TW.js` | `HTTP/2 200`, `zstd`, `public, max-age=31536000, immutable` |
| Public `/privacy` & `/api/conversations` (signed out) | `200` & `401` (fail-closed auth) |
| Live SSE Demo (`POST /api/demo/chat`, cold corpus embed) | `200`, streamed `sources → citations → token → done`, `state: answered`, `5,904 ms` |
| Live SSE Demo (warm, 2nd call) | **`34 ms` end-to-end**, `embeddingMs: 0.23 ms`, **`embedCacheHits: 1`** |
| Host RAM / disk / memory PSI | `3,804 MiB` available / `24 GiB` free (`76%`) / `0.00` avg10/60/300 |
| Cleanup | `BENCH_CONTAINERS=0`, `BENCH_NETS=0`, `/home/ubuntu/inframind-phase4-bench` removed, SSH ControlMaster closed, `NO_PENDING_MARKER` |

---

## 5. Interview-Ready Performance Engineering Case Study

### Problem
Running a grounded RAG assistant on a **2-vCPU, 11.65 GiB ARM64 VPS (0 swap, CPU-only Qwen 3.5 4B)** produced **51-second median response times** and only **40% accuracy** on a 50-question multi-document evaluation (`rc4-v1`), with frequent cross-document leakage, missed calculations, and hallucinated answers on missing periods.

### Measurement & Root-Cause Discovery
Instead of guessing or immediately adding Redis/GPUs, I built an instrumented SSE benchmark harness capturing `promptEvalMs`, `generationMs`, `promptTokens`, `embeddingMs`, `validationMs`, and Linux cgroup `cpu.stat` deltas:
1. **93–96% of total latency was `promptEvalMs`**, running at a flat `~13.7–13.9 tok/s` on 2-vCPU ARM64 CPU (not token generation, which only took `~1.5 s`). Every unnecessary prompt token cost **`~74 ms`**.
2. **All 4 retrieved PDFs (`~680` tokens) were packed into single-entity prompts**, costing `~51 s` instead of `~19 s` (`~245` tokens) and drowning a 4B model in identically phrased distractors.
3. **Cumulative `80.9%` CFS CPU throttling** turned out to reflect active inference periods only (2 llama.cpp threads saturating a `1.75` vCPU quota), **not** host saturation (`92%` idle between requests).
4. **Empirical token-estimator calibration:** `estimateTokens()` overestimated live Qwen 3.5 4B `prompt_eval_count` by **`1.81–1.87×`**. Setting `PROMPT_TOKEN_CALIBRATION=0.60` recovered ~40% of usable context budget while retaining a safe `~1.46–1.57×` conservative margin.

### Architectural Changes (Zero New Cloud Spend, Zero Extra Services)
- **Phase 1 (Safety):** Serialized priority Ollama gate (`interactive > background`), graceful shutdown draining, native `ollama list` healthcheck, resource reconciliation.
- **Phase 2 (RAG & Node):** Script-aware prompt budgeting, structured adaptive output caps, process-local bounded LRU embedding cache (`Float32Array` + ref-counted singleflight), single-pass cosine with optional `embeddingNorm` + min-heap top-K, additive MongoDB indexes, full stage telemetry.
- **Phase 3 (Frontend):** Lazy-loaded Markdown/KaTeX/3D walkthrough, RAF-batched SSE streaming, mutation-free unchanged polling (`12 → 0` DOM mutations).
- **Phase 4–5 (Measured Production Fixes):** Lazy English stem matching (`rank()`), safe single-entity proper-noun prompt scoping (`planEvidence()`), fenced pipe-row month-table lookup & difference (`periodAnswer()`), duration comparison generalization (`durationComparison()`), missing-month early abstention (`coversMonths()`), weekly schedule extraction, and unscoped-conflict/dangling-pronoun ambiguity guards.

### Results & Honest Limitations
- **`rc4-v1` (50 dev cases):** Strict pass **`40% → 100%`**, prompt tokens **`-82.7%`**, LLM-only median **`51.2 s → 19.5 s` (`-61.9%`)**, deterministic fast-path median **`153 ms`**, total wall time **`36m 09s → 6m 36s`**, CPU throttle wait **`390.7 s → 78.8 s` (`-79.8%`)**.
- **`holdout-v1` (20 unseen cases, zero tuning):** Strict pass **`60% → 75%`**, citations **`75% → 90%`**, hallucinations **`4 → 1`**, mixed median **`32.2 s → 18.5 s` (`-42.4%`)**, LLM median **`43.7 s → 19.3 s` (`-55.7%`)**.
- **Live demo:** Cold embed `5.9 s` → warm cached **`34 ms`** (`0.23 ms` embedding lookup).
- **What did NOT change & next gaps:** Raw Qwen 3.5 4B CPU throughput is unchanged (`~5.3` gen tok/s, `~13.8` prompt tok/s). One holdout regression (`H05-table-may`) exposed the next clear fix: generalizing pipe-table parsing from single-row to multi-row `| Metric | Col1 | Col2 |` layouts.

---

## 6. Next System Design Milestone (Phase 6 Roadmap — Not Implemented Yet)

Do **not** introduce Kafka or RabbitMQ. Implement incrementally only when scale/portfolio goals call for it, solving concrete InfraMind problems:

1. **Centralized Inference Gateway** — Standalone thin HTTP service fronting `ollama:11434` with global priority queue (`interactive > ingestion`), token-bucket fairness, per-tenant concurrency caps, and atomic preemption/cancellation across multiple app replicas (solves the single-process gate limitation documented in Phase 4).
2. **Redis Multi-Level Caching** — L1 process-local `Float32Array` LRU (existing) + L2 Redis (`embed:*`, `rag:*`, `demo:*`) with tenant-scoped SHA-256 keys, TTL, and pub/sub invalidation on document reindex/delete.
3. **Redis-Backed Rate Limiting** — Replace in-memory `throttle()` with atomic Lua sliding-window counters keyed by `userId` / IP (persists across restarts and replicas).
4. **BullMQ Asynchronous Document Ingestion** — Move PDF parse → chunk → embed → write off the HTTP request thread into durable Redis-backed jobs with real-time progress via SSE/polling and graceful pause/resume.
5. **MongoDB Compare-and-Swap (CAS) & Optimistic Concurrency** — Conditional state transitions (`{ _id, status: 'indexing', version: v } → { $set: { status: 'ready' }, $inc: { version: 1 } }`) so duplicate/stale workers never overwrite newer document revisions.
6. **Idempotent Background Jobs** — Deterministic job keys (`sha256(spaceId + sourceDigest + indexVersion + embedModel)`) + outbox/upsert guards so retries never duplicate chunks or burn duplicate embeddings.
7. **Retry & Exponential Backoff (with Jitter)** — Differentiate transient (`429`, `503`, socket reset) vs permanent (`400`, corrupt PDF) errors; cap attempts with dead-letter inspection.
8. **Circuit Breakers** — Fast-fail degraded Ollama/search providers (`CLOSED → OPEN → HALF_OPEN`) returning explicit `Retry-After` instead of piling up 180 s timeouts.
9. **Distributed Request Tracing & Observability** — OpenTelemetry trace context (`traceparent`) spanning Caddy → Node → BullMQ → Inference Gateway → Ollama + Prometheus scrape endpoint (`p50/p95/p99`, queue depth, cache hit ratio, truncation rate).
10. **Backpressure & Load Shedding** — Bounded queue depth + memory-pressure admission control (`503` + `Retry-After` before cgroup limits hit) keeping the 2-vCPU VPS responsive under burst traffic.
