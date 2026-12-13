# Oracle performance · 13 December 2026

## 2.1 candidate · staging c715f9b

[Per-request data](benchmarks/oracle-2.1-staging.csv) · [Quality and failure analysis](EVALUATION_REPORT.md)

| Serial workload | 2.0 total P50 / P95 (s) | 2.1 total P50 / P95 (s) | 2.1 first text P50 / P95 (s) |
|---|---:|---:|---:|
| Documents | 20.14 / 53.12 | 0.431 / 56.081 | 0.391 / 56.056 |
| Location | 0.16 / 0.55 | 0.159 / 0.536 | 0.150 / 0.526 |
| Web | 55.47 / 66.96 | 51.135 / 66.666 | 51.104 / 66.651 |
| Original | 18.93 / 59.06 | 0.476 / 58.215 | 0.452 / 58.199 |
| Additional | 0.21 / 61.19 | 0.247 / 36.739 | 0.236 / 36.732 |
| Guest | 0.50 / 60.19 | 0.277 / 34.825 | 0.276 / 34.823 |
| Fresh probes | — | 0.674 / 26.662 | 0.663 / 26.653 |

Same Oracle ARM host, two cores, 11,927 MiB RAM, no swap. Shared Qwen 3.5 4B Q4_K_M and Qwen3 Embedding 0.6B, 4,096 context, 256 output budget for selection, 30-minute residency, one parallel slot, 1.5 CPU and 6.5 GiB limit. Separate staging app (0.7 CPU, 640 MiB) and ephemeral MongoDB (0.4 CPU, 700 MiB). Staging used loopback including guest, whereas 2.0 guest used public HTTPS. Cache state and external responses varied. Use this as a workload comparison, not a controlled model speedup. Six HTTP 429 retries across the three main suites, no final timeouts. Median and nearest-rank P95 include retry waits. First text measures stream receipt before browser paint and excludes rejected U37.

The median crossed into the deterministic path. Original and additional suites recorded 25 + 4 chat turns versus 39 previously. Of 104 completed chat operation logs, 28 exposed token timings. Mixed routes can omit model metrics. Median / P95 were 497 / 721 prompt tokens, 2.17 / 3.55 ms load, 38.20 / 56.39 s prompt processing (13.00 / 14.91 tokens/s), 2.59 / 6.97 s generation (3.95 / 4.50 tokens/s). Embedding took 155 / 436 ms across 75 records. Queue wait was 0.087 / 0.212 ms across 103. These are per-field distributions, not additive.

| Original trace stage | Samples | Median / P95 ms |
|---|---:|---:|
| Context and planning | 41 | 0 / 0 |
| Document retrieval | 39 | 140 / 488 |
| Evidence selection | 39 | 9 / 62 |
| Model evidence selection | 16 | 40551 / 58030 |
| Provider and filtering | 20 | 519 / 927 |
| Web evidence selection | 9 | 48372 / 65947 |
| Citation verification and rendering | 29 | 1 / 15 |

Zero means below timer resolution. Provider time includes filtering. The guest city comparison took 535 ms with two requests, then 8–12 ms with no provider requests on four metadata hits. The answer itself was recomputed.

Across 109 samples, median Docker CPU for Ollama was 148.95% of one core (74.5% of host capacity), app 0.17%, MongoDB 0.50%. Peak sampled memory was 5.71 GiB, 179.2 MiB and 306.4 MiB respectively. Minimum host available memory was 3,842 MiB. No observed OOM kills. Given CPU saturation, a second parallel runner was not load-tested alongside production.

### Isolated Ollama timing experiment

[All 12 calls](benchmarks/oracle-2.1-tuning.csv). After both shared models expired naturally, a network-isolated Ollama 0.40.21 container used read-only model files, one parallel slot and the same CPU and RAM limits. The candidate's structured selector ran “How do I check the Cobalt resolver cache?” at temperature zero against both synthetic pages. Success required exactly lines 3–6. Each setting started with an unloaded model, then repeated the identical prompt immediately. Only the isolated model was unloaded between pairs. Timings exclude application retrieval and rendering.

| Context | Threads | Output cap | Thinking | Unloaded / warm seconds | Unloaded prompt seconds | Exact |
|---:|---:|---:|---|---:|---:|---:|
| 4096 | 2 | 256 | Off | 77.22 / 4.13 | 24.86 | 2/2 |
| 2048 | 2 | 256 | Off | 35.06 / 4.10 | 24.69 | 2/2 |
| 2048 | 1 | 256 | Off | 48.36 / 4.65 | 37.21 | 2/2 |
| 4096 | 1 | 256 | Off | 48.25 / 4.67 | 36.58 | 2/2 |
| 4096 | 2 | 64 | Off | 35.17 / 3.39 | 24.75 | 2/2 |
| 4096 | 2 | 64 | On | 49.05 / 18.54 | 24.69 | 0/2 |

The first load took 49.10 s versus 6.42–7.65 s for subsequent loads. Order and filesystem cache confound total times. Warm repeats benefited from prompt reuse and do not predict novel queries. Two threads processed 293 prompt tokens at about 11.8 tokens/s versus about 7.9 with one. All successful selections used 12 generated tokens. Both thinking runs exhausted the 64-token budget. Across 110 samples the isolated runner peaked at 4.005 GiB and median CPU was 100.49% of one core. No OOM kills occurred.

Prefer two threads for this task. Keep 4096 context, 256 output cap, thinking off for selection, one slot and 30-minute residency. The shorter window offered little prompt benefit and the small cap has no demonstrated advantage on longer answers. This is a single-task recommendation. No production settings changed.

## Production 7ae08e3

| Workload | Earlier median | Current median | P95 | First text median / P95 |
|---|---:|---:|---:|---:|
| Documents | 37.8 s | 20.14 s | 53.12 s | 20.12 / 53.11 s |
| Location | 2.1 s | 0.16 s | 0.55 s | 0.15 / 0.54 s |
| Web | 99.8 s | 55.47 s | 66.96 s | 55.46 / 66.95 s |
| Original | 29.3 s | 18.93 s | 59.06 s | 18.89 / 59.04 s |
| Additional | — | 0.21 s | 61.19 s | 0.21 / 61.18 s |
| Guest over HTTPS | — | 0.50 s | 60.19 s | 0.50 / 60.19 s |

The original and additional suites ran serially over loopback in the production app with real providers and warm Oracle inference after staging. Guest timings include public HTTPS from Oracle. The additional set contains many deterministic calculations and two rate-limit waits. Timings include retries. First text excludes U37. Client timing ends on stream completion. The older browser run used different concurrency and timing boundaries. Web was faster but less accurate. See the [grades and methodology](EVALUATION_REPORT.md).

Across 179 production samples, median CPU in units of one core was 149.28% for Ollama, 0.27% for Express and 0.52% for MongoDB. Peak sampled Docker memory was respectively 5.629 GiB, 209.5 MiB and 384.1 MiB. Minimum host available RAM was 4,026 MiB. No OOM kills or container restarts were observed. This measures serial demo load only.

## Staging 836df28

| Workload | Earlier production median | Staging median | Staging P95 | Median first answer text |
|---|---:|---:|---:|---:|
| Documents · 38 | 37.8 s | 25.34 s | 78.38 s | 25.32 s |
| Places · 12 | 2.1 s | 0.15 s | 0.53 s | 0.14 s |
| Web · 10 | 99.8 s | 57.39 s | 88.55 s | 57.38 s |
| Combined · 60 | 29.3 s | 24.14 s | 62.76 s | 24.12 s |
| Additional · 45 | — | 0.21 s | 58.37 s | 0.21 s |

The earlier P95 was 112.1 seconds across 59 recorded timings. The earlier browser evaluation had overlapping conversations and an unknown completion time for D11. Staging used a serial loopback API client on Oracle at commit 836df28. First text means the first verified SSE answer chunk observed by the client. It excludes browser paint. Total time includes retry delays. The additional set includes a deliberate HTTP 400 for a disallowed public query, excluded from first-text timing. The sequential test crossed the request budget and retried HTTP 429 responses. No final model timeouts occurred. The datasets differ in complexity. These observations cannot establish a causal production speedup.

## Where time went

Of 60 original turns, 33 logged generation timing. Median prompt processing took 43.13 s for a median 544 prompt tokens. Median generation was 2.48 s at 4.05 tokens/s. Median model loading was 1.86 **milliseconds**, with a 46.99 **second** cold load on D2. Median model first token was 43.19 s. Median retrieval across 41 measured turns was 131 ms, including a median 127 ms for the 40 measured embeddings. Median queue wait was 0.09 ms. These medians cover different populations and cannot be summed. D1 used scoped selection and finished in 0.42 s. D2 took 94.27 s and returned a clock time for a duration question.

Focus future experiments on reducing irrelevant prompt excerpts while retaining evidence coverage. Shortening the answer alone leaves most of the measured work untouched. The 15 s document and 20 s web median goals remain unmet.

## Resource envelope

Oracle ARM64, two CPUs, 11,927 MiB RAM, 10,300 MiB available before the run, zero swap. The initial one-minute load average was 0.29. Root disk was 55% used and /data was 6% used. Docker volumes for Ollama and MongoDB remained on the boot filesystem. Caddy proxies HTTPS to the loopback app. Baseline app and MongoDB limits were 640 and 768 MiB. The isolated app used 0.7 CPU and 640 MiB, with an isolated temporary MongoDB capped at 0.4 CPU and 700 MiB.

Shared Ollama 0.40.21 ran qwen3.5:4b-q4_K_M (Q4_K_M, 3.3 GB) and qwen3-embedding:0.6b (Q8_0, 639 MB). The unchanged profile used 1.5 CPUs, 6.5 GiB, context 4096, 256 generated tokens, Top K 4, keep-alive 30 minutes, queue limit 1, queue deadline 120 s and inference deadline 180 s. Wikipedia and Open-Meteo supplied public data.

Across 143 samples roughly 14 seconds apart, minimum host available memory was 3,677 MiB. Maximum sampled Ollama Docker memory was 5.594 GiB. Median Docker CPU for Ollama was 149.08% of one core, approximately 74.5% of two cores. The container recorded zero OOM kills. CPU quota saturation and prompt cost warrant attention. These sampled values exclude instantaneous spikes and are not a minimum hardware specification.
