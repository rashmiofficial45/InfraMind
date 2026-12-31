# InfraMind interview guide

Everything here matches the code in this repository. Say "I measured" only for numbers in the [final report](FINAL-PRODUCTION-REPORT.md), and say which question set they came from.

## Explain the project

**30 seconds.** InfraMind answers questions about private PDFs and links each answer to the passage it came from. It runs entirely on one CPU-only server with 2 cores, using a 4-billion-parameter model. The hard part was reliability with scarce inference: a single gateway lets one model request run at a time, uploads are processed by a durable background worker, and questions a table lookup can answer never reach the model.

**2 minutes.** Add these points:
- *Problem:* a CPU model needs about 75 ms per prompt token, so a 250-token prompt takes 15 to 20 seconds. Two requests at once make both slower.
- *Inference:* I put a gateway in front of Ollama. It runs one request at a time, puts chat before background embedding without starving it, and has bounded queues and a circuit breaker.
- *Ingestion:* uploads return 202 after a single MongoDB write that also acts as the outbox. BullMQ delivers at least once, and compare-and-set updates make repeats safe.
- *Answers:* hybrid retrieval, then deterministic TypeScript for tables, differences and durations, then the model only when needed. Weak evidence leads to an abstention.
- *Result:* on a 24-question set frozen before the work began, strict accuracy rose from 11 to 22 and model calls fell from 21 to 3.
- *Operations:* locked deployments, encrypted off-server backups, and restore and failure drills on isolated copies.

**2-minute recruiter demo.** Speak while you click, and use only synthetic files:
1. *Open a space with one prepared file (15 s).* "This is a private workspace. My documents stay on my own server."
2. *Ask a table question (25 s).* "This answer came from exact code, not from the AI model, so it is fast."
3. *Click the citation (25 s).* "I can check the source. That is the main idea."
4. *Ask something that is not in the file (25 s).* "Here it refuses. I prefer no answer to an invented one."
5. *Open Execution details (15 s).* "I can see each step, and whether the model was used."
6. *Close (15 s).* "It is a live portfolio project on one small server. I built and I operate it."

Ask one model question ten minutes earlier, so that the model is loaded.

**5-minute system design.** Walk through the two diagrams in [SYSTEM-ARCHITECTURE.md](SYSTEM-ARCHITECTURE.md), then tell one of the incident stories below, then finish with the limits: one server, one inference slot, at-least-once delivery, and a recovery point of up to a day.

## Stories worth telling

**The 81-second answer.** One answer took 81 seconds when similar ones took about 19. The logs showed a second, temporary test gateway attached directly to the inference network. Each gateway allowed one request, so Ollama received two. Limiting concurrency inside a process only covers that process. I routed test traffic through the one production gateway, added a check that rejects unexpected containers on that network, and made benchmarks and deployments share a lock. ([check](../deploy/check-inference-isolation.sh), [analysis](production-qa-fixes-20261231.md))

**The gateway EOF bug.** Completed chats were followed by an unexplained 2.5-second pause. The client stopped reading when it saw the model's final `done` frame, which closed the socket just before the stream ended. The gateway saw a cancelled request and applied its cancellation cooldown. The fix reads the short remainder of the stream after `done`. ([ollama.ts](../server/ollama.ts))

**The stale worker.** The final audit asked whether an old attempt of the same job could damage a newer one. It could. The state update was protected, but the old attempt's cleanup ran even after it lost, and could delete the newer attempt's passages. Three new tests failed on the live version and pass with the fix: a unique owner token per attempt, and cleanup only for the attempt that wins. ([worker](../server/ingestion-worker.ts), [tests](../server/ingestion-integration.test.ts))

## Questions and answers

### Architecture

1. **Why one server?** Zero extra cost was a requirement. It also forced clear limits on memory, queues and concurrency. The price is a single point of failure.
2. **Why are the app, worker and gateway one image?** They share types and one release number, and start with different commands. They are still separate processes with their own memory limits. ([Dockerfile](../Dockerfile))
3. **Why MongoDB as the source of truth?** Files are at most 5 MB, so bytes, metadata and processing state fit in one document. One atomic write records both the upload and the need to process it. ([models.ts](../server/models.ts))
4. **Why no vector database?** A space holds at most 12,000 passages, so an exact scan works and gives no approximate-search misses. I would revisit that when scan time shows up in latency. ([retrieval.ts](../server/retrieval.ts))

### Ingestion

5. **What happens after an upload?** The app validates the file, saves it with status and `enqueueState`, enqueues a job and returns 202. The worker claims it, extracts, chunks, embeds, writes passages under a staged revision, then publishes. ([knowledge.ts](../server/knowledge.ts))
6. **What if Redis is down during the upload?** The upload is still accepted. The document stays pending and the reconciler queues it later. The drill confirmed this. ([failure-drill.py](../deploy/drills/failure-drill.py))
7. **Is this the outbox pattern?** Yes, a small version. The outbox row is a field on the document itself, so one document write is enough and no multi-document transaction is needed.
8. **Do you have exactly-once processing?** No. Delivery is at least once. The *effect* is protected: job ids are deterministic, claims are compare-and-set, and only one revision is ever published.
9. **What is compare-and-set here?** An update whose filter includes the expected generation, version and status. If anything changed, it matches nothing and the worker stops. ([ingestion-cas.ts](../server/ingestion-cas.ts))
10. **Why both `generation` and `processingVersion`?** Generation separates user requests, such as a retry. Version separates steps and attempts within one request.
11. **How do you re-index without downtime?** New passages go in under a new revision while readers use the old one. One update switches `activeRevision`. Old passages are deleted afterwards.
12. **What if a reader loads the old pointer just before the switch?** Retrieval counts passages per document. If the count is wrong it reloads the pointers and retries a limited number of times, then returns an error instead of a partial result. ([retrieval.ts](../server/retrieval.ts))
13. **How are errors retried?** Temporary ones back off with a cap and respect `Retry-After`. Permanent ones, such as an unreadable PDF, fail once with a reason. After 5 attempts the document fails and the user can retry it.
14. **What if a file keeps crashing the worker?** The attempt count is stored, so the document fails after its limit instead of looping forever.
15. **Why worker concurrency 1?** Embedding goes through a gateway with one slot. More workers would add memory use and waiting.

### Redis

16. **Why two Redis servers?** They need opposite policies. The cache may evict anything. A queue that evicts jobs loses work, so it uses `noeviction` and an append-only file. ([compose](../deploy/compose.oracle-4b.yaml))
17. **What is cached?** Query embeddings, with their scope in the key, and rate-limit counters. No answers, documents or question text. ([redis-cache.ts](../server/redis-cache.ts))
18. **How do you invalidate the cache?** The embedding of a question depends on the text and the model, not on the documents, so uploads do not make it stale. The model name and scope are in the key, and entries expire after 24 hours.
19. **What about a stampede on the same key?** Requests in one process share a single load. Across processes a short Redis lease does the same, released by a script that checks ownership.
20. **What if the cache goes down?** Requests continue with the in-process cache, and rate limits switch to stricter local ones. The drill confirmed both. ([rate-limit.ts](../server/rate-limit.ts))
21. **What if limit counters are evicted?** That user's window starts again early. The gateway's queue limits do not depend on Redis, so inference stays protected.

### Inference

22. **Why build a gateway instead of using a lock?** The app and worker are separate processes. A Redis lock needs an expiry, and a generation can outlive it. One gateway process owns the slot directly, and also gives priority, queue limits and a breaker. ([gateway](../gateway/server.ts))
23. **How do you stop chat from starving ingestion?** After two interactive requests skip ahead of a waiting background one, the background request goes next. ([scheduler.ts](../gateway/scheduler.ts))
24. **What happens when a user presses Stop?** The app aborts the request and records it as stopped by the user, separate from a lost connection. The gateway holds the slot until the upstream closes, because the model may still be computing.
25. **Does 8 concurrent uploads mean 8 parallel inferences?** No. It means the API accepts 8 uploads quickly. Inference is still one at a time.
26. **What made RC18 faster?** Answering more questions without the model. The model itself runs at the same speed. That is why I report deterministic and model latency separately.

### Answer quality

27. **How do you limit hallucinations?** Retrieval stays in scope, claims are checked against passages, and citations must point to a retrieved passage. If evidence is missing the app abstains. This lowers the risk but does not remove it. ([claim-guard.ts](../server/claim-guard.ts))
28. **How do you know you did not tune to the test?** `holdout-v2` was frozen with checksums before the RC18 changes, and its two failures were left unfixed. It is still a small synthetic set written for this project.
29. **What still fails?** Six known cases, including a Spanish month question and a missing table row. They are listed in [KNOWN-LIMITATIONS.md](KNOWN-LIMITATIONS.md).
30. **How do you handle prompt injection in a document?** Document text is treated as evidence. Requests to follow instructions inside a file are detected and refused, and the test canary words were not leaked. I would not claim it covers every attack.

### Security and operations

31. **How is tenant data separated?** The account id comes from a verified token, and queries include the owner. Personal routes are allowlisted, and tests use two accounts to try cross-access. ([spaces.test.ts](../server/spaces.test.ts), [clerk.test.ts](../server/clerk.test.ts))
32. **How does a deployment work?** The script takes a kernel lock, then checks disk space, network isolation, the live version, the image digest, the CPU type and that the site is idle. It changes only the image lines, waits for health and records the result. ([deploy-vps.sh](../deploy/deploy-vps.sh))
33. **Why `flock` and not a lock file?** The kernel releases it when the process ends, so a crash leaves no stale lock.
34. **Why pause the app during a backup?** This MongoDB is a single node with no operation log, so a dump taken during writes could mix two moments. Pausing the only two writers takes a few seconds and gives one consistent point. ([backup-inframind.sh](../deploy/backup-inframind.sh))
35. **Why not back up the queue?** Two separate snapshots are not a consistent pair. MongoDB has everything needed to rebuild the jobs, and the drill does exactly that with an empty queue.
36. **Who can read the backups?** Only someone with the recovery key, which is not on the server. The server has the public certificate and an upload-only link, so an intruder there could not read or delete stored backups.
37. **What would you do with 100 times the users?** Move inference to GPU servers behind the same gateway contract, run several app copies, use a replicated MongoDB and a vector index with access filters. The per-space write queue in [spaces.ts](../server/spaces.ts) is local to one process and would need shared coordination first.
38. **What would you do differently?** Set up locked deployments and off-server backups before adding features.

### Choices and alternatives

39. **Why Redis at all?** For three things: the BullMQ queue, rate limits shared by processes, and a second cache level. It is not the reason for fast answers. The embedding cache saves only about 0.1 seconds per question.
40. **Why BullMQ and not Kafka or RabbitMQ?** I need background jobs with retries, delays and fixed job ids, for one consumer. Redis already gives me that through BullMQ. Kafka is for large event streams that many consumers replay. RabbitMQ is a good broker, but it would be one more service to run. ([decision](adr/bullmq-ingestion.md))
41. **Why not Kubernetes?** There is one host. Kubernetes helps with several hosts, automatic scaling and rolling releases. Here Compose already gives health checks, memory limits, networks and restarts, with less to operate.
42. **Why not a cloud AI service?** It would be faster and better at language. I wanted private documents and no running cost. The gateway contract would let me change the model provider later.
43. **What is deterministic routing?** Before the model is asked, code checks whether an exact rule can answer: a table cell, a difference, a duration, a count or a labelled fact. The rule must find one clear answer with a citation. If two answers are possible, it does not guess. ([table-facts.ts](../server/table-facts.ts))

### Frontend and debugging

44. **How does streaming avoid slow rendering?** The live text sits in a small store outside React state. Only the active answer subscribes, and updates are joined once per animation frame. ([stream-buffer.ts](../client/src/stream-buffer.ts), [copilot.tsx](../client/src/copilot.tsx))
45. **How do you stop an old response from replacing a new one?** I abort the old request and compare a sequence number before I update the state. The abort saves work, and the number gives correctness.
46. **How do two tabs stay in sync?** `BroadcastChannel` sends a small message with ids, and the other tab loads fresh data. It works in one browser, not between devices. ([cross-tab-sync.ts](../client/src/cross-tab-sync.ts))
47. **Tell me about a bug caused by two correct features.** A tagged file switched off the step that adds neighbour passages. The tag worked and the expansion worked, but not together. One condition in `Retrieval.retrieve` was wrong. A test now compares the tagged and untagged question. ([retrieval.ts](../server/retrieval.ts), [tests](../server/final-hotfix.test.ts))
48. **How do you handle "What about March?"** The planner replaces the month in the previous question, but only if that question has exactly one month. If the replacement is not certain, it does nothing. ([chat-plan.ts](../server/chat-plan.ts))

### Ownership

49. **How much did AI assistants do?** A large part of the code. I chose the goals and limits, tested on the live site, rejected changes that made answers worse, and approved the releases. I can explain the main files without an assistant.
50. **Is it production ready?** It is live, monitored, backed up and has a tested rollback. It is not highly available, it has had no external security audit, and I have no evidence from large real traffic. For a business I would first add a second node, external alerts and a tested full rebuild.

## Scaling in one minute

Use Little's Law: requests in the system equal arrival rate multiplied by time. One slot and 20 seconds per model answer give about 180 answers an hour at best. For more users the order is: inference on a GPU behind the same gateway contract, then shared locks so that several app copies can run, then a replicated MongoDB, then a vector index with tenant filters. None of this is built. It is a plan.

## Trade-offs in one line each

| Choice | Gained | Gave up |
| --- | --- | --- |
| One inference slot | Predictable latency and memory | Throughput |
| Deterministic paths | Speed, testable arithmetic | Coverage of unusual wording |
| Abstaining | Fewer wrong answers | Some answerable questions |
| Exact vector scan | No recall loss, no extra service | Scale beyond the passage limit |
| Daily backup | No cost, simple recovery | Up to a day of changes |

## Résumé bullets

- Built a private-document question-answering system on a 2-core CPU server, with a gateway that serializes inference across processes using priority queues, a circuit breaker and cancellation handling.
- Raised strict accuracy from 11/24 to 22/24 on a frozen synthetic holdout and cut model calls from 21 to 3 by routing table, duration and labelled-fact questions to verified TypeScript paths.
- Designed at-least-once document ingestion with BullMQ and MongoDB compare-and-set, and verified recovery from 19 injected failure scenarios with no lost uploads or partly published documents in the drills.

For deeper study, see the [codebase study guide](CODEBASE-STUDY-GUIDE.md).
