# Phase 7 — Redis Distributed Caching, Rate Limiting & Hardened Gateway

- **Date:** 2026-12-30
- **Status:** **COMPLETE & DEPLOYED LIVE** (`https://inframind.rashmiranjanparija.in`)
- **Release candidate:** `inframind-app:3.1.3-rc9-redis-5d46119c064d` (`sha256:f12ec8527f41005e49ce509f088964db09473fafcc847adc2f98daa156af3607`, `linux/arm64`, `508.25 MB`)
- **Redis image (digest-pinned ARM64):** `redis@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe` (`redis:7.4-alpine`, `linux/arm64`, `58.77 MB`)
- **Rollback images preserved on VPS:** `inframind-app:3.1.3-rc8-gw-6e4a5dcb9b86` (`sha256:9c74311f2dd2...`), `inframind-app:3.1.3-rc7-2bf3f39df980` (`sha256:0aaa5d57611d...`), `inframind-app:rollback-6000ca371ca7` (`sha256:6000ca371ca7...`)
- **Live Compose backup:** `/home/ubuntu/infra-mind-app/deploy/compose.oracle-4b-optimized.yaml.bak-pre-redis-20261230`
- **Database/model restarts during deployment:** **0** (`inframind-mongo-1` and `inframind-ollama-1` remained `Up 3 weeks`)

---

## 1. Before & After Architecture

### Before (Phase 6 — `RC8-GW`)
```mermaid
flowchart LR
  User["User / Browser"] --> Caddy["Caddy (HTTPS, zstd)"]
  Caddy --> App["inframind-app-1<br/>L1 Float32Array LRU (4 MiB)<br/>In-memory express-rate-limit"]
  App -->|app_net| GW["inframind-gateway-1<br/>(maxConcurrency=1, 5s cancel grace)"]
  GW -->|inference_net| Ollama["inframind-ollama-1<br/>Qwen 3.5 4B + qwen3-embedding:0.6b"]
  App -->|storage_net| Mongo["inframind-mongo-1 (MongoDB 8.0)"]
```
Limitations solved in Phase 7:
1. App restarts wiped the in-memory L1 embedding cache and reset all rate-limit counters.
2. Independent app/worker processes could not share cached embeddings, suppress duplicate cold embeddings, or enforce shared rate limits.
3. The Phase 6 gateway released its inference slot blindly after `cancelGraceMs` (`5 s`) even if an upstream socket had not confirmed close, and had no post-cancel cooldown for Ollama CPU unwinding.

### After (Phase 7 — `RC9-REDIS`, LIVE)
```mermaid
flowchart LR
  User["User / Browser"] --> Caddy["Caddy (HTTPS, zstd)"]
  Caddy --> App["inframind-app-1<br/>L1 LRU (4 MiB) + L2 Redis client<br/>Atomic Lua sliding-window limiter"]
  App -->|storage_net, ACL| Redis["inframind-redis-1 (7.4-alpine)<br/>64 MiB maxmemory, allkeys-lru<br/>96 MiB mem_limit, zero persistence"]
  App -->|storage_net| Mongo["inframind-mongo-1 (authoritative)"]
  App -->|app_net + token| GW["inframind-gateway-1<br/>fail-closed quarantine + 2.5s cancel cooldown<br/>+ 5s startup cooldown"]
  GW -->|inference_net| Ollama["inframind-ollama-1 (0.40.21)"]
```

---

## 2. Gateway Cancellation & Restart Safety Hardening

Before adding Redis, the inference gateway (`gateway/config.ts`, `gateway/circuit-breaker.ts`, `gateway/server.ts`) was hardened to **fail closed**:

1. **No blind slot release on cancel/timeout:** When `cancelGraceMs` (`5 s`) expires without upstream socket close confirmation, the gateway enters **`upstreamQuarantined`** (holds the slot, returns `503 GATEWAY_UPSTREAM_LINGERING + Retry-After: 5`, flips `/readyz` to `503`) until the upstream socket emits `close`/`end`/`error`. If quarantine exceeds `GATEWAY_LINGERING_HARD_CAP_MS` (`30 s`), it calls `breaker.forceOpen()` and logs `gateway_upstream_quarantine_escalated` while keeping quarantine active.
2. **Post-cancel cooldown (`GATEWAY_CANCEL_COOLDOWN_MS=2500`):** Aborting an HTTP client socket does **not** immediately stop Ollama CPU execution. On real VPS measurement against `qwen3.5:4b-q4_K_M`, after aborting at `2,505 ms`, Ollama continued consuming CPU before returning to idle:
   - `t+1s`: `1,792 ms` CPU
   - `t+2s`: `1,707 ms` CPU
   - `t+3s` (immediately after abort): **`1,151 ms` CPU**
   - `t+4s`: `0 ms` CPU
   - `t+5s`: `0 ms` CPU
   - `t+6s`: `0 ms` CPU
   Holding the slot for `2,500 ms` covers the measured ~1.0–1.5 s unwind window with safety margin.
3. **Startup cooldown (`GATEWAY_STARTUP_COOLDOWN_MS=5000`):** Verified live on VPS restart:
   - At `t+1s`: `/readyz` → **`503`** (`coolingDown: true, upstreamQuarantined: false, circuit: CLOSED`), `POST /api/chat` → **`503 GATEWAY_COOLDOWN`**, `Retry-After: 4`.
   - At `t+6s`: `/readyz` → **`200`** (`ready: true`).
4. **Honest Node HTTP limitation:** In Node `http.ClientRequest`, `proxyReq.destroy()` emits local `close` quickly after sending TCP RST; that is why **both** `upstreamQuarantined` (for lingering sockets) and `cancelCooldownMs` (for upstream CPU unwind) are required together.

---

## 3. L1 vs L2 Embedding Cache Design

Zero new npm dependencies were added. A minimal binary-safe RESP2 TCP client (`server/redis-client.ts`) drives L2 caching (`server/redis-cache.ts`) and distributed rate limiting (`server/rate-limit.ts`).

| Layer | Implementation | Scope | Typical Lookup | Capacity / TTL | Persistence |
| --- | --- | --- | --- | --- | --- |
| **L1** | `EmbeddingCache` (`Float32Array` LRU) | In-process | `~0.02–0.15 ms` | `256` entries, `4 MiB`, `10 min` | None |
| **L2** | `RedisEmbeddingCache` (binary `IMV1` + `uint32` dim + raw `Float32LE`) | Shared across processes & app restarts | `0.34–0.61 ms` p50 | `64 MiB` `allkeys-lru`, `24 h` | Disabled (`--save "" --appendonly no`) |
| **Upstream** | Inference Gateway → Ollama (`qwen3-embedding:0.6b`) | Authoritative model | `~100–250 ms` cold | `maxConcurrency=1` | N/A |

Key invariants:
- **Zero raw text/PII in Redis:** Keys are `im:v1:emb:<modelHash>:<scopeHash>:e<epoch>:<inputHash>` (SHA-256 hex digests). Values store only `IMV1` magic + dimension + finite non-zero float bytes (`4,104 B` at 1024 dims).
- **Strict payload validation:** Rejects wrong magic, truncated buffers, dimension mismatches, `NaN`/`Infinity`, or all-zero vectors (counted in `corruptPayloads`).
- **O(1) invalidation:** `invalidateScope(scope)` increments an epoch key (`im:v1:emb:epoch:<scopeHash>`) via `INCR` — zero `SCAN`/`KEYS` calls. Peer processes with already-warm L1 stay bounded by L1 TTL (`10 min`); MongoDB authorization (`requireSpace`, `visibleDocuments`) remains strictly authoritative on every request. (Found and fixed a subtle bug via unit test during Phase 7 where `localScope` `#e1` leaked into the L2 input hash; L2 now always uses the canonical un-epoched input hash alongside its explicit `e<epoch>` segment.)
- **Cross-process stampede protection:** In-process ref-counted singleflight + optional Redis distributed lease (`SET <lockKey> <randomToken> PX 15000 NX`) with atomic Lua owner-checked release (`GET == ARGV[1] ? DEL : 0`). Waiting peers poll L2 for up to `1,500 ms` before falling through to the gateway. **No exactly-once claim** — the gateway remains the sole concurrency admission controller.
- **Short deadlines & bounded queues:** `100 ms` per-command timeout (tears down socket on timeout to prevent RESP desync), `maxPendingCommands=64`, exponential reconnect backoff (`200 ms` → `10 s` cap with jitter).

---

## 4. Redis Configuration, ACL & Resource Budget

| Setting | Value | Rationale |
| --- | --- | --- |
| Container image | `redis@sha256:7f7d30b7fdd09467...` (`7.4-alpine`, `linux/arm64`) | Digest-pinned, reproducible |
| Network | `storage_net` (internal only) | Zero public ports (`Ports: {"6379/tcp":null}`) |
| ACL | `user default off`; `user inframind_app on ~im:* +ping +quit +auth +get +set +del +incr +pexpire +eval +info` | Blocks `FLUSHALL`, `FLUSHDB`, `CONFIG`, `DEBUG`, `SHUTDOWN`, `MODULE`, `ACL`, `REPLICAOF` |
| ACL delivery | Generated at startup with `umask 077` in memory-only `tmpfs /tmp/users.acl` | Password never appears in `ps` cmdline or disk |
| `maxmemory` vs `mem_limit` | `64mb` vs `96m` (`32m` reservation) | Reserves `32 MiB` overhead for Redis runtime, client buffers, and Lua VM |
| Eviction policy | `allkeys-lru` | Disposable cache/rate-limit bounds |
| Persistence | `--save "" --appendonly no` | Zero disk churn; trade-off: rate-limit windows reset if Redis restarts (acceptable vs SD/block-storage write wear for a portfolio app) |
| CPU limit | `0.15 vCPU` | Measured steady-state `0.47%` CPU |
| Hardening | `read_only: true`, `cap_drop: [ALL]`, `no-new-privileges:true`, `maxclients 64` | Minimal blast radius |

Verified live ACL checks:
- Unauthenticated `PING` → `NOAUTH Authentication required.`
- `inframind_app` `FLUSHALL` → `NOPERM User inframind_app has no permissions to run the 'flushall' command`
- `inframind_app` `CONFIG GET maxmemory` → `NOPERM User inframind_app has no permissions to run the 'config|get' command`

---

## 5. Distributed Rate Limiting

**Algorithm selected:** Atomic Lua **sliding-window counter** (`server/rate-limit.ts`).
- **vs Fixed window:** Smooths boundary bursts (avoids 2× burst right across window edge).
- **vs Sliding-window log (Redis `ZSET`):** Uses O(1) memory (2 integer keys with `PEXPIRE = 2 * windowMs`) instead of storing one member per request.
- **vs Token bucket:** Simpler exact `Retry-After` computation and zero floating-point drift.

| Policy | Normal Limit (Redis) | Outage Fallback (local) | Key Scope |
| --- | ---: | ---: | --- |
| `login` (`POST /api/auth/login`) | `8 / 10 min` | `4 / 10 min` | Client IP (`req.ip` via `INFRAMIND_TRUSTED_PROXY=172.20.0.1`) |
| `ai` (`/api/chat`, `/api/retrieve`, `/api/evaluation`) | `15 / 1 min` | `8 / 1 min` | `account:<userId>` |
| `demo` (`POST /api/demo/chat`) | `12 / 1 min` | **`6 / 1 min`** (stricter) | Anonymous IP (`req.ip` only; never raw `X-Forwarded-For`) |
| `space_writes` / `doc_writes` | `20 / 1 min` | `10 / 1 min` | `account:<userId>` |
| Static assets, `/api/healthz`, `/api/readyz` | Unlimited | Unlimited | Never rate-limited |

**Outage behavior:** When Redis is enabled (`REDIS_ENABLED=1`) but unreachable or times out, rate limiting **never silently becomes unlimited** — it switches to the conservative local `fallbackLimit` (with `X-RateLimit-Source: local`, bounded `4,096` local keys, and `fallbackActivations` counter). When Redis is disabled (`REDIS_ENABLED=0`), standalone single-process mode uses normal limits.

**Observability (`GET /api/observability`, authenticated only):** Low-cardinality counters only (`embeddingCache.l2`, `rateLimit.byPolicy`, latency p50/p95, Redis memory/evictions, `fallbackActivations`). Zero user IDs, document IDs, IPs, or prompts.

---

## 6. VPS Benchmark Results (A–L)

Executed on isolated `inframind-p7-*` stack on the Oracle ARM64 VPS (`inframind-p7-app-a`, `inframind-p7-app-b`, `inframind-p7-redis`, `inframind-p7-mongo`, `inframind-p7-gw` → live `inframind-ollama-1`, production app stopped during test for zero contention).

| Test | Scenario | Samples | Latency | Ollama Embed Calls | Key Result |
| --- | --- | ---: | --- | ---: | --- |
| **A** | Cold cache (App A) | `n=3` | p50 `119.4 ms`, p95 `252.49 ms`, mean `163.63 ms` | `3` | `3` L1 miss, `3` L2 miss, `3` L2 write |
| **B** | Warm L1 (App A) | `n=5` | p50 **`17.26 ms`**, p95 `86.32 ms`, mean `37.53 ms` | **`0`** | `5` L1 hit, `0` L2 hit |
| **C** | Warm L2, empty L1 (App B) | `n=3` | p50 **`69.23 ms`**, p95 `93.89 ms`, mean `66.5 ms` | **`0`** | `3` L2 hit; Redis `0.43 ms` p50 / `1.88 ms` p95 |
| **D** | App A restart, Redis running | `n=1` | **`67.27 ms`** | **`0`** | `1` L2 hit (survives app restart!) |
| **E** | Two isolated processes (B→A) | `n=2` | p50 **`17.78 ms`**, p95 `77.82 ms`, mean `47.8 ms` | **`0`** | `2` L2 hit across processes |
| **F** | Concurrent identical (2×A + 2×B, cold) | `n=4` | p50 `219.33 ms`, p95 `231.1 ms` | **`1`** (`-75%`) | `inProcessCoalescedB: 1`, `distributedWaits: 1`, `distributedHits: 1` |
| **G** | Concurrent distinct (2×A + 2×B) | `n=4` | p50 `327.37 ms`, p95 `627.4 ms` | `4` | All `200`, serialized (`qWait p95: 132.02 ms`) |
| **H** | Redis stopped (outage) | `n=1` + `8` demo | `/api/retrieve`: `322.77 ms` (`200`) | normal | `health.redis.ready=false`; demo tightened to **`6` allowed / `2` `429` (`local`)** |
| **I** | Redis restarted (recovery) | `n=1` | `200` (`rateLimitSource: redis`) | `0` | **Auto-reconnected without app restart**, `0.61 ms` p50 / `0.99 ms` p95, `0` errors |
| **J** | TTL & `maxmemory` (isolated `2 MiB` Redis) | `220×16 KB` | Instant | N/A | TTL expired (`"$5\r\nhello"` → `"$-1"`), **`172` evicted**, `2,089,480 / 2,097,152 B` |
| **K** | Cross-process rate limit (A+B) | `n=18` | Exact | N/A | **`15` allowed, `3` rejected `429`**, `sources: ["redis"]`, `Retry-After: 54` |
| **L** | Tenant isolation & auth | `n=4` | N/A | `0` | Cross-tenant `404`, unauth obs `401`, bad GW token `401`, `/api/pull` `403` |

> **Honest framing:** Redis does **not** speed up warm L1 hits (`0.02–17 ms`) or raw Qwen token generation (`~5.1–5.5 tok/s` CPU-bound). Its measured value is **cross-process reuse**, **surviving app restarts**, **cross-process stampede suppression** (`4 → 1` Ollama call), and **shared atomic rate limiting** (`15/15` exact across 2 processes).

---

## 7. Regression Verification (`rc4-v1` & `holdout-v1`)

| Dataset | Baseline | RC9-REDIS | Exact Diffs | Prompt Tokens | Truncated | Mixed Median | LLM Median | Total Sum | Redis Latency (p50/p95) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| **`rc4-v1` (50Q)** | `RC8-GW`: `50/50` | **`50/50`** | **`0 / 50`** | `4,943` (=) | `0` | `233.5 ms` (vs `203.5`) | `19,775.5 ms` (vs `19,638.0`) | `400.2 s` (vs `395.2 s`, `+1.27%`) | `0.34 ms / 1.99 ms` (`306` cmds, `0` err) |
| **`holdout-v1` (20Q, zero tuning)** | `RC7`: `15/20` | **`15/20`** | **`0 / 20`** | `5,440` (=) | `0` | `18,636.5 ms` (vs `18,530.0`) | **`18,991.0 ms`** (vs `19,343.0`) | `433.8 s` (vs `428.7 s`, `+1.19%`) | `0.37 ms / 2.71 ms` (`130` cmds, `0` err) |

The 5 known `holdout-v1` misses (`H05-table-may`, `H07-diff-up`, `H08-diff-down`, `H10-cmp-mins`, `H18-ambig-team`) remain untouched — zero tuning against `holdout-v1`.

**Automated test suite (local):** `npm run typecheck` pass, `npm run build` (`1.67 s`), bundle check (`17 assets, 358,898 B gz`, initial JS `105,896 B gz`), **`571 pass / 0 fail / 6 skipped`** (6 Mongo-dependent tests skipped locally without `mongod`; Redis/Mongo integration exercised on VPS).

---

## 8. Live Production Verification & Footprint

- **Health:** `inframind-redis-1` (`healthy`), `inframind-gateway-1` (`healthy`, `/readyz` `200`, `upstreamQuarantined: false`, `coolingDown: false`, `circuit: CLOSED`), `inframind-app-1` (`healthy`), `inframind-mongo-1` (`Up 3 weeks (healthy)`), `inframind-ollama-1` (`Up 3 weeks`).
- **Security:** `BYPASS=BLOCKED`, `REDIS_NOAUTH=NOAUTH`, `REDIS_FLUSHALL=NOPERM`, `GW_UNAUTH=401`, `UNAUTH_OBS=401`, `REDIS_PORTS={"6379/tcp":null}`, `GW_PORTS={"11435/tcp":null,"3001/tcp":null}`.
- **Live endpoints:** `https://inframind.rashmiranjanparija.in/` `200`, `/api/healthz` `200`, `/api/readyz` `200`.
- **Live SSE demo:**
  - Cold: `200`, `5,639 ms`, `hasDone: true`, `X-RateLimit-Source: redis`, `RateLimit-Limit: 12`, `RateLimit-Remaining: 11`.
  - Warm: `200`, **`47 ms`**, `hasDone: true`, `X-RateLimit-Source: redis`, `RateLimit-Limit: 12`, `RateLimit-Remaining: 10`.
- **Container memory & CPU (live):**
  - `inframind-app-1`: `66.96 MiB / 640 MiB` (`0.17%` CPU)
  - `inframind-gateway-1`: `13.88 MiB / 128 MiB`
  - `inframind-redis-1`: **`3.656 MiB / 96 MiB` (`0.47%` CPU)**, Redis `used_memory: 679.05K / 64.00M`
  - `inframind-mongo-1`: `176 MiB / 768 MiB`
  - `inframind-ollama-1`: `5.65 GiB / 6.5 GiB`
- **Host headroom:** **`3,880 MiB` available RAM**, `23 GiB` free disk (`77%`), `0` swap, **`0.00` PSI**.
- **Cleanup verified:** `P7_LEFT=0 NET_LEFT=0`, `/tmp/p7-build` removed, SSH ControlMaster exited, `NO_PENDING_MARKER`.

---

## 9. Rollback Procedure (Instant, Zero Data Loss)

```sh
cd /home/ubuntu/infra-mind-app
cp -p deploy/compose.oracle-4b-optimized.yaml.bak-pre-redis-20261230 deploy/compose.oracle-4b-optimized.yaml
sudo docker compose --project-name inframind --env-file deploy/.env \
  -f compose.yaml -f deploy/compose.oracle-4b-optimized.yaml up -d --no-deps gateway app
sudo docker stop inframind-redis-1
```
MongoDB data, Ollama models, and `deploy/.env` remain completely intact.

---

## 10. Phase 8 — BullMQ Asynchronous Document Ingestion Plan (Design Only — Not Implemented Yet)

Do **not** reuse the disposable `allkeys-lru` cache Redis instance for BullMQ jobs — eviction would silently drop queued uploads! Phase 8 should deploy a **second tiny persistent Redis instance** (`redis-queue`, `appendonly yes`, `maxmemory-policy noeviction`, `mem_limit: 96m`, `maxmemory: 48m`, zero public ports):

1. **Lifecycle state machine:** `Uploaded → Queued → Extracting → Chunking → Embedding → Indexing → Ready` (with `Failed` / `Paused` transitions protected by MongoDB Compare-and-Swap on `{ status, revision, attemptId }`).
2. **HTTP `202 Accepted` upload:** Persist original bytes + job metadata, enqueue BullMQ job keyed by deterministic `jobId = sha256(spaceId + sourceDigest + indexVersion)` for duplicate-job prevention, return `{ documentId, jobId, status: 'queued' }`.
3. **Bounded worker (`concurrency: 1`):** Dedicated Node process on `app_net` + `storage_net`; all embedding batches route through `inframind-gateway-1` with `X-InfraMind-Priority: background` so interactive chat always preempts ingestion.
4. **Retries & recovery:** Exponential backoff (`2 s → 10 s → 30 s`, max 3 attempts) on transient `503`/timeout errors; stalled-job recovery via BullMQ lock duration; idempotent `Chunk` writes keyed by `(documentId, revision, part)`; atomic `activeRevision` pointer swap on `Ready`; cleanup of orphaned retired revisions.
5. **Observability:** Queue depth, active/failed/retried counts, stage durations (`parsingMs`, `embeddingMs`, `indexingMs`), live progress polling (`GET /api/spaces/:spaceId/files/progress`).

---

## 11. Interview-Ready Explanation (Plain Language)

> "Before adding Redis, I kept the fast 4 MiB in-process `Float32Array` LRU as L1 because nothing beats a local memory lookup for hot repeats. Then I added a digest-pinned, ACL-locked Redis 7.4 container (`96 MiB` limit, `64 MiB` `allkeys-lru`, zero persistence) purely as disposable L2 cache plus atomic Lua sliding-window rate limiting — keeping MongoDB as the source of truth. I wrote a tiny zero-dependency binary-safe RESP2 client with `100 ms` command timeouts, bounded queues, and automatic fallback: if Redis dies, embedding lookups fall through to L1 + gateway and rate limiting tightens to a stricter local fallback (never silently unlimited). On the Oracle ARM64 VPS across two app processes, 4 concurrent identical cold requests triggered only 1 Ollama call via singleflight + Redis `SET NX PX` lease with Lua owner-checked release, rate limits hit exact `15/15`, L2 round-trips took `0.34–0.61 ms` p50, Redis used `3.66 MiB` container RAM, and both frozen RAG benchmarks matched baseline with `0/50` and `0/20` diffs. I also hardened the inference gateway so cancelling a request fails closed until upstream closes and holds a measured `2.5 s` post-cancel cooldown matching Ollama's real CPU unwind time."
