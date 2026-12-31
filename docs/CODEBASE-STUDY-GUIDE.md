# InfraMind codebase study guide

A learning path through the real source files. Each major concept is explained twice:

- 🧒 **Simple:** as if for a ten-year-old, with an example from daily life.
- 🧑‍💻 **Technical:** the way you would say it in a mid-level or senior interview.

The application is frozen. Read it, but do not change it for study. For exercises, use an empty folder or paper. For interview questions, see [INTERVIEW-GUIDE.md](INTERVIEW-GUIDE.md). For diagrams, see [SYSTEM-ARCHITECTURE.md](SYSTEM-ARCHITECTURE.md).

## Contents

1. [Map of the repository](#map-of-the-repository)
2. [Learning path](#learning-path)
3. [Follow one question](#follow-one-question)
4. [Follow one upload](#follow-one-upload)
5. [API routes](#api-routes)
6. [Database queries worth knowing](#database-queries-worth-knowing)
7. [React hooks in use](#react-hooks-in-use)
8. [Concepts, explained twice](#concepts-explained-twice)
9. [Tests as documentation](#tests-as-documentation)
10. [Check yourself](#check-yourself)

## Map of the repository

| Folder | What is inside | Start with |
| --- | --- | --- |
| `client/src/` | React interface | `main.tsx` |
| `server/` | API, retrieval, answer checks, ingestion logic | `app.ts` |
| `worker/` | Entry point of the background worker | `index.ts` |
| `gateway/` | The service that guards the models | `server.ts` |
| `shared/` | Types used by client and server | `contracts.ts` |
| `deploy/` | Compose file and operation scripts | `deploy-vps.sh` |
| `evaluation/`, `scripts/` | Question sets, benchmarks, packaging | `scripts/bench-rag.ts` |
| `e2e/` | Browser tests | `composer.spec.ts` |
| `docs/` | Reports, decisions, runbooks | `FINAL-PRODUCTION-REPORT.md` |

## Learning path

| Step | Time | Read | You are ready to go on when you can |
| --- | --- | --- | --- |
| 1 | 45 min | `shared/contracts.ts`, `server/models.ts` | name the main objects: space, file, chunk, conversation, turn |
| 2 | 45 min | `server/app.ts` | write the middleware order from memory |
| 3 | 2 h | `client/src/api.ts`, `client/src/copilot.tsx` | explain what one streamed token does |
| 4 | 3 h | `server/chat-plan.ts`, `server/retrieval.ts`, `server/workflows.ts` | follow one question to the saved turn |
| 5 | 2 h | `server/grounding.ts`, `server/table-facts.ts`, `server/claim-guard.ts` | say why an answer was refused |
| 6 | 3 h | `server/knowledge.ts`, `server/ingestion-cas.ts`, `server/ingestion-worker.ts` | say what happens after a crash at any line |
| 7 | 2 h | `gateway/scheduler.ts`, `gateway/circuit-breaker.ts`, `server/ollama.ts` | explain the 81-second answer |
| 8 | 1 h | `server/clerk.ts`, `server/spaces.ts`, `server/rate-limit.ts` | explain why a foreign id gives 404 |
| 9 | 1 h | `server/embedding-cache.ts`, `server/redis-cache.ts` | describe two caches and one failure |
| 10 | 2 h | `deploy/deploy-vps.sh`, `deploy/backup-inframind.sh` | describe a release and a backup |

**Reading method:** exports first, then types, then the normal path, then the errors. Close the file and say in two sentences what it does.

## Follow one question

| # | What happens | File and function |
| --- | --- | --- |
| 1 | The user presses Enter. A pending turn appears | `client/src/copilot.tsx`, `send` inside `Copilot` |
| 2 | A POST starts and the event stream is read | `client/src/api.ts`, `streamChat` |
| 3 | Identity, origin and rate limits are checked | `server/app.ts`, `server/clerk.ts`, `server/rate-limit.ts` |
| 4 | The follow-up is completed from the earlier question | `server/chat-plan.ts`, `planDocumentQuestion` |
| 5 | The question becomes a vector | `server/embedding-cache.ts`, `getOrLoadMany` |
| 6 | Passages are scored in the allowed scope | `server/retrieval.ts`, `Retrieval.retrieve` |
| 7 | Exact paths are tried | `server/table-facts.ts`, `server/derived.ts`, `server/quantities.ts` |
| 8 | If needed, the model selects lines | `server/grounding.ts`, `linePrompt`, `readLineSelection` |
| 9 | The gateway gives a slot | `gateway/scheduler.ts`, `acquire` |
| 10 | Claims and citations are checked | `server/claim-guard.ts`, `server/claim-evidence.ts` |
| 11 | The turn is saved, only if the chat did not change | `server/workflows.ts`, `workflowRoutes` |
| 12 | The final answer replaces the live text | `client/src/copilot.tsx`, `Transcript`, `Answer` |

## Follow one upload

| # | What happens | File and function |
| --- | --- | --- |
| 1 | Duplicate files are removed in the browser | `client/src/upload-jobs.ts`, `dedupeFiles` |
| 2 | Files are sent and progress is polled | `client/src/space-upload.tsx`, `FileUpload`, `useSpaceProgressWatcher` |
| 3 | Type, size, quota and hash are checked | `server/knowledge.ts`, `server/document-index.ts` `sourceDigest` |
| 4 | The file is saved with its outbox flag, then 202 | `server/knowledge.ts`, `knowledgeRoutes` |
| 5 | A job with a fixed id is added | `server/ingestion-queue.ts`, `IngestionQueueProducer.enqueue` |
| 6 | The worker claims the file | `server/ingestion-cas.ts`, `casTransition` |
| 7 | Text is extracted and split | `server/pdf-layout.ts` `extractPdfPages`, `server/rag.ts` `chunkText` |
| 8 | Vectors are created in small batches | `server/ollama.ts`, `embed` |
| 9 | Passages are written, then published by one update | `server/ingestion-worker.ts`, `processJob` |
| 10 | Lost work is found and queued again | `server/ingestion-worker.ts`, `reconcile` |

## API routes

| Route | Purpose | Defined in |
| --- | --- | --- |
| `GET /api/healthz`, `/api/readyz` | Is it alive? Are the models usable? | `server/app.ts` |
| `/api/auth/session`, `login`, `logout` | Team sign-in | `server/auth.ts` |
| `/api/spaces` | List, create, rename, delete a private space | `server/spaces.ts` |
| `/api/spaces/:spaceId/files` | List and upload files | `server/knowledge.ts` |
| `.../files/progress`, `.../files/:id/status` | Follow processing | `server/knowledge.ts` |
| `.../files/:id/retry`, `cancel`, `reindex` | Change processing | `server/knowledge.ts` |
| `POST /api/chat` | Ask a question, answered as SSE | `server/workflows.ts` |
| `POST /api/chat/cancel` | Stop an answer | `server/workflows.ts` |
| `/api/conversations` | List, open, rename, pin, delete chats | `server/workflows.ts` |
| `/api/observability` | Aggregated timings | `server/observability.ts` |

## Database queries worth knowing

| Query | Why it is interesting | Where |
| --- | --- | --- |
| `findOneAndUpdate` with status, generation and version in the filter | Compare-and-set in one atomic step | `casTransition` in `server/ingestion-cas.ts` |
| `updateOne` with `workerId` in the filter | Only the current owner may send a heartbeat | `casHeartbeat` in `server/ingestion-cas.ts` |
| `bulkWrite` of passages with upsert | A repeated job creates no duplicates | `processJob` in `server/ingestion-worker.ts` |
| `find().lean().cursor({ batchSize: 96 })` | Reads up to 12,000 passages without loading full Mongoose objects | `Retrieval` in `server/retrieval.ts` |
| Unique index `{ spaceId, sourceDigest }` | The database refuses a duplicate, also in a race | `server/models.ts` |
| Index `{ ownerId, pinned, updatedAt, _id }` | Matches the sort order of the chat list | `server/models.ts` |
| Index `{ status, heartbeatAt }` | Finds silent workers quickly | `server/models.ts` |

## React hooks in use

| Hook | Real use | Why this hook |
| --- | --- | --- |
| `useState` | Question text, notices, open panels | Normal screen state |
| `useRef` | `loadSeqRef`, `fileIdRef`, `stickToLatest` in `copilot.tsx` | A value that must not cause a render |
| `useEffect` | Subscribe to other tabs, keyboard, health polling | Connect to something outside React, with cleanup |
| `useLayoutEffect` | Keep the scroll position when a chat opens | Must run before the browser paints |
| `useCallback` | `onCitation`, `select`, `resend` | Stable functions for memoised answers |
| `useSyncExternalStore` | The live answer text | Safe reading of a store outside React |
| `useId` | Labels and controls | Unique ids for accessibility |
| Custom: `useChatDrafts`, `useSpaceFiles`, `useSpaceProgressWatcher` | Drafts, file list, upload progress | Reuse of state with its side effects |

## Concepts, explained twice

### 1. Embeddings and hybrid search

🧒 **Simple:** in a big library, one helper looks for books with the **same words** as your question. Another helper finds books about the **same idea**. You ask both, because each one misses something.

🧑‍💻 **Technical:** each passage has a 1,024-dimension vector. `measuredCosine` compares direction, and a keyword score catches codes and names. A passage must pass a threshold on at least one signal. `rank` combines them, and `selectTopK` keeps the best with a bounded selection instead of a full sort. The scan is exact, so it has perfect recall relative to the scores, at linear cost.

📂 `server/rag.ts`, `server/retrieval.ts`

### 2. Chunking and overlap

🧒 **Simple:** you cut a long story into cards. The end of each card is repeated at the start of the next one, so that no sentence loses its friends.

🧑‍💻 **Technical:** `chunkText` limits a passage to about 180 words or 1,600 characters with 30 words of overlap. Structure from `document-tree.ts` keeps headings with the text. Smaller chunks are precise but lose context. Larger ones cost prompt tokens, at about 75 ms each on this server.

📂 `server/rag.ts`, `server/document-tree.ts`

### 3. Deterministic routing

🧒 **Simple:** if someone asks the price on a menu, you read it from the menu. You do not ask a storyteller.

🧑‍💻 **Technical:** the plan tries exact extractors for periods, cells, differences, durations and counts. Each returns an answer only when row, column and period are unique, together with the citation. Ambiguity returns nothing, and the pipeline continues. On the unseen set this reduced model calls from 21 to 3. It changed the mix of paths, not the speed of the model.

📂 `server/table-facts.ts`, `server/derived.ts`, `server/quantities.ts`

### 4. Grounded generation and abstention

🧒 **Simple:** a pupil may answer only by pointing at a line in the book. If there is no such line, the pupil says "it is not in the book".

🧑‍💻 **Technical:** the model receives numbered lines and must return JSON ids. `readLineSelection` validates them and maps them to stored text. Guards then check the claim type, entity, year and scope. Invalid output is an error, and unsupported claims become an abstention. The model can still choose the wrong line, so this lowers the risk and does not remove it.

📂 `server/grounding.ts`, `server/claim-guard.ts`

### 5. Prompt budget

🧒 **Simple:** your suitcase is small. You pack the passport first, then clothes, and leave the third pair of shoes at home.

🧑‍💻 **Technical:** context is 4,096 tokens. `computeEvidenceBudget` reserves output and a safety margin, `trimHistoryToBudget` cuts old turns, `dedupeExcerpts` removes repeats and `budgetEvidenceLines` fills the rest by rank. The question is never cut. Fewer tokens also mean less waiting, because reading the prompt is the slowest stage.

📂 `server/prompt-budget.ts`

### 6. Two cache levels

🧒 **Simple:** first you look in your pocket. Then you look in the family drawer. Only then do you walk to the shop.

🧑‍💻 **Technical:** L1 is an in-process LRU, and L2 is Redis with a 24-hour TTL. Keys contain a hashed scope, the model and the normalised text. Single-flight joins equal requests in a process, and a short lease does the same between processes. An epoch in the key invalidates a scope without scanning. A Redis error counts as a miss.

📂 `server/embedding-cache.ts`, `server/redis-cache.ts`

### 7. Background jobs and at-least-once delivery

🧒 **Simple:** you leave clothes at the laundry and get a ticket. You do not wait at the counter. If a worker goes home sick, a colleague finds the bag and washes it, maybe for the second time. The clothes are still clean.

🧑‍💻 **Technical:** the request stores the file and returns 202. BullMQ delivers a small job at least once. If the worker dies, the lock expires and the job runs again. The effect stays correct because passages are upserted by document, revision and part, and because publishing is one conditional update.

📂 `server/ingestion-queue.ts`, `server/ingestion-worker.ts`

### 8. Compare-and-set and owner tokens

🧒 **Simple:** a door opens only if you know today's number. When you go in, the number changes. A friend with yesterday's number stays outside, although yesterday it was correct.

🧑‍💻 **Technical:** `casTransition` filters on id, status, generation and version, and increases the version. No match raises `StaleWorkerError` with a reason. The owner token protects heartbeat, publish **and** cleanup. Without it, an old attempt lost the publish but could still delete the passages of the newer attempt.

📂 `server/ingestion-cas.ts`, tests in `server/ingestion-integration.test.ts`

### 9. The outbox and reconciliation

🧒 **Simple:** you write "post the letter" on the same paper as the letter. If you forget, someone who reads the paper later still knows what to do.

🧑‍💻 **Technical:** MongoDB and Redis share no transaction. The document stores `enqueueState: 'pending'` in the same atomic write as the file. The reconciler runs every 15 seconds and repairs pending, lost and stale work. The queue is derived state and can be rebuilt after a total loss.

📂 `server/knowledge.ts`, `reconcile` in `server/ingestion-worker.ts`

### 10. The inference gateway

🧒 **Simple:** there is one oven. A person at the door lets one tray in at a time, serves waiting guests before tomorrow's bread, but does not forget the bread.

🧑‍💻 **Technical:** a limit inside one process cannot protect a resource that two processes share. The gateway is the only container on Ollama's network. `AdmissionScheduler` keeps one active lease and two bounded queues, and admits a background request after two interactive ones. After a cancel the slot stays held until the upstream closes, because the CPU may still work.

📂 `gateway/scheduler.ts`, `gateway/server.ts`

### 11. The circuit breaker

🧒 **Simple:** if a lift stops three times, you put up a sign: "closed". After a while one person tries it. If it works, the sign comes down.

🧑‍💻 **Technical:** `CircuitBreaker` moves from closed to open after three failures, waits 15 seconds, then allows one half-open test. User cancels and invalid requests do not count. If a test is cancelled, `releaseProbe` gives it back, so the breaker cannot get stuck.

📂 `gateway/circuit-breaker.ts`

### 12. Streaming in React

🧒 **Simple:** words arrive like raindrops. You do not repaint the whole house for each drop. You collect them in a cup and pour it out once per blink.

🧑‍💻 **Technical:** `createTextStream` collects deltas and notifies once per animation frame, with a timer when the tab is hidden. `useSyncExternalStore` lets only the active answer subscribe. Finished turns are memoised. The `done` event replaces the live text with the checked answer.

📂 `client/src/stream-buffer.ts`, `client/src/copilot.tsx`

### 13. Stale responses and stale closures

🧒 **Simple:** you order pizza, then change to pasta. If the pizza comes late, you must not eat it by mistake.

🧑‍💻 **Technical:** `loadSeqRef` numbers each load. A response is used only if its number is still the newest, and the old request is aborted. For callbacks that must be stable but need fresh values, a ref is updated in `useLayoutEffect` (`latestSend`).

📂 `client/src/copilot.tsx`

### 14. Tenant isolation

🧒 **Simple:** in a hotel, the number on the door is not a key. The lock checks your card every time.

🧑‍💻 **Technical:** the account id comes from a verified token, never from the request body. Queries include the owner or a space that `requireSpace` has checked. A foreign id returns 404. Personal routes are an allowlist in `visitorBoundary`, so a new route is closed until someone opens it.

📂 `server/clerk.ts`, `server/spaces.ts`

### 15. Rate limiting

🧒 **Simple:** a park lets ten children per hour on a slide. It also counts a part of the last hour, so nobody can cheat at five to and five past.

🧑‍💻 **Technical:** `SLIDING_WINDOW_LUA` estimates the count as `previous × remaining share + current`. Check and increase are one atomic script. If Redis fails, a stricter in-process limiter is used, so the protection does not disappear.

📂 `server/rate-limit.ts`

### 16. Locked deployment and tested backup

🧒 **Simple:** only one person at a time may repair the train, and before the repair they check that the old wheels still fit. A spare key is useful only if you have tried it in the lock.

🧑‍💻 **Technical:** `flock` gives one kernel lock to deployments, rollbacks, benchmarks and cleanup, and it is released if the process dies. The script verifies the expected live version, digest and architecture, and saves the configuration first. The backup is encrypted with a public certificate, and a restore drill checks hashes, counts, owners and vectors.

📂 `deploy/deploy-vps.sh`, `deploy/backup-inframind.sh`, `deploy/restore-drill.sh`

## Tests as documentation

A test shows the promise of the code in a few lines. Read these first.

| Test file | The promise |
| --- | --- |
| `server/rag.test.ts` | Splitting, ranking and Top-K behave as described |
| `server/ingestion-integration.test.ts` | An old attempt cannot publish or clean up, checked with real services |
| `server/redis-phase7.test.ts` | Cache and limits still work when Redis fails |
| `gateway/gateway.test.ts` | Order, fairness, limits, breaker and cancel |
| `server/clerk.test.ts`, `server/spaces.test.ts` | One account cannot see another |
| `server/qa-fixes.test.ts` | The stream is read to its end after `done` |
| `server/rc17-safety.test.ts`, `server/rc18-routing.test.ts` | Refusals and exact paths |
| `server/final-hotfix.test.ts` | A tagged file gets the same evidence. Follow-ups are changed only when certain |
| `server/production-failures.test.ts` | Bugs that were found on the live site stay fixed |

Some of them need a real MongoDB or Redis and are skipped without one.

```bash
npx tsx --test server/rag.test.ts        # one file, no services needed
```

## Check yourself

- [ ] I can follow one question through twelve steps and name the files.
- [ ] I can follow one upload through ten steps and stop it at any step.
- [ ] I can explain eight concepts in the simple way **and** in the technical way.
- [ ] I can find three in-process states that would break with a second app copy: the space write lock, the cancel registry and the local cache.
- [ ] I can explain two real bugs from their tests.
- [ ] I can say what the system does not do: high availability, exactly-once delivery, OCR in production, live sync between devices.
