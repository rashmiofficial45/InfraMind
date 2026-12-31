# ADR-003: BullMQ Asynchronous Document Ingestion

- **Status:** Accepted & Deployed Live (Phase 8 — `inframind-app:3.1.3-rc10-bullmq-807b56b96d56`)
- **Date:** 2026-12-30
- **Pinned dependencies:** `bullmq@6.9.10`, `ioredis@6.2.0`
- **Pinned Redis image:** `redis@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe` (`redis:7.4-alpine`, `linux/arm64`)
- **Full report:** [phase-8-bullmq-ingestion.md](../phase-8-bullmq-ingestion.md) · **Consistency ADR:** [document-processing-consistency.md](document-processing-consistency.md)
- **Context:** Currently, `POST /api/spaces/:spaceId/files` parses PDFs, chunks text, embeds every chunk through Ollama, and commits to MongoDB inside the HTTP request handler (streaming NDJSON progress). That works well for small 1-page PDFs (`~0.6 s`), but a large 50-page PDF ties up the HTTP connection for minutes and is vulnerable to client disconnects or app restarts mid-ingestion.

## Decision

Move document ingestion off the HTTP request thread into **BullMQ** workers backed by a **dedicated durable Redis queue instance** (separate from the disposable Redis cache in ADR-002!). Keep **all** embedding requests routed through the **Centralized Inference Gateway** with `X-InfraMind-Priority: background`.

### Separate Redis Cache vs Queue (Why 2 Tiny Instances?)

| Property | `redis-cache` (ADR-002) | `redis-queue` (ADR-003) |
| --- | --- | --- |
| Purpose | Disposable L2 embeddings & rate limits | Durable BullMQ job state & retries |
| `maxmemory-policy` | `allkeys-lru` (silently evicts old keys) | **`noeviction`** (never silently drop jobs!) |
| Persistence | Disabled (`save ""`, `appendonly no`) | **AOF enabled** (`appendonly yes`, `appendfsync everysec`) |
| Memory limit on VPS | `96m` (`maxmemory 64mb`) | `128m` (`maxmemory 48mb`, `80 MiB` CoW AOF rewrite margin) |
| Measured live RSS | `3.78 MiB` (`0.47%` CPU) | **`4.48 MiB`** (`0.49%` CPU, `1.13 MiB` used) |
| Public ports | None (internal `storage_net`) | None (internal `storage_net`) |

Sharing one Redis instance with `allkeys-lru` would risk silently evicting active BullMQ job hashes under memory pressure — a classic production bug. Two tiny `96m` Alpine containers keep failure domains completely separate (`~25–40 MiB` idle combined on ARM64).

## Document Lifecycle

```mermaid
stateDiagram-v2
  [*] --> Uploaded: POST /files (HTTP 202 + jobId)
  Uploaded --> Queued: Enqueue idempotent job
  Queued --> Extracting: Worker claims via Mongo CAS
  Extracting --> Chunking: unpdf text extracted
  Chunking --> Embedding: Chunks built
  Embedding --> Indexing: Embed via Gateway (background)
  Indexing --> Ready: Atomic CAS revision swap
  Extracting --> Failed: Permanent error / max retries
  Embedding --> Failed: Max retries exhausted
  Failed --> Queued: Explicit user retry
```

## Key Design Details

1. **HTTP `202 Accepted` + persistent status:** Upload validates file size/type, stores raw bytes/metadata in MongoDB with `status: 'queued'`, enqueues a BullMQ job, and returns `202 { documentId, jobId, status: 'queued' }` immediately (`<50 ms`). UI polls or subscribes to SSE progress reading `Document.stage`, `indexedParts`, `pages`, `lastErrorCode`.
2. **Idempotency & duplicate-job prevention:** Use deterministic BullMQ `jobId = sha256(spaceId + ':' + sourceDigest + ':' + indexVersion + ':' + embedModel)` (with `removeOnComplete` / `removeOnFail` retention). Re-uploading the identical file reuses the existing record/job instead of burning duplicate embeddings.
3. **MongoDB Compare-and-Swap (CAS) & atomic index activation:**
   - Stage transition uses a conditional filter:
     ```ts
     Document.updateOne(
       { _id: docId, status: expectedStatus, version: expectedVersion },
       { $set: { status: nextStatus, leaseOwner: workerId, leaseExpiresAt }, $inc: { version: 1 } }
     )
     ```
   - Chunks are written under a new `revision` UUID (`SpaceChunk` / `Chunk` tagged with `revision`).
   - Only after **every** chunk is embedded and persisted does a single atomic CAS update flip `Document.activeRevision = newRevision`, `status = 'ready'`. Readers always query `revision === doc.activeRevision` — so partial uploads or crashed workers **never** expose half-indexed documents!
   - Old revision chunks are cleaned up asynchronously *after* activation succeeds.
4. **Bounded concurrency & gateway priority:** Worker runs `concurrency: 1` (matches 2-vCPU VPS), sends every batch embed to `http://gateway:11435/api/embed` with `X-InfraMind-Priority: background`, so live user chat always jumps ahead (with gateway fairness preventing starvation).
5. **Retry, exponential backoff & dead-letter handling:**
   - Transient errors (`429`, `503`, gateway circuit open, network reset): BullMQ retry with `attempts: 5`, exponential backoff (`base: 2000 ms` + jitter), honoring `Retry-After`.
   - Permanent errors (corrupt PDF, unsupported encoding, oversized page): `UnrecoverableError` → immediately transitions to `failed` with structured `errorCode` (no wasted retries).
   - Stalled/crashed worker recovery: BullMQ `lockDuration` / `stalledInterval` automatically re-queues abandoned jobs; Mongo CAS prevents two workers from committing the same revision twice.

## Measured Phase 8 Outcome (ARM64 VPS)

- **Upload ack vs time-to-ready (`Beacon.pdf`):** `HTTP 202` in **`114.06 ms`** (vs sync `1,251 ms`); full worker completion `2,019 ms` (`extract 449 ms`, `embed 1,336 ms`, `index 2 ms`).
- **4 concurrent PDFs:** All `202` in `78.95–143.01 ms`, all `ready` in `8,606 ms`; interactive chat during ingestion succeeded (`200`, `6,808 ms`).
- **Outbox recovery (Test 10):** `redis-queue` stopped → `202` (`status: uploaded, enqueueState: pending`) in `97.83 ms` → auto-reconciled to `ready` in `3,215 ms` after restart.
- **Worker footprint:** `67.11 MiB / 384 MiB` (`0.15%` CPU), `WORKER_BYPASS=BLOCKED`, graceful `SIGTERM` drain `293 ms`.
- **Host headroom:** `3,804 MiB` available RAM, `22 GiB` free disk, `0.00` PSI.
- **Tests & parity:** `577 pass / 0 fail` local, **`18 / 18` MongoDB tests pass** on VPS, `holdout-v1` **`0 / 20` diffs**, `rc4-v1` **`0 / 47` diffs** post-ready.

## Alternatives Considered

1. **Keep synchronous HTTP ingestion:** Works for small 1-page PDFs, poor UX/reliability for multi-page documents or restarts.
2. **Kafka / RabbitMQ:** Rejected — introduces JVM/Erlang broker overhead (`500+ MiB` RAM) and unnecessary ops complexity for a single-VPS portfolio app with low ingestion volume.
3. **Single Redis for both cache and queue:** Rejected — conflicting eviction (`allkeys-lru` vs `noeviction`) and persistence policies.

## Interview-Ready Summary

> "Instead of holding an HTTP request open while embedding a 50-page PDF, uploads return `202` with a deterministic idempotent BullMQ job ID. I split Redis into two tiny containers — disposable `allkeys-lru` for caching and AOF-backed `noeviction` for BullMQ — so cache pressure can never evict jobs. Workers send background embeddings through the centralized inference gateway, write chunks under a staged `revision` ID, and use MongoDB compare-and-swap to atomically flip `activeRevision` only when 100% complete. A crash halfway through leaves zero partial chunks visible to search."
