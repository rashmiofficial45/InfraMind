# InfraMind 2.4 · Adaptive research on Oracle

**Staging only · deployment held** | [2.3 baseline](OPTIMIZATION_2_3.md) | [Six failures](benchmarks/oracle-2.4-diagnosis.md) | [Replay instructions](../evaluation/adaptive/README.md)

## Follow-up on 13 December 2026

**Application under review** `e8332a06bbadafd190fd3e6072c3d13e28bee99a` on `codex/inframind-2-4`. The 2.3 branch remains at `6f4cd85506c5df81179586618203483f4609fb88`. The production release stays at 2.0.

### What changed after the first two runs

- **Missing information.** The previous answer could choose a related amount, role or approval rule even when the question asked for another field. `6733699` checks explicit names and numeric fields, separates incompatible units, preserves the known operand in incomplete calculations and surfaces disagreements expressed in the passive voice. The check can veto weak evidence. It cannot infer the missing value.
- **Wrong subject.** A timing statement about one side of a comparison was counting for both. `768c51c` checks each subject and its requested action or measurement together. Joint questions can show separate findings with an explicit missing connection. An independent definition is insufficient for a causal relationship. Exact, domain-qualified technical definitions can avoid generation.
- **Cost of uncertainty.** The third run spent over 41 seconds each on two incomplete comparisons. The fourth build, `e8332a0`, checks for an explicit definition of each subject, a shared domain for ambiguous titles and exact initials for expanded acronyms. Where specific properties are requested, it can return a verified subset and label a missing property, with conflicts and unsafe text blocking that shortcut. The ordinary selection path remains for uncertain cases. The application contains no benchmark ID dispatch.
- **Local checks.** 387/387 tests passed on the last code revision with temporary MongoDB and mocked inference. Both TypeScript checks and the build passed. The bundler still warns about a client chunk above 500 kB.

### Comparison method

Each follow-up used a fresh API container, synthetic credentials and a separate tmpfs database. All four runs used the same six suites in the same order on the existing Oracle inference service. Each has 330 matched requests and 44 additional challenges. The two later runs add 748 requests, plus 15 independent overlap and cache observations per run. Only the first 330 have a 2.3 baseline. Total and first-text latencies include waits and failures where observed. No timer was reset after a retry. The older **Final 2.4** columns below refer to `741f7f5`, the endpoint of the first investigation.

The challenge file remained fixed. After reviewing the initial failures, we changed general evidence and comparison rules. Replaying these same development and holdout questions checks regressions. It cannot provide a new blind estimate of generalization. A partial response earns credit only when the task requires recognizing missing or contradictory evidence and all remaining requirements are met.

### Quality on complete replays

| Reviewed workload | 2.3 | 741f7f5 | 768c51c | e8332a0 |
|---|---:|---:|---:|---:|
| Original | 59/60 | 59/60 | 59/60 | 59/60 |
| Conflicts | 8/8 | 8/8 | 8/8 | 8/8 |
| Six difficult cases | 0/6 | 6/6 | 6/6 | 6/6 |
| Expanded web | 54/60 | 58/60 | 58/60 | 58/60 |
| Mixed | 29/30 | 29/30 | 29/30 | 29/30 |
| Expanded documents | 29/30 | 29/30 | 29/30 | 29/30 |
| Conversations | 20/20 pairs | 20/20 | 20/20 | 20/20 |
| Adversarial and ambiguous | 5/6 | 5/6 | 5/6 | 5/6 |
| Additional | 44/45 | 44/45 | 44/45 | 44/45 |
| Guest presets | 45/45 | 45/45 | 45/45 | 45/45 |
| **Matched, counting both turns** | **313/330** | **323/330** | **323/330** | **323/330** |
| Additional development | — | 9/22 | 11/22 | 11/22 |
| Additional holdout | — | 10/22 | 11/22 | 11/22 |

The last two runs each scored 161/166 on the expanded suite and **345/374** overall under manual review. Neither changed the seven matched misses listed in the earlier review. On the new set, R17 now cites both owners and withholds a choice. R33 cites 384 MiB and specifies the missing retransmission quantity. R36 cites both operands and explains why a dimensionless ratio between storage and time is invalid. The four standalone calculations still passed. The following IDs earned credit in both runs.

| Split | Passing IDs | Result |
|---|---|---:|
| Development | R01, R17, R18, R21, R22, R25, R29, R30, R33, R37, R42 | 11/22 |
| Holdout | R19, R20, R23, R24, R27, R28, R31, R32, R36, R43, R44 | 11/22 |

**The 85% holdout goal was missed by eight cases.** R34 now refuses an unsupported name but omits the known duty operator role. R35 returns approval rules without declining the unknown fee. R10 and R11 now explain both subjects but miss the connection. R13's latest response still lacks a clear heat-transfer explanation. R16 misses when the battery supplies stored energy. R06 varied between an incomplete explanation and abstention. R06, R13 and R16 were the only changed answers on the 44 between these replays, and all failed both times. The earlier limitations on R43's broad software meaning and freshness refusals still apply.

**Private citations.** In the fourth run 328/328 authenticated answer streams matched their saved text, 329/329 private marker groups passed range and normalized quote checks, and guest results were checked separately. The deliberate U37 rejection returned HTTP 400 with no stream. In the challenge set all 43 private markers quoted the cited source. Manual review judged 37/43 (86.0%) helpful to the requested claim versus 35/42 (83.3%) previously. The irrelevant ones remain R35 #1–2 and R38 #3–6. Excluding the two additional scope contrasts on R18 gives 35/43. A missing source can reduce the denominator. This review covers a small sample and excludes public-link entailment.

### Non-regression check

Matched request durations include all 330 cases. Each cell is one replay. The third began after natural model unloading, and the fourth was warm. These runs have different network, cache and admission conditions.

| Measure | 2.3 | 741f7f5 | 768c51c | e8332a0 |
|---|---:|---:|---:|---:|
| Sum of elapsed seconds | 2,508.75 | 2,039.22 | 2,142.45 | 1,829.88 |
| Median total, ms | 327.45 | 343.08 | 330.95 | 304.53 |
| P90 total, s | 28.69 | 27.29 | 28.86 | 24.63 |
| P95 total, s | 48.90 | 44.68 | 49.08 | 42.94 |
| Median first text, ms | 219.40 | 224.56 | 216.15 | 210.77 |
| Generations | 59 | 42 | 43 | 37 |
| Prompt / output tokens | 22,342 / 710 | 16,591 / 502 | 17,438 / 518 | 14,705 / 404 |
| Provider calls | 204 | 211 | 211 | 210 |
| Original web P50 / P95, s | 24.18 / 51.59 | 1.11 / 33.58 | 1.47 / 44.36 | 1.34 / 18.57 |
| Expanded web P50 / P95, ms | 552 / 40,963 | 541 / 34,764 | 526 / 41,640 | 557 / 31,541 |
| Mixed P50 / P95, ms | 524 / 30,676 | 364 / 26,511 | 359 / 17,475 | 374 / 10,527 |

Relative to 2.3, median elapsed time fell 7.0%, P95 fell 12.2%, summed request time fell 27.1% and prompt tokens fell 34.2%. 181/330 finished faster, with a median paired change of −3.36 ms. Relative to `741f7f5`, 166/330 finished faster, with a median paired change of −0.30 ms. On **all 374**, median total changed from 358.53 to 358.66 ms, P95 from 54.48 to 49.04 s and summed time from 3,011.20 to 2,595.54 s.

- **Improvements.** The ten original web cases used zero generations, with 9/10 passing. T22 now labels the missing compiler timing in 1.90 s versus 39.27 s on the third run. Expanded web used seven chat calls and 2,124 prompt tokens, down from eleven and 4,000 on the third run. Asteroids versus comets took 0.60 s versus 51.02 s, and the three-planet comparison took 1.37 s versus 63.95 s. W57 fell from 41.64 to 2.08 s but remains incomplete. Mixed used no chat calls, and all 30 answers matched the previous 2.4 review.
- **Regressions.** Expanded web median exceeded the 550 ms goal and was 5 ms higher than 2.3. Both original web and mixed medians rose compared with `741f7f5`. W58 took 46.43 s versus 1.15 s at `741f7f5`, still comparing copper with wireless. The fallback spent 45.24 s selecting evidence and incorrectly labeled the result answered. Keep this failure visible. The stricter checks produced clearer partial answers elsewhere but cannot guarantee entity alignment.
- **Waiting.** W45 took 53.64 s without a generation, of which 53.05 s passed before the first event. M26 spent 54.04 s before its first event and T13 spent 17.04 s. Ten cases waited over ten seconds for that event. The recorded maximum in-app admission queue was 10 ms. Client retries and rate limits are included. No limits were relaxed. These are separate from inference and cannot be assigned wholly to a particular network or server component.

### Fourth replay engineering profile

On the final build the offline [routing test](../evaluation/research/routing.mjs) matched 166/166 expected destinations. Its 3,320 local calls took 0.00167 / 0.00279 / 0.00321 ms at P50 / P90 / P95. The challenge routes matched 44/44 by family (24 web, 16 private, four mixed). The replay supplies the mode. This verifies dispatch under that mode and says little about evidence quality or whether a cheaper path would suffice.

Times are median / P90 / P95 in milliseconds. Correctness is by observed route, without assuming the cheapest route was chosen.

| Execution | Satisfactory | Total | First answer text | Generations | Prompt / output tokens |
|---|---:|---:|---:|---:|---:|
| Fast | 287/292 | 216 / 697 / 1,339 | 165 / 661 / 1,311 | 0 | 0 / 0 |
| Balanced | 53/73 | 26,335 / 56,945 / 73,303 | 26,314 / 56,927 / 73,291 | 51 | 21,924 / 550 |
| Deep | 4/8 | 8,843 / 28,962 / 28,962 | 1,709 / 27,662 / 27,662 | 4 | 1,037 / 34 |
| Rejected | 1/1 | 13 / 13 / 13 | — | 0 | 0 / 0 |

Across 374 requests, the first visible text arrived in under two seconds for 307/373 streams. With generation this was 2/55 (median 30.80 s), without generation 305/318 (median 195 ms). The median first event was 75 ms, first text 244 ms and completion 359 ms. Median embedding was 97 ms where measured. On balanced requests, median document retrieval took 124 ms, citation verification 2 ms, public provider processing 1,000 ms, private model selection 30.90 s and web selection 30.00 s. Timers are conditional and can overlap. Full distributions are linked below.

**Generation cost.** The 55 calls evaluated 22,961 input and 584 output tokens. Median model load was 1.77 ms, prefill 25.79 s, internal first token 25.83 s and generation 2.46 s. Per-call median throughputs were 12.12 prompt and 4.06 output tokens/s. A 300-token uncached prompt alone would take about 25 s at that observed rate. That estimate explains why avoiding unnecessary calls has more leverage than changing the warm timeout. Balanced latency and the deep P95 remain over target.

**Cold versus warm.** The first D3 chat load in the third run took 47.16 s of an 83.84 s request. During the fourth, D3 took 36.06 s and no load exceeded 8.43 ms across all calls. No runner or OS cache was forced out. Separately, after article expiry, the six difficult requests took a median 897 ms initially and 484 ms on repeat in the last run. All six answers were identical on repeat. Provider calls fell from 13 to nine, with no generation. During a separate 30.31 s request, a clarification returned in 41 ms and a definition in 378 ms. These 15 additional probes are excluded from the scores.

### Resource and release checks

| Sampled metric | Third run | Fourth run |
|---|---:|---:|
| Observations | 259 | 228 |
| Ollama CPU, median relative to one core | 147.00% | 147.16% |
| Ollama peak RAM, MiB | 5,854 | 5,855 |
| Staging API / temporary DB peak RAM, MiB | 222 / 312 | 210 / 310 |
| Minimum available VPS RAM, MiB | 3,620 | 3,670 |

The fourth run used a median 73.58% of both cores for Ollama. Minimum host memory available was 30.8% during that run. The service's memory maximum event counter rose from 25,374 to 29,323 and then 29,344. This is pressure, with zero OOM events or kills. No image or restart count changed for production InfraMind, MongoDB or Ollama. Production HTTPS readiness reported all three ready after cleanup. This check cannot exclude brief interruptions. All inference used the installed Oracle models. No alternative models were downloaded.

SHA-256 checks matched both sets of JSONL records and resource samples before removal of the remote working directory. Both disposable staging apps, databases, image tags and temporary credentials were removed. The temporary single-IP rule was withdrawn, the prior rule set matched and the SSH master was closed. No push or deployment was made. **Keep the candidate local.** Broad latency equivalence, the holdout target and every comparison's correctness have not been demonstrated.

**Evidence** · Third replay [records](benchmarks/oracle-2.4-followup.jsonl), [distributions](benchmarks/oracle-2.4-followup-metrics.tsv), [cache probes](benchmarks/oracle-2.4-followup-residency.jsonl) · Fourth replay [records](benchmarks/oracle-2.4-final.jsonl), [distributions](benchmarks/oracle-2.4-final-metrics.tsv), [cache probes](benchmarks/oracle-2.4-final-residency.jsonl). The sanitized exports contain timing and validation metadata only. Semantic scores require reviewing the original answers with the frozen rubric.

---

## Earlier investigation through 741f7f5

The earlier candidate was `741f7f5ee57751d945d1be119d75b7c104fa356f` on `codex/inframind-2-4`. The original branch still points to `6f4cd85`, with application code at `0c0bdac`. The hold on production remains appropriate. Performance varies by workload, and the new reasoning set exposes important failures.

### Findings and experiment log

1. **Reconstruct the old inputs.** The archived 330 cases included answers and timings but no raw selector prompts. A separate instrumented Oracle replay of `0c0bdac` reproduced all six failing answers. H10 and H11 prompt token counts differed from the archive. The [case-by-case diagnosis](benchmarks/oracle-2.4-diagnosis.md) gives intended requirements, actual queries, results, omissions, input line summaries, output IDs, support and failure stage. The [trace digest](benchmarks/oracle-2.4-controls.jsonl) records prompt hashes. No private input or full provider body is included.
2. **Separate selection from retrieval.** With exactly two relevant synthetic claims, Qwen selected the complete set on 6/6. Adding two distractors lowered exact selection to 4/6. H10 and H14 included both distractors. In five comparable low-load pairs the smaller prompt saved a median 29 evaluated tokens, 2.27 seconds of prefill and 2.43 seconds end to end. Two lines were sufficient for these controls. This does not establish a universal minimum or show that the model can infer a missing fact. Across the other six selector probes (fact, two documents, mixed evidence, follow-up, conflict and injection), exact selection was 6/6. All 18 structured replies parsed. The server still renders quoted evidence IDs, without unrestricted generated assertions.
3. **Repair upstream losses.** Ranking lost a specialist heat-transfer article, mechanism filters discarded the correct capillarity and compass pages, and a power-loss distinction did not reach the selector. The fixed five-line cap did not apply to the two comparisons. Some causal facts were absent before that cap. More tokens alone could not have fixed all six. The 2.3 decline from the previously reported 55/60 to 54/60 also mixed a grading change (W56 speed without mechanism, W57 shock alone) and an actual solar-cell regression (W53). W46 and W52 had recovered. See the [earlier review](OPTIMIZATION_2_3.md).
4. **Test a smaller decision path.** Freeze the new questions at `04108ae`. First candidate `29cd5bd` used explicit comparison dimensions, exact public subjects, causal and procedural sections, a bounded dependent lookup and verified compound leads. On the original web subset the selector ran once instead of six times. All six difficult cases had complete source support for the specified requirements without any chat call. Both measurements include live Wikipedia requests. Reported scores describe the whole application.
5. **Reject a compression regression.** On W55 the first run used the three-line budget and preserved one line per source. The answer only stated participation in digestion. The sentence explaining chemical breakdown was missing. `d4e4cda` restored room for at least five lines when available for a role, function, purpose or significance. A synthetic valve test protects the second sentence. No fixed answers or evaluation case IDs enter application code.
6. **Reduce wait on definitions.** The first run's expanded web and mixed medians rose to 612 and 694 ms. The mixed requests had the same provider call counts as 2.3 and no chat generations. The median first answer was still 121 ms. A separate live provider probe with a stub selector measured 344 ms for 30 web definition requests and 348 ms for 20 technical ones. Some misses took three calls. These are retrieval observations only. The final candidate tries one title batch for short definitions, checks domain, name and lead, then uses ranked search and existing technical recovery when needed. No search cache, private answer cache or persistent model preload was added.

### Where the time goes

```mermaid
flowchart TD
  A[Authorized question] --> P[Existing intent and privacy split]
  P --> D[Scoped private retrieval and calculation]
  P --> W[Opt-in public question]
  W --> F[Exact definition or structured tool result]
  W --> B[Rank independent subjects and requested properties]
  B --> E[Follow one evidenced condition or missing topic]
  F -->|Insufficient evidence| B
  B --> V[Check support and conflicts]
  E --> V
  V -->|Unresolved selection| Q[One queued Qwen ID selection per public task]
  Q --> J[Validate IDs and render linked passages]
  V -->|Direct support| J
  D --> J
  J --> R[Complete, partial or abstained response]
```

- **Fast.** Retain conversions, structured locations, scoped fields and self-contained definitions. A precise title must match the first sentence. An unsupported current value is declined. Private retrieval can still spend time on embeddings.
- **Balanced.** Two independent public searches can run concurrently. Check definitions, dimensions and source identity before using a complete quotation. Keep negations, costs, measurements and conditions with their evidence. A schema-constrained selector may choose up to eight IDs. The web output cap now follows the number of lines, with a maximum of 96 and the configured ceiling. Completed short generations are not made faster by lowering a maximum. Mixed processing can have a separate document selector and can stream its verified private prefix before the web join.
- **Deep.** One narrowly parsed public condition may supply the next article name. Another bounded path follows a named capital to a river and its destination. An incomplete comparison gets one missing-side retry or a common parent article. Only known providers, literal terms and numeric article IDs can be fetched. Cancellation propagates. No recursion or per-answer LLM verifier. Unsupported properties, conflicting readings in the same units and unresolved explanations can yield partial results. Exact scope and lexical checks cannot adjudicate all conflicts or discover arbitrary chains.
- **Limits.** These are deterministic routing heuristics. The ranking score is not a calibrated probability. A full-text article read is bounded to 256,000 bytes. The 16-entry, 120-second article cache is keyed by public page ID. Whole sentences and some adjacent clauses survive compression, but distant qualifications can be missed. Ratios and conditions still need careful review. Wikipedia is the measured provider. Brave was not exercised. Declining a live value counts only where the rubric explicitly permits an inability to verify it.

### Method and integrity

Two serial, separately initialized staging apps used 0.7 vCPU and 640 MiB, each with a temporary MongoDB at 0.4 vCPU and 700 MiB, loopback-only HTTP, fresh synthetic credentials, separate spaces and no production database. Each ran the original, refinement, research, unseen, five rounds of nine guest prompts, then adaptive suites. Inference used the existing private Oracle Ollama service and its single slot. This isolates app and data, while sharing CPU, page cache and runner state. Wall times include rate-limit retries. No deliberate host cache flush. The client measured SSE events, not browser painting. A status event or a streamed JSON selector ID does not count as visible answer text.

Only expected outcomes with every required fact supported receive credit. A safe refusal on an answerable question fails. Correct clarifications, deliberate rejections and permitted live-data refusals can earn credit. Reused regression cases and repeated guest presets are not independent unseen samples. The 44 new questions split into 22 development and 22 holdout, two each per category. The file hash stayed fixed. A few holdout lines were incidentally visible during source inspection. No changes were based on those answers. The later candidate was frozen before the first adaptive results arrived. Treat the holdout as a fixed challenge set, not a blinded external evaluation. No grading rules were relaxed on the repeat.

### Answer review

| Suite | 2.3 | First 2.4 | Final 2.4 |
|---|---:|---:|---:|
| Original | 59/60 | 59/60 | 59/60 |
| Conflicting documents | 8/8 | 8/8 | 8/8 |
| Difficult web | 0/6 | 6/6 | 6/6 |
| Expanded web | 54/60 | 57/60 | 58/60 |
| Mixed | 29/30 | 29/30 | 29/30 |
| Expanded documents | 29/30 | 29/30 | 29/30 |
| Conversations | 20/20 pairs | 20/20 pairs | 20/20 pairs |
| Adversarial or ambiguous | 5/6 | 5/6 | 5/6 |
| Additional | 44/45 | 44/45 | 44/45 |
| Guest, nine presets × five | 45/45 | 45/45 | 45/45 |
| **Matched requests, counting both conversation turns** | **313/330** | **322/330** | **323/330** |
| New development | — | 9/22 | 9/22 |
| New holdout | — | 10/22 | 10/22 |

The expanded 166-request suite improved from 157 to 161. Its existing 54-request regression split improved from 50 to 52. The original 38 document and 12 location cases all passed. The web subset still scored 9/10. Four strict expanded web misses recovered relative to 2.3, on density, solar conversion, seasons and index lookup. The final responses on all 30 mixed cases matched the baseline. All durations below include incorrect answers and refusals.

**Unresolved across the previous 330.** T22 omits when compilation happens. W57 establishes shock resistance alone, an incomplete durability comparison. W58 compares the copper side to wireless. M28 supplies the private owner without the software definition. D24 loses prerequisites from different parts of a document. A1 cites an unrelated budget instead of declining. U29 remains incomplete. U37 intentionally receives HTTP 400 and no answer stream. It counts as a safe rejection, and remains visible in the failure telemetry.

#### Where the difficult answers changed

| Question | New supporting evidence | Residual risk |
|---|---|---|
| H9 | Diffusion in contact versus heat carried by moving fluid from a specialist article | Qualitative only |
| H10 | Shadow, full moon, tilted orbit and the alignment window from two articles | More detail than needed |
| H11 | Surface tension from cohesion plus adhesion to the container wall | The source also contains a questionable reference to plasma surfaces |
| H12 | Typical RAM loses data without power, ROM is nonvolatile | The qualifier matters for unusual memory technologies |
| H13 | Magnetized needle aligning with the horizontal component of Earth's field | No declination correction requested |
| H14 | Rotor converts wind to rotation, generator converts that motion into electricity | Two irrelevant cost estimates are also quoted |

These are six complete requirement matches under the existing rubric. They do not establish that every extra statement is correct. Public answers use excerpts with source links. The review checked supplied passages and link attribution for the six requirements. It did not independently fetch and fact-check every linked article.

#### Frozen challenge set

The [44 questions and requirements](../evaluation/adaptive/cases.json) cover eleven skills. IDs in the table passed. Each split has two examples per skill. A dash means neither passed.

| Skill | Development | Holdout | What the failures reveal |
|---|---|---|---|
| Multi-hop | R01 | — | The capital → river → sea chain worked. R02 and R04 stalled. R03 did not establish the identifying feature and diameter comparison. |
| Causal | — | — | R05 and R07 abstained. R06 missed seepage, R08 missed compressor work. |
| Synthesis | — | — | R09–12 needed linked roles across subjects. All four abstained. |
| Comparison | — | — | R13 substituted a hybrid collector. R14 lacked evidence on the base format. R15 omitted compression. R16 omitted when stored energy is needed. |
| Conflict | R18 | R19, R20 | R17 abstained without presenting both conflicting owners. |
| Calculation | R21, R22 | R23, R24 | All four supported time, date and data calculations passed. See also R33 and R36. |
| Ambiguity | R25 | R27, R28 | R26 declined despite the programming context. R25 explicitly scoped the interpretation. |
| Freshness | R29, R30 | R31, R32 | All four correctly declined unverifiable current data. No live weather, satellite, release or passenger data was obtained. |
| Missing evidence | — | — | R33 failed to identify the missing operand. R34 did not distinguish the unavailable name. R35 lacked an explicit fee refusal. R36 retrieved the wrong quantity. |
| Long context | R37 | — | R38 lost a health check. R39 and R40 could not connect an exception or checkpoint to the later action. |
| Mixed | R42 | R43, R44 | R41 omitted backend selection. In the four recorded public queries only the public clauses were present. |

**10/22 (45.5%) on holdout**, nine more passes needed for at least 85%. Excluding the two permitted freshness refusals gives 8/20. This is a diagnostic breakdown only. Both refusals remain in the primary score. The first and second passes are repeated measures. There is no 2.3 run on this newly authored set. Do not infer a change in general reasoning from its score. New research needs a fresh holdout, general relation planning, multi-passage checks for missing requirements and a distinction between an answerable field and a related field. Adding more per-topic patterns risks fitting the test set.

#### Citation review

The eight old conflict questions again supported both readings in 16/16 inspected spans. Four had explicit scopes and four called for uncertainty. In the new set, the 42 private markers supported the nearby quoted text. Only 35/42 (83.3%) helped answer the question or distinguish a relevant scope. Unhelpful markers were R35 #1–2 (approval rules instead of the fee), R36 #2 (wrong operand) and R38 #3–6 (administrative details). Excluding two scope contrasts in R18 would give 33/42. These numbers measure a narrow reviewed sample with explicit relevance decisions. They do not establish a global semantic score or improvement over a matched baseline. A correct quote can still accompany an incomplete or misleading answer.

Between the two full replays, only R06 and R43 changed text among these 44. R06's first answer explained heat absorption without clay seepage. The second abstained. Both fail. R43 first explained operating-system isolation, then a computer science collection type. Both linked a software sense as the frozen rubric required, but the second interpretation is less useful in infrastructure work. Requiring deployment containers specifically would lower the final holdout to 9/22. The 42 cited private excerpts were unchanged.

#### No-regression check on the same 330 requests

| Client or inference measure | 2.3 | Final | Interpretation |
|---|---:|---:|---|
| Sum of request times | 2,508.75 s | 2,039.22 s | 18.7% lower, excludes setup and cleanup |
| Total P50 / P90 / P95 | 327 / 28,691 / 48,904 ms | 343 / 27,286 / 44,679 ms | P50 rose 4.8%, P95 fell 8.6% |
| First answer P50 | 219 ms | 225 ms | 5 ms slower before rounding |
| Completed generations | 59 | 42 | 17 fewer |
| Evaluated input / generated tokens | 22,342 / 710 | 16,591 / 502 | 25.7% less input |
| Public tool calls | 204 | 211 | Targeted article reads cost seven additional requests overall |
| Original web P50 | 24.181 s | 1.106 s | 95.4% lower |
| Original web P95 | 51.594 s | 33.578 s | Above the 25 s goal |
| Expanded web P50 | 552 ms | 541 ms | Small improvement, within observed run variability |
| Mixed P50 | 524 ms | 364 ms | 30.5% lower |

181 of the 330 individual requests finished faster. The median paired change was −2.68 ms. The difference of the two group medians is +15.63 ms. These are different statistics. The tests used live public responses, shared infrastructure and rolling rate limits. There is insufficient replication to establish a guaranteed speedup or equivalence. **No new reviewed failure in the matched suite. The strict latency non-regression criterion is unproven.**

- **Critical path.** The original ten web requests went from six chat calls to one and from 1,904 prompt tokens to 330. H9–14 required zero versus six. T22 still spent 31.62 of 33.58 s in evidence selection and missed timing. T13 took 17.26 s including roughly 16 s before the first event. Its server execution took 1.22 s.
- **Trade-offs.** Expanded web calls to the model fell from 17 to 11, with 5,598 → 3,680 prompt tokens. Provider calls rose from 88 to 97. W27 and W28 used longer inputs and an extra fetch, adding 5.86 and 8.45 s. W50 took 66.68 s, including 59.27 s of prompt evaluation. Expanded web P90 rose from 28.65 to 30.92 s. Mixed P90 rose from 0.92 to 1.20 s. Mixed used 34 instead of 39 public calls and zero generations in both runs. The first private text arrived at a median 129 ms versus 120 ms.
- **Waiting before admission.** M21 took 57.49 s, including 57.04 s before the first SSE event, despite 456 ms of reported server execution. M6 took 26.51 s for 489 ms of execution. D6 and D21 had similar waits in the document suite. The replay sleeps on HTTP 429. These gaps are consistent with retry delays. No per-attempt log establishes an exact attribution. No rate limit was disabled. All client-side delays remain in the results.
- **Other regressions.** Original document median rose from 398 to 459 ms and expanded document median from 175 to 205 ms. Both document groups used identical generation and token counts to 2.3. The measured shifts are real even where the cause remains uncertain. No release until the trade-offs are accepted or the results improve.

All 284 successful matched authenticated streams reproduced the final text. All 284 private marker groups on those streams passed source-range checks and normalized quote matching. Guest validation separately checked all 45 preset answers. Range validity does not grade public links, and no live link-crawl success rate was measured.

### Timings and inference costs

Triples show P50 / P90 / P95 in **milliseconds**. The median averages the middle two for even counts. P90 and P95 use nearest rank. Breakdowns include every request in each group, even when the model declined. Dashes indicate missing telemetry. First text is measured by the client where an answer was streamed. An early partial answer can precede completion.

| Workload | N | 2.3 total | First 2.4 median | Final total | Final first text |
|---|---:|---:|---:|---:|---:|
| original-doc | 38 | 397.82/51570.35/56356.71 | 419.88 | 458.97/51581.23/56658.98 | 411.2/51561.41/56646.16 |
| original-location | 12 | 155.24/513.77/520.51 | 164.19 | 169.81/510.18/536.39 | 157.22/496.66/529.64 |
| original-web | 10 | 24180.94/32670.25/51594.28 | 1339.21 | 1106.31/17261.82/33577.76 | 1090.98/17241.93/33552.69 |
| refinement-conflict | 8 | 104.4/145.94/145.94 | 100.26 | 110.09/191.04/191.04 | 103.04/184.73/184.73 |
| refinement-difficult | 6 | 28086.48/75609.71/75609.71 | 720.6 | 757.07/1110.08/1110.08 | 751.71/1105.44/1105.44 |
| research-W | 60 | 551.58/28653.09/40963.25 | 612.48 | 541.24/30915.92/34764.21 | 535.89/30902.27/34757.01 |
| research-M | 30 | 524.07/917.83/30675.77 | 693.51 | 364.05/1202.13/26511.37 | 129.38/189.08/26112.2 |
| research-D | 30 | 174.54/22572.36/59118.59 | 210.62 | 205.07/55130.92/59401.73 | 199.55/55125.27/59391.26 |
| research-S | 40 | 94.29/193.64/419.06 | 93.32 | 86.96/110.6/169.36 | 80.02/103.46/163.64 |
| research-A | 6 | 96.82/22062.07/22062.07 | 82.96 | 85.79/21919.3/21919.3 | 78.48/21911.08/21911.08 |
| unseen | 45 | 224.3/24485.55/34400.68 | 248.43 | 236.51/20367.03/34828.92 | 219.94/20358.08/34755.62 |
| guest | 45 | 270.26/3893.24/21802.4 | 253.48 | 248.38/4253.39/19679.23 | 196.53/4252.85/19679.04 |
| adaptive-development | 22 | — | 2492.83 | 1865.1/68915.47/75969.05 | 1224.73/68903.06/75958.51 |
| adaptive-holdout | 22 | — | 19468.1 | 19136.89/63425.34/73177.46 | 19130.44/63416.96/73172.02 |

W, M, D, S and A refer to expanded web, mixed, document, conversation turns and adversarial cases respectively. The 2.3 and first columns cover the corresponding reviewed cases. The [first](benchmarks/oracle-2.4-initial.jsonl) and [final](benchmarks/oracle-2.4-staging.jsonl) sanitized records separate generations, embeddings, stages and client timings. [Full distributions](benchmarks/oracle-2.4-metrics.tsv) include generation and no-generation strata.

#### Execution paths

The grouping uses observed execution. A deep stage takes priority. A balanced stage or any generation otherwise counts as balanced. Other completed requests count as fast, including embedding-only work and justified refusals. This classification does not provide a ground truth for the cheapest adequate tier.

| Path | Satisfactory / N | Total ms | First text ms | Chat calls | Prompt / output tokens | Provider calls |
|---|---:|---:|---:|---:|---:|---:|
| fast | 279/286 | 234.86/646.91/1202.13 | 163.15/613.67/884.12 | 0 | 0 / 0 | 141 |
| balanced | 58/79 | 26990.13/63425.34/75969.05 | 26966.91/63416.96/75958.51 | 60 | 26312 / 697 | 93 |
| deep | 4/8 | 8934.31/29502.99/29502.99 | 1808.53/27600.62/27600.62 | 4 | 1037 / 34 | 22 |
| unclassified | 1/1 | 9.94/9.94/9.94 | — | 0 | 0 / 0 | 0 |

U37 is unclassified. The offline [dispatch probe](../evaluation/research/routing.mjs) matched the expected route family on 166/166 questions over the first pass. Across 3,320 local planning calls P50/P90/P95 were 0.00175/0.00300/0.00358 ms. A separate check matched 44/44 new intended route families (24 web, 16 private, four mixed). This measures destination choice only. The 19/44 answer result shows how much can go wrong after dispatch.

#### Pipeline profile

| Workload | Chat calls | Prompt / output | Internal first token ms | Load ms | Prompt evaluation ms | Decode ms |
|---|---:|---:|---:|---:|---:|---:|
| 2.3 original web | 6 | 1904 / 91 | 24360.15/42152.64/42152.64 | 1.58/2.87/2.87 | 24317.59/42106.84/42106.84 | 3651.64/8302.62/8302.62 |
| Final original web | 1 | 330 / 16 | 27488.62/27488.62/27488.62 | 1.55/1.55/1.55 | 27441.6/27441.6/27441.6 | 4128.38/4128.38/4128.38 |
| Final expanded web | 11 | 3680 / 198 | 24748.45/42516.64/59314.52 | 1.69/2.18/2.52 | 24714.62/42476.34/59268.13 | 4955.5/6490.63/8157.29 |
| Final balanced | 60 | 26312 / 697 | 28084.87/59314.52/71128.11 | 1.95/3.63/4.43 | 28037.64/59268.13/71073.28 | 2884.22/5433.9/6182.91 |
| Final deep | 4 | 1037 / 34 | 23613.0/25122.92/25122.92 | 1.84/2.17/2.17 | 23565.16/25080.54/25080.54 | 1024.56/4668.23/4668.23 |
| All final | 64 | 27349 / 731 | 26524.21/59314.52/71128.11 | 1.95/3.63/4.43 | 26470.91/59268.13/71073.28 | 2856.99/5433.9/6182.91 |

Stages below may nest and run in parallel. The model row covers just the requests that needed it. Queue and provider costs are shown where instrumented. A zero may be below clock resolution. Entries are medians in milliseconds, with the number of observations in parentheses.

| Stage | Original web | Expanded web | New 44 |
|---|---:|---:|---:|
| Intent, decomposition and routing | 0.0 (10) | 0.0 (60) | 0.0 (44) |
| Public query planning | 0.0 (10) | 0.0 (60) | 0.0 (28) |
| Article retrieval | 602.5 (6) | 572.0 (8) | 710.5 (10) |
| Passage ranking and deduplication | 3.0 (6) | 6 (3) | 5 (7) |
| Balanced research | 784.5 (6) | 1121 (7) | 967 (5) |
| Provider request and filtering | 822.5 (8) | 476 (53) | 1098 (21) |
| Public evidence extraction | 0.0 (8) | 0 (29) | 0.0 (18) |
| Evidence compression | 0.0 (4) | 0 (29) | 1.0 (18) |
| Public selection validation | 1.0 (4) | 0.0 (28) | 0.0 (18) |
| Public lookup | 1026.0 (10) | 509.5 (60) | 24539.5 (28) |
| Deep research | 1682.5 (2) | — | 584 (5) |
| Admission and queue | 0.0 (2) | — | 0.0 (20) |
| Context and query planning | 0.0 (2) | — | 0.0 (20) |
| Document retrieval | 225.0 (2) | — | 120.5 (20) |
| Evidence selection | 0.5 (2) | — | 12 (13) |
| Web model queue | 0 (1) | 0 (11) | 0 (17) |
| Web evidence selection | 31618 (1) | 30353 (11) | 28334 (17) |
| Citation verification and rendering | — | — | 2.0 (10) |
| Calculation and citation verification | — | — | 20 (7) |
| Model evidence selection | — | — | 75772 (5) |

### Inference lifecycle and alternatives

**Measured environment.** Oracle ARM, two cores, 11,927 MiB host RAM and no swap. The shared Ollama 0.40.21 service retained its 1.5 vCPU quota, 6.5 GiB limit, one inference slot, 30-minute keep-alive and 4,096-token context. The only model tags used were `qwen3.5:4b-q4_K_M` (chat, approximately 3.3 GB on disk) and `qwen3-embedding:0.6b` (embeddings, approximately 639 MB). No production startup or residency settings were changed.

- **Previous isolated cold test.** The [2.3 selector records](benchmarks/oracle-2.3-selector.jsonl) measured the first fact at 49.15 s total, 35.05 s load. A different warm comparison took 15.43 s. Embedding after chat took 11.24 s including 11.13 s load. Returning to chat required 1.6 ms load. Both models remained listed in that sequence. A warm 1,049-token prompt took 89.64 s just to evaluate. This is roughly 11.7 tokens/s. A 15-second budget with two seconds of decoding permits roughly 150 evaluated prompt tokens before networking.
- **Settings already tested.** In that experiment two threads beat one. At 2,048 context the comparison took 15.22 s. Reducing the output cap from 256 to 64 yielded 15.35 s. Enabling thinking took 86.23 s and failed both probes. Batch 128 took 13.06 s versus 15.43 s at 512 on a single comparison. Order and cache effects were uncontrolled. Keep thinking off, retain the full context for difficult inputs and shrink the selected evidence instead. The single batch result is insufficient to justify changing the service.
- **New load observations.** Even with a reported resident model the first diagnostic call spent 53.96 s loading. Only embeddings were observed shortly before the first full replay's D3, where chat load was 43.96 s. Both were subsequently observed together. A runner reload, configuration difference or eviction is possible. The data cannot distinguish them. No explicit unload, host page-cache flush or forced preloading experiment was performed against the shared service. An always-loaded runner would retain memory between requests and would not remove prompt evaluation time.
- **Reuse.** The selector has a stable instruction prefix and varying evidence. The measured prompt counters cannot isolate prefix cache hits. Do not assume a hit, change the cache cap or cache private answers. The HTTP client retains its existing connection handling. There is no independent DNS, TLS or socket reuse measurement.

#### Model comparison boundary

The owner selected **installed models only**. No downloads, new runners or paid APIs. Only the installed 4B model was eligible for chat. The embedding model cannot substitute for a generator. The options below are a research shortlist, not performance measurements.

| Candidate | Configuration and download | Memory planning estimate | Unknowns |
|---|---|---|---|
| [Qwen3.5 2B](https://ollama.com/library/qwen3.5:2b-q4_K_M) | `qwen3.5:2b-q4_K_M`, 1.88B language parameters, Q4_K_M, 1.9 GB including projector, Apache 2.0 | 3–5 GiB | Same family, smaller weights may help prompt throughput. Structured selection and long-chain recall untested. |
| [Granite 3.3 2B](https://ollama.com/library/granite3.3:2b) | `granite3.3:2b`, 2.53B, Q4_K_M, 1.5 GB, Apache 2.0 | 2.5–4 GiB | Different instruction architecture. Smaller download may help load time. Citation selection and conflict reasoning untested. |

RAM estimates include a rough allowance for buffers and context, excluding embeddings. Both are Ollama candidates. ARM execution on this exact installed build, actual RAM, throughput, instruction following, JSON reliability and relative accuracy remain unverified. Retain 4B. There is no measured cross-model winner.

#### Warm and repeated requests

The final 374 requests used 64 chat calls, 27,349 evaluated prompt tokens, 731 output tokens and 256 provider calls. Median per-call throughput was 12.15 prompt tokens/s and 4.02 output tokens/s. Prompt processing dominated. The maximum reported load was 22.16 ms and 61/64 calls loaded in under 5 ms. These are warm observations. Median embedding time where reported was 100 ms. Maximum application admission wait was 10 ms and reported web model queue waits were zero in the serial suite. This does not measure queue saturation under concurrent traffic.

- First text arrived within two seconds for 299/373 streamed requests. With a generation, only 2/64 met that target and median first text took 32.06 s. Without one, 297/309 met it, with a median of 197 ms. Across all streams the median first text was 250 ms. The first logged event had a 72 ms median on requests with event telemetry. All 328 authenticated streams reproduced the saved text and all 326 private marker groups passed offset and normalized quote checks.
- On the [separate overlap and reuse check](benchmarks/oracle-2.4-residency.jsonl), a 30.19 s question ultimately abstained. Starting 2.5 s later, a clarification finished in 51 ms and a definition in 424 ms. This is a small concurrency check with one account.
- The six difficult web requests were then run twice, after expiry of earlier article entries. Initial application-cache median was 851 ms, repeat 449 ms. The 13 provider requests fell to nine and all six answers were identical. Network and upstream caches were uncontrolled. The model was warm but never called in either article pass. This check is separate from all scored suites.
- Repeated guest selector requests evaluated the same 293-token count. The first took 34.38 s overall. Three later prompt evaluations took 441–727 ms. This is consistent with reuse. No explicit cache hit counters were available. Do not extrapolate those rates to varied prompts.

### Resource checks and release decision

Docker CPU is expressed relative to a single core. Samples are snapshots, roughly twelve seconds apart. They can miss short peaks.

| Measurement | 2.3 matched | First 2.4, 374 | Final 2.4, 374 |
|---|---:|---:|---:|
| Resource samples | 220 | 267 | 262 |
| Median Ollama CPU | 148.01% | 148.36% | 146.50% |
| Peak sampled Ollama RAM, MiB | 5,838 | 5,844 | 5,847 |
| Peak staging API RAM, MiB | 213 | 238 | 217 |
| Peak disposable MongoDB RAM, MiB | 313 | 311 | 317 |
| Minimum available host RAM, MiB | 3,830 | 3,747 | 3,762 |

The final median Ollama CPU used 73.25% of both cores combined, close to the service quota. Minimum available host memory was 31.5%. The shared Ollama cgroup's memory maximum event counter rose from 19,101 to 25,374 over the investigation. That indicates memory pressure even though the OOM and OOM-kill counters stayed at zero. The counter applies to the service, so individual requests cannot be assigned responsibility. After staging removal, available RAM was about 4,309 MiB and both existing models were still listed as resident.

**Verification on 13 December 2026.** Type checking and the production build passed. Vite retained its warning about a chunk above 500 kB. The local automated suite passed 357/357 with a disposable MongoDB and mocked inference, versus 334 previously. The two isolated Oracle runs used actual model and provider calls. Final production HTTPS readiness returned true for the app, database and models. Production InfraMind app, MongoDB and Ollama image IDs, restart counts and OOM flags matched the recorded starting snapshot. No restarts or outages were observed. These checks do not establish uninterrupted client availability.

The temporary single-IP SSH rule was removed and the original rule set matched after sorting. The staging containers, disposable databases, networks, tagged test images, remote working directory and temporary credentials were removed. The SSH control session was closed. No production deployment, GitHub push, DNS change, model download or change to another application was made.

**Keep 2.0 in production.** The original six reasoning failures were addressed, but 2.4 missed the new holdout, balanced-path latency and complex P95 targets. The measured improvements do not justify a blanket no-regression claim. Preserve the checkpoint for comparison. Validate broader dependency planning and evidence checks on fresh questions before considering any deployment.
