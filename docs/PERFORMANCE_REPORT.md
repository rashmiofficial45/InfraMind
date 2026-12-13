# Oracle performance · 13 December 2026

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
