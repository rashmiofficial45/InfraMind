# Phase 1 — Production Safety & Configuration Hygiene

> **Date:** 2026-12-30  
> **Branch:** `codex/chat-visual-refresh` (base commit `950b232`, `v3.1.3`)  
> **Production status:** **NOT modified or deployed.** All changes remain local in the repository for review. No production containers were restarted, no WordPress services were touched, and no swap/sysctl changes were applied.  
> **Prerequisite:** [docs/architecture-audit.md](architecture-audit.md)

---

## 1. Root Cause Analysis

Read-only inspection of the live Oracle Cloud ARM64 VPS (`aarch64`, 2× `Neoverse-N1`, 11.65 GiB RAM, `0 B` swap, `96 G` disk at `75%`) identified five distinct root causes behind tail latency, OOM exposure, and operational drift:

1. **Multi-threaded llama.cpp vs. CFS CPU quota (not host saturation):**  
   At idle, host CPU was **92.4% idle** (`7.5%` busy, `0.07%` steal across a 15.005 s sample). During that same interval, `inframind-ollama-1` recorded `+0` new CFS periods (`1,832,184 → 1,832,184`) and `+626 µs` usage. The cumulative `80.9%` throttling ratio (`1,482,567 / 1,832,141` periods) reflects *active inference periods only*, when 2-core llama.cpp threads exhaust a `1.75` vCPU quota (`cpu.max=175000 100000`) within ~87.5 ms of each 100 ms CFS period (plus earlier periods when the quota was `1.5` vCPU).
2. **Memory overcommitment with zero swap and unbounded co-tenants:**  
   `/proc/meminfo` shows `MemTotal: 12,213,568 kB` (`11.65 GiB`), `SwapTotal: 0 kB`, `CommitLimit: 6,106,784 kB` (`5.82 GiB`), and **`Committed_AS: 14,169,892 kB` (`13.51 GiB` — 116% of RAM)**. The three `wordpress-playground-*` containers have **no memory or CPU limits** (`mem=0`, `nanocpus=0`). Meanwhile, `inframind-ollama-1` holds `5.676 GiB` anonymous memory (`6.148 GB` current / `6.979 GB` max) and hit its cgroup memory ceiling **`max = 107,988` times** (`oom=0`, `oom_kill=0`, `pgmajfault=388`).
3. **Configuration drift and per-request API override of `KEEP_ALIVE`:**  
   Docker Compose labels prove production runs `compose.yaml` + the **untracked** `~/infra-mind-app/deploy/compose.oracle-4b-optimized.yaml` (which pins `KEEP_ALIVE: "-1m"`, `INFRAMIND_TRUSTED_PROXY: "172.20.0.1"`, hardcoded `/home/ubuntu/inframind-builds/scroll-story-20261229`, and `cpus: 1.75`), while the repository's `deploy/compose.oracle-4b.yaml` had `KEEP_ALIVE: 2m`. Critically, `server/ollama.ts` sends `keep_alive: this.config.keepAlive` on **every** `/api/embed`, `/api/chat`, and `/api/generate` call — so **app-level `KEEP_ALIVE` overrides server-level `OLLAMA_KEEP_ALIVE`**.
4. **Missing Ollama healthcheck & premature dependency readiness:**  
   `compose.yaml` previously used `depends_on.ollama.condition: service_started` with no healthcheck on `ollama`. Live inspection confirmed `ollama/ollama:0.40.21` ships **only `/usr/bin/ollama` and `/usr/bin/sh`** (no `curl`, `wget`, `nc`, or `busybox`). A naive `curl` probe would fail permanently.
5. **Unserialized cross-lane Ollama calls & abrupt shutdown:**  
   Previously, `Ollama.exclusive()` permitted `'chat'` and `'files'` lanes to hit the single `OLLAMA_NUM_PARALLEL=1` Ollama container simultaneously during PDF uploads and interactive queries. In addition, `server/index.ts` attempted MongoDB connect only once (no exponential backoff), lacked explicit HTTP server timeouts, and lacked a graceful drain signal on `/api/readyz` during `SIGTERM`.

---

## 2. Current vs. Proposed Architecture

No Redis, Kafka, BullMQ, Kubernetes, or extra databases are added. All improvements stay proportional to a single 2-vCPU ARM64 VPS.

```mermaid
flowchart LR
  subgraph Current["Current Live Baseline"]
    C_App["app (640 MiB)<br/>dual-lane -> concurrent Ollama hits<br/>no startup backoff / draining flag"]
    C_Oll["ollama (6.5 GiB, 1.75 vCPU)<br/>NO healthcheck<br/>untracked override"]
    C_WP["wordpress (3)<br/>UNLIMITED RAM / CPU"]
    C_Host["Host: 11.65 GiB RAM, 0 B swap"]
  end

  subgraph Proposed["Proposed Phase 1 Architecture (Repo Ready)"]
    P_App["app (640 MiB mem_limit, 160 MiB resv)<br/>Mongo backoff + drain /api/readyz<br/>serialized priority model gate<br/>(interactive > background, fair after 2 skips)<br/>Retry-After: 5 on overload"]
    P_Oll["ollama (6.5 GiB limit, 5.75 GiB resv, 1.75 vCPU)<br/>native healthcheck: ollama list (80 ms, zero inference)<br/>version-controlled deploy/compose.oracle-4b.yaml"]
    P_WP["wordpress (3) — SEPARATE PLAN ONLY<br/>nginx 64m · php 384m · mariadb 512m"]
    P_Host["Host (deferred): evaluate 2–4 GiB swap<br/>for emergency OOM resilience only"]
  end

  Current -.->|"reconcile + harden (no deploy yet)"| Proposed
```

---

## 3. Current vs. Proposed Resource Allocations

### Host & Daemon Baseline (Measured Read-Only, 2026-12-30)

| Component | Measured RSS / Usage | Notes |
| --- | ---: | --- |
| Physical host RAM | `11,927 MiB` (`11.65 GiB`) | `MemAvailable: 3,955 MiB` (`3.86 GiB`), `Buff/Cache: 3.7 GiB` |
| Swap | `0 B` | `vm.swappiness=60`, `vm.overcommit_memory=0`, `vm.overcommit_ratio=50` |
| Disk (`/dev/sda1`) | `72 G / 96 G` (`75%`), `25 G` free | Inodes: `9%` used (`1.16M / 12.98M`). Steady-state I/O low (`~0.3%` busy over 32d uptime). |
| `dockerd` + `containerd` | `160 MiB` + `76 MiB` (`~236 MiB`) | `0.3%` CPU each |
| `systemd-journald` + `snapd` + shims | `66 MiB` + `32 MiB` + `~75 MiB` | `~175 MiB` combined |
| `caddy` (host proxy) | `40 MiB` | Listens `:80`, `:443`, `127.0.0.1:8080` → `127.0.0.1:3001` |
| Kernel / OS reserve | `~250 MiB` slab unrec. (`256,616 kB`) | Keep `>= 1.0 GiB` OS + daemon + filesystem cache buffer |

### Container Memory & CPU Budget

| Service | Live Used | Live Limit / CPU | Proposed Limit | Proposed Reservation | Status in Phase 1 |
| --- | ---: | --- | ---: | ---: | --- |
| `inframind-ollama-1` | `5.704 GiB` (`anon 5.676 GiB`) | `6.5 GiB` / `1.75` vCPU | **`6656m` (6.5 GiB)** / `1.75` vCPU | **`5888m` (5.75 GiB)** | Reconciled in repo; NOT shrunk below active working set |
| `inframind-mongo-1` | `174.8 MiB` (cgroup `326 MiB` w/ cache) | `768 MiB` / uncapped | **`768m`** (WT `0.25 GB`) | **`256m`** | Reconciled in repo |
| `inframind-app-1` | `102.4 MiB` | `640 MiB` / uncapped | **`640m`** | **`160m`** | Reconciled in repo |
| `study-atlas-database-1` | `57.0 MiB` | `1 GiB` / `1.00` vCPU | Unchanged | — | Out of scope (unrelated stack) |
| `study-atlas-worker-1` | `63.3 MiB` | `1 GiB` / `0.80` vCPU | Unchanged | — | Out of scope |
| `study-atlas-student-1` | `145.3 MiB` | `768 MiB` / `0.75` vCPU | Unchanged | — | Out of scope |
| `study-atlas-admin-1` | `158.7 MiB` | `768 MiB` / `0.75` vCPU | Unchanged | — | Out of scope |
| `ranote-website-1` | `70.8 MiB` | `768 MiB` / `1.00` vCPU | Unchanged | — | Out of scope |
| `wordpress-playground-nginx-1` | `3.6 MiB` | **UNLIMITED** / **UNLIMITED** | Recommend `64m` / `0.25` vCPU | `16m` | **Plan only — NOT applied** |
| `wordpress-playground-wordpress-1` | `123.1 MiB` | **UNLIMITED** / **UNLIMITED** | Recommend `384m` / `0.50` vCPU | `128m` | **Plan only — NOT applied** |
| `wordpress-playground-db-1` | `115.8 MiB` | **UNLIMITED** / **UNLIMITED** | Recommend `512m` / `0.50` vCPU | `192m` | **Plan only — NOT applied** |
| **InfraMind subtotal** | **`~5.98 GiB`** | `7.88 GiB` | `7.88 GiB` | **`6.16 GiB`** | Fits comfortably inside `11.65 GiB` host |
| **Observed total (all 11 containers + daemons)** | **`~6.98 GiB`** | `12.13 GiB` (excl. WP!) | `13.06 GiB` worst-case caps | — | Worst-case caps exceed RAM; safe *only* because co-tenants average `< 800 MiB` |

> **Important honesty note:** Even after capping WordPress, the sum of hard `mem_limit` ceilings across all 11 containers (`13.06 GiB`) still exceeds `11.65 GiB` physical RAM because `study-atlas` and `ranote` hold `4.25 GiB` of mostly unused limits (`~500 MiB` active). Do **not** raise any limits. If co-tenants ever grow beyond `~1.5 GiB` active combined RAM, reduce unused limits on those stacks or move Ollama to a dedicated instance.

### Isolated WordPress Limit Plan (Requires Explicit Authorization)

Do **not** modify `wordpress-playground` without authorization. Recommended isolated change in its own Compose file:
- `nginx`: `mem_limit: 64m`, `cpus: 0.25`
- `wordpress` (`7.2-php8.4-fpm`): `mem_limit: 384m`, `cpus: 0.50` (adjust `pm.max_children` accordingly if increased traffic occurs)
- `db` (`mariadb:11.8`): `mem_limit: 512m`, `cpus: 0.50`
- Apply with `docker compose up -d --no-build` inside the WordPress project only, monitor `docker stats` and `memory.events` for 24 h, rollback by restoring the previous Compose file.

### Swap Evaluation (Decision: Recommend 2 GiB, Deferred — Do Not Create Yet)

- **Why swap helps:** With `0 B` swap and `Committed_AS` at `116%` of RAM, any brief co-tenant spike or PDF burst invokes the Linux OOM killer immediately — and `inframind-ollama-1` (`5.7 GiB` RSS) is the #1 OOM-killer victim. A **`2 GiB` swapfile** with `vm.swappiness=10` (instead of default `60`) acts strictly as an emergency cushion against transient spikes, NOT active LLM storage.
- **Latency trade-off:** Active model weights (`qwen3.5:4b-q4_K_M` + `qwen3-embedding:0.6b`) must **never** be paged out. Swapping llama.cpp weights onto `/dev/sda1` degrades token generation from ~4 tok/s to unusable thrashing. Setting `vm.swappiness=10` biases the kernel to reclaim clean file cache before anonymous model pages.
- **Disk impact:** `2 GiB` reduces free space on `/dev/sda1` from `25 G` to `23 G` (`77%` used) — acceptable while keeping `>= 15 G` free. Avoid `>= 4 GiB` swap unless disk usage is pruned first.
- **Action:** No swapfile or `sysctl` change was made during Phase 1.

---

## 4. CPU Throttling Analysis

| Metric | T0 (`1798611380.06`) | T1 (+`15.005 s`) | Delta | Interpretation |
| --- | ---: | ---: | ---: | --- |
| `ollama` `cpu.max` | `175000 100000` | `175000 100000` | — | `1.75` of `2.00` physical Neoverse-N1 cores |
| `ollama` `nr_periods` | `1,832,184` | `1,832,184` | **`+0`** | Container was idle; CFS increments only while runnable |
| `ollama` `nr_throttled` | `1,482,567` | `1,482,567` | **`+0`** | Cumulative `80.9%` spans prior `1.5` and `1.75` quota epochs |
| `ollama` `throttled_usec` | `68,129,978,007` | `68,129,978,007` | **`+0`** | Cumulative `18.92 h` wait time across runnable threads |
| `ollama` `usage_usec` | `250,793,263,247` | `250,793,263,873` | **`+626 µs`** | `0.004%` CPU (idle) |
| Host `/proc/stat` idle | `499,025,752` | `499,028,526` | `+2,774 / ~3,001` | **92.4% idle**, `7.5%` busy, `0.07%` steal |

**Conclusions (cause breakdown):**
- **Host CPU saturation:** **No** (at idle, 92.4% free; PSI `cpu avg10=1.30`, `full=0.00`).
- **Docker CPU quota:** **Primary driver during active inference.** Two llama.cpp threads consume the `175 ms` quota in `~87.5 ms`, sleeping `~12.5 ms` every `100 ms` period. Do **not** read cumulative `80.9%` as "80.9% lost performance"; `throttled_usec` includes multi-thread slice wait across both `1.5` and `1.75` epochs.
- **CPU contention with other containers:** **Negligible** at steady state (`< 0.5%` combined CPU), though leaving `0.25` core reserved keeps SSH, Caddy, MongoDB, and Node responsive during inference bursts.
- **Concurrent model execution:** **Confirmed architectural risk** addressed in Phase 1 via `AI_SERIALIZE_OLLAMA=1` priority model gate (prevents simultaneous embed + chat calls on `OLLAMA_NUM_PARALLEL=1`).
- **Ollama thread configuration:** Not overridden (`OLLAMA_NUM_THREAD` unset; defaults to `nproc = 2`). Do **not** raise `cpus` above `2.0` (physical host capacity). Benchmark `1.75` vs `1.85` active-period delta during a controlled Phase 2 maintenance window before changing.

> **Gap noted:** A follow-up read-only `docker inspect` of `inframind-ollama-1` and `wordpress-playground-nginx-1` (omitting `.State.Health`, which caused a template error because neither defines a healthcheck) was cancelled at the SSH prompt. Their limits and runtime state are sourced from `cpu.max`, `memory.current`/`memory.max`, `docker stats`, and `deploy/compose.oracle-4b-optimized.yaml`.

---

## 5. Model Residency & `KEEP_ALIVE` Trade-Offs

| Option | RAM Used by Ollama | Cold Load Cost | Model Swap Risk | Recommendation |
| --- | ---: | --- | --- | --- |
| **`KEEP_ALIVE: "-1m"` (current live baseline, `UNTIL Forever`)** | `~5.70 GiB` (`3.7 GB` chat + `1.2 GB` embed + `~0.8 GiB` KV/runtime) | **0 ms** after warmup | **None** | **Keep as Phase 1 baseline.** Preserves proven production latency while fitting within `6.5 GiB` limit. |
| `KEEP_ALIVE: "5m"` or `"10m"` | `~0.5–1.2 GiB` idle; spikes back to `5.7 GiB` when active | Reloads both models (~4–8 s on disk read) after idle | Low during active sessions | Candidate to evaluate *only* if co-tenant RAM grows or host swap cannot be added. |
| `KEEP_ALIVE: "1m"` (legacy `server/config.ts` default) | Low idle | Frequent reload thrash on intermittent traffic | High (explains `~6 s` cold retrieval spikes) | **Not recommended** for Oracle production. |

**Key finding verified in code:** `server/ollama.ts` explicitly sends `keep_alive: this.config.keepAlive` on every `/api/embed`, `/api/chat`, and `/api/generate` request. Changing `OLLAMA_KEEP_ALIVE` alone in Docker Compose has **no effect** on InfraMind traffic. Both `KEEP_ALIVE` (on `app`) and `OLLAMA_KEEP_ALIVE` (on `ollama`) are now kept in sync via `deploy/compose.oracle-4b.yaml`.

---

## 6. Exact Configuration Changes

1. **`compose.yaml`**
   - Added `x-logging: &default-logging` (`driver: local`, `max-size: "10m"`, `max-file: "3"`) applied to `app`, `mongo`, and `ollama` (explicitly matching the host daemon's log rotation).
   - Added `ollama` native healthcheck: `["CMD", "ollama", "list"]`, `interval: 30s`, `timeout: 10s`, `retries: 3`, `start_period: 30s`. (Verified `ollama list` exits `0` in `0.08 s` with zero model loading/inference on `ollama/ollama:0.40.21`.)
   - Updated `app.depends_on.ollama.condition` from `service_started` to `service_healthy`.
   - Added `start_period: 30s` on `app` (`/api/healthz` DB liveness only — kept independent of Ollama so model loading cannot trigger restart loops) and `start_period: 20s` on `mongo`.
   - Added `stop_grace_period` (`app: 15s`, `mongo: 30s`, `ollama: 15s`).
   - Added env pass-throughs with safe defaults: `AI_EMBED_TIMEOUT_MS`, `AI_SERIALIZE_OLLAMA`, `OLLAMA_CONTEXT_LENGTH`, `OLLAMA_KEEP_ALIVE`, `OLLAMA_MAX_QUEUE`.
   - All internal services remain private (only `app` binds `127.0.0.1:3001:3001`).

2. **`deploy/compose.oracle-4b.yaml`**
   - Reconciled with live `deploy/compose.oracle-4b-optimized.yaml` so there is one authoritative version-controlled override.
   - Removed hardcoded VPS build path (`/home/ubuntu/inframind-builds/scroll-story-20261229`); parameterized `image: "${INFRAMIND_APP_IMAGE:-inframind-app:local}"`.
   - Removed hardcoded `INFRAMIND_TRUSTED_PROXY: "172.20.0.1"` (belongs in host `deploy/.env`; verified current bridge `inframind_app_net` is `172.20.0.0/16`, `gw=172.20.0.1`).
   - Preserved live limits and baseline: `app` `640m`/`160m resv`, `mongo` `768m`/`256m resv` (WT `0.25 GB`), `ollama` `1.75` vCPU / `6656m`/`5888m resv`, `KEEP_ALIVE: "${KEEP_ALIVE:--1m}"`, `OLLAMA_KEEP_ALIVE: "${OLLAMA_KEEP_ALIVE:--1m}"`, `AI_QUEUE_LIMIT: "${AI_QUEUE_LIMIT:-1}"`, `AI_QUEUE_TIMEOUT_MS: "${AI_QUEUE_TIMEOUT_MS:-120000}"`, `AI_TIMEOUT_MS: "${AI_TIMEOUT_MS:-180000}"`, `AI_EMBED_TIMEOUT_MS: "${AI_EMBED_TIMEOUT_MS:-60000}"`, `AI_SERIALIZE_OLLAMA: "${AI_SERIALIZE_OLLAMA:-1}"`.

3. **`deploy/.env.example`**
   - Documented `INFRAMIND_APP_IMAGE` and commented defaults matching `deploy/compose.oracle-4b.yaml` (zero secret values).

4. **Application resilience & resource protection**
   - **`server/config.ts`**: Added optional `retryAfter?: number` to `HttpError`; added `embedTimeoutMs` (`AI_EMBED_TIMEOUT_MS`, default `60000`, bounded `1000..600000`) and `serializeOllama` (`AI_SERIALIZE_OLLAMA`, boolean default `true`).
   - **`server/ollama.ts`**:
     - Added serialized priority model gate (`acquireModel`/`releaseModel`, bounded to `Math.max(2, queueLimit + 2)` waiters) so `interactive` chat/query calls never collide with `background` ingestion batches on `OLLAMA_NUM_PARALLEL=1`, while preventing upload starvation (admits background after `2` skipped turns).
     - Added `priority` parameter on `embed(input, signal, priority)` and applied `embedTimeoutMs` to `/api/embed`.
     - Added `retryAfter: 5` on `429 AI_QUEUE_FULL`, `503 AI_QUEUE_TIMEOUT`, `503 OLLAMA_TIMEOUT`, `503 OLLAMA_UNAVAILABLE`, and `503 OLLAMA_HTTP_ERROR`.
     - `health()` (`/api/tags`) bypasses the model gate so readiness probes never stall behind inference.
   - **`server/knowledge.ts`**: Marked `writeChunks()` embedding batches as `'background'` priority so interactive queries can interleave cleanly between batches of 8.
   - **`server/workflows.ts`**: Added `code: 'DEMO_BUSY'` and `retryAfter: 5` to the demo concurrency `429`.
   - **`server/app.ts`**: Added optional `AppOptions { isShuttingDown?: () => boolean }` so `/api/readyz` immediately returns `503 { ready: false, database, models: false, draining: true }` during graceful shutdown; emitted `Retry-After` HTTP header whenever `HttpError.retryAfter` is set.
   - **`server/index.ts`**:
     - Added bounded exponential-backoff MongoDB startup connection (`5` attempts, `500 ms → 1 s → 2 s → 4 s → 8 s`, abort-aware, logs error name only — never the URI).
     - Added explicit HTTP server timeouts: `headersTimeout = 30_000`, `keepAliveTimeout = 65_000`, `requestTimeout = 330_000` (above `queueTimeoutMs 120s + aiTimeoutMs 180s`).
     - Implemented safe SSE shutdown: marks `shuttingDown` (draining `/api/readyz`), calls `server.close()` + `closeIdleConnections()` immediately, grants a `5 s` drain window for active streams before `closeAllConnections()`, disconnects Mongoose, keeps `8 s` hard-exit fallback.
   - **`server/ollama.test.ts` & `server/server-hardening.test.ts`**: Added unit tests covering serialized priority ordering, anti-starvation, dedicated embed timeout, `Retry-After` headers, draining readiness, and config bounds.

---

## 7. Files Modified / Created

Modified (Phase 1 only — pre-existing unrelated frontend changes were left untouched):
- `compose.yaml`
- `deploy/compose.oracle-4b.yaml`
- `deploy/.env.example`
- `server/config.ts`
- `server/ollama.ts`
- `server/knowledge.ts`
- `server/workflows.ts`
- `server/app.ts`
- `server/index.ts`
- `server/ollama.test.ts`
- `server/server-hardening.test.ts`

Created:
- `docs/phase-1-infrastructure.md` (this report)

---

## 8. Test & Validation Results

| Check | Command / Method | Result |
| --- | --- | --- |
| TypeScript check (client + server) | `npm run typecheck` | **Pass** (0 errors) |
| Production build | `npm run build` | **Pass** (`1.57 s`) |
| Bundle budget | `node scripts/check-bundle.mjs` | **Pass** (`12 assets, 354,315 B gz`, limit `400 KiB`) |
| Unit + MongoDB API + RAG regression tests | `INFRAMIND_TEST_MONGODB_URI=... npm test` (disposable local `mongod`) | **Pass: `545 / 545`, `0 fail`, `0 cancelled`, `0 skipped`** (`5.75 s`) |
| Lint | `package.json` inspection | **N/A** (no lint script configured in repo) |
| Compose YAML syntax & public-port check | Ruby `YAML.load_file` + port assertion | **Pass** (both files valid; only `127.0.0.1:3001:3001` bound) |
| `docker compose config` CLI validation | Local Mac has `docker` without `compose` plugin | **Deferred to VPS pre-deploy step** (command below) |
| Ollama healthcheck command check | Live read-only `time -p docker exec inframind-ollama-1 ollama list` | **Pass** (`exit=0`, `0.08 s`, zero weight load / inference) |
| Whitespace & secret scan | `git diff --check` + regex scan on modified Phase 1 files | **Pass** (`SECRET_SCAN=clean`) |
| ARM64 compatibility | Verified image tags (`node:22-bookworm-slim`, `mongo:8.0`, `ollama/ollama:0.40.21`) already run on `aarch64` | **Compatible** (no x86-only binaries or flags added) |

---

## 9. Deployment Plan (Do NOT Execute Until Approved)

1. **Snapshot current state & backups (on VPS):**
   - Save a timestamped backup of `~/infra-mind-app/deploy/compose.oracle-4b-optimized.yaml` and `deploy/.env`.
   - Record current image tag (`inframind-app:3.1.3-files-pro-20261230`) and retain it locally for instant rollback.
   - Ensure `deploy/.env` sets `INFRAMIND_APP_IMAGE=inframind-app:3.1.3-phase1-<date>` and `INFRAMIND_TRUSTED_PROXY=172.20.0.1` (verify `docker network inspect inframind_app_net` first).
2. **Validate merged Compose config (without printing secrets):**
   ```bash
   cd ~/infra-mind-app
   sudo -n docker compose -p inframind --env-file deploy/.env \
     -f compose.yaml -f deploy/compose.oracle-4b.yaml config --images
   sudo -n docker compose -p inframind --env-file deploy/.env \
     -f compose.yaml -f deploy/compose.oracle-4b.yaml config --quiet
   ```
3. **Build and cut over `app` first, then `ollama` (avoid touching `mongo` unless scheduled):**
   ```bash
   # Build clean ARM64 image on VPS (or load verified tarball)
   sudo -n docker build --target runtime -t inframind-app:3.1.3-phase1-<date> .
   # Switch ollama only during a quiet window (briefly reloads models into RAM)
   sudo -n docker compose -p inframind --env-file deploy/.env \
     -f compose.yaml -f deploy/compose.oracle-4b.yaml \
     up -d --no-deps --no-build --pull never --wait --wait-timeout 90 ollama
   # Switch app with watchdog rollback active
   sudo -n docker compose -p inframind --env-file deploy/.env \
     -f compose.yaml -f deploy/compose.oracle-4b.yaml \
     up -d --no-deps --no-build --pull never --wait --wait-timeout 60 app
   ```
4. **Verify post-deploy:**
   - `curl -fsS https://inframind.rashmiranjanparija.in/api/healthz`
   - `curl -fsS https://inframind.rashmiranjanparija.in/api/readyz`
   - Verify `docker inspect` shows `healthy` on `inframind-app-1`, `inframind-mongo-1`, and `inframind-ollama-1`.
   - Verify `ollama ps` shows both models resident (`UNTIL Forever`).
   - Run guest demo smoke test + check `Retry-After` behavior only if overloaded.

*(Host swap creation and WordPress container limits remain separate, separately authorized maintenance steps.)*

---

## 10. Rollback Commands

```bash
cd ~/infra-mind-app
# Restore previous override & app image without touching mongo-data or ollama-models
sudo -n docker compose -p inframind --env-file deploy/.env \
  -f compose.yaml -f deploy/compose.oracle-4b-optimized.yaml \
  up -d --no-deps --no-build --pull never --wait --wait-timeout 60 app
# If ollama also needs reverting to no-healthcheck config:
sudo -n docker compose -p inframind --env-file deploy/.env \
  -f compose.yaml -f deploy/compose.oracle-4b-optimized.yaml \
  up -d --no-deps --no-build --pull never ollama
```

No database schema migrations are part of Phase 1, so MongoDB stays untouched across both deploy and rollback.

---

## 11. Remaining Risks

1. **Zero swap + unbounded WordPress co-tenants** remain active on the live VPS until those separate host/WordPress authorizations are approved.
2. **Same-host-only backups & untested restore drill:** Nightly encrypted off-host `mongodump` (e.g., OCI Object Storage) and an isolated restore test remain open P0 operational items.
3. **Unpinned base image digests:** `node:22-bookworm-slim` and `mongo:8.0` use mutable minor tags.
4. **No `read_only` / `cap_drop` on `mongo` and `ollama`:** Left unchanged to avoid untested entrypoint failures (`chown`/write paths).
5. **Single-process limits:** `Ollama` locks, `spaceWrites`, rate-limit `MemoryStore`, and `reconcileDocuments()` still assume one Node replica.
6. **`docker compose config` not yet executed** with the Compose v2 binary (only Ruby YAML parser locally); must run Step 9.2 on the VPS before cutting over.
7. **Unverified `/api/observability` role guard** (`allow('admin', 'operator')`): tracked for Phase 2 so Phase 1 stays focused on infra/resilience.

---

## 12. Recommended Phase 2 Optimizations

1. **Add missing MongoDB indexes** (`SpaceFile`, `Chunk`/`SpaceChunk {documentId, revision, part}`, `Incident`, `Conversation {spaceId}`, `Document`) + `.select()` projection on `Incident` keyword queries + `sourceSizeBytes` field.
2. **Bounded query-embedding LRU cache + singleflight** (`embedModel + normalizedQuery`, 256 entries, 5–10 min TTL) to eliminate redundant `/api/embed` calls.
3. **Prompt token budgeting & regex fix** (`server/grounding.ts` cap `<= ~2800` input tokens; fix `server/ollama.ts:218` compact PDF line-count regex) — gated against `evaluation/complex`, `evaluation/unseen`, and the 50-question synthetic set.
4. **Precompute chunk L2 norms & capped `Float32Array` space index cache** keyed by `spaceId + activeRevision`.
5. **Controlled active-inference CPU quota benchmark** (`1.75` vs `1.85` vCPU) measuring `nr_throttled / nr_periods` delta and `promptEvalMs` / `generationMs` under real prompts.
6. **Least-privilege hardening:** Add `allow('admin', 'operator')` on `GET /api/observability` and pin Docker base image digests.
