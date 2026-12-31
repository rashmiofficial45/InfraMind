# Final reliability validation

Run on 31 December 2026 on the production server, against isolated copies with synthetic data. No failure was injected into the live service.

## Stale worker defect

**Question:** can an old attempt of the same job overwrite a newer one?

**Answer:** on RC18, yes. The final status update was protected, but an old attempt that lost could still delete passages the newer attempt had published. The file would look ready but return an incomplete-index error.

**Fix** ([ingestion-worker.ts](../server/ingestion-worker.ts)): every attempt has its own owner token. Claim, heartbeat, publish and cleanup all check it.

**Proof** ([ingestion-integration.test.ts](../server/ingestion-integration.test.ts)): three tests fail with RC18's worker and pass with the fix. They cover an old upload attempt, an old re-index attempt, and two attempts inside the same process.

## Failure scenarios

[failure-drill.py](../deploy/drills/failure-drill.py) starts its own app, worker, gateway, MongoDB and both Redis servers on a private network. A stand-in replaces the model, so these times describe recovery and **not model speed**. "Live timing" uses production lock and retry settings. "Fast" shortens them.

| Scenario | Expected and observed | Fast | Live timing |
| --- | --- | ---: | ---: |
| Worker killed while extracting | Second attempt completes | 9.2 s | |
| Worker killed while embedding | Second attempt completes | 7.8 s | 66.1 s |
| Worker killed while indexing | Publish is all or nothing | 1.5 s | |
| Worker container lost | Job resumes in the new container | 9.3 s | 66.6 s |
| Queue Redis down during upload | Upload accepted, processed later | 3.5 s | 13.7 s |
| Queue Redis restarts | 14 of 14 keys kept | 6.2 s | |
| Queue Redis data lost | 3 pending jobs rebuilt from MongoDB | 13.0 s | 21.1 s |
| Cache Redis down | Requests served, stricter local limit applied | none | |
| Cache full, limit counters evicted | Requests served, but the limit restarted early | none | |
| MongoDB down | Reported unhealthy. New uploads fail with 500 | 10.2 s | |
| App restarted after upload | File processed, session kept | 2.3 s | |
| App container lost | Recreated with all documents | 2.8 s | |
| Cancelled while queued, extracting or embedding | Stops, and a retry completes | | |
| File deleted while embedding | Nothing left behind | | |
| Gateway restarted | Job completes | 3.7 s | |
| Model server fails 4 times | Breaker opens, then recovers | 22.0 s | |
| 1, 2, 4 and 8 uploads at once | All complete | see below | |
| One file deleted by accident | Restored, later upload kept | 4.9 s | |
| Database and queue both lost | Restored, pending job completes | 5.6 s | 5.2 s |

All 19 pass. Two needed a second run because the drill script was wrong, not the app: it missed the very short indexing step, and it wrote too little data to force eviction.

## Load

Upload acceptance with the stand-in model:

| Uploads at once | Median response | Slowest | All ready |
| ---: | ---: | ---: | ---: |
| 1 | 40 ms | 40 ms | 0.4 s |
| 2 | 55 ms | 55 ms | 0.4 s |
| 4 | 100 ms | 107 ms | 0.8 s |
| 8 | 151 ms | 197 ms | 1.3 s |

Accepting 8 uploads at once does not mean 8 model requests run at once. The gateway still runs one.

| Real model, isolated copy, one trial each | Time to answer |
| --- | ---: |
| Answered without the model, first time (4 questions) | 153 to 236 ms |
| Same questions again | 43 to 127 ms |
| Needs the model, first time | 20.6 s |
| Same model question again | 3.2 s |
| Two model questions at once | 20.7 s and 41.6 s |
| Asked right after stopping another answer | 35.9 s |
| Model question while 3 large files are indexed | 55.1 s |
| Question that skips the model, during the same indexing | 55 ms |
| Two model questions at once, during the same indexing | 25.0 s and 82.4 s |

Text appears almost at the end of these times, because an answer is checked before it is shown. Stopping an answer does not free the model at once: the next question waited about 15 seconds longer than normal.

Indexing one 52 KB text file (60 passages) with the real embedding model took 144 s. Uploads were accepted in 34 to 67 ms.

During this load the live site passed all 127 health checks, the slowest in 28 ms. Available memory never fell below 3,101 MiB, and Ollama peaked at 177% CPU of its 175% limit, within sampling error. The run was set to stop if available memory fell below 1,200 MiB. It did not need to.

## Rate limits and inference protection

| Check | Evidence |
| --- | --- |
| Shared limits, `Retry-After`, local fallback | [redis-phase7.test.ts](../server/redis-phase7.test.ts) and the cache drills |
| Queue limits, priority and fairness, breaker, cancellation hold and quarantine | [gateway.test.ts](../gateway/gateway.test.ts) |
| Only the gateway can reach Ollama | [check-inference-isolation.sh](../deploy/check-inference-isolation.sh), run before and after each deployment |
| Deployment lock contention, low disk, wrong digest, failed health check | [rc17-safety.test.ts](../server/rc17-safety.test.ts), run on the server with real `flock` |

## Guarantees

- An accepted upload survives the loss of the worker, app container or queue. It does not survive losing the database after the last backup.
- Jobs are delivered at least once, and a replaced attempt cannot publish or delete a newer attempt's work.
- Readers never see a partly indexed file.

There is no exactly-once guarantee. Other limits are in [KNOWN-LIMITATIONS.md](KNOWN-LIMITATIONS.md).
