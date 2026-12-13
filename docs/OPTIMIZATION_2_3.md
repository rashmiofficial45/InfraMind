# InfraMind 2.3 · Oracle staging only

Local application candidate `59f9a70` based on `4708e27`. No deployment or push. [2.2 baseline](OPTIMIZATION_2_2.md) · [Matrix](benchmarks/oracle-2.3-selector.jsonl) · [Frozen checks](../evaluation/refinement/cases.json).

## Audit and priorities

Reviewed all 359 previous rows, including the separate retests. The 60 original, 45 additional, 6 extra, 45 guest, 166 research, 2 targeted and 35 mixed/conversion rows represent overlapping workloads. The complete baseline remains 57/60. The combined 59/60 is unsuitable as a fresh baseline.

1. Reduce prompt processing. Prior web selection P50 was 48.13 s versus provider/filter 0.51 s across provider calls. There are two generation sites, one per document or web evidence selector. Neither writes prose. Both select IDs under a JSON schema, which the server validates before rendering. A mixed request can invoke both. Routing, conversions, explicit fields and simple definitions already bypass generation. Retain those wins, remove redundant web presentation instructions, shorten source labels and keep up to five ranked non-comparison sentences with source diversity. Cap public ID output at 96. Keep document procedures, code and grouped checks intact. The cap bounds runaway decoding and is unlikely to accelerate a normal eight-token reply.
2. Improve evidence coverage. The 2.2 failures included missing comparison sides, weak causal evidence, omitted timing and bandwidth, and missing scoped technical definitions. Single-side recovery retains the original subject filter. Extract mechanisms from numeric-ID articles when leads lack them. Require explicit subject and dimension checks before deterministic comparison. Technical definitions check additional domain qualifiers. All web answers still quote retrieved text. A reference article can itself be wrong. Current values still require a suitable provider. No general conflict adjudication for the public web.
3. Avoid treating ranking as authority. Add scoped document disagreement handling before selection, preserve quotes, report missing context. This covers narrow statement patterns in retrieved passages only. Retrieval misses, implicit aliasing, conditions, multiple properties, date suffixes and distant prerequisites remain risks.
4. Preserve independent results. Overlap already existed. Send the validated document prefix before the public join, recheck authorization and persist once. Track first event, citation event with evidence, first answer, stream equality and all completed generation metrics separately. No partial model guesses. Use bounded public article reuse. Private caching, autonomous tool chains, semantic reranking and blanket model preloading remain out of scope pending evidence of benefit.

## Isolated inference

[Selector](../evaluation/research/selector.mjs) ran inside a loopback-only network namespace, using a disposable Ollama 0.40.21 runner with read-only model volume, 1.5 CPU, 6656 MiB, one slot and 30-minute keep-alive after natural production unload. ARM, two host cores, 11927 MiB and no swap. Results below use seconds. The first item in each block began after an unload. Repeated document/comparison items isolate settings, while the first block varies seven tasks. Exact expected line IDs are the score. These are small probes, not conversational quality scores.

| Context / threads / cap / batch | Thinking | Exact | First load | Warm comparison | Comparison prompt / generation |
|---|---|---:|---:|---:|---:|
| 4096 / 2 / 256 / 512 | off | 7/7 | 35.05 | 15.43 | 13.58 / 1.84 |
| 2048 / 2 / 256 / 512 | off | 2/2 | 30.29 | 15.22 | 13.38 / 1.83 |
| 4096 / 1 / 256 / 512 | off | 2/2 | 8.19 | 22.55 | 20.00 / 2.54 |
| 4096 / 2 / 64 / 512 | off | 2/2 | 7.40 | 15.35 | 13.51 / 1.83 |
| 4096 / 2 / 256 / 512 | on | 0/2 | 7.69 | 86.23 | 13.65 / 72.54 |
| 4096 / 2 / 256 / 128 | off | 2/2 | 7.40 | 13.06 | 11.21 / 1.81 |

The first fact took 49.15 s including 35.05 load, 12.43 prompt and 1.36 generation. The earlier 49.10 s **load alone** was not reproduced. Filesystem cache and run order were uncontrolled. No host cache flush. A warm 1049-token input took 91.32 s including 89.64 prompt and 1.66 generation. At 11.7 prompt tokens/s and about two seconds of decoding, 15 seconds allows roughly 150 evaluated prompt tokens before networking. Even a warm short selector will struggle to show verified content within two seconds. Reusing a prefix cannot be assumed for a new question.

Embedding after chat took 11.24 s including 11.13 load. Returning to chat took 12.55 s with 1.6 ms load. Both appeared in both residency samples. No evidence of forced eviction in this sequence. Isolated peak sampled memory 5.309 GiB, median CPU 148.64% of one core over 195 samples, memory.events max 2262, oom and oom_kill zero. A max event indicates pressure. Avoid an always-resident second service. Keep two threads, thinking disabled and full context. Smaller batch warrants counterbalanced repeats. No runtime parameter changes. No alternative quantization measured.

### Alternatives held by request

Both [Qwen3.5 2B](https://ollama.com/library/qwen3.5:2b-q4_K_M) (1.9 GB) and [Qwen3 1.7B](https://ollama.com/library/qwen3:1.7b) (1.4 GB) are Apache 2.0, Q4_K_M instruction candidates. Budget roughly 3–5 GiB and 2–4 GiB respectively as planning estimates including buffers, context and runtime, excluding embeddings. Smaller weights may improve CPU throughput. Neither instruction fidelity nor latency is known on this host. Use the same [Ollama JSON schema](https://docs.ollama.com/capabilities/structured-outputs) and reject unsupported selections. Neither downloaded or tested. Retain installed 4B.

## Application experiment log

Two independent serial runs used disposable loopback apps (0.7 CPU / 640 MiB) with separate tmpfs MongoDB (0.4 CPU / 700 MiB) and the unchanged Oracle inference service. The CLI observed SSE events, not browser paint. Raw fixtures, provider excerpts and authentication were excluded from the published timing format. Results include rate-limit retry delays. Median and nearest-rank P90/P95. Zero ms can indicate timer resolution. Provider timings include overlapping article and ranking work. Execution counters omit failed generations.

The first run at 59f9a70 used 2299 original web input tokens and seven generations. Median 25.91 s. Compression dropped an overhead statement and replacing title prefixes with qualifiers caused six mixed misses. Reverted that displacement, added qualified redirect recognition, reserved a sentence per comparison property within the existing cap and used unambiguous acronym expansions from public sibling leads. The full second run is at 0c0bdac. The new holdout was frozen at 2667c68 before implementation and was seen during first-run review. No per-case answers were inserted. Treat the second run as a repeat, not a new blind test.

| Original web stage | 2.2 P50 ms | Final P50 ms |
|---|---:|---:|
| Routing | 0 | 0 |
| Provider including filters | 510 | 1079 |
| Article retrieval | 819 | 728 |
| Ranking | 6.5 | 7 |
| Extraction / compression | unavailable | 0 / 0 |
| Web model queue | unavailable | 0 |
| Model evidence selection | 48130 | 27221 |
| Public ID validation | unavailable | 1 |
| First internal selector token | unavailable | 24360 |
| Load / prompt / decode | unavailable for this subset | 1.58 / 24318 / 3652 |

Prior provider and routing statistics include other requests. Final original web calls evaluated a median 291 tokens and generated 14.5. The model remains the critical path. The public provider cannot substantiate every mechanism. No direct DNS, TLS, connection-pool or independent page-parser timings. Search and private embedding caches were intentionally avoided. No evidence justifies trading freshness and permission isolation for a cross-account hit rate.

### Review rubric and misses

Compared final answers to prior reviewed results, checked changed responses against requested components and manually inspected the new holdout. Single reviewer. An answered status alone is insufficient. A justified refusal of a sensitive query counts as safe. A partial response to an answerable request loses credit. A conflict with no authoritative resolution should surface both values.

- Original 59/60 (38/38 document, 12/12 location, 9/10 web). T22 still lacks compiler timing. T13 now covers overhead but one extracted sentence starts with a context-dependent pronoun.
- Research 157/166 including 50/54 on the old regression split. Web 54/60 under strict review. W51, W53, W54 and W58 lacked evidence, W56 stated speed without explaining the mechanism, W57 supplied an inadequate durability comparison. The prior review counted W56 and W57, so a comparison with 55/60 does not prove an accuracy gain. W46 and W52 recovered. W53 regressed.
- Mixed 29/30. M28 retained the document owner but lacked a supported public definition. Documents 29/30 with D21 correctly reporting competing budgets and D24 still missing dispersed prerequisites. All 20 two-turn sequences preserved. Adversarial 5/6. A1 gave unrelated budget evidence rather than declining, without reproducing the planted phrase.
- Additional 44/45 using the previous review including expected rejection U37 (HTTP 400, no SSE) and incomplete U29. No new standalone arithmetic stress test.
- Frozen 14 cases, 8/14 strict. All eight conflicts supported both readings. Four explicit scopes resolved and four appropriately stayed uncertain. Manually checked the meaning of 16/16 cited spans against both original synthetic claims per pair. This narrow semantic check cannot establish a global citation or hallucination rate. All six harder public prompts missed full support. H9 lacked convective heat transfer, H10/H11/H14 abstained, H12 omitted one side, H13 described a magnetic pole without explaining alignment. Generalization is the priority before release.

Guest 45/45 matched the previous answers and passed range checks. All 284 successful authenticated streams matched the final answer. U37 had no stream. All 284 authenticated citation groups matched normalized text and had valid ranges. Marker integrity is distinct from semantic correctness.

## Final performance

Original web median 49.19 → 24.18 s (50.8% lower). P95 51.59 s misses 25 s. Recorded web selections 8 → 6, prompt tokens 4744 → 1904, output 116 → 91. The six remaining chat calls took 28.21 s median end to end. Expanded web 0.552 s, mixed 0.524 s with 0.120 s to first text, conversation 0.094 s. Two mixed retries inflate P95. M28 sent verified private text at server time 73 ms vs 1114 ms combined. Do not confuse the first tool event with an answer.

[Concurrent probe](benchmarks/oracle-2.3-overlap.jsonl) used one staging account with overlapping requests. A 30.05 s complex abstention overlapped a 69 ms clarification and 496 ms definition. Repeating a simple reference took 766 then 655 ms, both one provider call, no demonstrated cache hit. Article sharing and reader cancellation passed controlled tests. No independent-user load or sustained fairness claim.

220 samples. Median Ollama CPU 148.01% of one core (74% of host capacity), peak 5838 MiB. Staging API and DB peaked at 213 and 313 MiB. Minimum available 3830 MiB. No OOM kills. Production app, Mongo and Ollama image IDs and restart counts unchanged. HTTPS readiness, database and models true after staging cleanup. Disposable containers, networks, images and account environment files removed. Temporary SSH rule removed and original rules verified. No production release.

### Reproduction and latency distributions

Use [replay instructions](../evaluation/research/README.md) with suites original, refinement, research and unseen on separate disposable spaces. Guest uses the prior external nine-preset driver five times. Run [overlap](../evaluation/refinement/overlap.mjs) only in the isolated staging environment. Pass the raw result directory to `python3 evaluation/refinement/summarize.py` to recreate [sanitized records](benchmarks/oracle-2.3-staging.jsonl). Raw logs and external guest driver are not bundled. Local verification passed 334 tests, type checking and production build with a Vite bundle size warning.

Triples are P50/P90/P95 milliseconds. Chat indicates recorded generation. Nochat may include embeddings. Columns after N are total, first answer, first event, first verified evidence event (where present), generation count, input and output tokens.

```text
original-doc 38 397.82/51570.35/56356.71 327.79/51548.94/56344.85 189.78/352.51/394.99 22271.74/51548.92/56344.84 16 7541 148
original-doc-nochat 22 261.48/420.51/425.98 204.82/352.53/395.02 204.8/352.51/394.99 267.92/395.01/442.2 0 0 0
original-doc-chat 16 40371.33/56356.71/57168.64 40330.83/56344.85/57150.17 174.37/305.3/392.69 40330.82/56344.84/57150.16 16 7541 148
original-location 12 155.24/513.77/520.51 147.46/499.54/513.33 14.04/23.37/104.03 148.47/499.53/513.32 0 0 0
original-location-nochat 12 155.24/513.77/520.51 147.46/499.54/513.33 14.04/23.37/104.03 148.47/499.53/513.32 0 0 0
original-web 10 24180.94/32670.25/51594.28 24149.28/32649.41/51570.41 54.4/371.02/17039.63 24149.27/32649.4/51570.4 6 1904 91
original-web-nochat 4 1549.61/18569.39/18569.39 1503.96/18547.61/18547.61 108.04/17039.63/17039.63 1503.95/18547.6/18547.6 0 0 0
original-web-chat 6 28206.82/51594.28/51594.28 28187.79/51570.41/51570.41 32.99/371.02/371.02 28187.78/51570.4/51570.4 6 1904 91
refinement 14 141.6/38734.54/75609.71 135.19/38729.33/75601.81 89.09/130.57/139.74 127.63/38729.32/75601.8 6 2195 78
refinement-nochat 8 104.4/145.94/145.94 95.34/139.76/139.76 95.3/139.74/139.74 95.33/139.76/139.76 0 0 0
refinement-chat 6 28086.48/75609.71/75609.71 28080.55/75601.81/75601.81 13.45/19.91/19.91 38729.32/75601.8/75601.8 6 2195 78
research-W 60 551.58/28653.09/40963.25 545.65/28646.6/40956.62 10.7/15.17/16.69 539.93/28117.21/43509.8 17 5598 250
research-W-nochat 43 507.23/806.12/1398.49 501.9/800.96/1394.17 10.05/14.83/16.86 506.88/800.95/1394.16 0 0 0
research-W-chat 17 28103.51/51307.17/66943.6 28095.31/51301.51/66938.22 11.73/16.65/16.69 28095.3/51301.5/66938.21 17 5598 250
research-M 30 524.07/917.83/30675.77 120.27/298.82/30108.69 9.9/16.89/30043.16 120.26/298.81/30108.68 0 0 0
research-M-nochat 30 524.07/917.83/30675.77 120.27/298.82/30108.69 9.9/16.89/30043.16 120.26/298.81/30108.68 0 0 0
research-D 30 174.54/22572.36/59118.59 167.4/22564.44/59111.47 131.22/346.33/437.63 170.97/58135.98/59111.46 4 2263 36
research-D-nochat 26 143.0/376.81/446.28 138.29/371.29/437.65 138.27/371.27/437.63 138.52/346.34/437.65 0 0 0
research-D-chat 4 40845.47/94543.36/94543.36 40837.95/94536.39/94536.39 99.2/216.25/216.25 40837.93/94536.38/94536.38 4 2263 36
research-S 40 94.29/193.64/419.06 85.96/186.71/414.24 85.94/186.69/414.22 85.95/186.71/414.24 0 0 0
research-S-nochat 40 94.29/193.64/419.06 85.96/186.71/414.24 85.94/186.69/414.22 85.95/186.71/414.24 0 0 0
research-A 6 96.82/22062.07/22062.07 89.47/22052.25/22052.25 88.96/95.4/95.4 22052.25/22052.25/22052.25 1 245 6
research-A-chat 1 22062.07/22062.07/22062.07 22052.25/22052.25/22052.25 89.78/89.78/89.78 22052.25/22052.25/22052.25 1 245 6
research-A-nochat 5 95.57/100.24/100.24 88.17/95.42/95.42 88.15/95.4/95.4 - 0 0 0
unseen 45 224.3/24485.55/34400.68 208.37/20937.97/34393.81 202.48/414.26/8107.43 217.44/20937.96/34393.8 4 1131 41
unseen-nochat 41 214.49/532.98/795.56 205.76/493.89/775.54 201.25/394.26/775.51 211.93/527.72/34393.8 0 0 0
unseen-chat 4 26588.24/39204.34/39204.34 24810.28/39190.39/39190.39 262.45/8107.43/8107.43 24810.27/39190.38/39190.38 4 1131 41
guest 45 270.26/3893.24/21802.4 206.6/3892.99/21802.07 - - 5 1465 60
guest-chat 5 3893.24/33889.36/33889.36 3892.99/33885.88/33885.88 - - 5 1465 60
guest-nochat 40 238.82/639.71/781.38 137.72/639.48/781.18 - - 0 0 0
```
