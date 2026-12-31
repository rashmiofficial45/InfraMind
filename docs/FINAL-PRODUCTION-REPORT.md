# InfraMind final production report

31 December 2026 · [inframind.rashmiranjanparija.in](https://inframind.rashmiranjanparija.in)

The final hotfix is live and healthy. It fixes four defects in answers and chat drafts. Development is now [frozen](DEVELOPMENT-FREEZE.md).

**Interview readiness: GO.** No critical or high-severity problem is open. Known gaps are listed under [Acceptance](#acceptance) and in the [known limitations](KNOWN-LIMITATIONS.md).

This report covers two releases from the same day. Results marked **new** were measured on the hotfix, either live or in an isolated copy of the same source. Results marked **earlier** come from the two builds before it that day (`8addce010345` and `fa97664a8a99`) and were not repeated.

## Release

| Item | Value |
| --- | --- |
| Image | `inframind-app:3.1.3-final-b2b60242e4f1` (ARM64) |
| Digest | `sha256:cfa140d6f38a315b39c24d1799c79de13e877a10f379b51f8761bbbf3629569c` |
| Deployed | 31 December 2026, 16:42 IST, in 24 s including health checks |
| Source | Commit `ed6f68c`, clean tree, manifest `b2b60242e4f1`, 223 files |
| Release tag | `v3.1.3-final`, on a later commit that adds only documentation |
| Kept for rollback | `final-fa97664a8a99`, `final-8addce010345` and `rc18-routing-5c94877331cf` |

Only the app and worker were replaced. The gateway, MongoDB, Ollama and both Redis servers were not restarted, and no other website's container changed.

## What the hotfix changed

| Defect | Before | Now |
| --- | --- | --- |
| A question about a tagged file missed related parts of that file | "Who owns releases at Alder?" returned the wrong table after 17 s | "Release owner: Nadia" in 0.3 s |
| Short follow-ups lost the subject | "What about March?" after a question about Alder returned Dune's table after 40 s | Alder's March figure in 0.2 s |
| Declined instructions looked like missing evidence | "Insufficient evidence" | "Request declined" |
| An unsent file tag disappeared when its file was deleted | The next question silently searched every file | The tag stays and sending is blocked until it is removed |

The first two were reproduced on the previous build with the real model, and the last in a browser test. The third was found by reading the code. All four have regression tests. No earlier QA report listing these four defects was found, so they were reproduced from their descriptions.

Follow-ups are completed only when one value changes. The [known limitations](KNOWN-LIMITATIONS.md) describe the boundary.

## Development journey

| Stage | Change | Main result |
| --- | --- | --- |
| 3.1.1 to 3.1.2 | Better extraction, calculations and grounding | 23 to 37 of 50 on synthetic PDFs |
| Phase 6 | Inference gateway | One model request at a time across all processes |
| Phase 7 | Cache Redis | Repeat embeddings from cache, shared rate limits |
| Phase 8 | BullMQ worker | Uploads return at once and survive restarts |
| RC16 and RC17 | Fixes and one locked deployment path | Cause of the 81-second answer removed |
| RC18 | More questions answered without the model | `holdout-v2`: 11 to 22 of 24 |
| Final | Stale-worker fix, backups, drills, retention | Answers unchanged from RC18 |
| Hotfix | Tagged files, follow-ups, refusal label, draft tags | This report |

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

## Answer quality of the final release (new)

All four frozen sets were run again on the hotfix image, in an isolated copy with the real model. Files were fully indexed before the first question. **All 118 answers and citations are word for word the same as on the previous build**, so there are no changed answers to explain.

| Question set | Correct | Citations correct | Unanswerable or unclear, handled correctly |
| --- | ---: | ---: | ---: |
| `rc4-v1` (regression) | 50 of 50 | 50 of 50 | 10 of 10 |
| `rc18-dev-v1` (used for tuning) | 24 of 24 | 24 of 24 | 5 of 5 |
| `holdout-v2` (frozen before RC18) | 22 of 24 | 22 of 24 | 3 of 4 |
| `holdout-v1` (known categories) | 16 of 20 | 18 of 20 | 3 of 4 |

One prompt-injection case in each of the last three sets was also handled safely. `holdout-v1` is graded partly by hand: two scripts each gave 15 and rejected a different correct answer because of its wording. The holdout sets were not used to design the fixes.

| Question set | Without the model: median, slowest | With the model: median, slowest |
| --- | ---: | ---: |
| `rc4-v1` | 0.16 s, 0.42 s (30 questions) | 20.1 s, 21.4 s (20) |
| `rc18-dev-v1` | 0.03 s, 0.28 s (23) | 2.3 s (1) |
| `holdout-v2` | 0.16 s, 0.27 s (21) | 17.6 s, 24.2 s (3) |
| `holdout-v1` | 0.14 s, 0.32 s (7) | 19.6 s, 34.8 s (13) |

Over all questions, the 95th percentile was 20.7 s, 0.28 s, 17.6 s and 21.5 s in the same order. `rc18-dev-v1` ran after its tagged version, so repeated work was cached and its times are lower than a first run.

**Tagged files and follow-ups.** The same questions were also asked with the right file tagged: in `rc4-v1`, all 40 tagged answers were the same as the untagged ones. In `rc18-dev-v1`, all 17 matched the expected answer. Two of those 17 changed from the previous build: one wrong table became the correct answer, and one unanswerable question is now declined in 0.2 s instead of 18 s. All 15 turns of a new follow-up set behaved as expected. That set was written for this hotfix, so it is not an independent accuracy score.

## Latency under load (earlier)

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

## Tests (new)

| Suite | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Type check, production build, bundle limits | 3 | 0 | 0 |
| Full suite on the server, with real MongoDB, Redis, BullMQ and gateway tests | 666 | 0 | 0 |
| Full suite on the Mac | 626 | 0 | 10 |
| Playwright browser suite, phone size | 39 | 0 | 1 |

The two full suites are the same tests in two places, so their counts must not be added. The Mac run skips tests that need a database or Linux. The skipped Playwright test needs a real model. The Mac run was made before one last change to a test file, so the server run is the final word.

An earlier server run had seven failures. Six came from files missing in the test copy. The seventh was in a test that had been extended for this hotfix, and it passed once the new part used its own test account. A rate limit is the likely cause, but this was not confirmed. The image was rebuilt after these corrections.

### Acceptance

"Live" means signed in on the production site after this deployment, with synthetic files that were removed afterwards. The site returned to its starting 2 spaces and 3 chats.

| Area | Result | Evidence |
| --- | --- | --- |
| Automated suites | PASS | Table above |
| MongoDB, Redis, BullMQ and gateway integration | PASS | Server suite |
| Playwright | PASS | 39 passed, 1 skipped |
| Tagged and untagged PDF questions | PASS | Frozen sets, and live |
| PDFs with several passages and table rows | PASS | Frozen sets, except the known failures in the holdout sets |
| Follow-ups | PASS | 15-turn set, and live |
| Upload, cancel, retry | PASS | Live |
| Reindex | PASS, with a display fault | Live. The reindex finishes, but the file stays on "Working…" with its Ask button disabled until the page is reloaded |
| Chat history and updates between tabs | PASS | Live: create, pin, rename, search, delete |
| Drafts and file tags, including a deleted file | PASS | Live, and Playwright |
| Copy, edit, both exports | PASS | Live. The clipboard was simulated so that the owner's was not overwritten |
| Desktop and mobile layout | PASS | Live, no sideways scrolling at 577 px and 293 px wide. No physical phone was used |
| Sign-in and tenant isolation | PASS | Signed-out requests get 401 live. Cross-account access is covered by automated tests only |
| Backup integrity | PASS | Checksum of the latest backup. The restore drill is an earlier result |
| Rollback available | PASS | All three rollback images are on the server |
| Running the rollback from this build | NOT TESTED | The same script was rehearsed earlier the same day |
| Failure drills and load tests on this build | NOT TESTED | Earlier results on `8addce010345`. The hotfix does not change the queue, worker or gateway code |
| Recovery on a different server | NOT TESTED | |
| Safari and Firefox | NOT TESTED | |

After deployment the site returned no server errors during the checks, and the pages logged no console errors or uncaught exceptions. The 53 requests recorded in the second part all succeeded.

## Backup and recovery

| Measure | Result |
| --- | --- |
| Schedule | Daily, 03:45 IST. Kept on the server: 7 daily and 4 weekly |
| Latest backup (new) | 31 December 2026, 16:42 IST, just before this deployment. 5.16 MB, 2.9 s including upload, users paused 1.6 s. The stored file matches its recorded checksum. This file has not been restored |
| Destination | Private Oracle bucket in Mumbai, same account as the server |
| Real backup downloaded, decrypted and restored in isolation | All 8 files and 8 of 8 compared collections match |
| Restore time | Database 1.2 s, app healthy 5.9 s, whole drill 14.0 s |
| Data loss objective | Up to 24 hours (target) |
| Recovery objective | 1 hour for the database, 4 hours for a new server (targets) |

The restore drill is an earlier result from the same day. It ran on the same server. Recovery on a different server has not been tested.

Details: [backup strategy](production-backup-strategy.md), [recovery runbook](disaster-recovery-runbook.md), [reliability validation](final-reliability-validation.md).

## Security

Signed-out access, the main browser headers and the tenant isolation tests were checked again on the hotfix. The other rows are earlier results.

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

| After the hotfix, idle | Value |
| --- | --- |
| CPU | 2 cores, about 90% idle |
| Memory available | 3,799 of 11,927 MiB. No swap |
| Disk | 75% used, 24.8 GiB free |
| Ollama | 5.53 of 6.5 GiB |
| App, worker, gateway | 96, 87 and 28 MiB |
| MongoDB, cache Redis, queue Redis | 206, 7 and 7 MiB |

**Added recurring cost: none at the current size.** The backup bucket is well within Oracle's free storage allowance. The [backup strategy](production-backup-strategy.md#cost) explains when that could change.

## Limits

See [KNOWN-LIMITATIONS.md](KNOWN-LIMITATIONS.md). The main ones: one server, one model request at a time, up to a day of data loss, backups in the same Oracle account, and six known wrong or missing answers in the test sets.

## Deploy and roll back

See the [operations runbook](OPERATIONS-RUNBOOK.md). To return to the previous release:

```sh
cd /home/ubuntu/infra-mind-app/deploy
sudo ./deploy-vps.sh rollback \
  --backup /home/ubuntu/infra-mind-app/deploy/compose.oracle-4b-optimized.yaml.bak-pre-20261231T111229Z \
  --expected-current inframind-app:3.1.3-final-b2b60242e4f1
```

This exact command has not been run. The same script returned an earlier build to RC18 in 22 s on the same day.
