# ADR-004: Document Processing Consistency (MongoDB CAS, Outbox & Idempotency)

- **Status:** Accepted & Deployed Live (Phase 8 — `inframind-app:3.1.3-rc10-bullmq-807b56b96d56`)
- **Date:** 2026-12-30
- **Related:** [ADR-003 BullMQ Ingestion](bullmq-ingestion.md) · [Phase 8 Report](../phase-8-bullmq-ingestion.md)

## Problem (in simple words)

MongoDB (authoritative documents & chunks) and Redis/BullMQ (job queue) cannot share a single atomic transaction. In addition, BullMQ provides **at-least-once** execution — a worker can crash, stall, or retry while another worker or user deletes, cancels, or reprocesses the same document. Without explicit concurrency control, a stale worker can overwrite a newer generation, resurrect a deleted document, or expose half-indexed chunks to search.

## Decision

Keep standalone MongoDB (do **not** convert production MongoDB into a replica set solely for multi-document transactions). Achieve practical, provable consistency using four composable mechanisms:

1. **Single-document MongoDB outbox (no dual-write loss):**
   - Upload persists `sourceBytes`, `status: 'uploaded'`, `enqueueState: 'pending'`, `processingVersion: 1`, `generation: 1`, and deterministic `jobId = im-ingest-<docId>-g<generation>` in MongoDB **first**.
   - BullMQ `queue.add()` is best-effort immediate; if Redis is unavailable or the ack is lost, a bounded reconciliation loop (`15 s` interval, batch limit `20`) retries enqueue idempotently using the same `jobId`.
2. **MongoDB Compare-and-Swap (`casTransition` & `casHeartbeat`):**
   - Every state change requires matching `_id`, `generation`, `processingVersion`, and allowed current `status`, and atomically increments `processingVersion` (`$inc: { processingVersion: 1 }`).
   - Any mismatch increments `casConflicts` and throws `StaleWorkerError` (`CAS_CONFLICT`, `CANCELLED`, `DELETED`, or `SUPERSEDED`).
   - During claim (`uploaded|queued|retrying -> extracting`), a `CAS_CONFLICT` triggers up to 3 bounded re-reads so the microsecond API-vs-worker post-enqueue race (`uploaded v1 -> queued v2`) self-heals immediately.
3. **Versioned chunks & atomic `activeRevision` pointer swap:**
   - Worker writes chunks into an isolated `revision` UUID via idempotent `bulkWrite` (`updateOne` + `$setOnInsert` keyed by `(documentId, revision, part)`).
   - Readers (`Retrieval.documents()`) filter strictly on `{ status: 'ready', activeRevision }` — partial or abandoned chunks are **never** searchable.
   - Reindexing keeps `status: 'ready'` and the previous `activeRevision` live throughout background processing, atomically swapping `activeRevision` only when 100% complete, then cleaning up the retired revision afterward.
4. **At-least-once idempotency & explicit error classification:**
   - Permanent errors (`400/413/422`, invalid PDF, bad UTF-8, capacity exceeded) throw BullMQ `UnrecoverableError` → immediate `failed` (`attempt: 1`, zero wasted retries).
   - Transient errors (`429/502/503/504`, network reset, timeout) retry up to `5` attempts with exponential backoff + jitter honoring `Retry-After`.
   - Every retry by the user bumps `generation`, scoping a fresh `jobId` so old jobs are rejected as `SUPERSEDED`.

## Atomicity Boundaries (Honest Assessment)

| Operation | Atomic? | Mechanism |
| --- | --- | --- |
| Document state transition (`status`, `processingVersion`) | **Yes** | Single-document `findOneAndUpdate` |
| Active index switch (`activeRevision`, `parts`, `status: 'ready'`) | **Yes** | Single-document CAS update |
| Batch chunk write `(documentId, revision, part)` | **Idempotent** | `bulkWrite` upsert `$setOnInsert` |
| MongoDB save + Redis enqueue | **Eventually consistent** | Outbox (`enqueueState: 'pending'`) + bounded reconciler |
| Queue durability on power loss | **Up to ~1 s window** | Single Redis `appendfsync everysec` (MongoDB remains authoritative) |
| Job execution guarantee | **At-least-once** | Never claims exactly-once |

## Interview-Ready Summary

> "Instead of forcing a replica set for distributed transactions between MongoDB and Redis, I treated MongoDB as a single-document outbox and state machine. Uploads durably save bytes with `enqueueState: 'pending'` before calling BullMQ, so a Redis outage just delays pickup until reconciliation runs. Every worker stage transition uses MongoDB Compare-and-Swap on `(generation, processingVersion, allowedStatus)`, writes idempotent chunks into a hidden `revision` UUID, and swaps `activeRevision` atomically only at the end. Stale, cancelled, or deleted jobs cannot resurrect records or leak partial chunks."
