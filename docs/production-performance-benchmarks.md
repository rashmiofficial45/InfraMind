# Production performance benchmarks

31 December 2026. Server: Oracle ARM64, 2 cores, 11.9 GB memory. Model: `qwen3.5:4b-q4_K_M`. Embeddings: `qwen3-embedding:0.6b`.

*Old* is the version that was live until 31 December. *New* is the release with the fixes. Unless a table says otherwise, times were measured on the server itself and do not include internet travel time.

## Before and after

| Measure | Old | New |
|---|---|---|
| Fix checks passed, real model | 7 of 16 | 16 of 16 |
| Summary of a space | No answer | 0.08 s |
| Percentage change, first ask | Table only, or no answer after 25.3 s | 0.24 s |
| One table cell, first ask | Whole table after 25.8 s | 0.14 s |
| "Supervisor for unit 4", first ask | 32.6 s, 371 prompt tokens | 20.2 s, 211 prompt tokens |
| "Shut down the kiln", first ask | No answer after 18.8 s | Answered in 20.1 s |
| "Before the first load", first ask | 17.0 s | 18.6 s |
| Session check, median | 3.3 ms | 3.1 ms |
| File list, median | 6.5 ms | 6.5 ms |
| Layout shift when opening a saved chat, desktop / phone size (under 0.1 is good) | 0.48 / 1.03 | 0.02 / 0.004 |

The model itself did not get faster. The gains come from answers that no longer need it and from shorter prompts. Each question was timed once per version, so differences of a few seconds between single runs are not meaningful.

## Where the answer time goes

![Answer time by stage](images/answer-time.png)

"Which steps are needed to shut down the Marlowe kiln?", new version, in milliseconds. *First* means the question was new and the model was already loaded. *Repeat* means the same question again.

| Stage | First | Repeat |
|---|---|---|
| Sign-in check, session and rate limit | about 3 | about 3 |
| Embedding the question (cache lookup included) | 122 | 0 |
| MongoDB search, without the embedding | about 7 | 6 |
| Ranking | 0 | 0 |
| Choosing evidence | 9 | 3 |
| Building the prompt | 0 | 0 |
| Waiting in the app queue | 0 | 0 |
| **Model reads the prompt (215 tokens)** | **18,544** | **394** |
| Model's first token, counted from the start of the model call | 18,584 | 440 |
| Model writes its choice (6 tokens) | 1,335 | 1,285 |
| Checking citations | 4 | 2 |
| **Total** | **20,085** | **1,758** |

- Reading the prompt runs at about 12 tokens per second. That is 92% of the first answer.
- A repeat is fast because Ollama keeps the last prompt in memory.
- Waiting in the gateway queue is not recorded separately. It was close to zero here, because only one question ran at a time.
- Sign-in, session and rate limit are estimated together from the session check, not timed one by one inside a question.
- Showing the answer takes the browser about 0.08 s for the first text on desktop.

**After the model was unloaded:** 86.8 s in total. Loading took 46.6 s and reading 482 tokens took 38.8 s. The next, different question took 41.0 s.

**Answers without the model** (tables, percentages, summaries): 0.02 to 0.5 s.

## Ordinary requests

![Latency percentiles](images/latency-percentiles.png)

![Throughput](images/throughput.png)

| Workload | At once | p50 ms | p90 ms | p95 ms | p99 ms | Requests/s | Errors |
|---|---|---|---|---|---|---|---|
| Static files | 1 | 1 | 1.9 | 2.7 | 5.4 | 734 | 0 |
| Static files | 5 | 3.2 | 7 | 9.8 | 21.7 | 1,096 | 0 |
| Static files | 10 | 6.1 | 11 | 15 | 25.7 | 1,270 | 0 |
| Static files | 20 | 11 | 22.1 | 28.7 | 45.8 | 1,418 | 0 |
| Static files | 40 | 22.1 | 49.7 | 57.3 | 85.8 | 1,418 | 0 |
| Static files | 80 | 45.7 | 74.7 | 85.4 | 133.8 | 1,532 | 0 |
| Session check | 1 | 2.3 | 3.6 | 4.6 | 8.7 | 361 | 0 |
| Session check | 5 | 8.5 | 13.8 | 18 | 33.4 | 501 | 0 |
| Session check | 10 | 19.3 | 27 | 31.4 | 51 | 477 | 0 |
| Session check | 20 | 38.8 | 64.5 | 73.8 | 121 | 460 | 0 |
| Session check | 40 | 75.3 | 126.1 | 148.8 | 242.8 | 458 | 0 |
| Session check | 80 | 175.3 | 263.8 | 301.2 | 352.5 | 422 | 0 |
| File list | 1 | 4.1 | 6.5 | 7.6 | 13.4 | 204 | 0 |
| File list | 5 | 16.3 | 26.1 | 32.6 | 54.2 | 267 | 0 |
| File list | 10 | 32.8 | 60.9 | 71.3 | 97.6 | 252 | 0 |
| File list | 20 | 75.5 | 101.6 | 122.5 | 171.7 | 252 | 0 |
| File list | 40 | 147.1 | 198.6 | 219.2 | 263.2 | 255 | 0 |
| File list | 80 | 398.8 | 502.1 | 552.7 | 627.4 | 201 | 0 |

There were no timeouts.

**Over the internet** (live home page, 0 errors):

| At once | Before: median / p95 ms | After: median / p95 ms | Requests/s before |
|---|---|---|---|
| 1 | 256 / 259 | 254 / 476 | 3.9 |
| 5 | 255 / 263 | not repeated | 19.1 |
| 10 | 254 / 262 | 255 / 262 | 38.2 |
| 20 | 256 / 265 | not repeated | 75.1 |
| 40 | 257 / 282 | 256 / 276 | 147.9 |
| 80 | 259 / 298 | 254 / 276 | 269.3 |

The value of 476 ms comes from one slow request out of 19.

**Search requests:** one at a time took about 10 ms, whether the query was cached or not. From 5 at once, the limit of 15 per minute per account refused most of them, so there is no throughput figure for search.

## AI questions

![AI questions accepted and refused](images/ai-overload.png)

| Sent at once | Completed | Refused (429) | Time to complete | Refusal p95 |
|---|---|---|---|---|
| 1 | 1 | 0 | 97.7 s (model was unloaded) | |
| 5 | 2 | 3 | 34 to 37 s | 43 ms |
| 10 | 2 | 8 | about 33 s | 44 ms |
| 20 | 2 | 18 | about 32 s | 110 ms |
| 40 | 3 | 37 | 33 to 35 s | 370 ms |
| 80 | 2 | 78 | about 33 s | 599 ms |

The app allows one running and one waiting question. The gateway runs one at a time.

## PDF processing

![PDF processing time](images/pdf-processing.png)

Measured on the final version with the live worker's limits (384 MiB, 0.4 CPU). In the run before it, uploads were accepted in 13 to 31 ms, started within 0.3 s when nothing else was waiting, and were read in 0.2 to 1.1 s. Everything else was embedding.

| PDF | Result | Embedding s | Searchable after s | Run before, searchable after s |
|---|---|---|---|---|
| 1 page | Ready | 0.6 | 0.9 | 0.9 |
| 10 pages | Ready | 8.9 | 9.2 | 8.8 |
| 25 pages | Ready | 20.5 | 21.0 | 21.1 |
| 50 pages | Ready | 44.3 | 45.0 | 55.0 |
| 100 pages | Ready | 85.7 | 87.4 | 93.1 |
| Two columns | Ready | 9.5 | 10.0 | 9.3 |
| Tables | Ready | 0.9 | 1.1 | 1.1 |
| Text and image | Ready | | 0.2 | 0.5 |
| Five languages | Ready | 2.4 | 2.6 | 3.3 |
| Scanned | Failed with a clear message | | | |
| Damaged | Failed with a clear message | | | |
| Password | Failed with a clear message | | | |
| Duplicate | Recognised | | | |

These test pages are short, with one passage each. Time depends on the number of passages, not pages. On the live site before the fixes, a dense 60-page file with 240 passages took about 6 minutes.

| Uploaded together | Searchable | All done after |
|---|---|---|
| 1 | 1 of 1 | 2.2 s |
| 2 | 2 of 2 | 5.6 s |
| 4 | 4 of 4 | 10.1 s |
| 8 | 8 of 8 | 21.2 s |

**Success rate:** every readable PDF became searchable. All 3 unreadable ones failed clearly.
**Cancel and retry:** 3 of 3 cancelled in 20 to 25 ms, and 3 of 3 were ready 6 to 11 s after the retry.

## Mixed load

Pages, session checks, file lists, AI questions and two PDFs at the same time.

| | 20 callers, p50 / p95 ms | 80 callers, p50 / p95 ms |
|---|---|---|
| Home page | 5 / 33 | 66 / 228 |
| Session check | 6 / 34 | 65 / 232 |
| File list | 10 / 53 | 97 / 320 |
| Server errors | 0 | 0 |
| Side AI questions refused | 7 of 8 | 41 of 44 |
| Question for the model | Answered in 39.5 s | Refused |
| Two PDFs searchable after | 7.0 and 15.7 s | 36.4 and 52.4 s |

## Server resources

100% CPU is one core. The server has two.

| Phase | App peak CPU / memory | Worker peak CPU / memory | Ollama average / peak CPU | Ollama peak memory |
|---|---|---|---|---|
| Stage timing | 27% / 102 MiB | 16% / 92 MiB | 137% / 177% | 5.6 GiB |
| Load, 1 to 80 | 116% / 124 MiB | 7% / 104 MiB | 61% / 177% | 5.6 GiB |
| PDF processing | 21% / 106 MiB | 38% / 104 MiB | 151% / 176% | 1.2 GiB (chat model unloaded) |
| Mixed load | 92% / 124 MiB | 8% / 105 MiB | 53% / 143% | 5.5 GiB |

The lowest free memory was about 3.0 GiB, with both the live site and the test copy running. Limits on the live site: app 640 MiB, worker 384 MiB and 0.4 CPU, gateway 128 MiB and 0.25 CPU, Ollama 6.5 GiB and 1.75 CPU.

## Frontend

| Live home page, first visit | Desktop | Simulated phone |
|---|---|---|
| Time to first byte | 1,041 ms | 1,060 ms |
| Largest content (LCP) | 2,348 ms | 3,004 ms |
| Layout shift (CLS) | 0.002 | 0.0001 |
| Response to input (INP) | 32 ms | 24 ms |
| Largest content on reload | 352 ms | 464 ms |

These are medians of 3 runs through a slow test connection, which adds about 1 second to a first visit. In a normal Chrome on a Mac, the first byte arrived in 71 ms and the first content in 216 ms. The simulated phone has a 4 times slower processor and slow 4G.

| Chat with sample data | 1 question | 10 questions | 40 questions |
|---|---|---|---|
| Browser memory | 6.0 MB | 6.9 MB | 8.6 MB |
| Page elements | 505 | 1,261 | 3,781 |

- **Typing with 40 questions open:** 16 to 32 ms on desktop, 32 to 64 ms on the simulated phone. Under 200 ms is good.
- **React updates:** about 2 per key press, and 10 to 12 when opening a chat.
- **Streaming 150 pieces of text:** first text after 83 ms on desktop and 210 ms on the simulated phone. Desktop had no blocked frames. The phone had one pause of 75 ms.
- **Opening a saved chat:** 0.8 to 1.2 s in the test browser, and 0.5 s on the live site with a layout shift of 0.014.
- **JavaScript size, compressed:** 106 KiB at first load (limit 115), 379 KiB for all app files (limit 400), and 436 KiB for the PDF viewer, which loads only when needed (limit 480).

These come from a test browser, not from real visitors.

## What these numbers do not show

- Final-version measurements: fix checks, stage timing on the build just before the last table fix, and PDF processing.
- Load, AI bursts, stage resources and the unloaded-model test ran on the first fixed build, not the final one.
- Most AI questions were timed once or a few times, so there are no reliable percentiles for AI answers.
- There was no run of several hours, and no test with many real users.
