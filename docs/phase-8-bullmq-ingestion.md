# Phase 8 — BullMQ Durable Background Processing, CAS & Idempotency

- **Date:** 2026-12-30
- **Status:** **COMPLETE & DEPLOYED LIVE** (`https://inframind.rashmiranjanparija.in`)
- **Release candidate:** `inframind-app:3.1.3-rc10-bullmq-807b56b96d56` (`sha256:cad374c871f787181799de3204b59fb0bb6d6c67f1cb9c2d35dd56c9639580a2`, `linux/arm64`, `528.4 MB`)
- **New pinned dependencies:** `bullmq@6.9.10`, `ioredis@6.2.0` (0 vulnerabilities)
- **Redis image (both cache & queue, digest-pinned ARM64):** `redis@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe` (`redis:7.4-alpine`)
- **Rollback images preserved on VPS:** `inframind-app:3.1.3-rc9-redis-5d46119c064d`, `inframind-app:3.1.3-rc8-gw-6e4a5dcb9b86`, `inframind-app:3.1.3-rc7-2bf3f39df980`, `inframind-app:rollback-6000ca371ca7`
- **Live Compose backup:** `/home/ubuntu/infra-mind-app/deploy/compose.oracle-4b-optimized.yaml.bak-pre-bullmq-20261230`
- **Zero restarts of existing stateful/cache services:** `inframind-mongo-1` (`Up 3 weeks`), `inframind-ollama-1` (`Up 3 weeks`), `inframind-redis-1` (`Up 55 min`)

---

## 1. Before & After Architecture

```mermaid
flowchart LR
  User["Browser / Client"] --> Caddy["Caddy (HTTPS, zstd)"]
  Caddy --> App["inframind-app-1<br/>HTTP 202 + MongoDB outbox<br/>L1/L2 cache + Lua rate limit"]
  App -->|storage_net, ACL| RedisCache["inframind-redis-1<br/>64 MiB allkeys-lru, no AOF"]
  App -->|storage_net, ACL| RedisQueue["inframind-redis-queue-1<br/>48 MiB noeviction, AOF everysec<br/>volume: redis-queue-data"]
  App -->|storage_net| Mongo["inframind-mongo-1 (authoritative)"]
  RedisQueue -->|BullMQ| Worker["inframind-worker-1<br/>concurrency=1, CAS + reconciler<br/>NO inference_net!"]
  Worker -->|storage_net| Mongo
  Worker -->|app_net, background| GW["inframind-gateway-1<br/>maxConcurrency=1, fail-closed"]
  App -->|app_net, interactive| GW
  GW -->|inference_net| Ollama["inframind-ollama-1<br/>Qwen 3.5 4B + qwen3-embedding:0.6b"]
```

**Network isolation:** Neither `inframind-app-1` nor `inframind-worker-1` is attached to `inference_net`. Both reported **`BYPASS=BLOCKED`** against `http://ollama:11434/api/tags` — every embedding batch from the worker is forced through `inframind-gateway-1` with `X-InfraMind-Priority: background`.

---

## 2. Document Processing Sequence & State Machine

```mermaid
sequenceDiagram
  autonumber
  participant U as Browser
  participant A as API (inframind-app-1)
  participant M as MongoDB (authoritative)
  participant Q as redis-queue (BullMQ)
  participant W as Worker (inframind-worker-1)
  participant G as Gateway -> Ollama

  U->>A: POST /api/spaces/:id/files (XHR upload progress)
  A->>A: Validate size, type, PDF magic/UTF-8, auth, quota
  A->>M: Save sourceBytes + status='uploaded', enqueueState='pending', v=1
  A->>Q: queue.add(metadata only, deterministic jobId)
  alt Redis enqueue succeeds
    A->>M: CAS uploaded(v1) -> queued(v2), enqueueState='enqueued'
  else Redis unavailable
    Note over A,M: Keeps uploaded(v1), enqueueState='pending' for reconciler
  end
  A-->>U: HTTP 202 { documentId, jobId, generation, status }
  W->>M: CAS claim (uploaded|queued|retrying) -> extracting
  W->>W: unpdf extract + per-page setImmediate yield
  W->>M: CAS -> chunking -> embedding
  loop Batches of 8 chunks
    W->>M: casHeartbeat (verify generation + workerId)
    W->>G: POST /api/embed (X-InfraMind-Priority: background)
    W->>M: Idempotent bulkWrite ($setOnInsert by documentId+revision+part)
  end
  W->>M: CAS embedding -> indexing -> ready (atomic activeRevision swap)
  U->>A: GET /progress (2.5s active poll, pauses when tab hidden)
  A-->>U: ready -> refresh file list
```

### State Machine (`server/ingestion-cas.ts`)
```mermaid
stateDiagram-v2
  [*] --> uploaded
  uploaded --> queued
  uploaded --> extracting: Worker wins enqueue race
  queued --> extracting
  extracting --> chunking
  chunking --> embedding
  embedding --> indexing
  indexing --> ready
  extracting --> retrying
  chunking --> retrying
  embedding --> retrying
  indexing --> retrying
  retrying --> extracting
  uploaded --> failed
  queued --> failed
  extracting --> failed
  chunking --> failed
  embedding --> failed
  indexing --> failed
  retrying --> failed
  uploaded --> cancelled
  queued --> cancelled
  extracting --> cancelled
  chunking --> cancelled
  embedding --> cancelled
  indexing --> cancelled
  retrying --> cancelled
  failed --> uploaded: Authorized Retry (gen+1)
  cancelled --> uploaded: Authorized Retry (gen+1)
  ready --> deleting
  deleting --> [*]
```

---

## 3. Separate Redis Instances & Durability Limitations

| Property | `inframind-redis-1` (cache) | `inframind-redis-queue-1` (queue) |
| --- | --- | --- |
| Purpose | Disposable L2 embeddings & rate limits | Durable BullMQ job state & retries |
| Image | `redis@sha256:7f7d30b7fdd09467...` | `redis@sha256:7f7d30b7fdd09467...` |
| `maxmemory` / `mem_limit` | `64mb` / `96m` | `48mb` / `128m` (`80 MiB` AOF rewrite CoW margin) |
| `maxmemory-policy` | `allkeys-lru` | **`noeviction`** |
| Persistence | Disabled (`--save "" --appendonly no`) | **AOF enabled (`appendfsync everysec`)**, volume `redis-queue-data` |
| ACL user | `inframind_app` (`~im:*`) | `inframind_queue` (`~im:bull:*`, `-@admin -@dangerous +info`) |
| Runtime user | default | **`999:999`** (matches volume `/data` owner w/ `read_only` + `cap_drop: ALL`) |
| Sensitive content | SHA-256 keys + float bytes only | **IDs/metadata only (zero PDF bytes or text)** |
| Public ports | None (`storage_net` only) | None (`storage_net` only) |

**Honest durability limits (no HA / zero-loss claim):**
- `appendfsync everysec` can lose up to **~1 second** of accepted queue state on abrupt host power loss or kernel panic.
- A single Redis queue container has **no automatic HA failover**.
- **MongoDB remains the source of truth** (holds `sourceBytes`, `status`, `enqueueState`, `generation`, `processingVersion`). Even total `redis-queue` loss is recoverable via the bounded MongoDB outbox & reconciliation sweeper.

---

## 4. Real Bugs Caught & Fixed During VPS Validation

1. **Microsecond API vs Worker claim race (Test 1):** Worker woke up in `<2 ms` while API was flipping `uploaded (v1) -> queued (v2)`, causing a spurious `CAS_CONFLICT` that BullMQ marked completed. Fixed cleanly in `server/ingestion-worker.ts` (bounded 3× re-read/retry on claim `CAS_CONFLICT` only) and `server/knowledge.ts` (ignore harmless `StaleWorkerError` on post-enqueue flip if worker won first).
2. **`ALLOWED_TRANSITIONS` missing `uploaded -> extracting` / `paused -> extracting`:** Caught by our own transition guard during live VPS test; added both direct worker-claim edges.
3. **BSON `Binary` vs Node `Buffer` on `.lean()` read:** Mongoose 9 `.lean()` returned a BSON `Binary` object for `sourceBytes`, causing `prepareIndex` to see unreadable PDF bytes. Fixed by omitting `.lean()` on that single `findById` read in `server/ingestion-worker.ts`.
4. **Demo rate-limit mismatch & back-to-back slot race (MongoDB tests):** `server/demo.test.ts` expects `15/min` (Phase 7 had lowered it to `12/min`), and `res.once('close')` waited for TCP FIN causing occasional `DEMO_BUSY` between back-to-back requests. Restored `demo` normal limit to `15/min` (keeping stricter **`6/min`** outage fallback) and released the demo slot once on either `finish` or `close`.
5. **`redis-queue` UID permissions under `read_only` + `cap_drop: ALL`:** Fixed by setting `user: "999:999"` and `tmpfs /tmp:size=8m,mode=1777` so `redis-server` writes `/data/appendonlydir` cleanly with zero Linux capabilities.

---

## 5. VPS Integration, Failure & Benchmark Results

### Integration & Failure Tests (isolated `inframind-p8-*` stack on ARM64 VPS)
| Test | Scenario | Measured Result |
| --- | --- | --- |
| **1** | Single PDF (`Beacon.pdf`) async vs sync | **`202` in `114.06 ms`** (vs sync **`1,251 ms`**), `ready` in `2,019 ms` (extract `449 ms`, embed `1,336 ms`, index `2 ms`, total `1,894 ms`) |
| **2** | 4 concurrent PDFs (`Fen`, `Grove`, `Mesa`, `Rill`) | All `202` in **`78.95–143.01 ms`**, all 4 `ready` in `8,606 ms` |
| **3** | Duplicate upload | HTTP `200`, `alreadyIndexed: true` (reused `documentId`) |
| **4** | Refresh recovery (`GET /progress` + file list) | `5` ready files persisted across refresh |
| **9** | `redis-queue` restart w/ AOF | `aof_enabled: 1`, `aof_last_write_status: ok`, `aof_current_size: 58,368 B`, worker `200 ready:true` |
| **10** | `redis-queue` DOWN during upload → outbox recovery | **`202` in `97.83 ms`** (`status: uploaded, enqueueState: pending`) → auto-reconciled to **`ready` in `3,215 ms`** (`reenqueued: 1`) |
| **12** | Permanent invalid PDF | `status: failed`, **`attempt: 1`** (zero wasted retries), `code: HTTP_400` |
| **13** | Delete during processing | `202` → `204` → `afterDeleteStatus: 404` (never resurrected) |
| **14** | Async reindex while active | `202` → **`searchableDuringReindex: 1`** (old `activeRevision` stayed live) → `generation: 2`, `orphanedRevisionsCleaned: 1` |
| **16** | Cross-tenant job access | `status: 404`, `retry: 404`, `cancel: 404` |
| **18** | Interactive chat during active ingestion | HTTP `200`, `hasDone: true`, **`6,808 ms`** via gateway |
| **19** | Graceful worker shutdown (`SIGTERM`) | Clean drain & stop in **`293 ms`** |
| **Cancel** | Cancel mid-flight | `202` → `200 cancelled` |
| **ACL / Bypass** | Security isolation | `NOAUTH` default, `NOPERM` `FLUSHALL` / `CONFIG GET`, `WORKER_BYPASS=BLOCKED`, `APP_BYPASS=BLOCKED` |

> **Honest framing:** HTTP `202` (`30–143 ms` vs sync `603–1,251 ms`) makes **upload acknowledgment** much faster and decouples HTTP connections from restarts — it does **not** make raw PDF extraction or Ollama CPU embedding faster (`~1.9 s` per 1-page PDF).

### Automated Tests & RAG Regressions
- **Local:** `npm run typecheck` pass, `npm run build` (`1.62 s`), bundle check (`17 assets, 359,918 B gz`, initial JS `106,320 B gz`), **`577 pass / 0 fail / 6 skipped`**.
- **Previously skipped 6 MongoDB integration tests (executed offline against isolated MongoDB 8.0 on VPS):** **`18 / 18 pass, 0 fail, 0 skipped`** (`api.test.ts`, `conversations.test.ts`, `demo.test.ts`, `reindex.test.ts`, `server-hardening.test.ts`, `spaces.test.ts`).
- **`holdout-v1` (20Q, zero tuning) vs `RC9-Redis`:** **`0 / 20` diffs** (exact parity, async uploads `42–111 ms`).
- **`rc4-v1` (50Q) vs `RC9-Redis`:** **`0 / 47` diffs** on Q4–Q50 after queued async uploads completed. Q1–Q3 (`Rill-fact`, `Rill-lookup`, `Rill-table`) fired while `Rill.pdf` was still in `queued`/`embedding` inside the BullMQ worker — empirically confirming incomplete document indexes are never exposed to queries!

### Gateway Cancellation Note (Phase 7/8 Honesty)
Fixed cooldown windows (`GATEWAY_CANCEL_COOLDOWN_MS=2500`, `GATEWAY_STARTUP_COOLDOWN_MS=5000`) are **empirical safety margins** matching measured Ollama CPU unwind (`1,151 ms` at `t+3s` → `0 ms` at `t+4s`), **not** a universal mathematical proof that upstream inference terminated under extreme host contention. Combined with fail-closed `upstreamQuarantined` and `breaker.forceOpen()` on `30 s` hard cap, the gateway minimizes overlap risk while remaining honest about Ollama's lack of an explicit server-side cancel-ack API.

---

## 6. Live Production Footprint & Verification

| Service | Status | CPU | Memory / Limit | Network / Ports |
| --- | --- | ---: | ---: | --- |
| `inframind-app-1` | `healthy` | `0.17%` | `78.65 MiB / 640 MiB` | `127.0.0.1:3001` (Caddy) |
| `inframind-worker-1` | `healthy` | `0.15%` | `67.11 MiB / 384 MiB` | Internal only (`app_net`, `storage_net`) |
| `inframind-gateway-1` | `healthy` | `0.00%` | `13.56 MiB / 128 MiB` | Internal only (`app_net`, `inference_net`) |
| `inframind-redis-1` (cache) | `healthy` (`Up 55m`) | `0.47%` | `3.777 MiB / 96 MiB` | Internal only (`storage_net`) |
| `inframind-redis-queue-1` | `healthy` | `0.49%` | `4.48 MiB / 128 MiB` (`1.13M / 48M`) | Internal only (`storage_net`), AOF `ok` |
| `inframind-mongo-1` | `healthy` (`Up 3w`) | — | `178.8 MiB / 768 MiB` | Internal only (`storage_net`) |
| `inframind-ollama-1` | `Up 3w` | `0.02%` | `5.677 GiB / 6.5 GiB` | Internal only (`inference_net`) |

- **Host headroom:** **`3,804 MiB` available RAM**, **`22 GiB` free disk (`78%`)**, `0` swap, **`0.00` PSI**.
- **Live checks:** `PUBLIC_HOME=200`, `LOCAL_HEALTHZ=200`, `LOCAL_READYZ=200`, `UNAUTH_OBS=401`, `WORKER_READYZ=200`, `DEMO_COLD=5212 ms` / `DEMO_WARM=44 ms` (`rlSource: redis`, `rlLimit: 15`).

---

## 7. Rollback Procedure (Preserves Accepted Uploads)

```sh
cd /home/ubuntu/infra-mind-app
cp -p deploy/compose.oracle-4b-optimized.yaml.bak-pre-bullmq-20261230 deploy/compose.oracle-4b-optimized.yaml
sudo docker compose --project-name inframind --env-file deploy/.env \
  -f compose.yaml -f deploy/compose.oracle-4b-optimized.yaml up -d --no-deps gateway app
sudo docker stop inframind-worker-1 inframind-redis-queue-1
```
`RC9-Redis` only reads `status: 'ready'` documents and ignores `uploaded`/`queued`/`failed`/`cancelled` records, so **accepted uploads and the `redis-queue-data` AOF volume remain completely intact** and resume automatically upon re-upgrade.

---

## 8. Phase 9 Plan — Advanced Consistency Testing, Resilience & Operational Hardening

1. Chaos/fault-injection harness for `SIGKILL` mid-embedding, partial chunk rollback, and forced `workerStaleMs` takeover with two competing workers.
2. Live Prometheus/Grafana-free lightweight alerting script monitoring PSI, `aof_last_write_status`, `casConflicts`, `reconciliationRecoveries`, and gateway `upstreamQuarantined`.
3. Periodic AOF backup verification & automated restore drill for `redis-queue-data` and MongoDB `inframind`.
4. Long-conversation frontend typing optimization (50–100 turns) deferred from Phase 3.

---

## 9. Interview-Ready Explanation (Plain Language)

> "To keep PDF uploads fast and resilient on a 2-core ARM64 VPS, I moved ingestion out of the HTTP request into BullMQ backed by a **second** dedicated Redis instance (`48 MiB` `noeviction` with `AOF everysec`, separate from the disposable `allkeys-lru` cache Redis so cache pressure can never drop jobs). Uploads persist raw bytes to MongoDB with `status: 'uploaded'` and `enqueueState: 'pending'` *before* enqueueing a metadata-only job with a deterministic ID, returning `HTTP 202` in `~100 ms`. If Redis is down, a bounded reconciliation loop picks up pending rows automatically once it recovers — no MongoDB replica set or Kafka needed. Workers run `concurrency: 1`, route 100% of embeddings through the centralized gateway at background priority (physically blocked from reaching Ollama directly), write idempotent chunks keyed by `(documentId, revision, part)`, and use MongoDB Compare-and-Swap (`generation` + `processingVersion` + allowed state) to swap `activeRevision` only when 100% complete. That caught and fixed a real microsecond API-vs-worker race during VPS testing and kept stale, cancelled, or deleted jobs from ever corrupting or exposing partial indexes."
