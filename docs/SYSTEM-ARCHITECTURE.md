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

## Detailed diagrams

The sections above give the short version. Each diagram below shows one mechanism, followed by an explanation in plain words. All of them describe the implemented system. Planned or hypothetical parts are not shown.

### Complete production architecture

```mermaid
flowchart TB
  B[Browser] -->|HTTPS 443| P[Caddy on the host]
  B -.->|sign-in| K[Clerk]
  subgraph VPS[Oracle ARM64 server, 2 OCPU, about 12 GB]
    P -->|127.0.0.1:3001| A[App]
    subgraph NET[Internal Docker networks]
      A --> M[(MongoDB)]
      A --> C[(Cache Redis)]
      A --> Q[(Queue Redis)]
      W[Worker] --> Q
      W --> M
      A --> G[Gateway]
      W --> G
      subgraph INF[Network shared by gateway and Ollama only]
        G --> O[Ollama]
      end
    end
    T[systemd timers: backup and health] --> M
  end
  T -->|encrypted file| S[(Oracle Object Storage)]
```

**In plain words:** one door faces the internet. Everything else is inside. The worker and the app share data through MongoDB, not through direct calls. The model has its own small network, so nobody can go around the gateway.

### Frontend to backend request lifecycle

```mermaid
sequenceDiagram
  participant U as User
  participant R as React (copilot.tsx)
  participant S as api.ts streamChat
  participant E as Express (app.ts)
  participant F as workflows.ts
  U->>R: Send a question
  R->>R: Add pending turn, create AbortController
  R->>S: POST /api/chat with space, file, conversation
  S->>E: Bearer token or team cookie
  E->>E: Request id, headers, origin, identity, rate limit
  E->>F: Validated input and account
  F-->>S: SSE progress events
  S-->>R: Stage name
  F-->>S: SSE token events, only on model paths that stream
  S-->>R: Text into the stream buffer, one update per frame
  F-->>S: SSE done with checked answer and citations
  R->>R: Move the final turn into React state
```

**In plain words:** all checks that need an HTTP status happen before the first event. After that, errors travel inside the stream. The text shown at the end is always the checked answer from the `done` event.

### Retrieval and answer generation

```mermaid
flowchart TD
  Q[Question and earlier user questions] --> P[planDocumentQuestion]
  P -->|unclear reference| CL[Ask the user to clarify]
  P --> V[Embed the question, cached]
  V --> SC[Scan active passages in the allowed scope]
  SC --> H[Cosine and keyword scores, threshold, rank]
  H --> X[Add neighbour passages of one small named or tagged file]
  X --> D{Exact path?}
  D -->|table, period, duration, count, labelled fact| T[TypeScript answer with citation]
  D -->|no| B[Fit evidence into the token budget]
  B --> L[Model returns line ids as JSON]
  L --> C[Server maps ids to stored text]
  T --> G[Claim, scope and coverage checks]
  C --> G
  G -->|supported| A[Answered or partial]
  G -->|not supported| N[Abstained]
```

**In plain words:** code answers when it can prove the answer. Otherwise the model points to lines, and code copies them. A check at the end can remove an answer, but it cannot invent one. Requests to obey instructions are declined before the model step and marked `refused`.

### Two cache levels for question embeddings

```mermaid
flowchart LR
  Q[Normalised question, scope, model name] --> L1{In-process LRU}
  L1 -->|hit| R[Vector]
  L1 -->|miss| F{Same key already loading?}
  F -->|yes| J[Share that promise]
  F -->|no| L2{Cache Redis}
  L2 -->|hit| R
  L2 -->|miss| E{Lease acquired?}
  E -->|yes| M[Embed through the gateway, store in both]
  E -->|no| WT[Wait briefly for the other process, else embed]
  M --> R
  WT --> R
  L2 -.->|error or 100 ms timeout| M
```

**In plain words:** first look in your own pocket, then in the shared drawer, then do the work. A broken drawer never stops you. Only vectors are cached, never answers, documents or question text. See [embedding-cache.ts](../server/embedding-cache.ts) and [redis-cache.ts](../server/redis-cache.ts).

### Ingestion states

```mermaid
stateDiagram-v2
  [*] --> queued: upload accepted
  queued --> extracting: worker claims
  extracting --> chunking
  chunking --> embedding
  embedding --> indexing
  indexing --> ready: publish activeRevision
  extracting --> retrying: temporary error
  embedding --> retrying: temporary error
  indexing --> retrying: temporary error
  retrying --> extracting: next attempt
  extracting --> failed: permanent error or attempts used
  queued --> cancelled: user cancels
  embedding --> cancelled: user cancels
  failed --> queued: user retries, new generation
  cancelled --> queued: user retries, new generation
  ready --> [*]
```

**In plain words:** a file moves forward one step at a time. A cancel or delete is possible from every active state. The diagram leaves some of those arrows out to stay readable. The full table is `ALLOWED_TRANSITIONS` in [ingestion-cas.ts](../server/ingestion-cas.ts).

### Compare-and-set, idempotency and the outbox

```mermaid
sequenceDiagram
  participant A as Upload request
  participant M as MongoDB
  participant Q as Queue Redis
  participant W1 as Attempt 1
  participant W2 as Attempt 2
  participant R as Reconciler
  A->>M: Insert file, status and enqueueState = pending
  A-xQ: Enqueue fails
  A-->>A: Still answer 202
  R->>M: Find pending file
  R->>Q: Add job with a fixed id
  Q->>W1: Deliver
  W1->>M: Claim, set owner token 1
  Note over W1: Long pause, lock ends
  Q->>W2: Deliver again
  W2->>M: Claim, set owner token 2
  W1->>M: Publish where owner = 1
  M-->>W1: No match, attempt 1 stops and does not clean up
  W2->>M: Publish where owner = 2
  M-->>W2: Success
```

**In plain words:** the file record itself says "somebody still has to process me", so a lost message is not a lost file. A job may run twice, but the database accepts the result of only one owner.

### Gateway admission

```mermaid
flowchart TD
  I[Request with token and priority] --> T{Token valid?}
  T -->|no| X1[401]
  T -->|yes| B{Breaker allows?}
  B -->|open| X2[503 and Retry-After]
  B -->|closed or one half-open test| S{Slot free?}
  S -->|yes| O[Call Ollama]
  S -->|no| L{Room in this priority queue?}
  L -->|no| X3[429 and Retry-After]
  L -->|yes| W[Wait: interactive first, background after two skips]
  W -->|time over| X4[Refused]
  W --> O
  O -->|success| C[Close breaker, release slot]
  O -->|failure| F[Count failure, three open it for 15 s]
  O -->|cancelled| H[Hold slot until upstream closes, then cooldown]
```

**In plain words:** one kitchen, one cook, a short waiting line and a doorman. When the line is full the doorman says no at once and gives a time to return.

### Authentication and tenant isolation

```mermaid
flowchart LR
  subgraph Personal
    J[Clerk JWT] --> V[Verify RS256, issuer, expiry, authorised party]
    V --> H[Account id = hash of issuer and subject]
    H --> W[Route allowlist]
  end
  subgraph Team
    C[Session cookie] --> S[Hashed token lookup]
    S --> RO[Role check]
  end
  W --> Q[Query with owner or owned space]
  RO --> Q
  Q -->|match| D[Data]
  Q -->|no match| N[404]
```

**In plain words:** first the server finds out who you are, then every database query contains that answer. An id from the URL alone never gives access.

### Backup and disaster recovery

```mermaid
flowchart LR
  T[Timer, 03:45 IST] --> L[Lock and disk check]
  L --> P[Pause app and worker, guard at 40 s]
  P --> D[Database dump] --> U[Resume]
  U --> V[Weekly restore drill in throwaway containers]
  V --> E[Encrypt with the public certificate]
  E --> F[(Local copy)]
  E --> O[(Object Storage, checksum uploaded last)]
  O --> R[Restore: decrypt with the off-server key]
  R --> K[Verify hashes, counts, indexes, owners, vectors]
  K --> S[Start app, rebuild queue from MongoDB]
```

**In plain words:** the server can lock the box but cannot open it. Restoring the database was tested. Rebuilding everything on a new server was not. Queue and cache are not in the backup, because MongoDB can rebuild the queue and the cache may be empty.

### Deployment and rollback

```mermaid
flowchart TD
  S[deploy-vps.sh with expected live version] --> L{Lock free?}
  L -->|no| X[Exit 75]
  L -->|yes| C{Disk, isolation, version, digest, CPU type, idle site}
  C -->|a check fails| Y[Stop, nothing changed]
  C -->|pass| B[Save the current configuration]
  B --> I[Change only the image lines]
  I --> U[Start and wait for health]
  U --> V{Restarts, memory, versions, isolation}
  V -->|ok| H[Record in history]
  V -->|not ok| R[Print the exact rollback command]
  R --> O[Rollback: restore saved configuration and verify]
```

**In plain words:** look before you jump, change one thing, and know the way back before you start. The rollback is a command that a person runs. It is not automatic.

See the [operations runbook](OPERATIONS-RUNBOOK.md) and [known limitations](KNOWN-LIMITATIONS.md).
