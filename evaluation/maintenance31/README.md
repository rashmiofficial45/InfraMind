# InfraMind 3.1 maintenance replay

Oracle staging, 14 December 2026. Compare `bf78a0a` with `aee0904` (including the UI changes in `7fc435d`). These are targeted regressions selected from known problem areas. No blind or population-level accuracy claim.

## Measured results

[Per-case data and raw microbenchmark times](results.json). The intermediate candidate was `c85fc86`. The final ranking refinement reproduced all 16 of its answers and citation records exactly in a fresh database.

| Measure | Baseline | Final |
|---|---:|---:|
| Complete answers on answerable questions | 6/14 | 13/14 |
| Correct abstentions | 2/2 | 2/2 |
| Correct outcomes including abstentions | 8/16 | 15/16 |
| SSE text identical to final text | 16/16 | 16/16 |
| Marker positions and nonempty ranges | 13/13 | 22/22 |
| Median / p95 total response | 31.815 / 88.628 s | 0.239 / 42.614 s |
| Total time for 16 questions | 595.784 s | 166.619 s |
| Median retrieval | 132.2 ms | 120.1 ms |
| Generation calls / prompt tokens | 12 / 6,534 | 7 / 2,395 |
| Upload to indexed, four files combined | 64.937 s | 56.628 s |
| Parser only, three PDFs, four-pair median | 3.646 s | 4.100 s |
| Ranking, 10k passages, 30-pair median | 190 ms | 175.5 ms |
| Gzipped initial JS | 320.35 kB | 182.70 kB |

**Review rubric.** Count an explicit, supported answer to the requested question, or the expected refusal. Extra background was allowed. Cases 1, 2, 4, 5, 9 and 15 succeeded in both builds. Case 3 was partial in both. The vote roster split the name from the role and ended mid-name. Cases 6–8, 10 and 12 changed from false abstentions to correct answers. Cases 11 and 13 supplied operands without the requested result before the fix. All four derived values (10–13) now cite the row, header, qualifier and scale. Cases 14 and 16 abstained in both builds. Valid offsets alone do not establish relevance. In particular, case 2 included tangential monetary policy context in the final answer.

**Interpretation.** The baseline spent 47.91 s loading the chat model versus 0.012 s in the final run. Excluding question 1, median latency was 31.807 s versus 0.235 s. Eight annual table cases dominate this small suite. Those eight had a final median of 175 ms. The seven final responses using generation had a median of 21.809 s. Prompt totals include avoided calls. The earlier ranking experiment slowed from 193 to 204 ms over 30 pairs, prompting the final change.

**Costs.** The financial statement retained 14 passages instead of 12. It took 35.897 s to index versus 33.193 s. The larger table coverage comes with slower parsing and slightly more stored data. Overall upload timing benefited from a warm embedding model. Deferred Markdown and math add 137.93 kB gzipped on first use, so total JS is nearly unchanged. Vite still warns about the main chunk exceeding 500 kB before compression.

## Method

- [Inputs](sources.txt) are two Federal Reserve statements and Apple's FY2024 quarterly financial statements, checked against [SHA-256 digests](sha256sums). A synthetic text file tests instruction injection. [Cases](cases.json) records the file, question, expected concepts or number, and optional follow-up flag. A bang marks expected abstention.
- Sequential authenticated HTTP requests against the compiled app, with one fresh database per build. Upload through Spaces, then use file-scoped private chat with default presentation and two conversation continuations. Check the final SSE event, concatenated answer tokens, marker offsets, quoted ranges and whether the requested fact or calculation actually appears. A table with operands alone does not answer a request for a sum.
- Existing Oracle Ollama with Qwen 3.5 4B Q4_K_M and Qwen3 Embedding 0.6B, 4,096 context, top four, 30-minute keep-alive. Disposable app process capped at 0.5 CPU and 640 MiB, isolated MongoDB capped at 0.4 CPU and 768 MiB. The host and model are shared. No forced eviction. Baseline ran first. Warm caches, CPU contention and model loading affect wall times.
- Response latency includes the HTTP request, inference where needed, validation and persistence through stream completion on loopback. Server first response is a separate instrumentation measure, not time to first browser paint. Median averages the two middle observations. Nearest-rank p95 is the maximum with only 16 cases.
- Parser measurements exclude file reads, embeddings and writes. Ranking uses 10,000 synthetic passages with precomputed similarities and checks deep equality of the top six. Both microbenchmarks discard a warm-up pair and alternate execution order. They do not measure end-to-end large library latency.

## Reproduction in isolated Oracle staging

1. Build each revision with the lockfile and `npm run build`. Place the compiled `dist-server` directories at `/app/base` and `/app/next` in a disposable app environment with runtime dependencies. Copy this directory to `/app/lab`. Download each input as `/pdf/<short name>.pdf` and run `sha256sum -c /app/lab/sha256sums` from `/`.
2. Use a fresh, loopback-only disposable MongoDB on port 27932 in the staging network namespace. Never mount application databases or production credentials. Point OLLAMA_URL to the already installed Oracle runner as checked in [paired.mjs](paired.mjs). Run only on authorized staging. The original run used separate generated copies of the runner with build paths substituted before execution. The retained script selects the same paths by argument and refuses a nonempty database.
3. From `/app`, run `node lab/paired.mjs base`, then `node lab/paired.mjs next`, then `node lab/rank.mjs` and `node lab/parse.mjs`. Capture stdout separately. Keep raw logs private. Review RESULT records against the cases and original pages. Remove the disposable environment afterward.

## Limits

Both builds emitted a JBIG2 image decoder warning. Page coverage measures extracted passages, not fidelity of every image or scanned document. This replay does not establish multi-file, concurrency or long-tail performance. Existing indexed files remain readable. The parser improvements apply on new indexing. A paused older-format upload may need a fresh upload because its chunk boundaries differ. No production migration was run.
