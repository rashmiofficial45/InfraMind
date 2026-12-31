# InfraMind system architecture

How the deployed system fits together. API details are in [ARCHITECTURE.md](ARCHITECTURE.md), and the reasons behind each choice are in the [decision records](adr/).

## Runtime

One Oracle Cloud ARM64 VPS (2 OCPU, about 12 GB RAM, no swap, no GPU) runs seven InfraMind containers next to unrelated websites. Only the web app is reachable, through the host's HTTPS proxy.

```mermaid
flowchart LR
  U[Browser] -->|HTTPS| X[Host proxy] -->|127.0.0.1:3001| A[App<br/>Express + React build]
  A --> M[(MongoDB 8<br/>source of truth)]
  A --> C[(Cache Redis<br/>LRU, no disk)]
  A -->|enqueue| Q[(Queue Redis<br/>noeviction, append-only file)]
  Q --> W[Ingestion worker<br/>concurrency 1]
  W --> M
  A -->|interactive| G[Inference gateway<br/>one request at a time]
  W -->|background| G
  G -->|internal network| O[Ollama<br/>Qwen 3.5 4B + Qwen3 Embedding 0.6B]
```

| Container | Holds | If it is lost |
| --- | --- | --- |
| MongoDB | Accounts, original file bytes, passages and embeddings, conversations, ingestion outbox | Restore from backup |
| Queue Redis | BullMQ jobs | Rebuilt from the MongoDB outbox |
| Cache Redis | Query embeddings, rate-limit counters | Nothing to restore. The app falls back to a local cache and stricter local limits |
| Ollama | Model files | Download the two models again |
| App, worker, gateway | Nothing durable | Recreate from the image |

The app, worker and gateway run from the same image with different commands ([compose](../deploy/compose.oracle-4b.yaml)). Ollama sits on a network shared only with the gateway, so the app and worker cannot reach it directly.

## Upload to searchable

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as App
  participant M as MongoDB
  participant Q as Queue Redis
  participant W as Worker
  participant G as Gateway
  B->>A: Upload file
  A->>M: Save bytes, status and outbox flag in one document
  A->>Q: Enqueue job (id = mode + document + generation)
  A-->>B: 202 Accepted
  Q->>W: Deliver job (at least once)
  W->>M: Claim with compare-and-set
  W->>G: Embed passages in batches (background)
  W->>M: Write passages under a staged revision
  W->>M: Publish activeRevision with compare-and-set
```

If the enqueue fails, the document stays marked `pending` and the reconciler queues it later. It runs every 15 seconds and also recovers lost jobs, finished jobs that never updated their document, and documents whose worker stopped sending heartbeats ([worker](../server/ingestion-worker.ts)).

**Delivery is at least once.** A job can run twice. Three checks keep the result correct:

1. `generation` changes on each user retry or re-index, so work from an earlier request is rejected.
2. `processingVersion` changes on every state update, so two attempts of the same generation cannot both win.
3. Each attempt has its own owner token, so an attempt that has been replaced can neither publish nor clean up the newer attempt's passages.

Readers only use passages whose revision matches the document's `activeRevision`, so partly written work is never visible.

## Question to answer

```mermaid
flowchart TD
  Q[Question] --> S[Check account, space and file scope]
  S --> R[Hybrid retrieval over active passages]
  R --> D{Verified rule applies?}
  D -->|Yes| E[Calculate or extract in TypeScript]
  D -->|No, evidence is enough| L[Qwen 3.5 4B through the gateway]
  D -->|No, evidence is weak or ambiguous| N[Abstain or ask to clarify]
  E --> V[Check claims and citations]
  L --> V
  V --> P[Recheck ownership, save, stream]
```

Table lookups, differences, durations and labelled facts have deterministic paths ([table facts](../server/table-facts.ts), [grounding](../server/grounding.ts), [calculations](../server/derived.ts)). They skip the model, which is why they answer in milliseconds. That speed says nothing about how fast the model is.

## Inference protection

The gateway ([server](../gateway/server.ts), [scheduler](../gateway/scheduler.ts), [breaker](../gateway/circuit-breaker.ts)) admits one request at a time. It queues up to 4 interactive and 8 background requests, and lets one background request through after two interactive ones have skipped ahead. Full queues return 429 and an open breaker returns 503, both with `Retry-After`. Three failures in a row open the breaker for 15 seconds. After a cancellation the slot stays held until the upstream connection closes, then for a 2.5-second cooldown. If it never closes, the gateway stops admitting work rather than overlap requests.

## Tenant isolation

- Personal accounts are identified by a hash of the Clerk issuer and subject. They never inherit a team role ([clerk.ts](../server/clerk.ts)).
- Personal routes are an explicit allowlist, and every space, file and chat query includes the owner or the owned space.
- Private files live in `spacefiles` and `spacechunks`, separate from team documents.
- Cache keys include a hashed scope, and never contain question text.

## Operations

- [deploy-vps.sh](../deploy/deploy-vps.sh) is the only deployment path. A kernel lock is shared by deployments, rollbacks, benchmarks and image cleanup.
- [backup-inframind.sh](../deploy/backup-inframind.sh) runs nightly, encrypts on the server and uploads off it.
- [check-health.sh](../deploy/check-health.sh) runs every 15 minutes and writes to the system journal.

See the [operations runbook](OPERATIONS-RUNBOOK.md) and [known limitations](KNOWN-LIMITATIONS.md).
