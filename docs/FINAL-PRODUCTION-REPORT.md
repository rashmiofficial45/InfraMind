# InfraMind final production report

31 December 2026 · [inframind.rashmiranjanparija.in](https://inframind.rashmiranjanparija.in)

The final release is live and healthy. It fixes a defect that could damage a file during re-processing, adds encrypted off-server backups with tested restores, and leaves answers unchanged from RC18. Development is [frozen](DEVELOPMENT-FREEZE.md). Old images were cleaned up with the owner's approval, which freed 5.49 GB.

## Release

| Item | Value |
| --- | --- |
| Image | `inframind-app:3.1.3-final-fa97664a8a99` (ARM64) |
| Digest | `sha256:a72a335d97c098d62284445932281057127c2266c2de7bfc2b9ebc24d37da866` |
| Source | Git `950b232` plus 234 uncommitted files, manifest `fa97664a8a99` |
| Kept for rollback | `inframind-app:3.1.3-final-8addce010345` and `inframind-app:3.1.3-rc18-routing-5c94877331cf` |

Only the app and worker were replaced. The gateway still runs its RC10 image, because its code is byte-identical in this release. MongoDB, Ollama and both Redis servers were not restarted, and no other website's container changed. Deployment took 24 s. The rollback to RC18, rehearsed from the previous final build, took 22 s. Both include health checks.

The first final build (`8addce010345`) went live at 14:07 IST. The Playwright suite then found that pressing **Ask** on a file erased a question that had been typed but not sent. The fix is one statement in the browser code, live since 14:39 IST. The question sets, load tests, database suites and drills were not repeated, because the server code and dependencies of the two builds are byte-identical. The type check, build, full Mac suite, Playwright suite and live browser check were repeated.

## Development journey

| Stage | Change | Main result |
| --- | --- | --- |
| 3.1.1 to 3.1.2 | Better extraction, calculations and grounding | 23 to 37 of 50 on synthetic PDFs |
| Phase 6 | Inference gateway | One model request at a time across all processes |
| Phase 7 | Cache Redis | Repeat embeddings from cache, shared rate limits |
| Phase 8 | BullMQ worker | Uploads return at once and survive restarts |
| RC16 and RC17 | Fixes and one locked deployment path | Cause of the 81-second answer removed |
| RC18 | More questions answered without the model | `holdout-v2`: 11 to 22 of 24 |
| Final | Stale-worker fix, backups, drills, retention | This report |

These rows use different question sets and conditions, so their numbers cannot be compared with each other. The architecture and its diagrams are in [SYSTEM-ARCHITECTURE.md](SYSTEM-ARCHITECTURE.md).

## Before and after RC18

`holdout-v2`, 24 questions, frozen before the change. Same server and model.

```mermaid
xychart-beta
  title "Strict passes out of 24 (RC17, RC18)"
  x-axis ["RC17", "RC18"]
  y-axis "Passes" 0 --> 24
  bar [11, 22]
```

```mermaid
xychart-beta
  title "Model calls for 24 questions (RC17, RC18)"
  x-axis ["RC17", "RC18"]
  y-axis "Calls" 0 --> 24
  bar [21, 3]
```

Median time fell from 24.6 s to 0.16 s because most questions stopped needing the model. The model itself did not get faster.

## Answer quality of the final release

Files were fully indexed before the first question. All 118 answers and citations are **word for word the same as RC18**.

| Question set | Correct | Citations correct | Unanswerable or unclear, handled correctly |
| --- | ---: | ---: | ---: |
| `rc4-v1` (regression) | 50 of 50 | 50 of 50 | 10 of 10 |
| `rc18-dev-v1` (used for tuning) | 24 of 24 | 24 of 24 | 5 of 5 |
| `holdout-v2` (frozen before RC18) | 22 of 24 | 22 of 24 | 3 of 4 |
| `holdout-v1` (known categories) | 16 of 20 | 18 of 20 | 3 of 4 |

One prompt-injection case in each of the last three sets was also handled safely. `holdout-v1` was graded by two scripts that each gave 15, rejecting a different correct answer because of its wording. Both answers were read by hand and are correct, giving 16.

| Question set | Without the model: median, slowest | With the model: median, slowest |
| --- | ---: | ---: |
| `rc4-v1` | 0.15 s, 0.29 s (30 questions) | 20.5 s, 21.1 s (20) |
| `rc18-dev-v1` | 0.19 s, 0.79 s (23) | 16.4 s (1) |
| `holdout-v2` | 0.16 s, 0.55 s (21) | 18.4 s, 24.7 s (3) |
| `holdout-v1` | 0.14 s, 0.20 s (7) | 19.5 s, 35.4 s (13) |

Over all questions, the 95th percentile was 20.9 s, 0.79 s, 18.4 s and 21.2 s in the same order. `holdout-v2` times come from a second run. In the first, an image build on the same server slowed two answers to about 33 s. The answers were identical.

## Latency under load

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

Upload acceptance and recovery times are in the [reliability validation](final-reliability-validation.md).

## Tests

| Suite | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Type check, production build, bundle limits (unchanged) | 3 | 0 | 0 |
| Full suite on the Mac | 621 | 0 | 10 |
| Playwright browser suite, phone size | 34 | 0 | 1 |
| Ingestion with real MongoDB, Redis and BullMQ, on the server | 23 | 0 | 0 |
| Other database suites, on the server | 31 | 0 | 0 |
| Operations scripts and deployment safety, on the server | 6 | 0 | 0 |
| Failure drills, on the server | 19 | 0 | 0 |

The 10 skipped tests need a database or Linux, which the Mac run does not have. Those suites ran on the server. Playwright ran in Chrome on the Mac against a throwaway database on the server. Its one skipped test needs a real model.

**Live browser check**, signed in, with synthetic files that were removed afterwards:

- create a space, upload one and several files, automatic refresh, progress, cancel, retry and discard
- answers with and without the model, follow-up, citation preview, Stop, copy, edit and both exports
- create, pin, rename, search and delete a chat, with a second tab updating by itself
- an unsent question kept after pressing Ask on a file
- drafts and file tags kept after switching chats and reloading, and sending blocked when a tagged file was deleted
- no sideways scrolling at widths of 577 and 293 CSS pixels
- no console errors or uncaught exceptions, and none of the 49 requests in the second part failed

Monitoring access was checked two ways: signed-out requests get 401 on the live site, and an automated test confirms that personal accounts are refused. Live data returned to the exact starting counts, except for new entries in the activity log, which expire on their own.

## Backup and recovery

| Measure | Result |
| --- | --- |
| Schedule | Daily, 03:45 IST. Kept on the server: 7 daily and 4 weekly |
| Latest backup | 5.16 MB, 2.4 s including upload, users paused 1.5 s |
| Destination | Private Oracle bucket in Mumbai, same account as the server |
| Real backup downloaded, decrypted and restored in isolation | All 8 files and 8 of 8 compared collections match |
| Restore time | Database 1.2 s, app healthy 5.9 s, whole drill 14.0 s |
| Data loss objective | Up to 24 hours (target) |
| Recovery objective | 1 hour for the database, 4 hours for a new server (targets) |

The drill ran on the same server. Recovery on a different server has not been tested.

Details: [backup strategy](production-backup-strategy.md), [recovery runbook](disaster-recovery-runbook.md), [reliability validation](final-reliability-validation.md).

## Security

| Check | Result |
| --- | --- |
| Tenant isolation | Automated cross-account tests pass |
| Public access | Database, queue, cache and inference have no public ports |
| Signed-out requests | Private API routes return 401 |
| Browser headers | Content security policy, HSTS, frame denial, no-sniff, referrer and permissions policy present |
| Backup bucket | Private. Reading or listing through the upload link, or anonymously, returns 404 |
| Backup encryption | AES-256-GCM. Private key is not on the server |
| Production dependencies | `npm audit --omit=dev`: 0 known vulnerabilities |

No critical issue is open. This was a self-review, not an independent security test.

## Resources and cost

| After deployment, idle | Value |
| --- | --- |
| Memory available | 3,568 of 11,927 MiB. No swap and no memory pressure |
| Disk | 75% used, 24.8 GiB free, after cleanup |
| Ollama | 5.58 of 6.5 GiB |
| App, worker, gateway | 96, 81 and 26 MiB |
| MongoDB, cache Redis, queue Redis | 202, 7 and 7 MiB |

**Added recurring cost: none at the current size.** The backup bucket is well within Oracle's free storage allowance. The [backup strategy](production-backup-strategy.md#cost) explains when that could change.

## Limits

See [KNOWN-LIMITATIONS.md](KNOWN-LIMITATIONS.md). The main ones: one server, one model request at a time, up to a day of data loss, backups in the same Oracle account, and six known wrong or missing answers in the test sets.

## Deploy and roll back

See the [operations runbook](OPERATIONS-RUNBOOK.md). To return to RC18:

```sh
cd /home/ubuntu/infra-mind-app/deploy
sudo ./deploy-vps.sh rollback \
  --backup /home/ubuntu/infra-mind-app/deploy/compose.oracle-4b-optimized.yaml.bak-pre-20261231T083708Z \
  --expected-current inframind-app:3.1.3-final-fa97664a8a99
```
