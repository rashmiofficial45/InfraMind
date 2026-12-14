# Oracle document evaluation · 14 December 2026

**Staging only. Not ready for release.** The public test used the actual Express upload, retrieval, chat, authentication and event-stream code, MongoDB and the existing Oracle Ollama instance. The test client bypassed the public proxy and Clerk. No live user data or production DB was used. This was an author-designed evaluation, not an independent human assessment.

## Initial public evaluation · 998c2f0

[Questions](cases.json), [rubric](criteria.md), [runner](run.mjs) and [source list](sources.txt) were [frozen](freeze.sha256) before execution. [Grades](grades.json) give reasons for each decision. The UN PDF was unavailable and the U.S. statutory text supplied the legal case. Inputs include central bank statements and minutes, a technical paper, a cybersecurity guide, a financial statement and a programming textbook. [Input hashes](corpus.sha256) include the additional collection. No PDFs, raw chat transcripts, session credentials or copied answer passages are committed.

| Check | Observed result |
|---|---|
| Ingestion | 7/8 PDFs, 51/51 pages represented in accepted documents, 185 chunks in 294.751 s (10.38 pages/min). Think Python exceeded 600 chunks. |
| Tables | The initial financial report had 0/4 pages with reconstructed Markdown tables. Some numeric rows ran together. Full cell-level accuracy was not measured. |
| Retrieval | All target files visible in first four results for 10/14 answerable cases counting errors as misses. Single-file scoping makes this easier. It does not measure passage recall. |
| Answerable | 8/14 full (57.1%), 1 partial, 1 incorrect, 2 incorrect refusals, 1 generation timeout, 1 ingestion rejection |
| Absent facts | 3/3 appropriate refusals |
| Follow-ups | 0/2 full. A pronoun lost its subject and a prior-year question lacked a saved turn after timeout. |
| Numerical facts | 2/4 full on the two direct rate and two fiscal-year questions. Cross-document comparison separately scored partial, both ranges present without explicit time attribution. |
| Citation review | 35/35 markers matched a source and nonempty excerpt. 15/35 independently carried a requested fact or directly explained its mechanism. This strict single-reviewer measure discounts fragments, headings and background. It is not a calibrated entailment score. |
| Unsupported answers | 1/10 substantive replies lacked support for its core conclusion. A date fragment did not establish the meeting span. No reliable all-claims hallucination rate is available. |
| Stream | 15/16 submitted chats reconstructed the saved answer from token events, including refusals. The remaining generation timed out at 180 s. |
| Latency | Fully correct responses (8) nearest-rank P50 95.196 s, P95 and maximum 168.981 s. All submitted requests (16) P50 86.178 s, P95 and maximum 180.302 s including timeout. |
| First cold generation | 46.85 s load, 119.46 s prompt processing (1,423 tokens), 2.39 s generation (10 tokens), 0.144 s retrieval including 0.121 s embedding. First verified text at 168.95 s. |

The first two answers repeated material. Some technical responses included tangents and the legal excerpt contained hyphenation artifacts. Full grades concern the required facts, not stylistic perfection. Results miss the requested quality targets.

## Collection test · 75d8aca

A separate empty staging database received 48 real public Federal Reserve PDFs and 52 generated one-page audit PDFs. 100/100 indexed sequentially, representing 231 pages and 421 chunks from 10,711,513 input bytes. Upload calls totaled 606.789 s, about 9.89 files/min. Median 3.084 s, P95 11.455 s, max 13.796 s. Re-uploading identical content with a different name left 100 records.

| Files | Process RSS, MiB | Logical database bytes |
|---:|---:|---:|
|10|191.8|1,913,728|
|50|196.2|9,561,243|
|100|200.6|16,779,997|

For each size we queried a synthetic identifier and a dated real statement. Three strategies were submitted concurrently per query. AI requests shared the application queue, so latency includes waiting and order effects.

| Strategy | Target first | Target in top four | P50 / max ms |
|---|---:|---:|---:|
| Keyword | 6/6 | 6/6 | 96 / 168 |
| Semantic | 5/6 | 5/6 | 312 / 797 |
| Hybrid | 6/6 | 6/6 | 576 / 1,206 |

Only semantic search missed the dated statement at 100 files. Hybrid retained the lexical signal. This small repeated probe supports retaining hybrid retrieval, not a general ranking superiority claim. No sustained traffic test or maximum capacity was established.

## Operating envelope

Existing 2-core Oracle host, 11,927 MiB RAM, no swap. Same qwen3.5:4b-q4_K_M and qwen3-embedding:0.6b, 4,096 context and 30-minute keep-alive. Disposable app process capped at 0.5 CPU and 640 MiB. Disposable MongoDB capped at 0.4 CPU and 768 MiB, loopback within staging only. Ollama shared with the existing installation. Sample during controls measured 150.44% of one CPU and 5.617 GiB of 6.5 GiB for Ollama, app 148.8 MiB and DB 378.8 MiB. Host available RAM sampled at 3,847 MiB during the long upload. These are snapshots, not peaks. Process RSS and container memory account for different resources. MongoDB logical size excludes physical allocation, indexes and backups.

PDF.js emitted font and JBIG2 image warnings. Native text coverage does not imply every glyph, picture, chart or reading order was correct. OCR was unavailable and untested. No new models were installed.

## Diagnostic replay after corrections

These are repeated questions selected **after** examining failures, with smaller collections. Do not pool them with the frozen pass. Source code was loaded at the start of each evaluation process. The checkpoints below refer to the matching implementation, not a deployment.

* The grouped-period parser in `ae52f97` recovered a table on page one of four and correctly associated the four sales amounts with interim and annual headers. Remaining pages and some later rows stayed plain text. This was a targeted inspection, not a full financial statement reconstruction.
* Seven repeated cases on `f17a53c` used two Fed statements, the minutes and the financial PDF. Case 2 displayed mixed fractions intact. Case 3 added source headings but lost the November range. Case 4 retained a split name. Case 5 now surfaced the preferred quarter-point cut (81,374 ms), though fragmented. Cases 11 and 12 returned the correct annual figures in millions, with period and unaudited qualification (245 and 204 ms). They did not explicitly establish USD, so the numeric amounts passed and the full currency requirement remains open. Case 13 now cited both days on page one (165 ms). These direct answers avoided generation. The number of qualifying documents and warm state changed, so these timings do not isolate a causal speedup.
* Original synthetic controls returned 25% growth, refused a missing year, quoted a table without computing the point change, and showed different budgets without flagging a conflict. The second run on `6060f0a` produced 25% growth and 3 percentage points, abstained for a missing year and explicitly identified competing amounts without picking an authority. Four narrowly scoped controls passed, including two calculations. The amount calculations use Markdown tables and do not establish general PDF arithmetic accuracy.
* A 150-page synthetic PDF was interrupted after roughly 303 seconds on the original JSON upload. The client recorded a fetch failure and the server logged cancellation during embedding, consistent with a response header timeout. The harness exited during cleanup. Running the startup reconciliation against this disposable DB removed the unfinished file and all its chunks, retaining all 103 complete records. No production recovery operation was performed.

* On the streamed retry, the same 150-page PDF completed in 348.391 s with 300 chunks and no skipped pages. The app correctly returned the 163-day interval with page 143 cited in 25.287 s. One repetitive generated book does not establish capacity for dense native textbooks.
* Final comparison on `fba8529` grouped results after selection, with three documents in the isolated space. Both ranges were present under the appropriate filename headings, with three source citations in 127.596 s. Excerpts still contain sentence fragments. This one diagnostic replay does not replace the original comparison grade.

## Release decision

Hold for further validation. There is no fresh, independently authored end-to-end score for the final commit. Priority gaps are selection latency, context completeness, semantic citation relevance, dense books and irregular tables. Test clean real PDFs on a held-out set before considering release. No production update or GitHub push occurred. Production image IDs and restart counts for the application, MongoDB and Ollama matched the initial check. Final HTTPS readiness reported database and models ready. Staging containers and the staging directory were removed. Temporary SSH access was closed and the before and after rule snapshots matched.

## Reproduction and regression checks

Run `node evaluation/documents30/report.mjs` in the checkout to recompute aggregate metrics from [redacted observations](observations.json) and grades. Latencies use nearest rank, including for the even-sized samples. The log redactor stores answer hashes and excerpt lengths and hashes rather than copied text. Independent semantic review requires another run or access to the original public material. The frozen list and grading criteria can be checked with `shasum -a 256 -c freeze.sha256` inside this directory.

For a new authorized Oracle staging session, use a fresh directory and the already installed images and models. Review [stage.sh](stage.sh) for the required Docker names and mounts. These scripts assume the existing host layout and do not configure access. Copy only compiled dist-server, this lab directory under evaluation, and evaluation/benchmark-fixtures.mjs. Run download.sh and collection.sh from the staging root, check hashes, and copy the fixture helper into evaluation/documents30. Start the disposable containers, then run `sudo -n docker exec im30-eval node lab/run.mjs` followed separately by `sudo -n docker exec im30-eval node lab/collection.mjs`. Keep each run's stdout outside Git. Run replay.sh and comparison.sh only in the staging directory. For the corrected streaming controls use `node lab/collection.mjs --controls-only` inside the evaluation container. Use a fresh empty DB per suite. Do not point recover.mjs at persistent data. Stop both disposable containers after testing. From the local lab directory, `node redact.mjs run.log bulk.log replay.log retry.log compare.log` writes sanitized JSON to stdout.

Local type checks, production build and 439 automated tests passed, including disposable MongoDB and mocked inference. Vite warned about bundle size. Playwright failed to launch three requested checks because Ardia forwarded to an existing session. A separate Ardia check against a synthetic streamed fixture confirmed two format buttons, table, math, code and two citation buttons with no horizontal overflow at 390 px. This is not equivalent to an authenticated production browser run.
