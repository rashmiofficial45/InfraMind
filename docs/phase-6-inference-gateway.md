# Phase 6 — Centralized Inference Gateway & System Design Roadmap

> **Date:** 2026-12-30  
> **Production image:** `inframind-app:3.1.3-rc8-gw-6e4a5dcb9b86` (`sha256:9c74311f2dd26448990c3f4fbaeb664f40e9c157729efec71511ba6d464fd6cc`, `linux/arm64`)  
> **Preserved fallback images:** `inframind-app:3.1.3-rc7-2bf3f39df980` (`sha256:0aaa5d57611d...`) and `inframind-app:rollback-6000ca371ca7` (`sha256:6000ca371ca7...`)  
> **Live status:** **DEPLOYED & HEALTHY** (`inframind-app-1` `62.43 MiB` + `inframind-gateway-1` `13.45 MiB`; `inframind-ollama-1` moved live onto internal `inframind_inference_net` with **zero restart**; WordPress, Study Atlas, Ranote Website untouched)  
> **ADRs:** [ADR-001 Centralized Inference Gateway](adr/centralized-inference-gateway.md) · [ADR-002 Redis Caching & Rate Limiting](adr/redis-caching.md) · [ADR-003 BullMQ Async Ingestion](adr/bullmq-ingestion.md)

---

## 1. Ollama Call-Path Audit

Every Ollama HTTP request in the entire codebase already flows through one class (`server/ollama.ts`):

| Call Path | Method & Endpoint | Priority | Timeout | Retry Behavior |
| --- | --- | --- | --- | --- |
| Interactive chat (`workflows.ts`) | `POST /api/chat` (or `/api/generate` continuation) | `interactive` | `180 s` (`AI_TIMEOUT_MS`) | Skips retry on gateway `x-request-id` + `retry-after` backpressure |
| Guest demo chat (`workflows.ts`) | `POST /api/chat` + `POST /api/embed` | `interactive` | `180 s` / `60 s` | Same |
| Query embeddings (`retrieval.ts`) | `POST /api/embed` | `interactive` | `60 s` (`AI_EMBED_TIMEOUT_MS`) | No blind retry |
| Document/incident ingestion embeddings (`knowledge.ts`) | `POST /api/embed` | `background` | `60 s` | No blind retry |
| Health / readiness probe (`app.ts` `/api/readyz`, `/api/health`) | `GET /api/tags` | Metadata probe (bypasses queue) | `2 s` | None |

**Concurrency gaps before Phase 6:**
1. `acquireModel()` / `modelWaiters` lived **inside one Node.js process** — a second replica, staging container, or future BullMQ worker would bypass it and collide on `OLLAMA_NUM_PARALLEL=1`.
2. `releaseModel()` released immediately on client abort without waiting for upstream socket teardown.

---

## 2. Architecture (Deployed)

```mermaid
flowchart LR
  Caddy["Caddy Proxy<br/>(HTTPS, zstd, 127.0.0.1:3001)"] --> App["inframind-app-1<br/>62.4 MiB / 640 MiB<br/>AI_SERIALIZE_OLLAMA=0<br/>(app_net, storage_net)"]
  App -->|"X-Request-Id<br/>X-InfraMind-Priority<br/>X-InfraMind-Gateway-Token"| GW["inframind-gateway-1<br/>13.45 MiB / 128 MiB · 0.25 CPU<br/>no published ports<br/>(app_net, inference_net)"]
  App --> Mongo["inframind-mongo-1<br/>(storage_net, internal)"]
  GW -->|"internal inference_net<br/>allowlist only"| Ollama["inframind-ollama-1<br/>1.75 vCPU · 6.5 GiB<br/>OLLAMA_NUM_PARALLEL=1"]
```

- **Implementation (zero extra dependencies):**
  - `gateway/config.ts` — bounded env parsing (`GATEWAY_MAX_CONCURRENCY=1`, queues `4/8`, `fairnessSkips=2`, timeouts, circuit breaker, optional `GATEWAY_AUTH_TOKEN`).
  - `gateway/scheduler.ts` — authoritative admission controller, `interactive > background` priority with anti-starvation fairness, queue deadlines, `429`/`503` + `Retry-After`, graceful drain (`waitForIdle`).
  - `gateway/circuit-breaker.ts` — `CLOSED → OPEN → HALF_OPEN` state machine (`3` consecutive failures, `15 s` reset, single probe).
  - `gateway/server.ts` — streaming NDJSON proxy (zero buffering), strict route allowlist (`/api/chat`, `/api/generate`, `/api/embed`, `/api/tags`, `/api/ps`), constant-time token auth, internal header stripping, **upstream-active cancel lock** (`cancelGraceMs=5000`), correlation IDs, structured JSON logs (zero prompts/PII), `/healthz`, `/readyz`, `/metrics`.
  - `server/ollama.ts` & `server/config.ts` — sends `X-Request-Id`, `X-InfraMind-Priority`, and optional `X-InfraMind-Gateway-Token`; skips blind retries when gateway backpressure headers are present.
  - `compose.yaml` & `deploy/compose.oracle-4b.yaml` — isolates `ollama` on internal `inference_net` so `app` (and future workers) physically cannot bypass `gateway`.
  - `.dockerignore` & `Dockerfile` — includes `gateway/` in the single shared ARM64 image.

---

## 3. Verification & Measured Gateway Overhead

### Automated Local Tests
- `npm run typecheck`, `npm run build`, `node scripts/check-bundle.mjs` (`17 assets, 358,898 B gz`, entry `105,896 B gz`).
- **`575 / 575` tests passed (`0` fail, `0` cancelled, `0` skipped)** including 8 new gateway tests in `gateway/gateway.test.ts` (correlation ID, serialization + priority + fairness ordering `hold → i1 → i2 → bg1 → i3 → bg2`, `429` queue full, `503` queue timeout, circuit breaker `OPEN → HALF_OPEN → CLOSED`, route allowlist `403` + token auth `401`, cancellation slot-hold + upstream timeout `503`, startup cooldown + graceful shutdown drain, and `Ollama` client integration).

### VPS Matched-Workload Benchmark (`evaluation/rc4-v1`, 50 Questions)

> The gateway does **not** speed up raw Qwen 3.5 4B inference; it centralizes admission control and isolates Ollama with negligible overhead.

| Metric | `RC7` (Direct to Ollama) | `RC8-GW` (Via Gateway) | Delta |
| --- | ---: | ---: | ---: |
| Strict pass / lost passes | `50/50` · `0` | **`50/50` · `0`** | Exact parity |
| Total prompt tokens | `4,943` | `4,943` | Exact parity |
| Full benchmark duration | `395.7 s` | `395.2 s` | `-0.5 s` (noise) |
| Mixed median / p95 / max | `214.0 / 20,235 / 20,604 ms` | `203.5 / 20,131 / 20,562 ms` | Within noise |
| **LLM-only median** (`n=20`) | `19,500.0 ms` | `19,638.0 ms` | `+138 ms` (`+0.7%`) |
| **Deterministic median** (`n=20`) | `153.0 ms` | `156.5 ms` | `+3.5 ms` |
| **Fast-path abstain median** (`n=10`) | `141.0 ms` | `126.5 ms` | `-14.5 ms` |
| Median query embedding | `106.3 ms` | `109.0 ms` | `+2.7 ms` |
| Ollama CPU delta (`usage_usec`) | `742.46 s` | `742.50 s` | `+0.04 s` (`0.005%`) |
| CFS periods / throttled / wait | `4,528 / 3,571 (78.9%) / 78.78 s` | `4,523 / 3,554 (78.6%) / 78.06 s` | Exact parity |
| Gateway RSS / V8 heap / CPU | n/a | **`16.16 MiB` (`8.0 MiB` heap) / `0.01%`** | Minimal |
| OOM / failed / lingering cancels | `0 / 0 / n/a` | **`0 / 0 / 0`** | Clean |

### VPS Integration & Security Checks
- **Network bypass test (`inframind-app-1 → http://ollama:11434/api/tags`):** **`BLOCKED`** (verified in both isolated test and live production).
- **Gateway auth & allowlist:** missing token → **`401`**, `POST /api/pull` → **`403`**, `/healthz` → **`200`**, `GW_PORTS={}` (zero published host ports).
- **Live concurrency check (`1 background + 2 interactive` sent simultaneously):** serialized cleanly with exact queue waits reported in `X-InfraMind-Queue-Wait-Ms` (`"0"`, `"51"`, `"97"`), all HTTP `200`.
- **Gateway restart recovery:** `docker restart inframind-gw-test` → both gateway `/readyz` and app `/api/readyz` returned `200` immediately with `circuit: "CLOSED"`.
- **Live production checks:** `/` (`200`), `/privacy` (`200`), `/api/healthz` (`200`), `/api/readyz` (`200`), `/api/conversations` signed out (`401`), SSE demo cold (`5,331 ms`, `embedCacheMisses: 1`) → warm (**`35 ms`**, `0.15 ms` embedding lookup, **`embedCacheHits: 1`**).
- **Host headroom:** **`4,108 MiB` available RAM**, **`23 GiB` free disk (`77%`)**, **`0.00` memory PSI**.

---

## 4. Known Limitations (Preserved from `holdout-v1`, Not Tuned)

The frozen `evaluation/holdout-v1` (20 unseen questions) remains unchanged. Its five unsuccessful cases remain documented for a separate future development iteration:
1. `H05-table-may` — multi-row Markdown table lookup (`| Metric | April | May |`) fell through to Qwen and abstained.
2. `H07-diff-up` / `H08-diff-down` — multi-row Markdown table month-over-month deltas returned `partial`.
3. `H10-cmp-mins` — `durationComparison()` does not yet recognize `backup window` alongside `maintenance`/`retention`/`inspection`.
4. `H18-ambig-team` — only one document cleared the retrieval floor, so the multi-document conflict guard did not trigger.

---

## 5. Rollback Procedure (Zero Restart of MongoDB or Ollama)

```sh
cd /home/ubuntu/infra-mind-app
# 1. Restore direct app → ollama network path live (zero Ollama restart)
sudo -n docker network connect --alias ollama inframind_app_net inframind-ollama-1
# 2. Restore pre-gateway Compose override (points back to RC7 image) and recreate app
cp deploy/compose.oracle-4b-optimized.yaml.bak-pre-gw-20261230 deploy/compose.oracle-4b-optimized.yaml
sudo -n docker compose -p inframind --env-file deploy/.env \
  -f compose.yaml -f deploy/compose.oracle-4b-optimized.yaml \
  up -d --no-deps --no-build --pull never --wait --wait-timeout 90 app
sudo -n docker stop inframind-gateway-1
```

To roll back further to `files-pro`, substitute `deploy/compose.oracle-4b-optimized.yaml.bak-pre-rc7-20261230`.

---

## 6. Next Milestones (Designed, Not Yet Implemented)

1. **Phase 7 — Redis L2 Cache & Distributed Rate Limiting** ([ADR-002](adr/redis-caching.md)): disposable `redis:7-alpine` (`96m`, `allkeys-lru`, no persistence), epoch-based invalidation, atomic Lua sliding-window rate limits, fail-open fallback to L1.
2. **Phase 8 — BullMQ Asynchronous Document Ingestion** ([ADR-003](adr/bullmq-ingestion.md)): separate durable `redis-queue` (`96m`, `noeviction`, AOF), `HTTP 202` + deterministic `jobId`, MongoDB CAS stage transitions, staged `revision` atomic swap, retry/backoff/dead-letter, all embeds routed through `inframind-gateway-1` with `priority: background`.
