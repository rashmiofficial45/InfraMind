# 2.5 controlled evidence selection

This experiment bypasses retrieval and fixes the 2.4 web selector instructions and JSON schema. The application never imports these fixtures. All evidence is synthetic, including the paraphrased science and technology examples. The selector receives a question, labeled sources, numbered lines and optionally a plan. It never sees the grading key.

Four exposed questions cover a multi-hop comparison (R03), causal explanation (R06), joint mechanisms (R10) and per-entity properties (R14). Condition B includes every necessary fact plus one distractor. C preserves those statements and IDs, appends two distractors and adds a short reasoning plan. The two changes are bundled, so a difference cannot be assigned solely to context length. First exposure alternates by question. All conditions use a single serial chat call. Eight separate probes exercise document scope, private and public evidence, conflict, numerical inputs, instruction following, a blocking exception, a follow-up and an unavailable fee. This makes **16 calls on 12 distinct questions**. No fresh holdout questions are used.

## Run

Node 22 or later is sufficient. Local checks require no inference, credentials, provider or external packages.

```sh
node --test evaluation/probes25/probes.test.mjs
node evaluation/probes25/run.mjs qwen3.5:4b-q4_K_M describe
```

Use only approved Oracle ARM staging. Place the two files `probes.mjs` and `run.mjs` in the same directory. Run each authorized installed tag from a fresh isolated runner using the same CPU, memory, sampling interval and initial model residency. The Node client and Ollama share a network namespace with only loopback available. The script checks installed inventory and never pulls, removes, unloads or preloads a model. Record CPU and peak sampled RAM separately using the **runner** container. Keep incomplete files separate from scored results.

```sh
INFRAMIND_ISOLATED_SELECTOR=yes node evaluation/probes25/run.mjs qwen3.5:4b-q4_K_M >control.jsonl
```

For an existing warm 4B control only, an isolated staging client can use the already resident private Oracle service. The client checks residency before every call. It exits if the model isn't resident. Do not label this a comparable cold run or claim switching performance from these records.

```sh
INFRAMIND_STAGING_CONTROL=resident-4b OLLAMA_URL=http://inframind-ollama-1:11434 \
  node evaluation/probes25/run.mjs qwen3.5:4b-q4_K_M >warm.jsonl
```

Append `paired` after the model tag only for a separate eight-call diagnostic. The offline summary checks ordering, grades, counts and SHA-256 of each model-independent request. Supply one or more files with the same condition sequence. Confirm identical exposure and resource limits before comparing runtimes.

```sh
node evaluation/probes25/summary.mjs control.jsonl
```

## Interpret

- **Valid** requires a single lines array with no extra keys and at most eight in-range integer IDs. **Followed** also requires unique IDs and normal termination. **Complete** requires all necessary claims. **Correct** requires completeness with no irrelevant ID. The two refusal probes require an empty selection for either completeness or correctness.
- **Precision** is relevant unique IDs divided by all unique IDs from valid selections. **Recall** is relevant unique IDs divided by all required IDs. Invalid responses earn no selected IDs and fail the request. Coverage alone cannot establish instruction following. Both measures refer to curated evidence IDs. The experiment does not test prose synthesis, arithmetic execution, end-to-end citation entailment or live search quality.
- All durations are milliseconds. `ms` measures the chat request through stream completion. `firstTokenMs` records the first internal JSON content. `load`, `eval`, `gen` and token counts are Ollama's reported measurements. Throughputs are tokens per second. The median averages the two middle values for even samples. Nearest-rank P95 for these small groups is the observed maximum and carries little statistical weight.
- `loaded` is a pre-request resident snapshot. A nonresident model can still use OS caches. Prefix cache, actual model digest, tokenizer, initial cold request and any shared traffic can affect measurements. No lifecycle control or switch operation is issued. A successful curated response narrows a failure investigation to upstream or downstream processing but cannot identify the specific stage without the end-to-end trace.
