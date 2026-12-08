# InfraMind architecture

```mermaid
flowchart LR
    Browser["React workspace"] -->|HTTP and SSE| API["Express modular monolith"]
    API --> Auth["Session and role middleware"]
    Auth --> DB[("MongoDB")]
    Auth --> Knowledge["Ingestion and retrieval"]
    Knowledge --> DB
    Knowledge --> Queue["Bounded FIFO inference queue"]
    Queue --> Ollama["Private Ollama"]
    Auth --> Chat["Copilot and conversations"]
    Chat --> Knowledge
    Chat --> Validator["Passage and citation validation"]
    Validator --> Browser
    Chat --> DB
```

One application process owns the queue, synthetic fixture writes and document reconciliation. MongoDB stores persistent application state. Ollama loads models and never receives browser traffic. Roles constrain visibility before candidate selection. The current instance is one shared workspace. Run separate instances and databases for independent organizations until workspace IDs and memberships are added across all queries.

## Collections

| Collection | Scope and important indexes |
| --- | --- |
| Users | One record per normalized email, with a unique email index. Passwords are scrypt hashes. |
| Sessions | User reference, hashed random token and expiry. TTL removes expired sessions. |
| Documents and chunks | Documents hold visibility, source hash, retained source bytes, model, index version, active revision and optional re-index status. Chunks key by document, revision and part. Native PDF and OCR passages carry a 1-based page. Retrieval reads only the active revision. |
| Incidents | Shared incident log. Resolved incidents can be ranked as evidence. Updating a resolution invalidates its cached embedding. |
| Conversations | Owner-scoped turns and evidence snapshots. Indexed by owner and update time. Snapshots are redacted when source access changes. |
| Operations | Timing and outcome records with TTL, request ID, stage, token counts and safe error codes. Raw questions, answers and original file content stay out of structured operational events. |

## API surface

The browser uses the HTTP-only session cookie from `POST /api/auth/login`. All application routes require it except health readiness, login and logout.

- `GET /api/healthz` checks database connectivity and `GET /api/readyz` also checks the required models. Authenticated `GET /api/health` and `GET /api/overview` add workspace details.
- `GET/POST /api/documents`, `POST /api/documents/samples`, `POST /api/documents/:id/reindex` and `DELETE /api/documents/:id` manage knowledge. Supply JSON pasted text or multipart input with one of file and text. Document writes require operator or administrator privileges. Visibility is enforced before reading a stored source or scheduling its re-index.
- `GET/POST /api/incidents` and `PATCH /api/incidents/:id` manage incidents. PATCH accepts status and resolution independently. A resolved incident requires a resolution.
- `POST /api/retrieve` accepts query, strategy and corpus. `POST /api/evaluation` runs the bundled smoke evaluation.
- `POST /api/chat` accepts `question`, optional `conversationId` and optional `incidentId`. It emits retrieval candidates, verified citation metadata, answer text and a terminal `done` event with `answered`, `partial` or `abstained`. An `error` frame reports failure after headers are sent. Disconnects cancel active or queued work and are recorded separately.
- `GET /api/conversations`, `GET/DELETE /api/conversations/:id` are owner-scoped. `/api/admin/users` requires an administrator.
- `GET /api/observability` reports recent operation outcomes and stage timings. Every request receives a server-issued `X-Request-Id` that also appears in structured logs.

## Index replacement and citation identity

The service assigns a new revision while the live revision remains searchable. After all passages are inserted, a compare-and-set update publishes the new revision. A failed or interrupted replacement leaves the previous revision searchable and exposes retry when the source is retained. Older indexes without source bytes remain readable and require a fresh upload for re-indexing. Originals use the same document scope and are excluded from normal API projections.

New answer markers bind to the exact UTF-16 position in the answer and to numeric character ranges in one saved passage. The evidence drawer identifies the underlying stable passage ID and page where available, and can show the rest of that retrieved passage. A re-index creates new passage IDs, while existing conversations retain their original snapshots subject to current source visibility.

## Scaling and trade-offs

One inference worker protects CPU and memory on a two-core machine. A bounded FIFO queue absorbs short bursts and rejects work at its capacity or wait deadline. Keep model availability private, tune a modest context from measurements, and reserve headroom for MongoDB and the operating system. Exact vector search is suitable for the bounded corpus. Increase capacity only after measuring recall and latency on a larger corpus. A replica deployment needs durable indexing jobs and a shared admission mechanism before adding workers. Use a shared vector index with access constraints applied before retrieval if the corpus outgrows in-process ranking.

Extractive answers preserve passage provenance successfully when the model selects valid text. They trade fluency for auditability, and an exact quote still needs semantic relevance review.
