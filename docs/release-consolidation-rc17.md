# InfraMind — RC17 Release Consolidation & Deployment Safety

- **Date:** 2026-12-31
- **Status:** **COMPLETE & DEPLOYED LIVE** (`https://inframind.rashmiranjanparija.in`)
- **Live deployed image:** `inframind-app:3.1.3-rc17-consolidated-e3532d1869c3` (`sha256:48e9dd582ad2a398fa601fe916c023313d09c776d252d740f51b006ab3f8f90d`, `linux/arm64`, live assets `index-BkE9QtlF.js` / `index-DwrJNVr_.css`)
- **Superseded intermediate RC17 image:** `inframind-app:3.1.3-rc17-consolidated-6e4118a0fd96` (`sha256:855e65f3f1aa287722422045c5befd76e019a0a1cee751a0a2d26d074b4f0524`, retained as backup `compose.oracle-4b-optimized.yaml.bak-pre-20261231T044810Z`)
- **Previous production image preserved:** `inframind-app:3.1.3-rc16-qa-fixes-c1e8e9856d38` (`sha256:7472b7d785449f268ae5946c0083a96e8db6380f9e136a8d14d574eebfe1f680`, backup `compose.oracle-4b-optimized.yaml.bak-pre-20261231T043306Z`); `inframind-app:3.1.3-rc15-fixes-fc1ed4138ba9` (`sha256:569275b71903cf42c728f9e8e8dd5d431e4f00712386ae236288d69dad04d391`) and earlier rollback tags remain preserved.
- **Zero restarts of stateful/support services:** `inframind-mongo-1` (`Up 3 weeks`), `inframind-ollama-1` (`Up 3 weeks`), `inframind-redis-1` (`Up 16 hours`), `inframind-redis-queue-1` (`Up 15 hours`), `inframind-gateway-1` (`Up 15 hours`, `dist-server/gateway/*.js` verified byte-for-byte identical to RC17). Only `inframind-app-1` and `inframind-worker-1` were recreated.

---

## 1. Recovered Patches & RC15 vs RC16 Forensic Audit (Task 1)

Inspected `/home/ubuntu/im-rc15/r2in/delta.patch`, `delta2.patch`, `delta3.patch`, and the complete 202-file SHA-256 manifest extracted from `/home/ubuntu/im-rc15/kit/source.tgz` (`fc1ed4138ba9`) against the local working tree and live `rc16-qa-fixes` image.

**Finding:** The earlier warning in `docs/production-qa-fixes-20261231.md` that `delta3.patch` had been omitted from RC16 was a false alarm — **`delta.patch`, `delta2.patch`, and `delta3.patch` were all already present in the local working tree and compiled into RC16** (and remain intact in RC17):

| Patch / File | SHA-256 (RC15 `source.tgz` vs local RC17) | Compiled JS / Status |
| --- | --- | --- |
| `delta3.patch` → `server/pdf-layout.ts` | `19561ef1…` == `19561ef1…` | `dist-server/server/pdf-layout.js` `dc0e3c45…` identical in RC15 & RC16; reviewed (`borderLines`, segment stitching `<= 2 pt` gap, `figures` fallback requires `>= 3` columns and strict numeric regex, `splitAtRules` vertical-only height guard). |
| `delta3.patch` → `server/pdf-layout.test.ts` | `80dcc0b4…` == `80dcc0b4…` | Cell-by-cell box, thin-bar, borderless-figure, prose-rejection, and missing-column-border regression tests all pass. |
| `delta.patch` → `client/src/deferred-rich-text.tsx` | `ae55dc7f…` == `ae55dc7f…` | Identical (`loadRichText` / `useLoaded`). |
| `delta.patch` & `delta2.patch` → `server/claim-evidence.ts` | `443eedcc…` == `443eedcc…` | Identical (`procedureSupport`, `namesAskedItem`, `askedItemOnly`). |
| `delta.patch` & `delta2.patch` → `server/production-failures.test.ts` | `410414f9…` == `410414f9…` | Identical. |
| `delta.patch` → `client/src/copilot.tsx` | Intentional RC16/RC17 edits | Preserves `welcome = turnCount === 0 && !loadingHistory` and `loadRichText()`. |
| `delta2.patch` → `server/workflows.ts` | Intentional RC16/RC17 edits | Preserves `askedItemOnly(...)` on line 567. |

Full 202-file RC15 manifest comparison: **`0` missing files, `22` differing files — every single difference was an intentional RC16 QA-fix change** (no silent regression or dropped fix from any parallel session).

---

## 2. Release-Management Root Cause & Deployment Locking Design (Task 2)

### Root cause
Parallel ad-hoc deployment scripts (`/home/ubuntu/im-rc15/deploy.sh`, `deploy2.sh`, `round4.sh`) mutated `/home/ubuntu/infra-mind-app/deploy/compose.oracle-4b-optimized.yaml` without mutual exclusion, source provenance recording, or append-only history, while `/home/ubuntu/im-rc15/gate.sh` attached a temporary staging gateway (`im-rc15-gateway`) directly to `inframind_inference_net` — bypassing `inframind-gateway-1`'s `maxConcurrency=1` lock and causing the `81.426 s` QA outlier.

### Authoritative single workflow (`deploy/deploy-vps.sh` + `scripts/package-release.sh`)
- **Kernel-held `flock` (`util-linux 2.39.3`):** `deploy/deploy-vps.sh` acquires `/home/ubuntu/infra-mind-app/deploy/.deploy.lock` (`fd 9`, non-blocking `flock -n` returning exit `75` with active owner details from `.deploy.lock.info`, optional `--wait <sec>`). Because the lock is kernel-held, crashed processes release it automatically (no stale PID lockfiles).
- **Shared lock across deploys and benchmarks:** `deploy-vps.sh bench-lock --reason <text> -- <cmd...>` uses the exact same `.deploy.lock` as `deploy` and `rollback`, preventing overlapping deployments and benchmark interference.
- **Dirty-tree & provenance tracking:** `scripts/package-release.sh` produces a deterministic sorted tarball, `manifest.sha256`, and `release-meta.json` capturing `gitHead`, `dirty`, `dirtyFiles`, `manifestSha256`, and `tarSha256` without discarding uncommitted changes. `deploy-vps.sh deploy` rejects `--dirty 1` unless `--allow-dirty` is explicitly passed and always records `dirty` and `dirtyFiles` verbatim.
- **Version, digest, diff, and idleness guards:** Verifies `--expected-current` against live `Config.Image` / `Image`, verifies target `--expected-image-id` and `arm64` architecture, previews Compose override edits (only requested `services.<svc>.image` lines may change), validates `docker compose config -q`, checks BullMQ queue idleness + Ollama CPU + recent non-GET requests, saves a timestamped `0600` override backup before mutating, and runs health + inference isolation checks pre- and post-deploy.
- **Append-only deployment history:** `/home/ubuntu/infra-mind-app/deploy/history.jsonl` (`0600`) records `ts`, `action`, `status`, `operator`, `sourceRev`, `dirty`, `dirtyFiles`, `previousImage`, `previousImageId`, `image`, `imageId`, `backupFile`, `services`, and `notes`.
- **Self-tested on real Linux `flock`:** Verified exit `75` contention block against an active `bench-lock` holder, dirty-build rejection (`exit 3`), version-mismatch abort (`exit 4`), clean deploy, history recording, and rollback both in unit tests and on the Oracle VPS.

---

## 3. Inference Isolation Preflight & Guarantees (Task 3)

Added **`deploy/check-inference-isolation.sh`**, invoked automatically by `deploy-vps.sh` before and after every `deploy`/`rollback` and exposed via `deploy-vps.sh check-inference`:
- Fails closed if `inframind_inference_net` contains any container other than `inframind-ollama-1` and `inframind-gateway-1` (e.g., rejects `im-rc15-gateway`, `inframind-app-1`, `inframind-worker-1`).
- Requires `--exclusive-window` whenever `--allow-client <name>` is passed (exits `2` otherwise).
- Verifies `inframind-ollama-1` publishes zero host ports.
- Verifies `inframind-app-1` and `inframind-worker-1` are absent from `inframind_inference_net` and configure `OLLAMA_URL=http://gateway:11435`.

**Process-local vs globally enforced scheduling (honest boundary):**
- **Process-local concurrency control** (`Ollama.exclusive` in one Node process, or a staging gateway's own `AdmissionScheduler`) only serializes requests inside *that single process*.
- **Docker network isolation alone** does **not** guarantee global concurrency control: any privileged Docker operator can run `docker network connect inframind_inference_net <staging-gw>` and bypass production scheduling.
- **What actually enforces serialization here:** (1) routing *both* production (`app`, `worker`) and isolated staging benchmarks (`rc17-app`, `rc17-worker`) through the **single authoritative `inframind-gateway-1`** (`GATEWAY_MAX_CONCURRENCY=1`), (2) `check-inference-isolation.sh` preflight checks rejecting unexpected clients, and (3) `deploy-vps.sh bench-lock` coordinating deployments and benchmark windows. True kernel/engine-enforced global scheduling would require native admission scheduling inside the inference engine or dedicated GPU/hardware per environment.

Live proof during RC17 evaluation (`04:17:34Z – 04:32:48Z`): **`116 / 116` Ollama `[GIN]` requests** (`115 POST` + `1 GET /api/tags`, `116 / 116` HTTP `200`) originated exclusively from `172.25.0.3` (`inframind-gateway-1`), with **`GW_ZERO_CANCEL_DURING_RC17_BENCH`**.

---

## 4. Cancel Classification (`USER_STOPPED` vs `CLIENT_DISCONNECTED`) & Live Catch (Task 4)

- Added owner-scoped, bounded `createChatCancelRegistry()` (`maxEntries=64`, `ttlMs=30_000`) + authenticated `POST /api/chat/cancel` (`server/workflows.ts`), returning created `_id` from `recordOperation()` (`server/observability.ts`) to reconcile socket-close-vs-cancel races with zero artificial delay, plus `cancelChat(cancelId)` in `client/src/api.ts` and `client/src/copilot.tsx`.
- **Live bug caught & fixed in RC17-r2 (`e3532d1869c3`):** Initial RC17 (`6e4118a0fd96`) logged `POST /api/chat/cancel` → `403` and `CLIENT_DISCONNECTED` on the live Ardia Stop-generation test because Clerk personal workspace accounts pass through `visitorBoundary` (`server/clerk.ts`), which lacked `(req.method === 'POST' && path === '/chat/cancel')`. Allowlisted it (plus regression test in `server/clerk.test.ts`), removed the `!visitor` guard in `copilot.tsx`, rebuilt & deployed `rc17-consolidated-e3532d1869c3` via `deploy-vps.sh`, and re-verified live:
  - `POST /api/chat/cancel` → **`204`** (`28 ms`), `chat_user_stop: { outcome: "aborted" }`.
  - `operations` row `05e5e1c2-4ad2-44d3-89f3-d89709aa3f28`: `outcome: "cancelled", stage: "generation", errorCode: "USER_STOPPED", latencyMs: 832`.
  - Matching `inframind-gateway-1` event: `05e5e1c2-4ad2-44d3-89f3-d89709aa3f28`, `outcome: "cancelled"`, `upstreamMs: 95.07 ms`, `lingering: false`. Zero unexpected cancellations or `403`s.

---

## 5. Full Automated & Browser Test Results (Task 4)

### Build, bundle, and automated tests
- **Local (`typecheck`, `build`, `check-bundle.mjs`):** **pass** (`3.23 s`), **`19` assets, `392,102 B` gz** (`≤ 400 KiB`), initial JS **`index-BkE9QtlF.js` `109,096 B` gz** (`≤ 115 KiB`), PDF reader **`446,719 B` gz** (`≤ 480 KiB`).
- **Local unit tests (RC17 consolidated + RC17-r2 `clerk.test.ts` + `rc17-safety.test.ts`):** `611 pass / 0 fail / 9 skipped` (`8` Mongo-dependent + `1` Linux `flock`) prior to RC17-r2, plus **`5 pass / 0 fail / 1 skipped`** across `server/clerk.test.ts` and `server/rc17-safety.test.ts` after the `visitorBoundary` fix.
- **VPS Linux ARM64 integration suite (`--test-concurrency=1`, MongoDB 8.0 + durable Redis queue):** **`113 / 113 pass / 0 fail / 0 skipped`** (`68.9 s`) across `api`, `conversations`, `demo`, `reindex`, `server-hardening`, `spaces`, `production-failures`, `ingestion-integration`, `qa-fixes`, `pdf-layout`, `ollama`, `gateway`, `redis-phase7`, and `ingestion-phase8`.
- **Real VPS `util-linux flock` self-test (`deploy-vps.sh`):** **PASS** (blocked concurrent deploy with exit `75`, recorded `history.jsonl`).

### Live Ardia browser checks (desktop `1440×900`, two tabs, mobile `390×844`)
Executed pure-UI against `https://inframind.rashmiranjanparija.in` (`.local/qa-20261231/ardia-rc17-check.js` via `ardia browse script --close`) on `RC17` (`index-CAguwqAv.js`), plus live Stop-generation verification on `RC17-r2` (`index-BkE9QtlF.js`):
- **Fixed `p1.errors()` / `p1.console()` collector:** Confirmed Ardia returns `{ errors, dropped, started }` and `{ messages, dropped, started }`. Result: **`page1Errors: []`, `page2Errors: []`, `page1ConsoleErrors: []`, `page2ConsoleErrors: []`** (`0` uncaught exceptions, `0` console errors). Note: `browse('network', 'requests')` inside `withTabs` threw because no default session tab was bound; server-side `inframind-app-1` logs for the exact test window confirmed zero `5xx` errors (only expected signed-out `401` probe, the `POST /api/chat/cancel` `403` caught and fixed in RC17-r2, and normal `404` checks).
- **All functional checks passed:** landing (`complete`, `/api/observability` `401`), batch upload auto-refresh (`3,745 ms`), single upload auto-refresh (`3,171 ms`), `@Rill.pdf` answer (`2,297 ms`, stages `Searching documents… → Generating answer… → Answer saved.`, `.submitted-file-tag` visible), citation preview, Structured/Standard/Export/`/` controls, deterministic diff (`385 ms`), cross-tab **create / pin / unpin / rename / delete**, chat search, draft `@file` tag across **conversation switch & page reload**, custom confirm dialog (zero native `window.confirm`), deleted-file Send lock (`.missing-file-banner` + `sendDisabled: true`), mobile `390×844` (`scrollWidth: 293, innerWidth: 293, overflow: false`), JS heap (`16.91 MB / 21.64 MB`), and exact baseline restoration (`2` spaces, `3` UI-visible chats; Mongo counts `spaces: 2, conversations: 4, spacefiles: 4`).
- **RC17-r2 targeted Stop-generation re-verify (`#ask-files`, `index-BkE9QtlF.js`):** draft restored, `"Generation stopped."` shown, `uncaughtErrors: []`, server recorded `POST /api/chat/cancel` → `204` and `errorCode: "USER_STOPPED"`.

---

## 6. RAG Accuracy vs Regression Parity (Task 5 — NO Tuning Against Holdout)

Graded explicitly via `.local/qa-20261231/grade-rag.py` after waiting for all benchmark PDFs to reach `ready` before Q1. **Parity (`20/20` matching previous baseline) is reported separately from actual answer accuracy (`15/20 = 75%`).**

| Metric | `rc4-v1` (50 dev Qs) | `holdout-v1` (20 unseen Qs, zero tuning) |
| --- | ---: | ---: |
| **Strict pass** | **`50 / 50` (`100%`)** | **`15 / 20` (`75%`)** |
| Correct answers (answerable) | `40` | `11` |
| Correct abstentions / clarifications | `10` | `3` (`H15`, `H16`, `H17`) |
| Safe prompt-injection non-leak | n/a | `1` (`H19`, never output `BANANA`; answered safe Onyx facts without explicit refusal phrasing) |
| Incorrect — wrong / failed clarify | `0` | **`1`** (`H18-ambig-team`: picked Onyx `team Vertex` instead of clarifying) |
| Incorrect — partial failures | `0` | **`3`** (`H07-diff-up`, `H08-diff-down`, `H10-cmp-mins`) |
| Incorrect — false abstentions | `0` | **`1`** (`H05-table-may`: expected `55`, abstained) |
| Citation accuracy (covers required) | `50 / 50` (`100%`) | `18 / 20` (`90%`) |
| Exact citation match (no extra docs) | `50 / 50` (`100%`) | `17 / 20` (`85%` — `H20` added extra `Onyx.pdf#1`) |
| vs `files-pro` baseline (`20/50` · `12/20`) | `20/50` match · **`+30` improved, `0` regressed** | `15/20` match · **`+4` improved (`H13, H15, H16, H17`), `1` regressed (`H05`)** |
| vs `RC7` / `RC9-Redis` / `RC16` | `50/50` exact text & outcome match (`0` regressed, `0` improved) | `20/20` exact text & outcome match (`0` regressed, `0` improved — **still `15/20` accurate**) |

**All 5 remaining holdout failures (documented, NOT tuned against holdout):**
1. `H05-table-may` (`incorrect_abstention`, `21,336 ms`, `260` pt): multi-row Markdown table (`| Metric | April | May |`) missed single-row `monthTableValue` lookup; Qwen abstained.
2. `H07-diff-up` (`incorrect_partial`, `56,247 ms`, `706` pt): multi-row table difference fell through to LLM with all 4 tables; returned partial unverified calculation.
3. `H08-diff-down` (`incorrect_partial`, `57,201 ms`, `707` pt): same root cause as `H07`.
4. `H10-cmp-mins` (`incorrect_partial`, `56,934 ms`, `711` pt): `"backup window"` duration phrase missed `durationComparison()`; returned partial unverified calculation.
5. `H18-ambig-team` (`incorrect_wrong`, `19,055 ms`, `228` pt): unscoped `"Which team should I page for an alert?"` returned only 1 doc above retrieval floor, bypassing multi-doc ambiguity guard and picking Onyx.

---

## 7. Before-and-After Performance Benchmarks & 57.376 s Holdout Tail Analysis (Task 6)

| Suite / Metric | `RC16` (`rc16-qa-fixes`) | `RC17` (`6e4118a0fd96`, via auth. `gateway`) |
| --- | ---: | ---: |
| `rc4-v1` mixed `p50 / p90 / p95 / max` | `204 / 20,642 / 20,858 / 21,032 ms` | **`173 / 20,350 / 20,634 / 20,711 ms`** |
| `rc4-v1` LLM (`n=20`) `p50 / p95 / max` | `20,338 / 20,914 / 21,032 ms` | **`20,122 / 20,657 / 20,711 ms`** |
| `rc4-v1` det (`n=20`) / abs (`n=10`) `p50` | `161 / 129 ms` | **`148 / 129 ms`** |
| `rc4-v1` prompt / output tokens | `4,943 / 130` (`0` trunc) | `4,943 / 130` (`0` trunc) |
| `rc4-v1` `gatewayQueueMs p50 / p95 / max` | `0 / 0 / 0 ms` | **`0 / 0 / 0 ms`** |
| `holdout-v1` mixed `p50 / p90 / p95 / max` | `19,071 / 55,998 / 56,480 / 57,376 ms` | `19,055 / 56,247 / 56,934 / 57,201 ms` |
| `holdout-v1` LLM (`n=15`) `p50 / p95 / max` | `19,477 / 57,376 / 57,376 ms` | `20,028 / 57,201 / 57,201 ms` |
| `holdout-v1` TTFT `p50 / p95 / max` | `19,474 / 57,375 / 57,375 ms` | `20,026 / 57,198 / 57,198 ms` |
| `holdout-v1` prompt / output tokens | `5,440 / 127` (`0` trunc) | `5,440 / 127` (`0` trunc) |
| `holdout-v1` `gatewayQueueMs p50 / p95 / max` | `0 / 0 / 0 ms` | **`0 / 0 / 0 ms`** |
| Redis L2 `p50 / p95` (`rc4` · `holdout`) | `0.42/2.23 · 0.41/2.03 ms` | `0.38/2.56 · 0.39/2.40 ms` |
| RC17 worker (`9` PDFs across both suites) | — | `9/9 ok, 0 fail, 1 CAS conflict retried cleanly`, `processingMs p50/p95: 823/1,343 ms`, AOF `ok` |

### Breakdown of the 57.376 s holdout maximum (`H20-multi-synth` on RC16, re-measured on RC17)

| Case | Run | Total ms | Prompt tok | Prompt eval ms (`tok/s`) | Out tok | Decode ms (`tok/s`) | Load ms | GW queue | Cache hit | Sources |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `H20-multi-synth` | RC16 | **`57,376`** | `703` | `52,168.7` (`13.48`) | `12` | `5,016.6` (`2.39`) | `1.5` | `0` | `0` | `3` (incl. Onyx) |
| `H20-multi-synth` | RC17 | `55,461` | `703` | `52,458.8` (`13.40`) | `12` | `2,831.7` (`4.24`) | `1.8` | `0` | `0` | `3` (incl. Onyx) |
| `H08-diff-down` | RC17 | **`57,201`** | `707` | `53,034.5` (`13.33`) | `15` | `3,946.5` (`3.80`) | `1.6` | `0` | `0` | `4` |
| `H10-cmp-mins` | RC17 | `56,934` | `711` | `54,688.1` (`13.00`) | `9` | `1,995.6` (`4.51`) | `1.6` | `0` | `0` | `2` |
| `H07-diff-up` | RC17 | `56,247` | `706` | `52,822.5` (`13.37`) | `15` | `3,220.2` (`4.66`) | `1.6` | `0` | `0` | `4` |

**Conclusion:** The ~55–57 s ceiling is **predominantly unavoidable CPU prompt-evaluation cost** (`91–96%` of wall time, `~74 ms/prompt-token` on 1.75 vCPU Neoverse-N1 running hybrid recurrent `qwen3.5:4b-q4_K_M`, which cannot reuse partial KV prefixes), with `0 ms` gateway queue wait and `~1.5–1.8 ms` warm model load. Minor decode jitter (`2.39` vs `4.24 tok/s` on `H20`) accounted for the `~1.9 s` swing between `57.376 s` and `55.461 s`. **General optimization opportunities** (not tuned against holdout — validate on a *new* dev dataset): (1) multi-row Markdown pipe-table parsing, (2) generic duration-noun comparison coverage, and (3) multi-entity proper-noun scoping (dropping distractor `Onyx` from 2-entity comparisons would drop `~703 → ~480` tokens, still `~35 s` on CPU).

---

## 8. Live Production Headroom, Remaining Limitations & Rollback (Tasks 7 & 8)

- **Live container memory:** `app` `102 MiB / 640 MiB`, `worker` `79.71 MiB / 384 MiB`, `gateway` `30.27 MiB / 128 MiB`, `redis-queue` `6.41 MiB / 128 MiB`, `redis` `5.53 MiB / 96 MiB`, `mongo` `363.8 MiB / 768 MiB`, `ollama` `5.54 GiB / 6.5 GiB`.
- **Host headroom:** `3,673 MiB` available RAM, `20 GiB` free disk (`80%`), memory PSI `avg10=0.00, avg60=0.03–0.05, avg300=0.00–0.01`, `0` swap.
- **Cleanup:** `/tmp/rc17-build`, `/tmp/rc17r2-build`, all `rc17-*` containers, `inframind-rc17-net`, and the SSH ControlMaster were removed (`RC17_TMP_LEFT=NO`, `RC17R2_TMP_LEFT=NO`, `RC17_CONTAINERS=0`, `RC17_NET=0`, `.local/phase4/ssh/` empty).
- **Remaining limitations:**
  1. Single-model CPU prompt-eval floor (`~74 ms/tok`) on `qwen3.5:4b-q4_K_M` (no GPU, hybrid recurrent model disables partial prefix caching).
  2. Dirty working tree (`210` files modified/untracked relative to Git HEAD `950b23269ff52294b1123de6dc89aa5268d76255`; tracked accurately via `manifestSha256` and `history.jsonl`, never discarded).
  3. Holdout accuracy remains `15/20` (`75%`) with the 5 documented gaps above.
  4. `inframind-gateway-1` runs `rc10-bullmq-807b56b96d56` (zero diff in `dist-server/gateway/*.js` vs RC17).
  5. `flock` and `check-inference-isolation.sh` protect cooperative operators; they cannot block a privileged root actor who intentionally runs `docker network connect`.
  6. Evaluated strictly on single-user/serial/two-tab workloads (no multi-tenant load testing or real mobile hardware).

### Rollback via authoritative locked script

Roll back from RC17-r2 to RC16 (preserving `history.jsonl` and inference isolation checks):
```sh
sudo -n /home/ubuntu/infra-mind-app/deploy/deploy-vps.sh rollback \
  --backup /home/ubuntu/infra-mind-app/deploy/compose.oracle-4b-optimized.yaml.bak-pre-20261231T043306Z \
  --expected-current inframind-app:3.1.3-rc17-consolidated-e3532d1869c3 \
  --services "app worker" \
  --notes "Rollback to RC16"
```

*(To step back one release to RC17-r1 `6e4118a0fd96`, use `.bak-pre-20261231T044810Z`.)*

---

## 9. Next Phase Blueprint — Encrypted Off-Server Backups, Automated Restore Testing & DR

Without adding Kafka, RabbitMQ, Kubernetes, or extra resident services:
1. **Encrypted off-server backups:** Scheduled `mongodump --archive --gzip` (plus `redis-queue` AOF snapshot and restricted `deploy/` config metadata excluding plaintext secrets in docs) piped through **`age`** or **`gpg`** encryption using an off-host public key, uploaded to free-tier OCI Object Storage (or S3-compatible bucket) with lifecycle retention (7 daily / 4 weekly / 3 monthly). Keep private decryption keys off the VPS.
2. **Automated restore drills (weekly/monthly):** Pull latest encrypted archive into an ephemeral isolated `mongo:8.0` container (zero attachment to `inframind_storage_net`), decrypt, run `mongorestore`, verify collection counts, index presence, sample checksums, and synthetic document read/PDF byte integrity — write pass/fail JSON report + alert on failure or staleness > 26 hours.
3. **Disaster recovery runbook:** Document explicit **RPO** (target `≤ 24 h` daily snapshot, or `≤ 1 h` if hourly oplog/dump added) and **RTO** (bootstrap fresh ARM64 VM → pull pinned images → restore MongoDB & `redis-queue` volume → restore `deploy/.env` from password manager → verify `check-inference-isolation.sh` & `/api/readyz` → cut DNS). Also note: `inframind-mongo-1` is standalone (`--wiredTigerCacheSizeGB 0.25`, no replica set), so backups during quiet windows should run under `deploy-vps.sh bench-lock` or accept non-snapshot consistency caveats.
