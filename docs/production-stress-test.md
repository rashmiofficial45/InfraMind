# Production stress test and fixes

Tested 30 and 31 December 2026 on the Oracle server (2 ARM cores, 12 GB memory). All documents and accounts were synthetic.

- [Feature audit](production-feature-audit.md): every feature with PASS, FAIL or NOT TESTED
- [Performance benchmarks](production-performance-benchmarks.md): all timings and charts

## Result

- **Fixes:** all five reported failures are fixed and live. Six more bugs found during the work are fixed too.
- **Checks with the real model:** the old version passed 7 of 16, the new version 16 of 16.
- **Server tests:** 636 of 636 pass in the test environment. On the Mac, two background-processing tests failed now and then because of their timing. Both tests are corrected.
- **Ordinary pages** handled 80 requests at the same time with no errors.
- **AI questions** run one at a time. A first answer takes about 14 to 33 seconds, and nearly all of that is the model reading the prompt.

## Where each test ran

| Place | What ran there |
|---|---|
| Live site, before the fixes | Public load test from 1 to 80 requests, demo, uploads, signed-in feature check |
| Separate test copy on the same server | Fix checks, stage timing, PDF processing, load, AI bursts and mixed load. It had its own database, cache, queue and accounts, and shared the live Ollama |
| Live site, after the fixes | Nine questions, upload, cancel, retry and screen checks in a signed-in browser, in a temporary space |
| Test browser with sample data | Frontend measurements |

No test load was put on the sign-in provider. No Docker or Ollama ran on the Mac. WordPress, Study Atlas and Ranote were not touched or restarted.

## The five reported failures

| # | Failure | Root cause | Fix |
|---|---|---|---|
| 1 | "How long is the wait?" was answered from an unrelated file | The question was searched without its topic, and any exact quote was accepted as an answer | Short follow-ups keep the previous question as context. A quote from a passage that shares no word with the question is rejected, unless the search match is strong |
| 2 | "Summarize this file" and "List the key numbers" gave no answer | Search returned a few passages for the word "summarize", then the evidence check rejected them | These requests now read the whole file and quote its key lines with citations. They do not need the model |
| 3 | Upload status, cancel and retry returned 403 for personal accounts | The list of routes allowed for personal accounts did not include them. Retry also needed the unfinished background-worker work | Routes added, still limited to the owner's files. The Phase 8 worker patch is included |
| 4 | "Percentage change from Q1 to Q2" returned only the table | The calculation recognised one wording, and "North revenue" did not match the row "North" | All common wordings now calculate. Row names match with or without the measure in the caption |
| 5 | Finished uploads appeared only after a reload | The page waited for all uploads to finish, and one failed status request stopped the updates | The list refreshes as each file finishes, and status checks continue after an error |

## Other bugs found and fixed

| Bug | Fix |
|---|---|
| A question about "unit 7" was answered from "unit 6" | Numbered items must match. Passages about other numbers are removed before the model reads them, which also shortens the prompt |
| "Which steps are needed to shut down the kiln?" gave no answer although the model had found the right line | A step now counts as evidence when its heading and file name match the question |
| Tight tables lost their header row | Drawn column lines separate the cells |
| Tables with one border per cell, for example pages printed from Chrome, were read as plain lines | Short border pieces are joined. Grids of figures without borders are recognised too |
| Asking for one table cell returned the whole table | The single value is returned with its table name |
| Opening a saved chat made the page jump | The chat layout is used from the start. Layout shift fell from 0.48 to 0.02 on desktop |

Each bug has a regression test. Most are in `server/production-failures.test.ts`. The others are in `server/clerk.test.ts`, `server/pdf-layout.test.ts`, `e2e/upload-refresh.spec.ts` and `e2e/open-chat-layout.spec.ts`.

## Overload and recovery

![AI questions accepted and refused](images/ai-overload.png)

- One question runs and one waits. Others get status 429 with "try again", usually in under 0.6 seconds.
- After bursts of 5 to 80 questions, the next request succeeded within 0.3 seconds.
- With 80 callers, two PDFs processing and AI questions together, pages and file lists had no errors. Their 95th percentile stayed under 0.36 seconds.
- Peak memory: app 124 MiB of 640, worker 105 MiB of 384. No container restarted or ran out of memory.

**80 simultaneous page requests do not mean 80 simultaneous AI answers.** The model answers one question at a time.

## Largest workload checked

| Workload | Highest level checked | Outcome |
|---|---|---|
| Home page over the internet | 80 at once, 269 requests per second | 0 errors, 95% within 0.3 s, before and after the release |
| Signed-in pages on the server | 80 at once | 0 errors, 95% within 0.56 s |
| AI questions | 80 at once | 1 to 3 completed per burst, the rest refused cleanly |
| PDF size | 100 pages, 100 passages | Searchable after 87 s |
| PDFs uploaded together | 8 | All searchable after 21 s |

## Recommended capacity

- **Browsing and file lists:** up to about 40 active requests at once keeps the 95th percentile near 0.2 seconds.
- **AI questions:** plan for 2 to 4 new questions per minute, with one person waiting at a time.
- **Uploads:** documents are processed one after another. Expect about 1 second per passage, and slower AI answers meanwhile.
- **For more AI capacity,** use more or faster CPU cores or a GPU. More app containers would not help, because the model is the limit.

## Remaining limitations

- First answers stay slow on this server. Shorter prompts help, but the model reads only about 12 tokens per second.
- After the model has been unloaded, the first answer took 87 seconds, including 47 seconds to load it.
- Scanned PDFs fail with a clear message, because text recognition (OCR) is turned off.
- Summaries quote key lines from the file. They do not rewrite the text in new words.
- Tables without borders are recognised only when their columns contain figures.
- Files uploaded before this release keep their old table text until they are reindexed.
- The live gateway still runs its earlier image. The new app and worker were tested with it.
- Load, AI bursts and the unloaded-model test ran on the first fixed build and were not repeated on the final one. The later changes affect answer checks and PDF table reading.
- The cached and uncached search tests hit the rate limit from 5 callers up, so they do not show search throughput.

## Deployment

| Time (India) | Step |
|---|---|
| 08:25 | First release, `inframind-app:3.1.3-rc15-fixes-db3da6fbf236`, after 16 of 16 checks |
| 08:48 | Current release, `inframind-app:3.1.3-rc15-fixes-fc1ed4138ba9`, with the last table fix, after 16 of 16 fix checks, 4 of 4 numbered-item checks and 6 of 6 table checks |

Only the app and worker were replaced. Both are healthy with no errors logged after the release.

The kit is on the server in `/home/ubuntu/im-rc15/kit`. For a later release:

1. Put the new `source.tgz` and `source.sha` in the kit, then run `vps.sh build`.
2. Run `vps.sh up new`, then `vps.sh bench new fixes`. All 16 checks must pass.
3. Run `vps.sh deploy`. It backs up the compose file, changes only the app and worker images, and rolls back if a health check fails.
4. Run `vps.sh verify`, then `vps.sh down` to remove the test copy.

Always update the app and worker together. Always call the script by its full path.

## Rollback

```bash
/home/ubuntu/im-rc15/kit/vps.sh rollback
/home/ubuntu/im-rc15/kit/vps.sh verify
```

This returns to the version from before all fixes. It restores the compose file saved before the release (`deploy/compose.oracle-4b-optimized.yaml.bak-pre-production-fixes-20261231`), with these images:

- App: `inframind-app:3.1.3-rc14-question-buttons-a1cd83093eb5`
- Worker: `inframind-app:3.1.3-rc10-bullmq-807b56b96d56`

To go back only to the 08:25 release, restore `deploy/compose.oracle-4b-optimized.yaml.bak-rc15-db3da6fbf236` as `deploy/compose.oracle-4b-optimized.yaml` and restart the app and worker with the same compose command that the script uses.

The release does not change stored documents or conversations. A rollback was not practised on the live site.
