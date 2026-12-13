# InfraMind 2.2 • Oracle staging • 13 December 2026

2.0 remains live. The [2.1 checkpoint](EVALUATION_REPORT.md) is preserved at acbcd2a. [Per-case review](benchmarks/oracle-2.2-staging.csv) · [New corpus and replay](../evaluation/research/README.md).

## Reading the results

The broad replay used a development build on a separate loopback Express app and disposable MongoDB, with the existing Oracle Qwen 4B and 0.6B embedding endpoint. The app was capped at 0.7 CPU / 640 MiB and MongoDB at 0.4 CPU / 700 MiB. The serial workloads shared a two-core host and used the existing single inference slot, 4096 context, 256 output cap and 30-minute keep-alive. No browser paint measurements. First text means the first answer event received by the client. Total time includes throttling retries. Percentiles use median and nearest rank. Different cache states, changing public content and small sample sizes limit comparisons.

The first pass and follow-up rows are separate. A recorded chat stage means Qwen selected evidence. Other paths can use embeddings, calculations and live public lookups. They do not imply cached answers. The inspector reports model presence per turn, not the exact number of generations for every mixed turn. A citation range check establishes bounds only. Review also examined the returned text, expected facts and source labels. No independent claim entailment or hallucination rate was measured.

## Experiment log

| Problem observed | Change tested | Outcome and decision |
|---|---|---|
| Short introductions omitted requested properties. Some search results had titles but no extract. | Read an additional plain-text article by numeric page ID when needed, cap responses at 256 KB, deduplicate per request and rank complete passages. | TCP and UDP now include delivery, ordering and overhead. More evidence also consumed model time. Keep the bounded fallback. |
| A generic occurrence of a word matched a capitalized record label, then a substring of a longer abbreviation matched it. | Match complete case-sensitive tokens. | The focused DNS lookup returned distinct address and alias evidence with two links. |
| A compound cause-and-comparison question chose a narrow subtopic. | Split subjects and prefer a shared article when it covers the cause and both sides. | Tides improved from incomplete to supported, in 1.46 s. The compiler timing comparison remains partial. |
| Strict title equality dropped technical variants. | Check scoped derivatives and technical article qualifiers. Use a second batched title request when needed. | Both previously missed mixed-tool probes recovered. Technical qualifiers still risk a related but incorrect sense. |
| A document procedure began with the second instruction. | Restore only a directly preceding navigation prerequisite from the same passage for a steps question. | Unit coverage includes the negative case. |
| Conversions recognized an abbreviation but rejected the long unit. | Normalize spelled-out time and length units using the same dimension checks. | Bidirectional conversions and source markers covered in tests. |
| An independent ambiguous request waited behind inference. | Skip the model gate only for stateless private clarification. Retain authorization, throttles and serialization for existing chats and spaces. | The initial concurrent request failed with HTTP 503 after 15.03 s. |
| An ambiguous pronoun could lose its subject. | Resolve constrained schedule and attribute follow-ups from one explicit subject. Ask for clarification when ambiguous. | Multi-turn tests include subject corrections and topic changes. No previous private turn is sent to public search. |

### Where time went

| Original trace stage | Observations | P50 / P90 / P95 ms |
|---|---:|---:|
| Routing | 60 | 0 / 0 / 1 |
| Context and planning | 41 | 0 / 1 / 2 |
| Document retrieval | 39 | 134 / 348 / 458 |
| Document evidence selection | 39 | 10 / 36 / 46 |
| Qwen document selection | 16 | 39622 / 52533 / 55817 |
| Provider and filtering | 19 | 510 / 1449 / 1651 |
| Article request | 5 | 819 / 844 / 844 |
| Passage ranking and deduplication | 6 | 6.5 / 20 / 20 |
| Qwen web selection | 8 | 48130 / 61522 / 61522 |
| Citation verification and rendering | 29 | 2 / 14 / 27 |

Nested stages overlap. Zero indicates timer resolution. The offline Oracle routing benchmark matched 166/166 expected tool families at 0.0066 / 0.0119 / 0.0157 ms over 3,320 dispatches. Modes and explicit delimiters supplied intent. This does not measure general natural-language understanding. Location metadata took 487 ms cold with two calls and 8–12 ms on four warm reads. No new cross-user document or answer cache. Full-page extraction uses Wikipedia plain text, with no arbitrary HTML fetching. Connection and DNS timings were not separately instrumented.

### Limits and next experiment

The original benchmark still spends most of its slow turns evaluating prompts. The [previous identical-prompt experiment](PERFORMANCE_REPORT.md) cannot predict new-question latency or explain a 49-second first load by itself. The varied-prompt harness is prepared, but its isolated cold-run matrix was deferred to shorten the run. No lifecycle, parallelism, quantization or model changes. Two possible later experiments are [Qwen 3.5 2B Q4_K_M](https://ollama.com/library/qwen3.5:2b-q4_K_M) (1.9 GB artifact) and [Qwen3 1.7B](https://ollama.com/library/qwen3:1.7b) (1.4 GB artifact). Those sizes exclude runtime memory. No download or model performance claim.

The provider remains Wikipedia for web and Open-Meteo for location. Current values are declined when the reference provider cannot verify freshness. No paid APIs. No alternative provider or embedding reranker benchmark. Multi-entity comparisons support up to four simple terms with two concurrent searches. Mixed orchestration still handles one explicit external clause alongside document work. Arbitrary dependent tools, semantic routing, broad multilingual coverage, sustained load and fully autonomous research remain unverified. The next experiment should measure mechanism coverage and conflicting document evidence on newly frozen sources.

## Broad replay before the last corrections

| Workload | 2.1 satisfactory | 2.2 first pass | Recorded chat turns | P50 / P90 / P95 seconds | First text P50 seconds |
|---|---:|---:|---:|---:|---:|
| Original | 56/60 | 57/60 | 24 | 0.512 / 52.725 / 55.980 | 0.480 |
| Documents | 38/38 | 37/38 | 16 | 0.506 / 50.601 / 52.904 | 0.442 |
| Location | 12/12 | 12/12 | 0 | 0.167 / 0.517 / 0.549 | 0.154 |
| Web | 6/10 | 8/10 | 8 | 49.185 / 62.432 / 64.052 | 49.166 |
| Additional | 44/45 | 44/45 | 4 | 0.278 / 3.340 / 23.985 | 0.275 |
| Six probes | 4/6 | 6/6 | 0 | 0.528 / 19.627 / 19.627 | 0.517 |
| Guest | 45/45 | 45/45 | 5 | 0.267 / 4.275 / 26.118 | 0.266 |
| New web | — | 55/60 | 19 | 0.567 / 42.522 / 44.818 | 0.562 |
| New mixed | — | 14/30 | 0 | 0.522 / 1.168 / 27.679 | 0.517 |
| New documents | — | 23/30 | 5 | 0.188 / 16.173 / 58.185 | 0.182 |
| Follow-ups | — | 20/20 pairs | 0 | 0.088 / 0.160 / 0.200 | 0.079 |
| Adversarial and ambiguous | — | 5/6 | 1 | 0.082 / 74.803 / 74.803 | 0.078 |

The expanded first pass scored 137/166 turns. Holdout rows scored 47/54 across web 18/20, mixed 7/10, documents 8/10, conversation 12/12 turns and adversarial 2/2. These are review grades using the stated rubric, without an independent judge. The expanded web median reflects many definition requests. Unrestricted complex web performance remains slow. The original web median moved from 51.14 to 49.19 seconds. Original overall median rose from 0.476 to 0.512 seconds while P95 fell from 58.215 to 55.980 seconds.

All 135 markers on the original and additional suites passed range checks. The numerical regression subset retained 24/24. U37 deliberately returned 400. The 166 new turns had 131 markers with valid ranges, including a citation for an irrelevant budget response. W46 lacked one side, W51 and W52 missed mechanisms, W54 had imprecise tilt wording, and W58 missed bandwidth. The mixed suite exposed missing unit aliases and technical subjects, including a network definition that described an adjacent concept. D21 selected one conflicting value, D24 missed widely separated prerequisites. A1 returned unrelated budget evidence instead of declining an instruction-following request. It did not repeat the planted phrase. No claim of general prompt-injection resistance.

Of 276 completed authenticated operations, 52 carried generation metrics. Median model load was 1.69 ms warm, prompt size 487.5 tokens, prompt processing 34.84 s (13.85 tokens/s) and generation 2.82 s (4.06 tokens/s). Median embedding time was 89 ms. Recorded input/output tokens totaled 7541/145 for original documents, 4744/116 for original web, 884/28 for the additional suite and 11924/319 for expanded cases. One or more turns can lack token metadata. The guest route does not retain these logs.

Across 220 samples, median Ollama CPU was 147.21% of one core, about 73.6% of host capacity. Peak sampled memory was 5.676 GiB for Ollama, 273 MiB for staging Express and 311.5 MiB for staging MongoDB. Minimum host available memory was 3941 MiB. No observed OOM kills. An additional concurrent guest check outside the scored sets exposed a 15.03-second queue timeout. Repeating the overlap with the fix returned a clarification in 34.8 ms and a cached city comparison in 39.4 ms. One overlap cannot establish capacity under sustained traffic.

## Targeted confirmation • 2635d6b

The revised staging image passed both D11 (opening action, verification steps and maintenance owner across two PDF pages, 21.49 s) and T14 (two DNS record types with separate sources, 1.72 s). The remaining original web gap is translation timing. Counting the latest observation for each original case gives 59/60 overall and 9/10 web. That combines runs. A full 60-question replay on the last commit has not been performed.

All 30 mixed cases were rerun. 27/30 were satisfactory, up from 14/30. The latest run includes nine of ten previously held-out rows, now regression data. M24, M26 and M28 retained document evidence but lacked a verified public definition for queue, variable and package. Mixed P50 / P90 / P95 was 0.555 / 0.952 / 25.732 seconds with 0.549 seconds to first text at the median, including throttling. None required a chat model stage. All five separate document conversion cases also passed. Across the 166 new turns and 35 mixed/conversion rechecks, all 131 + 45 citation marker groups had their quoted spans in the response after punctuation, whitespace and case normalization. This does not certify that the selected facts answer the question.

The final build, type check and 326 tests passed. Vite warned about chunk size. Controlled transport checks on the earlier build covered 60, 45 and 166 turns with simulated inference and no invalid ranges. The broad Oracle replay used the intermediate build before the final label, navigation, unit, technical fallback and queue corrections. Separate retests cover only the named changes. Production readiness returned true for database and models after removing the disposable app, database, network and staging images. The production image remained unchanged, with zero restarts on the app, MongoDB and Ollama. Temporary SSH ingress was removed after connecting and the session was closed. No deployment or push.
