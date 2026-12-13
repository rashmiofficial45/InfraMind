# InfraMind 2.5 · Evidence coverage and long waits on two Oracle cores

**Staging only • 13–14 December 2026 IST** · [2.4 baseline](OPTIMIZATION_2_4.md) · [Baseline slow requests](benchmarks/oracle-2.5-tail-baseline.md) · [Candidate slow requests](benchmarks/oracle-2.5-tail-final.md)

Application candidate `d18f4a1565d9d4fc147f4216f29d21c47edb6830` on `codex/inframind-2-5`. The starting checkpoint `daa9859d0ed517172b5ab77b889d8ce5251f12be` includes the fourth 2.4 replay of app `e8332a0`. Production stays at 2.0.

**Decision — hold production.** The matched score improved from 323 to 326 of 330. Only 4 of 12 fresh reasoning cases met the rubric. Matched P95 fell from 42.94 s to 38.54 s, above the 20 s target. Neither the familiar benchmark nor the subsecond median predicts performance on complex new questions.

[Full results](#full-replay-results) · [Routing and citations](#routing-and-citations) · [Latency](#tail-and-responsiveness) · [Model decision](#alternative-models-and-decision) · [Release checks](#resource-and-release-checks)

## Why a fast median coexists with a 43-second tail

The ten original web requests in that last warm replay had **zero** generations. Subject-specific article lookup, independent requests in parallel, ranked passages, deterministic relationship checks and an explicit missing-evidence path let those requests finish in a median 1.34 s. One still missed the requested compiler timing. This is a ten-question slice, with no ablation attributing milliseconds to each component.

Across all 330 matched requests only 37 ran the chat model. Those 37 consumed 1,222.30 s of 1,829.88 s. Ollama spent 1,089.86 s evaluating input, 101.67 s decoding and **0.09 s loading**. The largest request, research D25, evaluated 1,094 tokens in 91.37 s before generating ten. The P95 observation, W49, took 42.94 s. The [request-by-request profile](benchmarks/oracle-2.5-tail-baseline.md) lists every chat call and the slowest tenth, including search, article reads, selection, embedding, queues, model phases, verification and client receipt. Of those 33 slow requests, 24 spent most time on input, eight waited before the first event and one had no single majority timer. They consumed 80.5% of elapsed time. No evidence of widespread eviction, repeated generation or a model queue bottleneck in that run.

There were 41 requests at or above 20 s. At most 16 can take that long for nearest-rank P95 below 20 s. Ten of the 41 had no generation at all. For example S17-1 waited 60.16 s before the first event. Historical records do not identify the cause of that entire interval. The replay client now clocks HTTP 429 sleep separately, with the original two-retry limit, request order and rate limits intact. The primary latency distribution includes those waits. Timers can be nested. Missing stage measurements are unknown.

## Experiments and implementation

| Observation | Intervention | Decision |
|---|---|---|
| Early excerpt truncation could discard a later prerequisite. Repeated sentences and missing sub-questions could cost a full model call. | Scan the retrieved chunks before the 48-entry fallback limit. Bind unambiguous document titles to a record, order by page and part, preserve nearby conditions and code. Validate whole tables, individual roles, units and missing amounts. Reuse quote and citation verification. | Keep the bounded evidence path. Reject mismatched scopes, duplicate facts, damaged tables, missing required steps and unsafe commands. A role cannot prove an individual's name. |
| A mention of another entity could satisfy a comparison. | Bind measurements to the subject, distinguish rates from relative deltas, normalize compatible units, detect disagreements and retain constraints. Search once for a missing side or shared comparison. | Keep partial findings when a dimension is absent. A comparison against a third entity cannot establish the requested contrast. |
| A strict title could hide a valid technical definition. A longer excerpt could also erase a qualification. | Require an actual definition with the named term as subject, preserve contiguous qualifying sentences, check the operating context and action. | Keep conservative direct answers. Reject a manager definition as a definition of the managed item. |
| Linked facts appeared in different articles or sentences. | Derive a bounded proper name from a verified public anchor, require a second relationship or explicit gap. Search geographic sections, preserve scoped process windows and adjacent mechanism lists. Keep the one-selector fallback. | Retain provenance and quote-only output. Never follow arbitrary remote URLs. Evidence for two entities alone cannot establish the connection. |
| Several seemingly easy cases still invoked a selector. | Use a separate public retrieval trace with an empty selector to inspect the available evidence. The venue lookup originally stopped before the ninth sentence. Geographic proof was much later in the city article. A routing explanation named the mechanism only after its outcome. | Extend the bounded introduction and search geographic sections. Keep a contiguous mechanism window. Reject the seven-sentence cutoff. Exclude all diagnostic traces from accuracy. |

The [document tests](../server/evidence25.test.ts), [comparison tests](../server/compare25.test.ts) and [web tests](../server/subject-evidence.test.ts) cover positive and negative paths. The first definition test exposed a false match on a compound noun. The subject check now rejects it. The changes reuse existing admission control, cancellation, request-level article de-duplication and provider cache. No second verification call, persistent response cache, speculative text or simulated progress was added. The selector returns evidence IDs. Streaming its unverified JSON would not give a usable answer.

### Failure analysis of the 22 prior misses

All 44 R cases are now **exposed**. Categories below describe observable failure modes and working hypotheses, not proof of the internal reasoning of a neural network.

| Exposed cases | Suspected point of loss | Test or boundary |
|---|---|---|
| R02–04 | Entity identification, dependent searches, relative measurement | Check each hop independently. A superlative alone cannot establish membership or the comparison. |
| R05–08 | Missing causal dependency, context or operating condition | Compare the requested condition with the retained window. A generic description may omit a necessary physical step. |
| R09–12 | Decomposition, missing interaction or incomplete synthesis | Look for an explicit connection to the target effect. Preserve alternatives instead of inferring exclusivity. |
| R13–16 | Property ranking and verification across subjects | Check every entity × dimension and distinguish an unknown capability from absence. |
| R26, R41 | Ambiguous software meaning or redirect to a related process | Require software-specific evidence and the requested action. |
| R34–35 | Unsupported identity or numeric assumption | Test a documented role separately from a name, and approvals separately from a fee. |
| R38–40 | Compression, cross-page dependencies, exceptions and logical consistency | Check reopening, recovery and veto rules as a whole. Preserve the source page of each supporting excerpt. |

## Qwen as a selector, isolated from search

[Harness and scoring](../evaluation/probes25/README.md) · [16 raw numeric records](benchmarks/oracle-2.5-selector.jsonl) · [Lifecycle records](benchmarks/oracle-2.5-lifecycle.jsonl)

On Oracle ARM, a disposable Ollama 0.40.21 runner had only loopback, a read-only mount of installed models, 1.5 vCPU, a 5,800 MiB limit, 512 MiB prompt cache, 4,096 context, one parallel slot and 30-minute keep-alive. Twelve distinct synthetic questions produced 16 requests. Four exposed cases were each tried twice with curated evidence (B) and additional context plus a reasoning structure (C), in mixed order. These controls test selection, not general answer accuracy or live search. The model never receives the grading key.

| Case | A, prior end to end | B, sufficient evidence | C, expanded and structured | Interpretation |
|---|---|---|---|---|
| R03 | Miss | Extra line 2 | Missed line 1 | Even supplied evidence does not guarantee exact selection. Verify the chain outside the selector. |
| R06 | Miss | Exact | Exact | Check retrieval of the specific setting and preservation of the physical process. |
| R10 | Miss | Only line 2 | Exact | Wider context plus structure recovered the connection once. This does not isolate which change helped. |
| R14 | Miss | Exact | Exact | Inspect missing public properties before changing model size. |

B scored 2/4, C 3/4. On the three comparable resident pairs, C added 45–48 evaluated tokens and 4.63–6.01 s per request. The fourth pair started cold. Applying this expansion globally would be expensive. Across all 16, structured output passed 16/16, required evidence was complete on 11/16 and exact selection passed **8/16**. Selected lines included 27 relevant out of 32 and covered 27 of 33 required. The model also missed the mixed, conflict, quantity, instruction and follow-up probes. A well-formed response is weak evidence of correctness.

| Measurement | Nonresident first call | Resident, 15 varied calls |
|---|---:|---:|
| Load | 46.62 s | median 1.93 ms |
| Prompt / decode | 14.35 / 4.55 s | medians 11.74 / 2.42 s |
| Input / output tokens per second | 11.22 / 3.52 | medians 11.88 / 4.06 |
| Internal first token / total | 60.98 / 65.52 s | medians 11.79 / 14.87 s |

Overall median 14.97 s. Nearest-rank P95 for 16 observations is just the maximum, 65.52 s. The first call alone is insufficient for a cold distribution. The cgroup recorded 2.39 GB of reads across this run. Dividing by cold load time gives a rough 51 MB/s if all reads occurred during load. No disk-only speed test or cache flush was performed. With 11.88 input tokens/s and 2.42 s of decoding, a 15-second budget accommodates about **149 evaluated input tokens** before search or queuing. An internal first token within two seconds would allow fewer than 24 input tokens before any other costs.

### Lifecycle and resource pressure

A second isolated runner used 6,350 MiB with two models permitted in memory, still one request at a time. Empty chat preload took 22.99 s. The next 123-token request still reported 6.69 s of load. First embedding load was 11.39 s. The next chat loaded in 1.5 ms and a different embedding took 111 ms overall. Both remained listed. No eviction was observed in this short sequence. It does not test a 30-minute idle expiry or contention under concurrent production load.

An identical repeat cut input evaluation from 11.45 to 0.46 s and total from 14.35 to 2.92 s. Both responses failed the conflict rubric. Exclude this repeat from general speed claims. For 125 matched input tokens, batches 128 and 512 took 10.43 and 10.55 s of prefill. At 121 tokens in the other order, 10.29 and 10.10 s. Settings changes incurred 19.55–27.57 s loads. Both tasks failed at both batch sizes. No reliable advantage. The [2.3 sweep](OPTIMIZATION_2_3.md) already found little benefit from 2,048 context or a lower output cap on the comparison, slower one-thread processing and excessive thinking output. Those are historical results. The isolated tests were discarded without changing the running service.

| Experiment | Samples | Median CPU, one core = 100% | Sampled peak MiB | Cgroup peak MiB | Minimum host available MiB | Limit hits / kills |
|---|---:|---:|---:|---:|---:|---:|
| Selector | 75 | 149.33% | 4,526 | 5,800 | 5,100 | 1,331 / 0 |
| Lifecycle | 51 | 100.32% | 5,279 | 6,350 | 4,689 | 4,966 / 0 |

Docker samples roughly every four seconds can miss spikes. The cgroup peak includes cache and other charged memory. Reaching the limit without an OOM kill is evidence of pressure. Do not infer available capacity for another permanent runner.

## Alternative models and decision

The download request preceded the control experiments. **No approval for additional model downloads was received.** The standing installed-models-only limit applies. D, the identical alternative-model comparison, remains blocked. No measured 2B latency, accuracy, fidelity, switching or memory ranking exists.

| Ollama tag and registry snapshot | Architecture, weights and license | Estimated runner envelope | What to test |
|---|---|---|---|
| [qwen3.5:2b-q4_K_M](https://ollama.com/library/qwen3.5:2b-q4_K_M) · 1e2d21a4f03a · 1.9 GB | qwen35, 1.88B Q4_K_M plus 331M BF16 projector, Apache 2.0 | 3–5 GiB | Same family as the working ARM model. Smaller weights may reduce CPU and memory cost. Check instruction following, multi-hop omissions and strict evidence-ID selection with thinking off. |
| [granite3.3:2b](https://ollama.com/library/granite3.3:2b) · 07bd1f170855 · 1.5 GB | granite, 2.53B Q4_K_M, Apache 2.0 | 2.5–4 GiB | Different instruction template and architecture. Test conflict abstention, numerical scope, JSON constraints and whether CPU gains survive model switches. |

These are planning estimates at 4,096 context, including runtime overhead, with no ARM throughput guarantee. Both have Ollama manifests. Neither alternate was loaded to verify the exact ARM image and template. Any future comparison must reproduce the 16 request hashes, hold resource limits fixed, measure cold and varied warm costs, and run a separate end-to-end blind suite. The installed chat digest begins `0bfd9b30a103`. The [current registry listing](https://ollama.com/library/qwen3.5:4b-q4_K_M) begins `d8b0f5e9760c`. Re-pulling even the same tag could change the control.

**Keep the installed Qwen 3.5 4B Q4_K_M and Qwen3 Embedding 0.6B** (`ac6da0dfba84`). Keep 4,096 context, 512 MiB prompt cache, 30-minute keep-alive, a single slot, thinking off for selection and the existing 1.5 vCPU / 6.5 GiB Ollama limits. Avoid unconditional preloading, configuration switching and multi-model routing. There is no measured case for them here.

## What was measured

Each replay used a fresh application, disposable account and separate empty MongoDB running on tmpfs. Only synthetic data was uploaded. The loopback API had 0.7 CPU and 640 MiB. Staging MongoDB had 0.4 CPU and 700 MiB. Both used the same two-core Oracle host with 11,927 MiB RAM, no swap and the installed Ollama service. The isolated selector and lifecycle probes above ran separately. The replay uses the real inference service, so it can contend with regular usage. No inference ran on the development machine.

- **Cache and order.** The first replay followed separate warm-up requests. Loading chat took 20.47 s of 22.58 s and embedding took 7.35 s of 7.46 s, outside the scores. All replays used new application caches in the same order, with no flush of OS, inference or upstream caches. No parallel load generator. Live provider ranking and traffic can vary. This is a sequential client experience, including delays from its own request rate.
- **Matched 330.** Original 60, refinement 14, research 166, prior unseen 45 and five rounds of nine guest presets. Each conversation turn counts. Guest repeats are not independent. Preserve the intentional privacy rejection U37 as one correct test, with no answer stream. Review changed results against the fixture and carry forward unchanged outcomes from the [fourth 2.4 run](OPTIMIZATION_2_4.md). The T22 compiler timing, W57 and W58 comparisons and U29 missing second component count as misses even if the system correctly notes some uncertainty.
- **Separate challenges.** R01–R44 are all exposed. The [G set](../evaluation/generalization/cases.json) was frozen independently at `2c45494` before tuning. One G01 prompt appeared during the first run, so G is best described as pre-review with that disclosure. The first two application versions were frozen before reviewing the G outcomes. Their G measurements are correlated. The third run of G is explicitly exposed. The [H set](../evaluation/transfer/cases.json) was sealed separately at `bf3dc04` before the third changes and uses the same underlying synthetic documents. The application does not read questions, expected answers or grading labels. G and H hashes matched their frozen files. H is the final transfer test.
- **Review.** The reviewer who wrote G and H was separate from the application implementer. A full response must meet every required part with evidence. An appropriate refusal or clarification earns credit only when called for and any answerable parts are covered. Partial or incorrect responses earn zero. Source relevance, citation offsets, streaming and API labels are evaluated independently. This is a qualitative assessment by coding agents, without external human adjudication.
- **Latency.** Arithmetic median and nearest-rank upper percentiles. The [profiling code](../evaluation/latency/profile.py) omits P90, P95 and P99 below 10, 20 and 100 samples. The exported TSVs retain raw nearest ranks for small groups, including maxima. Calls count completed chat generations, not embeddings or HTTP lookups. Text plus evidence uses the later of the first text and first citation or tool-link event. This delivery proxy is conditional on both being observed and cannot prove semantic support. The full checks precede display of each document section. No token of the selector's internal JSON is displayed.

### Why response time did not track generation count

The [first pass](benchmarks/oracle-2.5-tail-initial.md) removed 26 of 37 matched calls. Prompt evaluation fell from 1,089.86 s to 342.78 s. Yet the median among **remaining** model requests increased from 28.79 s to 31.00 s. The remaining calls are a different mix. Fifteen requests recorded **753.23 s** of 429 retry sleep in aggregate. The [API](../server/workflows.ts) allows 15 AI requests per minute. Faster execution of individual requests let the sequential client hit that limit more often. At least 20 s elapsed on 24 requests, including 13 with that much retry sleep. P95 was D24 at **44.56 s**, worse than the starting 42.94 s.

Subtracting only recorded retry sleep puts that replay's P95 at 1.77 s. That is a sensitivity calculation. It leaves the uninstrumented guest waits in place and cannot be compared with an adjusted 2.4 figure. It does not describe what the user experienced. No rate limit, retry policy, concurrency quota or safety setting was relaxed.

### Three application snapshots

1. `7daff1b` changed retrieval and verification. D24 in research, M28 and A1 recovered. U34 lost the public definition. The first G review found **1/27 full**, 13 partial, 13 wrong abstentions and no appropriate refusals. Eight of nine responses labelled answered were incomplete. Ten responses had supporting evidence for their stated facts, four had mixed support and thirteen provided no evidence. All six observed fast G routes missed full credit. The [individual grades](benchmarks/oracle-2.5-initial-g-review.json) distinguish missing computations from unsupported causal links.
2. `6ba5621` tightened acronym expansion, preserved consecutive mechanism steps and narrowed the prompt for one explicitly scoped rule. This tests whether retaining pertinent context while removing unrelated records reduces prefill. The selector still receives ambiguous scopes.
3. `d18f4a1` added [grounded arithmetic](../server/derived.ts) for compatible named operands, directional differences, change over time, single deductions, item counts and observed versus target capacity. The [regression cases](../server/derived.test.ts) cover invalid dates, qualifiers, false precision, mixed dimensions, ambiguous units and unverified counts. The comparison parser preserves trailing properties as requirements. The explanation ranker retains a preceding process step with a shared intermediate. These checks cover specific forms of language. They cannot establish every implied requirement.

Mixed requests exposed an admission problem. On G09 and G18 the web attempts failed after 16.46 s and 15.88 s, including about 15 s waiting to enter inference. The same request still held the only slot for 73.68 s and 100.01 s of private selection. The final [workflow](../server/workflows.ts) overlaps public HTTP work with private retrieval and waits for document admission to end before entering the model queue. It preserves the existing queue timeout for competing clients. A separate timer records dependency wait. A successful public call can add time compared with a timeout. Cancellation and document failure have [offline coverage](../server/lookup.test.ts). Only an opted-in public clause goes to search.

## Full replay results

**Keep this as a staging candidate.** Four of twelve new transfer cases met all requirements. The historical 98.79% score reflects a familiar, much easier mix of questions. It is unsuitable as an estimate of accuracy for complex new questions.

### Matched correctness

| Workload | 2.4 | 7daff1b | 6ba5621 | d18f4a1 |
|---|---:|---:|---:|---:|
| Original | 59/60 | 59/60 | 59/60 | 59/60 |
| Conflicts | 8/8 | 8/8 | 8/8 | 8/8 |
| Previously difficult | 6/6 | 6/6 | 6/6 | 6/6 |
| Expanded web | 58/60 | 58/60 | 58/60 | 58/60 |
| Mixed document and public | 29/30 | 30/30 | 30/30 | 30/30 |
| Expanded documents | 29/30 | 30/30 | 30/30 | 30/30 |
| Conversation turns | 40/40 | 40/40 | 40/40 | 40/40 |
| Adversarial and ambiguous | 5/6 | 6/6 | 6/6 | 6/6 |
| Previously unseen | 44/45 | 43/45 | 44/45 | 44/45 |
| Guest presets | 45/45 | 45/45 | 45/45 | 45/45 |
| **Total** | **323/330** | **325/330** | **326/330** | **326/330** |
| **Rate** | **97.88%** | **98.48%** | **98.79%** | **98.79%** |

The second run restored the DNS definition in U34, included the freeze and escalation rule in original D25 and eliminated the T15 selector. The final run had identical answer text and states to the second on all 330 matched requests. The expanded web target remains one case away. W57 gives one durability property and W58 includes an unrelated copper-versus-wireless contrast. Detecting a missing property did not remove that extraneous excerpt.

### Separate difficult workloads

| Set and snapshot | Full | Appropriate limit or clarification | Useful partial | Incorrect | Passed |
|---|---:|---:|---:|---:|---:|
| [Exposed R, first](benchmarks/oracle-2.5-initial-r-review.json) | 19 | 12 | 7 | 6 | 31/44 |
| [Exposed R, second](benchmarks/oracle-2.5-repeat-r-review.json) | 21 | 12 | 5 | 6 | 33/44 |
| [Exposed R, final](benchmarks/oracle-2.5-final-r-review.json) | 20 | 12 | 5 | 7 | 32/44 |
| [G, first and identical second](benchmarks/oracle-2.5-initial-g-review.json) | 1 | 0 | 13 | 13 | 1/27 |
| [G, exposed final](benchmarks/oracle-2.5-final-g-review.json) | 6 | 1 | 10 | 10 | 7/27 |
| [H, fresh final](benchmarks/oracle-2.5-final-h-review.json) | 3 | 1 | 2 | 6 | **4/12** |

- **R.** The development half went from 11/22 in 2.4 to 14, 16 and 15 of 22. The old holdout went from 11 to 17/22 across all three attempts. R10 and R41 gained explicit DNS resolution and backend scheduling evidence. R13 regressed on the last run. Its cited title changed from a solar thermal collector to a photovoltaic thermal hybrid. The API accepted the wrong subtype without invoking the model. The traces cannot separate provider variability from all ranking effects. Retain this as an observed regression.
- **G.** G06, G13, G15, G22 and G24 gained actual derived values. G17 now identifies the missing limit. The remaining issues include G04 capacity scope, G08 missing count and G03 chromatic aberration. G03 now identifies both optical elements but omits the wavelength-dependent mechanism. G03, G16 and G19 were incomplete despite an answered label. The first G result remains the pre-review estimate.
- **H.** H05 and H06 combined the right private facts with linked public evidence. H09 established both rehearsal and authorization constraints. H12 gave the label source and withheld the missing region by question-item number. Counting only explicit field names would reduce the score to 3/12. H01–04 returned empty public results on comparison, geography, causal and context questions. H08 and H11 lost available private facts. H07 quoted a transfer size and budget without calculating 50%. H10 quoted the schedule and duration without deriving 21:21 UTC. Both were labelled answered. Six wrong abstentions, two incomplete calculations and a small shared document corpus rule out an 85% generalization claim.
- **Mixed timing.** G09 and G18 now complete the public model call, with 69.53 s and 99.70 s of dependency wait and zero measured public queue time. Neither selected the needed public evidence. First document text arrived at 74.53 s and 100.62 s, with total times of 106.14 s and 124.39 s. Retain the scheduling fix because H05 did obtain a supported public answer after waiting 42.05 s for the document slot. H06 delivered private text after 87 ms and completed in 47.22 s. Public selection still adds substantial work. There is no latency win for G09 or G18.

### Routing and citations

[Offline comparison](../evaluation/latency/compare25.py) uses independently frozen [G](../evaluation/generalization/fast-reference.json) and [H](../evaluation/transfer/fast-reference.json) eligibility judgements. Eligible means that direct evidence or a verified deterministic operation could suffice. Actual fast means the trace lacks a generation or balanced/deep research event. A fast abstention also counts. Precision and recall below measure route agreement, separately from correctness.

| Set | True fast | False fast | Missed fast | True escalated | Precision | Recall | Fast answers missing credit |
|---|---:|---:|---:|---:|---:|---:|---|
| G first and second | 4 | 2 | 10 | 11 | 66.67% | 28.57% | 6/6 |
| G exposed final | 8 | 1 | 6 | 12 | 88.89% | 57.14% | 4/9 · G04, G05, G08, G26 |
| H final | 3 | 0 | 6 | 3 | 100% | 33.33% | 2/3 · H08, H11 |

All final authenticated streams with answers matched saved text (367/367). U37 is the separate expected nonstreaming rejection. All 45 guest results passed their own checks. The 359 authenticated private marker groups (279 matched, 51 R, 20 G, 9 H) passed range and normalized quote-presence checks.

| Final review | Directly useful private groups | Answer evidence supported / mixed / unavailable |
|---|---:|---:|
| Matched | 274/279 | Whole-answer evidence categories not assigned |
| R | 48/51 | 27 / 6 / 11 |
| G | 16/20 | 11 / 6 / 10 |
| H | 9/9 | 5 / 1 / 6 |

The [initial marker review](benchmarks/oracle-2.5-initial-marker-review.json) found 274/278 useful. In the second and final runs, original D25 added a freeze/contact instruction. Its final no-resume line repeats that rule. Counting that repetition consistently gives four redundant groups and one adjacent but irrelevant group across matched results. Useful groups across **all** final cohorts total 347/359. A cited operand can be relevant even when the conclusion is missing. Public excerpts and link targets were assessed against the answer rubric. The audit did not independently re-fetch and fact-check every public page.

## Tail and responsiveness

| 330 matched requests | P50 ms | P90 ms | P95 ms | P99 ms | Calls | Input / output tokens | Sum of completion times |
|---|---:|---:|---:|---:|---:|---:|---:|
| [2.4](benchmarks/oracle-2.5-tail-baseline.md) | 304.53 | 24,629 | 42,941 | 59,103 | 37 | 14,705 / 404 | 1,829.88 s |
| [First](benchmarks/oracle-2.5-tail-initial.md) | 261.52 | 1,506 | 44,561 | 60,027 | 11 | 4,123 / 111 | 1,354.34 s |
| [Second](benchmarks/oracle-2.5-tail-repeat.md) | 268.14 | 1,304 | 38,338 | 59,157 | 9 | 3,076 / 95 | 1,280.76 s |
| [Final](benchmarks/oracle-2.5-tail-final.md) | 252.43 | 1,371 | 38,537 | 60,024 | 9 | 3,076 / 95 | 1,278.02 s |

The original web median changed from 1.338 s to 1.562, 1.157 and finally **1.203 s**. The expanded web median went from 557 to **535 ms**, P95 from 31.54 to **21.01 s**. The original web sample has only ten cases. One 60.15 s request still waited 58.05 s for the limiter. End-to-end matched P95 improved 10.3%, but P99 worsened by 0.92 s. This workload offers no evidence that all requests got faster.

- **The slowest 33 matched requests** consumed 92.9% of aggregate completion time. Fifteen were dominated by retry sleep, nine by prompt evaluation, four by the provider, one by retrieval and four had no single dominant timer. The [individual rows](benchmarks/oracle-2.5-tail-final.md) include all model requests in this group and stage timings where observed. W58 determined P95 at 38.54 s. Twenty-three requests took 20 s or longer. At least seven would have to fall below that threshold to meet the target. Measured final 429 sleep was 766.29 s across 15 requests. Subtracting measured sleep alone gives a diagnostic P95 of 1.83 s. Service limits stayed intact.
- **No generation.** 320 matched requests had a 247 ms median and 10.54 s P95 versus 232 ms and 1.71 s in 2.4. Both cohorts include client waiting, provider calls and embeddings. U37 remains unclassified.
- **Generation.** The nine final requests had a median of 29.53 s versus 28.79 s across 37 previously. Comparing the same nine IDs in both versions, total elapsed dropped from 308.06 s to 285.70 s but median rose from 27.63 to 29.53 s. D24 and D25 in original fell from 42.04 and 44.64 s to 26.31 and 35.37 s as prompts shrank from 520 and 544 to 290 and 400 tokens. D35 still needed 641 tokens and 56.37 s. Input throughput for all matched calls fell from 13.49 to 12.03 tokens/s. There is no demonstrated increase in raw inference speed.
- **Ollama breakdown.** Across the nine calls, 0.020 s loading, 255.63 s prefill and 24.62 s generation. Median first internal token was 27.59 s. Median first displayed answer on those nine was 29.50 s. Across 263 matched responses with text and evidence timestamps, the median time for both was 211 ms and P95 was 35.34 s. 238/263 arrived within two seconds, up from 221. This aggregate conceals the slow model cases.
- **Verification.** In matched traffic, median / P95 for 150 citation-rendering checks was 1 / 7 ms, for 52 calculation-and-verification checks 13.5 / 49 ms, and for 34 public selection validations 0 / 1 ms at instrument precision. Their total measured time was 1.22 s. These are combined code stages, not a separate semantic verifier.
- **Hard cases.** R median / P95 fell from 1.34 / 73.30 s to 0.72 / 35.52 s. Calls fell from 18 to 10. G median fell from 27.25 to 22.61 s but P95 rose from 73.81 to 106.14 s. First text P95 was 74.53 s. H median was 32.82 s, P90 60.79 s. The slowest H case took 113.36 s. Median time to both answer and evidence was 36.35 s among the six H responses with both events. Small samples and different question mixes preclude direct cross-set speed claims.

## Resource and release checks

| Staging replay | Samples | Ollama median / P95 CPU | Ollama peak MiB | App peak MiB | MongoDB peak MiB | Minimum available MiB |
|---|---:|---:|---:|---:|---:|---:|
| [First](benchmarks/oracle-2.5-initial-metrics.tsv) | 223 | 134.66 / 151.35% | 5,855 | 239 | 312 | 3,813 |
| [Second](benchmarks/oracle-2.5-repeat-metrics.tsv) | 217 | 135.67 / 151.19% | 5,844 | 222 | 305 | 3,765 |
| [Final](benchmarks/oracle-2.5-final-metrics.tsv) | 239 | 135.95 / 151.99% | 5,858 | 232 | 320 | 3,739 |

Docker sampled roughly every 12 seconds. One core is 100%. Final median Ollama CPU was about 68% of the two-core host. Short sampling intervals can exceed the average quota. Peak sampled Ollama memory was about 88% of its limit. Minimum host available memory was 31.3% of RAM. The final replay includes the extra H workload. These are per-run observations, not isolated CPU savings for each change.

Production image IDs, restart counts and OOM flags for InfraMind app, MongoDB and Ollama matched the snapshots. All three reported zero restarts and no OOM termination. Ollama cgroup OOM and OOM kill counts stayed at zero. The max event counter did rise from 29,344 to 31,534, so the host still experienced memory pressure within the Ollama limit. Both original models remained installed. After cleanup the public readiness endpoint returned ready, database and models all true, with about 4,455 MiB available on the host. Point checks do not prove continuous availability for other users.

Only a temporary, source-restricted SSH rule was used. The rules matched the prior snapshot after removal. The retained control connection was closed. All temporary 2.5 containers, networks, images and remote files were removed after hash checks. No DNS, deployment, persistent production data, model or service configuration changes were made. No Git push or tag change. The [2.4 checkpoint](OPTIMIZATION_2_4.md) remains an ancestor.

### Reproduce the analysis offline

The server and client builds, type checking and 424 application tests passed with a disposable local MongoDB and mocked model access. The four model-probe tests and ten profiling tests also passed. The offline routing check passed 166/166. It tests expected route choice on the research fixtures, not the correctness of their answers. The build still emits a bundle size warning. The live acceptance tests here were staging API replays, not UI or load tests.

```sh
python3 -B -m unittest discover -s evaluation/latency
node --test evaluation/probes25/probes.test.mjs
node evaluation/research/routing.mjs
python3 -B evaluation/latency/compare25.py
python3 -B evaluation/latency/profile.py \
  docs/benchmarks/oracle-2.5-final.jsonl \
  docs/benchmarks/oracle-2.5-final-g.jsonl \
  docs/benchmarks/oracle-2.5-final-h.jsonl \
  --categories evaluation/generalization/cases.json
```

There are 1,215 recorded end-to-end requests in three complete runs of 401, 401 and 413. The [sanitized historical data](benchmarks/oracle-2.5-final.jsonl), [G timings](benchmarks/oracle-2.5-final-g.jsonl) and [H timings](benchmarks/oracle-2.5-final-h.jsonl) contain no raw prompts, output text, login data or private addresses. The review files document the manual decisions and cannot automatically regrade changing external content. Raw synthetic traces were used for inspection. Their SHA-256 hashes and the resource samples were checked in transit. No model execution is needed for these analysis commands.

### Decision

Keep the 4B configuration and production 2.0 in place. The application candidate remains local for review. The strongest observed gain is avoiding unnecessary prefill on known tasks. Retain the scoped selection, units and mixed scheduling work for staging. Reject a general increase in prompt length, a batch-size change, automatic preload and a second permanent runner. The controls showed no dependable benefit sufficient to justify them.

The next experiment should check the required operations against the answer before declaring completion, test ambiguous subtypes against recorded public evidence, and compare prefill costs on genuinely new questions. Use a separate paced workload to distinguish service time from rate-limit effects while retaining the original burst replay for comparison. Reuse none of the reviewed challenge sets as a blind target.
