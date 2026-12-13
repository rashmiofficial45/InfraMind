# InfraMind architecture

## 2.1 candidate · staging only

The running 2.0 design is shown below. In [workflows](../server/workflows.ts), the candidate checks [explicit fields](../server/field-coverage.ts) before asking Qwen to select evidence. A unique supported owner can go directly to citation validation. Conflicts or ambiguous scope fall back to selection. Multi-part requests can reserve lines by requirement. Named procedures retain pages from the same document. The renderer still validates selected lines.

[Web planning](../server/web-plan.ts) splits comparisons, carries shared qualifiers and adds a fixed software label for simple mixed definition requests. Only the opted-in public clause goes to search. No private passage or past turn is copied into the query. This heuristic cannot resolve arbitrary conversational context. [Lookup](../server/lookup.ts) checks titles and leads, prefers selected technical domains for keyed single searches and preserves independent partial results. Wikipedia coverage remains a constraint.

Guest place comparisons cache successful public metadata by place name for five minutes in process, clearing at 16 entries. Local times are recomputed. Private retrieval, embeddings, web answers and final responses have no new cache. Sharing those would require access scope, document revisions, model and query context, plus invalidation after edits. The existing bounded FIFO and guest limits remain. Two active guest requests can still contend with signed-in users. Serial timings cannot establish fairness.

```mermaid
flowchart LR
    Browser["React workspace"] -->|HTTP and SSE| API["Express modular monolith"]
    API -->|Preset index only| Demo[Synthetic guest corpus]
    Demo --> Queue
    Demo --> Validator
    Chat -->|Public input only| Tools[Web search or Open-Meteo]
    Demo -->|Fixed public query| Tools
    Tools --> Validator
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

One application process owns the queue, synthetic fixture writes and document reconciliation. MongoDB stores persistent application state. Ollama loads models and never receives browser traffic. Roles constrain visibility before candidate selection. There is one shared team workspace plus account-owned private spaces. Run separate instances and databases for independent organizations until workspace IDs and memberships are added across all queries.

## Collections

| Collection | Scope and important indexes |
| --- | --- |
| Users | One record per normalized email, with a unique email index. Passwords are scrypt hashes. |
| Sessions | User reference, hashed random token and expiry. TTL removes expired sessions. |
| Documents and chunks | Documents hold visibility, source hash, retained source bytes, model, index version, active revision and optional re-index status. Chunks key by document, revision and part. Native PDF and OCR passages carry a 1-based page. Retrieval reads only the active revision. |
| Incidents | Shared incident log. Resolved incidents can be ranked as evidence. Updating a resolution invalidates its cached embedding. |
| Conversations | Owner-scoped turns and evidence snapshots. Indexed by owner, pin status, update time and ID. Chats saved before pinning was introduced sort alongside unpinned chats. Snapshots are redacted when source access changes. |
| Operations | Timing and outcome records with TTL, request ID, stage, token counts and safe error codes. Raw questions, answers and original file content stay out of structured operational events. |

## API surface

Team accounts use the HTTP-only session cookie from `POST /api/auth/login`. The personal dashboard uses verified Clerk bearer tokens. A provider identity never inherits a team role by email. Health probes, the sign-in configuration and `POST /api/demo/chat` are public. The demo accepts only `{"index":0}` through `{"index":8}`. It bypasses conversation storage and uses an in-memory synthetic corpus. It permits two concurrent requests per application process and 15 valid requests per minute per observed client IP. A reverse proxy may cause multiple people to share this allowance. Verify the deployed proxy before assuming per-visitor limits.

- `GET /api/healthz` checks database connectivity and `GET /api/readyz` also checks the required models. Authenticated `GET /api/health` and `GET /api/overview` add workspace details.
- `GET/POST /api/documents`, `POST /api/documents/samples`, `POST /api/documents/:id/reindex` and `DELETE /api/documents/:id` manage knowledge. Supply JSON pasted text or multipart input with one of file and text. Document writes require operator or administrator privileges. Visibility is enforced before reading a stored source or scheduling its re-index.
- `GET/POST /api/incidents` and `PATCH /api/incidents/:id` manage incidents. PATCH accepts status and resolution independently. A resolved incident requires a resolution.
- `POST /api/retrieve` accepts query, strategy and corpus. `POST /api/evaluation` runs the bundled smoke evaluation.
- `POST /api/chat` accepts `question` and optional `conversationId`, `spaceId`, `incidentId`, `mode` and `style`. It emits local retrieval candidates when applicable, citation or tool metadata, answer text and a terminal `done` event with `answered`, `partial` or `abstained`. An `error` frame reports failure after headers are sent. Disconnects cancel active or queued work and are recorded separately.
- `GET /api/conversations` returns up to 50 chat summaries for the signed-in account, pinned first, newest first within each group. Without a scope it lists ordinary chats. Use `scope=all` to include space chats or `spaceId` for one owned space. Use `q` for a case-insensitive literal title search and `offset` for older pages.
- `GET /api/conversations/:id` loads the saved turns. `PATCH` accepts a title (1–80 characters after trimming), a boolean `pinned`, or both. Metadata changes preserve the last message timestamp. `DELETE` removes a chat. All three operations require ownership and return 404 for a missing or foreign chat. `/api/admin/users` requires an administrator.
- `GET /api/observability` reports recent operation outcomes and stage timings. Every request receives a server-issued `X-Request-Id` that also appears in structured logs.

## Private spaces

The dashboard opens **My Files**. Select a file in the sidebar to focus its indexed row. **Copilot** lists your chats across spaces and reopens each in its original scope. **All Spaces** lists your collections. **Ask My Files** opens the home collection's chat history. Use **Ask Copilot** inside another collection to ask about its files.

Drop in one or more PDF, Markdown, TXT, CSV, JSON or LOG files. Text formats use UTF-8. Each file is indexed independently, and a duplicate within the same space reuses the existing record. The current instance allows 20 spaces per account, 250 MiB of originals per account, 5 MiB and 200 passages per file, 100 pages per PDF and 5,000 passages per space. Keep the page open until the upload queue finishes.

- GET and POST /api/spaces list owned spaces and create one. PATCH and DELETE /api/spaces/:id rename and delete empty spaces. Remove files and chats explicitly first.
- GET and POST /api/spaces/:id/files list and index files. The file resource accepts DELETE and a POST to its /reindex suffix. The API checks ownership before upload and again inside the queue.
- Supply spaceId to /api/retrieve, /api/chat and the conversation list query. With a space selected, retrieval uses that space’s files exclusively. Keyword search also matches literal identifiers. Hybrid search uses the configured embedding model and keyword ranking. Chat generates a grounded response or abstains.
- Private originals and active revisions live in spacefiles and spacechunks, separate from team documents and sample runbooks. The spaces collection binds each space to an account. Conversations have an optional spaceId. A missing spaceId selects ordinary chats. Removing a file removes its active data and hides dependent answers when reopened. Delete saved chats separately to remove retained snapshots. Existing backups may retain copies.

## Optional public lookups

The composer resets to private after each submitted turn. **Try online** puts an unanswered question back in the editor for review before sending. The server chooses a single tool using the selected mode and the current input. A model cannot supply a URL or initiate another call.

| Mode | Behavior |
| --- | --- |
| `private` (default) | Local evidence only. Incident-linked prompts require this mode. |
| `auto` | Try local evidence first. On insufficient evidence, route eligible place questions to geocoding and other eligible questions to search. Keep partial answers and conflicts local. |
| `location` | Send the place name to Open-Meteo. Filter by any comma-separated region or country, prefer exact names, and return up to three matches with coordinates, available time zones and map links. |
| `web` | Search English Wikipedia by default. Set the server-only `BRAVE_SEARCH_API_KEY` to use Brave Search instead. Qwen selects existing sentences from the results. The Google link opens a separate manual search. |

Online queries can be visible to providers. Only submit public information. A heuristic rejects some private-looking input but cannot identify every sensitive detail. The server never appends prior turns, attachments, or account identifiers to the external query. Provider requests use fixed endpoints, an eight-second network timeout, a response size limit and no redirects. A `tool` event precedes the answer. The turn stores the query, provider, status and links separately from document citations. An unavailable provider returns an error. An empty result abstains. Public excerpts may be outdated or incomplete.

## Answer styles and copying

Choose **Answer style** beside the source selector. Auto favors procedures for how-to questions and short answers for narrow facts. A request such as “just the answer” or “as a table” can override the presentation. Selecting a style never enables public lookups.

| Menu | API values | Examples |
| --- | --- | --- |
| Responses | `auto` (default), `steps`, `direct`, `detailed`, `brief`, `paragraphs` | A procedure with verification, a single fact, a briefing with the key point highlighted, or continuous prose |
| Lists | `checklist`, `bullets`, `numbered`, `outline` | Read-only task boxes, review points, ordered items, or numbered section headings |
| Reference | `table`, `quotes`, `sources`, `code` | Field/value or numbered rows, quotations, groups by file or source, or code before supporting notes |

For private answers Qwen selects up to eight relevant evidence IDs. The server validates the source ranges, preserves structured Markdown and adds headings, emphasis and lists before computing final citation positions. A short source can still yield a short answer. The formatter cannot supply missing steps or code. Evidence selection can miss relevant context, so inspect the source before acting.

Existing code fences, nested structures and native tables can remain intact inside a different layout. With **Code first**, a passage without code stays text. A missing answer stays an abstention. The formatter escapes public search text before adding Markdown. Provider links stay separate from private document citations.

Web search uses the inference queue to select excerpts. A direct location lookup needs no model. A per-space write lock serializes the final save of a lookup with deletion of that space. The server checks ownership again inside the lock. This assumes a single application process.

Saved turns retain the Markdown that was returned. Copy answer includes source labels and page or passage numbers for cited documents, or the tool links for public results. Copy code exports only the snippet, without fences, toolbar text or citations. Both actions require clipboard access in the browser.

See the [procedure example](screenshots/answer-styles.png), [table and code example](screenshots/answer-table.png) and [answer style verification](VERIFICATION.md#answer-styles).

## Index replacement and citation identity

The service assigns a new revision while the live revision remains searchable. After all passages are inserted, a compare-and-set update publishes the new revision. A failed or interrupted replacement leaves the previous revision searchable and exposes retry when the source is retained. Older indexes without source bytes remain readable and require a fresh upload for re-indexing. Originals use the same document scope and are excluded from normal API projections.

New answer markers bind to the exact UTF-16 position in the answer and to numeric character ranges in one saved passage. The evidence drawer identifies the underlying stable passage ID and page where available, and can show the rest of that retrieved passage. A re-index creates new passage IDs, while existing conversations retain their original snapshots subject to current source visibility.

## Scaling and trade-offs

One inference worker protects CPU and memory on a two-core machine. A bounded FIFO queue absorbs short bursts and rejects work at its capacity or wait deadline. Keep model availability private, tune a modest context from measurements, and reserve headroom for MongoDB and the operating system. Exact vector search is suitable for the bounded corpus. Increase capacity only after measuring recall and latency on a larger corpus. A replica deployment needs durable indexing jobs and a shared admission mechanism before adding workers. Use a shared vector index with access constraints applied before retrieval if the corpus outgrows in-process ranking.

Extractive answers preserve passage provenance successfully when the model selects valid text. They trade fluency for auditability, and an exact quote still needs semantic relevance review.

## InfraMind 2.0 request planning

The local upgrade adds [bounded document planning](AI_PIPELINE.md), [citation-backed calculations and retrieval changes](RAG_DESIGN.md), [paired public lookups](TOOL_ORCHESTRATION.md), and optional per-turn execution details. The inspector stores timings and counts alongside the existing turn. Previous turns load without an inspector. Evidence excerpts remain in the established source viewer.

```mermaid
flowchart LR
  Client[Browser] --> TLS[Caddy HTTPS]
  TLS --> App[InfraMind container]
  App --> DB[(MongoDB volume)]
  App --> Queue[Single inference queue]
  Queue --> Models[Ollama container and model volume]
  App -->|Opted-in public query| Public[Configured lookup provider]
```

## 2.3 staging candidate

The authenticated workflow records per-call generation counters and timings on each completed turn. The browser receives a progress event when model selection starts. Only validated excerpts enter answer tokens. A complete private result can stream before a slower independent public lookup. The final event includes combined citations and text and the database receives one turn. Cancellation may leave an already displayed prefix without a saved turn.

The [disagreement check](../server/disagreement.ts) handles explicit scoped property statements in authorized passages. It has no access to unrelated documents. Unresolved alternatives keep their citations and return partial. [Public lookup](../server/lookup.ts) can retry one missing comparison subject and check qualified technical titles. Only numeric Wikipedia article bodies share a process cache (16 entries, two minutes, up to 256 KB network payload each). Concurrent readers share the pending load until the last reader cancels. No private query, embedding or generated answer cache. See [measurement limits](OPTIMIZATION_2_3.md).
