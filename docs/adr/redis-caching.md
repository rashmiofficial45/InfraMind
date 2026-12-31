# ADR-002: Redis Multi-Level Caching & Distributed Rate Limiting

- **Status:** Accepted & Deployed Live (Phase 7 — `inframind-app:3.1.3-rc9-redis-5d46119c064d`)
- **Date:** 2026-12-30
- **Pinned Redis image:** `redis@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe` (`redis:7.4-alpine`, `linux/arm64`)
- **Full report:** [phase-7-redis-caching.md](../phase-7-redis-caching.md)
- **Context:** InfraMind already ships a process-local L1 `EmbeddingCache` (`Float32Array`, `256` entries, `4 MiB` max, `10 min` TTL, SHA-256 keys, ref-counted singleflight) and previously used in-memory `express-rate-limit` throttling. Production runs on a single 2-vCPU ARM64 VPS (`~3.88 GiB` available RAM, `0` swap).

## Problem (in simple words)

Today, when the app restarts, the in-memory embedding cache starts cold (`5.9 s` cold demo embed vs `34 ms` warm). In-memory rate limits also reset on restart and wouldn't be shared across multiple app replicas or workers. At the same time, adding Redis costs extra RAM and operational complexity — so we should only add it where it gives measurable value beyond what we already have.

## Decision

**Deployed in Phase 7.** InfraMind uses a **two-level cache (L1 in-process + L2 Redis)**, **distributed `SET NX PX` lease with Lua owner-checked release**, and **shared atomic Lua sliding-window rate limiting**, keeping **MongoDB as the sole source of truth** and **gracefully degrading** if Redis is down (stricter local rate-limit fallback for outages — never silently unlimited). Zero new npm dependencies were added (`server/redis-client.ts`, `server/redis-cache.ts`, `server/rate-limit.ts`).

```mermaid
flowchart LR
  Req["Query / Chat / Login"] --> RL["Redis Rate Limiter<br/>(atomic Lua sliding window,<br/>fallback: in-memory)"]
  RL --> L1["L1 EmbeddingCache<br/>(Node RAM, Float32Array,<br/>~0.02 ms, 4 MiB cap)"]
  L1 -->|miss| L2["L2 Redis Cache<br/>(allkeys-lru, 64 MiB cap,<br/>binary Float32 buffers, ~0.5 ms)"]
  L2 -->|miss + singleflight| GW["Inference Gateway → Ollama<br/>(~100 ms embed)"]
  L2 -.->|outage| GW
```

## Key Design Details

| Concern | Design |
| --- | --- |
| **Tenant isolation** | Every key includes a hashed tenant/scope prefix: `im:v1:emb:<model>:<scopeHash>:<inputHash>`, where `scopeHash = sha256(spaceId \| 'team:' + role \| 'demo')`. Raw query text and document content are **never** stored in keys or cache values. |
| **What to cache (and NOT cache)** | **Cache:** query embeddings (`Float32Array` raw bytes = `4,096 B` at 1024 dims), `demo` preset responses (non-sensitive public corpus), rate-limit counters. **Do NOT cache:** raw uploaded PDFs, private document chunks, full user chat histories, or auth credentials. |
| **Versioned keys & invalidation** | Include `indexVersion` / `embedModel` / `schemaVersion` in the key prefix. On document delete/reindex, bump a tiny per-space epoch key (`im:v1:epoch:<spaceId>`) instead of running slow `KEYS`/`SCAN` deletes. |
| **TTL & eviction** | Embeddings: `24 h` TTL; demo results: `1 h` TTL. Redis cache policy: `maxmemory 64mb`, `maxmemory-policy allkeys-lru`, persistence **disabled** (`save ""`, `appendonly no`) — cache is strictly disposable! |
| **Stampede prevention** | Keep existing ref-counted singleflight per process + optional short Redis `SET key lock NX PX 5000` coalescing for hot demo/shared keys. |
| **Redis outage fallback** | `enableOfflineQueue: false`, `commandTimeout: 100 ms`. On Redis error/timeout, log a low-cardinality warning and fall back immediately to L1 + gateway/in-memory rate limit. Never block or crash user requests. |
| **Distributed rate limiting** | Atomic Lua sliding-window counter keyed by `im:v1:rl:<route>:<userId \| clientIp>` with exact `Retry-After` computed from window expiry. |
| **Resource budget (VPS)** | `redis:7-alpine`, `mem_limit: 96m` (`maxmemory 64mb`), `cpus: 0.15`, `network: storage_net` (internal only, zero public ports, `requirepass`). |

## Measured VPS Outcome (Phase 7)

- **Redis footprint:** `3.656 MiB / 96 MiB` container RSS (`0.47%` CPU), `679 KiB–884 KiB` internal `used_memory` (`64 MiB` cap, `allkeys-lru`), zero public ports, ACL blocks `default`, `FLUSHALL`, and `CONFIG`.
- **Latency & reuse:** Cold `p50 119.4 ms` (`3` Ollama calls) → warm L1 `p50 17.26 ms` (`0` calls) → warm L2 w/ empty L1 `p50 69.23 ms` (`0` calls, Redis `0.34–0.61 ms` p50) → App restart `67.27 ms` (`0` calls, L2 hit).
- **Concurrency & rate limits:** `4` simultaneous identical cold requests across 2 processes triggered `1` Ollama call (`distributedWaits: 1`, `distributedHits: 1`). Cross-process rate limiting hit exact `15` allowed / `3` `429` (`Retry-After: 54`). During Redis outage, anonymous demo tightened to `6` allowed / `2` `429` (`local`); Redis auto-reconnected with zero app restart.
- **Regression parity:** `rc4-v1` (50Q) **`0 / 50` diffs** vs `RC8-GW` (`+1.27%` cold overhead), `holdout-v1` (20Q) **`0 / 20` diffs** vs `RC7`.
- **Host headroom post-deploy:** `3,880 MiB` available RAM, `23 GiB` free disk, `0.00` PSI, zero restarts of `mongo` or `ollama`.

## Honest Value Assessment

- **Single replica right now:** Process-local L1 `EmbeddingCache` already achieves `0.02–0.23 ms` warm lookups and `-95.7%` upstream calls during repeated queries at `~0` extra RAM. Redis L2 mainly helps across **app restarts**, **shared BullMQ workers**, and **multi-replica deployments**.
- **Rate limiting & BullMQ:** Redis becomes **genuinely high-value** once Phase 8 (BullMQ async PDF ingestion) lands — and even then, cache and queue **must** run in separate Redis instances (see ADR-003).

## Alternatives Considered

1. **Redis only (remove L1):** Rejected — adds ~0.5 ms network/serialization overhead and turns Redis outages into full cold-cache misses.
2. **MongoDB TTL collection as cache:** Rejected — hits disk/WiredTiger cache (`256 MiB` limit) and mixes ephemeral cache churn with durable user data.
3. **Memcached:** Rejected — lacks Lua scripts for atomic rate limiting and doesn't support BullMQ.

## Interview-Ready Summary

> "I kept the existing 4 MiB in-process `Float32Array` LRU as L1 because nothing beats a `0.02 ms` local hit for repeated queries. Redis serves as a disposable `64 MiB` `allkeys-lru` L2 cache + atomic Lua rate limiter only when persistence across restarts or multiple workers justifies the extra 96 MiB container — with versioned tenant-isolated SHA-256 keys, epoch-based invalidation, no raw document caching, and fail-open fallback to L1 so a Redis blip never takes the app down."
