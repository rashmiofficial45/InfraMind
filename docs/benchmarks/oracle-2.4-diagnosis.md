# Where the six difficult questions failed

The [2.3 run](../OPTIMIZATION_2_3.md) scored **0/6** on [H9–H14](../../evaluation/refinement/cases.json). Replaying the original selection path on Oracle reproduced all six final answer strings exactly. The original run saved rendered answers and metrics only. The query, prompt and output details below come from the instrumented replay. Public pages can change. H10 and H11 even had different evaluated token counts. The traces captured up to 2,000 characters per provider hit plus the complete request messages to Ollama.

## Replay evidence

At `0c0bdac`, the application asked Qwen to select up to eight sentence IDs as JSON. It rendered excerpts and links itself. The table lists one-based IDs in the model's output before any rendering filters. Hashes cover the UTF-8 bytes of `JSON.stringify(messages)` in the request, excluding the schema, options and HTTP envelope. The [numeric record](oracle-2.4-controls.jsonl) retains full hashes and timings without storing article bodies.

| ID | Original seconds | Original → replay prompt tokens | Replay SHA-256 prefix | Selected IDs | Replay outcome and sources linked |
|---|---:|---:|---|---|---|
| H9 | 75.61 | 793 → 793 | `02e201779e80` | 1, 2, 5, 10, 12, 14, 15, 17 | Partial · Thermal conduction, Convection |
| H10 | 18.41 | 181 → 225 | `c619885307ba` | none | Abstained · none |
| H11 | 20.85 | 216 → 220 | `375ae5091425` | none | Abstained · none |
| H12 | 38.73 | 405 → 405 | `2e7006c8c07c` | 4–8 | Partial · Read-only memory |
| H13 | 28.32 | 287 → 287 | `347790c85d7c` | 1, 4 | Answered · North magnetic pole |
| H14 | 27.86 | 313 → 313 | `562b9d2492fb` | none | Abstained · none |

### H9 · Conduction and convection

**Ranking and selection.** The two searches split the entities but omitted the shared property. `conduction` returned Conductor, Thermal conduction and Valence and conduction bands. `convection` returned Convection, Convection oven and Convection (heat transfer). The two-hit limit per side excluded the specialist article that directly connected fluid motion and heat transport. The selector saw thermal diffusion (1–5), semiconductor bands (6–9), fluid movement (10–14) and ovens (15–19). It skipped the heat-transfer reference in 11. Only the first selected source per side survived rendering, so oven lines 15 and 17 disappeared. The remaining quotes support diffusion and buoyancy but fail to explain heat carriage. The coverage check correctly flagged the gap.

### H10 · Monthly lunar eclipses

**Planning and retrieval.** `Why do lunar eclipses not happen every month` returned Eclipse, Eclipse cycle and Solar eclipse. The full-page request used Solar eclipse (5024887). The selector saw solar eclipse seasons and new-moon geometry (1–2) and interval terminology (3–4). The question required full-moon alignment with Earth's shadow plus the effect of orbital inclination. Those requirements were never separated. Fewer than five candidates survived, so the final compression cap did nothing. Abstention avoided a wrong-phase explanation.

### H11 · Capillary action

**Evidence filtering.** `How does capillary action work` returned Capillary, Capillary pressure and Theranos. The first article expansion targeted a blood vessel (56512). A second search for `capillary action` found Capillary, Capillary action and Meniscus (liquid). The exact article contained both cohesion and wall adhesion. The cause filter required causal wording and query overlap in the same sentence. The useful explanation failed that gate. The model received pressure (1, 3) and blood vessels (2). This loss preceded the five-line cap. No link or mechanism was returned.

### H12 · RAM and ROM retention

**Property verification.** Parallel searches for `RAM` and `ROM` returned Ram, Random-access memory, Ram Deo Ram, Rom, Read-only memory and CD-ROM. Correct article identities survived. The loose dimension check could match “data” alone and skip further retrieval. RAM lines 1–3 addressed read/write access and construction. ROM lines 4–8 mentioned nonvolatility, modification and applications. No RAM line established typical volatile memory behavior after power loss. The one-sided selection and ROM link left the comparison partial. Comparison prompts bypassed the five-line cap.

### H13 · Compass alignment

**Recovery and verification.** `Why does a compass needle point north` found Compass rose, North magnetic pole and Arago's rotations. The first expansion was a map symbol (316410). The retry `compass needle point north` found Compass, Compass rose and History of the compass. A magnetized needle pivoting toward magnetic north appeared in Compass but missed the causal phrase filter. The model saw polar geometry (1, 4), map symbols (2–3) and a rotating disk (5). The compression pass omitted pole polarity and drift, neither sufficient for ordinary field alignment. The cited article supports a vertical field at the pole. The verifier accepted that special case as an explanation of normal horizontal orientation. This was the clearest false positive.

### H14 · Wind power

**Decomposition and compression.** `How do wind turbines generate electricity` found Darrieus wind turbine, Wind power in the United Kingdom and Wind turbine. The expansion followed the subtype (262621). A blade-and-shaft description lost out to literal query overlap. The five selected inputs were a turbine subtype (1), global deployment and benefits (2–3) and UK statistics (4–5). Reconstructing the ranking from the leads also shows a generic energy-conversion definition outside the final five. Neither that definition nor the mechanical fragment explains how rotation induces electrical output. There was no generator-specific follow-up. Abstention was appropriate given the prompt.

The comparisons did not pass through the single-topic compressor. H10 and H11 had fewer than five lines. H13 and H14 lost context, but simply raising the cap would not have supplied both missing mechanisms. The 1,904-token total reported for 2.3 covers the original ten web tasks, a different workload. All six diagnostics generated parseable line IDs. No Markdown failure explains these misses.

## Selection with supplied evidence

The [control harness](../../evaluation/diagnostic/control.mjs) bypassed search and rendering. Each question received both two manually supplied facts and a wider set containing the same facts plus two adjacent distractors. The first condition alternated by question. Each prompt used the pinned 2.3 selector instructions and line schema, Qwen 3.5 4B Q4_K_M, 4,096 context, two threads, 96 output tokens maximum, temperature zero, thinking disabled and a 30-minute keep-alive. These test fixtures are excluded from application decisions.

| Condition | Exact sets | Relevant / selected IDs | Median input tokens | Median prefill / decode, s | Total P50 / P90 / P95, s | First model token P50, s |
|---|---:|---:|---:|---:|---:|---:|
| Two required lines | 6/6 | 12/12 | 130 | 11.05 / 2.34 | 13.55 / 14.33 / 14.33 | 11.10 |
| Four lines | 4/6 | 12/16 | 158.5 | 13.29 / 3.02 | 16.89 / 70.18 / 70.18 | 13.43 |
| Four lines, low-load samples | 3/5 | 10/14 | 158 | 13.33 / 3.07 | 16.45 / 18.33 / 18.33 | 13.38 |
| Twelve paired trials | 10/12 | 24/28 | 148 | 12.35 / 2.47 | 14.75 / 18.33 / 70.18 | 12.38 |
| Paired trials, low-load samples | 9/11 | 22/26 | 141 | 11.85 / 2.44 | 14.33 / 17.33 / 18.33 | 11.89 |
| Six separate capability probes | 6/6 | 7/7 | 131.5 | 11.18 / 1.59 | 12.87 / 14.60 / 14.60 | 11.22 |
| All controls | 16/18 | 31/35 | 134 | 11.33 / 2.34 | 13.98 / 18.33 / 70.18 | 11.41 |
| All low-load controls | 15/17 | 29/33 | 133 | 11.33 / 2.32 | 13.72 / 17.33 / 18.33 | 11.39 |

All 18 calls had a resident model reported before execution. The first H9 wide trial nevertheless recorded 53.96 s of Ollama load time, 13.25 s prompt evaluation and 2.96 s decoding. Residency alone does not prove a warm runner. The cause of that load event is unverified. Low-load rows exclude only this observation, with the remaining loads below 5 ms. The primary results retain it. Percentiles use median and nearest rank. TTFT measures internal selector JSON. Resource sampling across 88 paired readings showed median Ollama CPU of 149.30% of one core, sampled peak 5.653 GiB and minimum host available RAM 4,323 MiB.

On the five pairs with low load in both conditions, median within-question differences favored compact evidence by 29 prompt tokens, 2.27 s prefill and 2.43 s total. H10 and H14 selected all four lines in the wider condition. The six additional probes covered extraction, multi-document and mixed selection, a follow-up, refusing contradictory values and ignoring an injected instruction. All 18 outputs were valid and included every required ID. Across 2,531 input and 179 generated tokens, median per-call throughput was 11.89 and 4.26 tokens/s respectively. Precision against the synthetic ID key was 31/35 (88.6%). This measures selection only. The evidence shows Qwen can recover supplied facts and can also overselect distractors. Free-form synthesis and general web entailment remain untested by these controls.
