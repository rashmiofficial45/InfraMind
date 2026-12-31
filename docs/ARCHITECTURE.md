# InfraMind 3.1 architecture and API

See [document intelligence](DOCUMENTS_3.md) for the ingestion and answer path.

## From a question to a checked answer

1. **Choose a scope.** The [chat route](../server/workflows.ts) accepts only a preset index from a guest. The server owns the question, context and [sample documents](../server/demo-corpus.ts). For private requests it checks the signed-in owner, space and optional file before retrieval. A file ID alone cannot grant access.
2. **Rank active passages.** [Retrieval](../server/retrieval.ts) reads ready files and their active revisions, then checks each chunk against that file’s revision. Combining keyword and vector matches helps keep exact identifiers alongside related concepts. Exact ranking scans the bounded collection, so larger spaces cost more per query.
3. **Calculate only supported cases.** The guest maintenance comparison uses two cited durations. A separate private-space [calculation path](../server/derived.ts) matches quarter headers, a row and the currency before computing a percentage. For example, a change from $1,200 to $1,500 yields 25%. Missing values, duplicate matches or a zero denominator prevent that calculation. The [fixture](../server/reliability312.test.ts) tests the parsed table directly. It cannot establish PDF extraction quality.
4. **Bind and save.** React renders only validated citation positions as controls. Before saving a private turn, the route rechecks ownership and serializes the write with other updates to that space through [a process-local queue](../server/spaces.ts). Replicas would need shared coordination. Guest turns skip conversation persistence.

[API tests](../server/demo.test.ts) verify the guest boundary and comparison. [Account tests](../server/spaces.test.ts) exercise private file, search and chat isolation. [Operational events](../server/observability.ts) record counts, durations and restricted error codes so a slow request can be investigated without logging its text.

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

Drop in one or more PDF, Markdown, TXT, CSV, JSON or LOG files. Text formats use UTF-8. Each file is indexed independently, and a duplicate within the same space reuses the existing record. The [upload service](../server/knowledge.ts) allows 250 MiB of originals per account and 5 MiB per file. Each account can own 20 spaces. Each private space can hold 12,000 passages across its files. The [PDF parser](../server/document-index.ts) accepts up to 750 pages and three million extracted characters per PDF. The separate team index has a 5,000-passage retrieval budget. Keep the page open until the upload queue finishes.

- GET and POST /api/spaces list owned spaces and create one. PATCH and DELETE /api/spaces/:id rename and delete empty spaces. Remove files and chats explicitly first.
- GET and POST /api/spaces/:id/files list and index files. The file resource accepts DELETE and a POST to its /reindex suffix. The API checks ownership before upload and again inside the queue.
- Supply spaceId to /api/retrieve, /api/chat and the conversation list query. With a space selected, retrieval uses that space’s files exclusively. Keyword search also matches literal identifiers. Hybrid search uses the configured embedding model and keyword ranking. Chat generates a grounded response or abstains.
- Private originals and active revisions live in spacefiles and spacechunks, separate from team documents and sample runbooks. The spaces collection binds each space to an account. Conversations have an optional spaceId. A missing spaceId selects ordinary chats. Removing a file removes its active data and hides dependent answers when reopened. Delete saved chats separately to remove retained snapshots. Existing backups may retain copies.

## Index replacement and citation identity

The service assigns a new revision while the live revision remains searchable. After all passages are inserted, a compare-and-set update publishes the new revision. A failed or interrupted replacement leaves the previous revision searchable and exposes retry when the source is retained. Older indexes without source bytes remain readable and require a fresh upload for re-indexing. Originals use the same document scope and are excluded from normal API projections.

New answer markers bind to the exact UTF-16 position in the answer and to numeric character ranges in one saved passage. The evidence drawer identifies the underlying stable passage ID and page where available, and can show the rest of that retrieved passage. A re-index creates new passage IDs, while existing conversations retain their original snapshots subject to current source visibility.

## Scaling and trade-offs

One inference worker protects CPU and memory on a two-core machine. A bounded FIFO queue absorbs short bursts and rejects work at its capacity or wait deadline. Keep model availability private, tune a modest context from measurements, and reserve headroom for MongoDB and the operating system. Exact vector search is suitable for the bounded corpus. Increase capacity only after measuring recall and latency on a larger corpus. A replica deployment needs durable indexing jobs and a shared admission mechanism before adding workers. Use a shared vector index with access constraints applied before retrieval if the corpus outgrows in-process ranking.

Extractive answers preserve passage provenance successfully when the model selects valid text. They trade fluency for auditability, and an exact quote still needs semantic relevance review.
