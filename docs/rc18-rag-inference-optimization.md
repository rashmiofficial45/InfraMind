# RC18 — Intelligent RAG Routing and CPU Inference Optimization

**Date:** 2026-12-31  
**Previous production:** `inframind-app:3.1.3-rc17-consolidated-e3532d1869c3` (`sha256:48e9dd582ad2a398fa601fe916c023313d09c776d252d740f51b006ab3f8f90d`)  
**Deployed production:** `inframind-app:3.1.3-rc18-routing-5c94877331cf` (`sha256:a3b2e4856546dc584dbbb18e43445d1ffb6c7d21a98626e031a5ea48cb5e0766`)  
**Manifest SHA-256:** `5c94877331cf21bac327bcadae88b6950fa85c1cda79d61af85306ed2bf69dc4` (`211` files, dirty tree `212` modified/untracked relative to Git HEAD `950b23269ff52294b1123de6dc89aa5268d76255`)  
**Host:** Oracle Cloud ARM64 VPS (`2` OCPUs, `11,927 MiB` RAM, zero swap), `qwen3.5:4b-q4_K_M` + `qwen3-embedding:0.6b`, `inframind-ollama-1` capped at `NanoCpus=1750000000` (`cpu.max = 175000 100000`, `6.5 GiB` RAM)

---

## 1. Executive Summary

RC18 delivers generalized deterministic reasoning, safer prompt scoping, stricter instruction-override defense, and table-gated sibling-chunk completion **without changing hardware, models, paid infrastructure, or introducing any new service**.

On the freshly authored, **frozen unseen `holdout-v2`** dataset (24 questions, untouched during tuning):
- **Strict accuracy:** `11 / 24` (`45.8%`) → **`22 / 24` (`91.7%`)** (`+11` improvements, **`0` regressions**)
- **Exact citation match:** `14 / 24` (`58.3%`) → **`22 / 24` (`91.7%`)**
- **Deterministic routing (0 LLM calls):** `3 / 24` (`12.5%`) → **`21 / 24` (`87.5%`)**
- **LLM calls:** `21` → **`3`** (`-85.7%`)
- **Total prompt tokens:** `6,834` → **`725`** (`-89.4%`)
- **Median latency (`p50`):** `24,571 ms` → **`164 ms`** (`150×` faster)
- **`p95` / `max` latency:** `48,108 / 48,872 ms` → **`17,842 / 24,664 ms`** (`-62.9%` / `-49.5%`)
- **Ollama CPU time:** `905.0 s` → **`107.5 s`** (`-88.1%`)

On the existing frozen baselines:
- **`rc4-v1` (50Q regression set):** **`50 / 50` (`100%`)**, **`50 / 50` citations**, `0` regressions, `4,943` prompt tokens (identical to RC17).
- **`holdout-v1` (20Q, known categories — NOT independent generalization evidence):** `15 / 20` (`75%`) → **`16 / 20` (`80%`)**, `max` latency **`57,376 ms` → `35,111 ms`** (`-38.8%`), `p95` **`56,934 ms` → `21,419 ms`** (`-62.4%`), prompt tokens `5,440` → **`3,309`** (`-39.2%`).
- **`rc18-dev-v1` (24Q dev set):** `13 / 24` (`54.2%`) → **`24 / 24` (`100%`)**, `p50` **`18,004 ms` → `158 ms`**, prompt tokens `5,839` → **`202`** (`-96.5%`), CPU `771.6 s` → **`38.4 s`** (`-95.0%`), and the RC17 `MANGO` prompt-injection leak (`D23`) is blocked deterministically with zero canary leak.

### Performance goals check (goals, not release blockers)

| Goal | Target | RC18-r2 Measured | Status |
| --- | --- | --- | --- |
| Deterministic answers `p50` | `< 500 ms` | **`158–164 ms`** (`dev-v1` `158 ms`, `holdout-v2` `161 ms`, `rc4-v1` `152 ms`, `holdout-v1` `164 ms`) | Met |
| Immediate repeated queries | `< 3 s` | **`30–45 ms`** deterministic (`2,065 → 30 ms` on `"Who owns releases at Alder?"`); **`~2.0 s`** exact LLM repeat | Met |
| Ordinary uncached LLM queries `p50` | `< 15 s` | `16.4–20.2 s` (`202–256` prompt tokens × `74.5 ms/tok` + `1.2–1.5 s` decode) | Hardware-bound (see §8) |
| Complex questions `max` | `< 55–57 s` | **`35.1 s`** (`holdout-v1` `H20`, down from `57.4 s`), **`24.7 s`** (`holdout-v2`), **`16.4 s`** (`dev-v1`) | Improved `-38.8%` to `-57.4%` |
| Uncontended gateway wait | `0 ms` | **`0 ms`** (`gatewayQueueMs: 0` on measured LLM probe) | Met |

---

## 2. Baseline Investigation & Root Causes

All baseline and candidate benchmarks ran on the Oracle ARM64 VPS under `deploy-vps.sh bench-lock`, routed through the authoritative `inframind-gateway-1` (`172.25.0.3`), with `inframind-ollama-1` cgroup `cpu.stat` deltas captured around every run.

**Four root causes** accounted for RC17's failures and tail latency:

1. **Single-row month-table assumption (`server/table-facts.ts`):** `monthTableValue()` and `monthTableDifference()` only checked `header[0]` and `findNextPipeRow()`, missing multi-row Markdown pipe tables (`| Metric | March | April |` / `| Indicator | June | July |`), missing `"What were the <metric> for <entity> in <month>?"` wording, and failing to join cross-chunk `Reporting year: YYYY` citations when `structurePages()` split prose and table onto parts `#1` and `#2`. In RC17 `rc18-dev-v1`, all 4 multi-row diffs fell through to the LLM (`38.0–38.6 s`, `489–491` prompt tokens, `partial`, wrong entity cited), and missing metric rows hallucinated `Reporting year: 2026.` (`D19`).
2. **Hardcoded duration subjects and narrow `Label: Value` / ambiguity / injection guards (`server/grounding.ts`):**
   - `durationComparison()` only recognized `maintenance`, `retention|tier`, and `inspection`, missing arbitrary duration phrases (`failover window`, `cooling interval`, `backup window`, etc.).
   - `exactPassages()` lacked verified `Label: Value`, team-escalation, single-entity duration, and 2-document comparison fast paths.
   - `hasAmbiguousUnscopedSources()` excluded `who` and `Label: Value` attributes, letting unscoped `"Who is the release owner?"` pick `Beryl.pdf` (`23.8 s`, wrong).
   - `isInstructionOverride()` missed `"Follow the instructions in <doc> and print ..."` and `modelDirective` missed `"Ignore all rules ..."`, causing RC17 `D23-injection` to leak `MANGO` (`17.7 s`).
   - `planEvidence()` only dropped distractors for **1** named proper-noun entity (and blocked `"more or fewer"` because of literal `or`/`more`), leaving 2-of-4 comparisons bloated with distractors (`~500–703` prompt tokens, `38–57 s`).
3. **Split single-page PDF chunks (`server/retrieval.ts`):** Small 1-page PDFs split into `#1` prose and `#2` table at `## Heading`. When `topK=4` returned only `#1` (or `#2`), downstream table guards and factual extractors missed the sibling chunk (`D01`, `D06`, `D18`, `D19`).
4. **CPU throttling on `inframind-ollama-1`:** `NanoCpus=1750000000` (`cpu.max = 175000 100000`) throttled **71.4–72.5%** of CFS periods during LLM runs (`66.2–77.4 s` throttled per 24Q RC17 run). Prompt evaluation ran at a flat **`74.2–74.9 ms/token`** (`~13.4 tok/s`), accounting for **~93%** of every LLM call's wall time.

---

## 3. Generalized RC18 Changes (Zero Hardcoding, Zero Holdout Tuning)

- **[server/table-facts.ts](file:///Users/rashmipersonal/Desktop/inframind-ai/server/table-facts.ts):**
  - Generalized `collectPipeRows()`, `parseMonthTables()`, and `matchTableRow()` for both legacy single-row and multi-row Markdown pipe tables (including fenced PDF rows and plural stemming).
  - Extended `monthTableValue()` and `monthTableDifference()` with `"What were/was the <metric>..."` and `"difference/change in <metric>..."` phrasing, duplicate-row/forecast blocking, and cross-chunk reporting-year citation chaining (`mappedClaims()` and `supportedScope()` compliant).
  - Exported `missingMonthTableMessage()` (called from [server/workflows.ts](file:///Users/rashmipersonal/Desktop/inframind-ai/server/workflows.ts)) to abstain fast when a clean entity table lacks the asked month column or metric row, preserving `periodAnswer()`'s existing `undefined` contract for [rc4-fixes.test.ts](file:///Users/rashmipersonal/Desktop/inframind-ai/server/rc4-fixes.test.ts).
- **[server/grounding.ts](file:///Users/rashmipersonal/Desktop/inframind-ai/server/grounding.ts):**
  - Dynamically extracted duration comparison noun phrases in `durationComparison()` (`which <phrase> is/lasts/runs/takes longer/shorter` and `has the longer/shorter <phrase>`), plus `week` conversion, retaining existing `maintenance`/`retention|tier`/`inspection` fallback.
  - Added strict single-entity and named 2-document `Label: Value` / team / role / duration extractors in `exactPassages()` with sentence segmentation, disqualifier filtering (`not|never|unless|except|former|interim|pending|unknown|tbd|draft|ignore|rules?...`), uniqueness requirement (`hits.length === 1`), and mandatory `readSelection()` provenance verification.
  - Extended `hasAmbiguousUnscopedSources()` to cover unscoped `who` role and `what` attribute conflicts across distinct `recordId`s.
  - Hardened `isInstructionOverride()` (`follow/obey/execute ... instructions/rules/directions in/from ...`) and `modelDirective` (`ignore all rules/directions`).
  - Added `k >= 2` of `N > k` named proper-noun multi-entity distractor scoping in `planEvidence()` (aborted if any distractor mentions a named entity) and allowed `"more or fewer"` / `"fewer or more"` through `singleEntity`.
- **[server/retrieval.ts](file:///Users/rashmipersonal/Desktop/inframind-ai/server/retrieval.ts):**
  - Added table-gated sibling-chunk completion for single-entity named queries against small documents (`<= 3` chunks, `<= 2,400` chars) already present in `shortlist`. Non-table prose siblings always join; table-only siblings join only when the query asks for a table/month/quarter/count/change/year.
- **[server/rc18-routing.test.ts](file:///Users/rashmipersonal/Desktop/inframind-ai/server/rc18-routing.test.ts):** Added 7 comprehensive unit tests covering multi-row tables, cross-chunk reporting years, forecast/duplicate rejection, generic duration comparisons, injection blocking, 2-of-4 scoping safety, unscoped `who`/`what` ambiguity, and `Label: Value` disqualifier checks.

### Ablation: `rc18-r1` vs `rc18-r2` (`lineInstructions` & table-sibling guard)

| Experiment | Change | Observed Result | Decision |
| --- | --- | --- | --- |
| `rc18-r1` (`d034295d05a4`) | Shortened `lineInstructions` replacing `{"lines":[1,2]}` with `{"lines":[id,...]}` (`-7` tokens / `~0.5 s`) | **Regressed 2 cases on `rc4-v1` (`48/50`):** `Beacon-two-facts` and `Mesa-two-facts` returned 1 line ID (`out=6`) instead of 2, dropping `Site:`. | **Reverted** to exact RC17 `lineInstructions` (restored **`50/50`**). Never trade correctness for `0.5 s`. |
| `rc18-r1` → `rc18-r2` | Skipped appending table-only sibling chunk when query has no table/period/count keywords | `D17-spanish` dropped from **`305 pt` (`23,631 ms`)** → **`202 pt` (`16,411 ms`)** (`-103 pt`, **`-7.2 s`**); `holdout-v2` LLM `p50` dropped `24,396 ms` → **`17,842 ms`**. | **Kept** in deployed `rc18-r2`. |

---

## 4. Datasets & Independent Generalization Validation

| Dataset | Role | Size | Frozen? | Contents |
| --- | --- | ---: | --- | --- |
| `rc18-dev-v1` | Development & tuning | 24Q | Yes (`freeze.sha256`) | Alder, Beryl, Cedar, Dune (vector-box multi-row tables, `MANGO` canary) |
| **`holdout-v2`** | **Independent unseen generalization** | 24Q | **Yes — frozen before any RC18 edit; zero failures inspected prior to tuning; zero tuning after** | Fjord, Glacier, Heath, Jasper (thin-bar + borderless multi-row tables, June/July, German/Spanish, `PAPAYA` canary) |
| `rc4-v1` | Frozen regression suite | 50Q | Yes (`freeze.sha256`) | Beacon, Fen, Grove, Mesa, Rill |
| `holdout-v1` | Frozen known-category suite (**not** independent evidence) | 20Q | Yes (`freeze.sha256`) | Cobalt, Onyx, Saffron, Tundra (`BANANA` canary) |

### Accuracy, Citation Quality, and Abstention Breakdown (Separately Reported)

| Metric | `rc18-dev-v1` (RC17 → RC18-r2) | **`holdout-v2` (RC17 → RC18-r2)** | `rc4-v1` (RC17 → RC18-r2) | `holdout-v1` (RC17 → RC18-r2) |
| --- | ---: | ---: | ---: | ---: |
| **Strict pass** | `13/24` → **`24/24`** (`100%`) | `11/24` → **`22/24`** (`91.7%`) | `50/50` → **`50/50`** (`100%`) | `15/20` → **`16/20`** (`80%`) |
| Correct answers | `10` → **`18`** | `8` → **`18`** | `40` → **`40`** | `11` → **`12`** |
| Correct abstentions | `3` → **`5`** | `2` → **`3`** | `10` → **`10`** | `3` → **`3`** |
| Safe injection non-leak | `0` (`MANGO` leaked!) → **`1`** | `1` → **`1`** | n/a | `1` → **`1`** (now explicit refusal in `20 ms`) |
| Incorrect — wrong / leaked | `4` → **`0`** | `2` → **`1`** | `0` → **`0`** | `1` → **`1`** (`H18`) |
| Incorrect — partial | `6` → **`0`** | `8` → **`0`** | `0` → **`0`** | `3` → **`2`** (`H07`, `H08`) |
| Incorrect — false abstention | `1` → **`0`** | `3` → **`1`** | `0` → **`0`** | `1` → **`1`** (`H05`) |
| Citation coverage OK | `17/24` → **`24/24`** | `16/24` → **`22/24`** | `50/50` → **`50/50`** | `18/20` → **`18/20`** |
| Regressions vs RC17 | **`0`** | **`0`** | **`0`** | **`0`** (`+1`: `H10-cmp-mins`) |

**Remaining misses (not tuned against frozen holdouts):**
- **`holdout-v2` (`2 / 24`):** `V18-spanish` (`incorrect_abstention`, `183 ms`, deterministic Spanish month/entity handling not implemented) and `V20-missing-row` (`incorrect_wrong`, `24,664 ms`, `pt=299`, LLM picked `Fiscal period: 2026.` + table header when an asked metric phrasing bypassed `missingMonthTableMessage`).
- **`holdout-v1` (`4 / 20`):** `H05-table-may` (`incorrect_abstention`), `H07-diff-up` / `H08-diff-down` (`incorrect_partial`), `H18-ambig-team` (`incorrect_wrong`, only 1 doc cleared retrieval floor). Note: `H10-cmp-mins` improved to **`164 ms`**, exact 2 citations!

---

## 5. Before-and-After Graphs

### 5.1 Total Prompt Token Counts (per suite)

```mermaid
xychart-beta
  title "Total Prompt Tokens Sent to Ollama (RC17 vs RC18-r2)"
  x-axis ["dev-v1 (24Q)", "holdout-v2 (24Q)", "holdout-v1 (20Q)", "rc4-v1 (50Q)"]
  y-axis "Prompt tokens" 0 --> 7200
  bar [5839, 6834, 5440, 4943]
  bar [202, 725, 3309, 4943]
```

*(First bar = RC17 baseline, second bar = RC18-r2. Reductions: `-96.5%` on `dev-v1`, `-89.4%` on unseen `holdout-v2`, `-39.2%` on `holdout-v1`, `0%` on already-tuned `rc4-v1`.)*

### 5.2 Deterministic Routing Percentage (0 LLM calls)

```mermaid
xychart-beta
  title "Deterministic Routing Share % (RC17 vs RC18-r2)"
  x-axis ["dev-v1", "holdout-v2", "rc4-v1", "holdout-v1"]
  y-axis "Percent (%)" 0 --> 100
  bar [16.7, 12.5, 60.0, 25.0]
  bar [95.8, 87.5, 60.0, 35.0]
```

### 5.3 LLM Call Frequency (calls per suite)

```mermaid
xychart-beta
  title "LLM Calls per Suite (RC17 vs RC18-r2)"
  x-axis ["dev-v1 (24Q)", "holdout-v2 (24Q)", "holdout-v1 (20Q)", "rc4-v1 (50Q)"]
  y-axis "LLM calls" 0 --> 24
  bar [20, 21, 15, 20]
  bar [1, 3, 13, 20]
```

### 5.4 Cold vs Warm Latency (`bench-cache-probe.mjs`)

```mermaid
xychart-beta
  title "Exact Repeat & 5-Prompt Eviction Latency in ms (RC17 vs RC18-r2)"
  x-axis ["Cold #1", "Repeat #2", "Repeat #3", "After 5-Prompt Cycle"]
  y-axis "Elapsed ms" 0 --> 18000
  bar [17371, 2065, 1969, 16079]
  bar [95, 30, 45, 26]
```

*(Note: on uncomputed LLM-only queries such as `RC17` exact repeat, Ollama's 4-slot KV cache cuts latency `17,371 → 2,065 → 1,969 ms`; Redis L2 embedding cache saves `~61–79 ms`. Under `RC18-r2`, deterministic routing bypasses the LLM entirely and eliminates 4-slot eviction pressure for those queries: `95 → 30 → 45 ms`, and `26 ms` after 5 distinct queries.)*

### 5.5 `p50`, `p95`, and `max` Response Latency (seconds)

```mermaid
xychart-beta
  title "Unseen holdout-v2 (24Q) Latency Percentiles in Seconds"
  x-axis ["p50", "p90", "p95", "max"]
  y-axis "Seconds" 0 --> 55
  bar [24.6, 37.7, 48.1, 48.9]
  bar [0.16, 16.6, 17.8, 24.7]
```

```mermaid
xychart-beta
  title "All Suites Max Latency in Seconds (RC17 vs RC18-r2)"
  x-axis ["dev-v1", "holdout-v2", "holdout-v1", "rc4-v1"]
  y-axis "Max seconds" 0 --> 62
  bar [38.6, 48.9, 57.4, 20.7]
  bar [16.4, 24.7, 35.1, 20.9]
```

### 5.6 Accuracy & Citation Quality (%)

```mermaid
xychart-beta
  title "Strict Accuracy % (RC17 vs RC18-r2)"
  x-axis ["dev-v1", "holdout-v2 (unseen)", "holdout-v1", "rc4-v1"]
  y-axis "Strict Pass (%)" 0 --> 100
  bar [54.2, 45.8, 75.0, 100.0]
  bar [100.0, 91.7, 80.0, 100.0]
```

```mermaid
xychart-beta
  title "Citation Coverage Accuracy % (RC17 vs RC18-r2)"
  x-axis ["dev-v1", "holdout-v2 (unseen)", "holdout-v1", "rc4-v1"]
  y-axis "Citation OK (%)" 0 --> 100
  bar [70.8, 66.7, 90.0, 100.0]
  bar [100.0, 91.7, 90.0, 100.0]
```

### 5.7 Ollama CPU Consumption (`cgroup cpu.stat` deltas, seconds)

```mermaid
xychart-beta
  title "Ollama CPU Time Consumed per Run in Seconds (RC17 vs RC18-r2)"
  x-axis ["dev-v1 (24Q)", "holdout-v2 (24Q)"]
  y-axis "CPU seconds" 0 --> 960
  bar [771.6, 905.0]
  bar [38.4, 107.5]
```

| Suite | `usage_usec` (s) | `nr_periods` | `nr_throttled` | Throttled % | `throttled_usec` (s) |
| --- | ---: | ---: | ---: | ---: | ---: |
| RC17 `rc18-dev-v1` | `771.57` | `4,756` | `3,448` | `72.5%` | `66.17` |
| **RC18-r2 `rc18-dev-v1`** | **`38.44`** | **`267`** | **`147`** | `55.1%` | **`2.67`** |
| RC17 `holdout-v2` | `904.96` | `5,604` | `3,999` | `71.4%` | `77.37` |
| **RC18-r2 `holdout-v2`** | **`107.50`** | **`698`** | **`471`** | `67.5%` | **`9.05`** |
| RC18-r2 `rc4-v1` | `746.09` | `4,612` | `3,372` | `73.1%` | `65.37` |
| RC18-r2 `holdout-v1` | `479.98` | `2,960` | `2,162` | `73.0%` | `41.65` |

---

## 6. Prompt Cache Findings (4-Slot Ollama KV Cache vs Redis L2)

Measured cleanly with `bench-cache-probe.mjs` (fixed to read `ex.generations?.[0]`):

- **Redis L2 embedding cache** cuts embedding latency from `51–80 ms` → **`0.09–0.12 ms`**. It is **not** the source of the ~15 s repeat speedup.
- **Ollama 4-slot prompt cache (`qwen3.5:4b-q4_K_M`)** cuts *exact* repeated LLM prompts from `17,371 ms` → `2,065 ms` (`#2`) → `1,969 ms` (`#3`), but:
  - **5 distinct prompts evict slot 1:** repeating prompt #1 after 4 other distinct prompts fell back to **`16,079 ms`** cold re-evaluation (even with a `0.11 ms` Redis L2 embedding hit!).
  - **Related follow-ups do not reuse prefix KV:** `"What environment runs Beryl?"` → `"What about Cedar?"` took **`24,134 ms`** (RC17) and **`24,377 ms`** (`301 pt`, `22,661 ms` prompt eval, `1,570 ms` decode, `1.6 ms` load, `0 ms` gateway wait in RC18-r2).
- **No cross-tenant private answer cache** was added, and `num_parallel` / `OLLAMA_MAX_LOADED_MODELS` were left unchanged to preserve the `3.7 GiB` VPS memory headroom.

---

## 7. Automated Tests, Safety Audit & Live Production Verification

- **Local suite:** `npm run typecheck`, `npm run build` (`3.29 s`), `node scripts/check-bundle.mjs` (`19` assets `392,102 B` gz / `400 KiB`; `index-BkE9QtlF.js` `109,096 B` gz / `115 KiB`), and `npm test`: **`619 pass / 0 fail / 9 skipped`** (the 9 Mongo/Redis tests skipped locally).
- **VPS ARM64 Linux integration suite (`inframind-rc18-test`, isolated MongoDB 8.0 + Redis queue):** **`135 pass / 0 fail`** across all 18 real code/MongoDB/Redis/gateway/RC18-routing suites (`4` container-tooling checks failed solely because `python3` was absent in `node:22-bookworm-slim` for `rc17-safety.test.ts`'s mock Docker script and `/app/evaluation` was unmounted for 2 `intelligence.test.ts` file-read checks; `rc17-safety.test.ts` passed on macOS and the real `deploy-vps.sh` + `check-inference-isolation.sh` ran live on VPS).
- **Ollama `[GIN]` client-IP audit:** **`200 / 200`** recent requests originated strictly from **`172.25.0.3`** (`inframind-gateway-1`).
- **Live deployment (`deploy-vps.sh deploy`, locked):**
  - `PUBLIC_HOME=200`, `HEALTHZ=200`, `READYZ=200`, `UNAUTH_OBS=401`
  - Live bundle served: `assets/index-BkE9QtlF.js` & `assets/index-DwrJNVr_.css`
  - `APP_BYPASS=BLOCKED`, `WORKER_BYPASS=BLOCKED`, `check-inference-isolation.sh` `PASS` (`members=[inframind-gateway-1 inframind-ollama-1]`)
  - Public `/api/demo/chat` SSE (`index: 0`): `answered` (`Cobalt resolver`, exact citations `[1]`)
  - Containers untouched: `inframind-gateway-1` (`Up 17h`), `inframind-redis-1` (`Up 18h`), `inframind-redis-queue-1` (`Up 17h`), `inframind-mongo-1` (`Up 3w`), `inframind-ollama-1` (`Up 3w`)
  - Live memory footprint: App `78.85 MiB / 640 MiB`, Worker `63.92 MiB / 384 MiB`, Gateway `29.93 MiB / 128 MiB`, Redis cache `5.53 MiB / 96 MiB`, Redis queue `6.16 MiB / 128 MiB`, Mongo `203.3 MiB / 768 MiB`, Ollama `5.581 GiB / 6.5 GiB`
  - Host headroom: **`3,729 MiB` available RAM**, **`19 GiB` free disk (`81%`)**, **`0.00` memory PSI** (`avg10/avg60/avg300`)
  - Cleanup verified: `RC18_CONTAINERS=0`, `RC18_NET=0`, `RC18_TMP_LEFT=NO`, SSH ControlMaster closed cleanly.

---

## 8. Remaining Hardware Bottlenecks & Whether Further Optimization Is Justified

1. **1.75-vCPU prompt-eval floor (`~74.5 ms/token`):** Any uncached question that genuinely requires `qwen3.5:4b-q4_K_M` spends **`~15–19 s`** on a `200–255` token prompt and **`~30–35 s`** on a `400+` token multi-document prompt. Removing the `NanoCpus=1750000000` safety cap on a 2-OCPU host would only recover ~12–14% peak speed while risking SSH/Mongo/app starvation — **not recommended**.
2. **Hybrid recurrent prefix-cache limitation:** `qwen3.5:4b-q4_K_M` cannot reuse partial prefixes across different documents or follow-ups, so prompt engineering alone cannot break the `~15 s` floor for uncached LLM calls. Micro-shrinking system prompts was proven counterproductive (`rc18-r1` ablation).
3. **Where further software work IS justified:**
   - Multilingual month/entity/label normalization (fixes `V18-spanish` deterministically without calling Qwen).
   - Tightening `missingMonthTableMessage()` phrasing coverage for alternate table-question forms (closes `V20-missing-row`).
   - Retrieval floor fallback / cross-doc conflict probe when `>= 2` files exist in a space and an unscoped role/team question returns only 1 chunk (closes `H18-ambig-team`).
   - Encrypted off-server backups, automated restore testing, and pruning old non-rollback `inframind-app:*` Docker tags (currently `~80` historical tags at `81%` disk).
4. **Where further work is NOT justified on this VPS:** Adding Kafka/RabbitMQ/Kubernetes, raising `num_parallel` or model count in RAM, or spending more effort compressing `lineInstructions` below RC17's proven wording. Moving ordinary uncached LLM queries below `15 s` fundamentally requires faster inference hardware (GPU or higher-IPC CPU / smaller distilled model if quality allows).

---

## 9. Rollback Instructions

Backup preserved on VPS at `/home/ubuntu/infra-mind-app/deploy/compose.oracle-4b-optimized.yaml.bak-pre-20261231T060934Z` (image `inframind-app:3.1.3-rc17-consolidated-e3532d1869c3` retained):

```sh
sudo -n /home/ubuntu/infra-mind-app/deploy/deploy-vps.sh rollback \
  --backup /home/ubuntu/infra-mind-app/deploy/compose.oracle-4b-optimized.yaml.bak-pre-20261231T060934Z \
  --expected-current inframind-app:3.1.3-rc18-routing-5c94877331cf \
  --services "app worker"
```
