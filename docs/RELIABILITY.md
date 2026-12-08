# Reliability upgrade

1. Protect conversation scope, require exactly one ingestion input, classify all outcomes and regress the reported behavior. Keep existing workspace records and session behavior.
2. Constrain the model to selecting verbatim cited evidence. Validate passage membership in the API before publishing selected evidence. A fail-closed extractive answer trades synthesis for traceability. A valid quotation can still be irrelevant, so report relevance and claim support separately.
3. Run a versioned synthetic corpus through independent keyword, semantic and hybrid strategies. Keep calibration cases separate from held-out cases and record model configuration. Measure generation on clearly identified cases and record any cases skipped.
4. Instrument the stages on the existing Node, MongoDB and Ollama deployment. Compare configurations with actual cold and warm runs before choosing defaults. Treat the Oracle hardware as the deployment target and local measurements as development evidence.
5. Use one bounded cancellable inference queue per process and retain the modular monolith. Exercise persistence and authorization in CI. Keep external deployment approval separate from publishing source or building container images.

## Run the benchmark

Use private Ollama with the configured Qwen embedding model.

```sh
npm run eval
EVAL_VARIANT=compare EVAL_COLD_WARM=1 EVAL_GENERATION_IDS=gateway-2,scenario-1,scenario-32 npm run eval
EVAL_EXPANDED=1 EVAL_CHUNK_WORDS=60 RAG_TOP_K=2 EVAL_OUTPUT=/tmp/inframind-k2.json npm run eval
CHAT_MODEL=qwen3.5:0.8b CHAT_CONTEXT=2048 CHAT_MAX_TOKENS=128 EVAL_GENERATION_IDS=gateway-2,scenario-1 npm run eval
```

The retrieval lab covers 106 handcrafted synthetic questions, with 28 calibration and 78 held-out cases. It reports document-level recall at the configured K, MRR, negative-case no-match rate and ranking p95. The corpus contains runbooks, paired conversational contexts and one synthetic attachment with an irrelevant instruction. Full-generation evaluation is opt-in. A citation is scored against the expected document, and exact passage validation is tracked separately from labeled answer cues. Those narrow cues are a faithfulness proxy. General semantic faithfulness needs human review and additional corpora.

The lab reports provider model loading, prompt evaluation, generation, output tokens, token rate and time to first model token. Those timings follow the [Ollama chat API](https://docs.ollama.com/api/chat). Warm lab runs reuse a query vector when possible to isolate generation. Browser-visible text arrives only after answering evidence has been validated. Runtime observability records both clocks and query embedding independently.

## Measured retrieval on the development Mac

| Strategy | Held-out recall@4 | Held-out MRR | Negative-case no-match |
| --- | ---: | ---: | ---: |
| Keyword | 60.94% | 0.617 | 85.71% |
| Semantic | 99.22% | 0.917 | 42.86% |
| Hybrid | 100% | 0.969 | 42.86% |
| Hybrid with 0.56 semantic floor | 91.41% | 0.914 | 64.29% |
| Hybrid with 0.60 semantic floor | 82.03% | 0.820 | 71.43% |
| Hybrid with additional lexical weighting | 100% | 0.984 | 42.86% |

The stricter cutoffs were indistinguishable on the small calibration split and lost recall on the holdout. The production configuration retains the previously calibrated 0.50 floor. A light lexical reweighting changed rank order but did not reduce negative matches. This does not justify adding a separate reranking model on two CPU cores. The held-out benchmark includes questions about potentially relevant runbooks that omit the requested fact. A candidate retrieved for one of those questions does not imply the fact is present.

## Deployment boundary

On an 8 GB Mac, start the local provider with one loaded model and one parallel request using `OLLAMA_MAX_LOADED_MODELS=1 OLLAMA_NUM_PARALLEL=1 ollama serve`. Set `KEEP_ALIVE=15s` in InfraMind's local `.env` and restart the Node process to apply it. This releases idle model memory and avoids keeping the embedding and chat models resident together. Switching models can add cold-load latency. Run Chrome and large evaluation jobs sequentially.

The Mac measurements cannot establish Oracle CPU throughput or memory headroom. Verify container startup, HTTPS and model residency on the approved VPS before choosing a model and keep-alive policy. The build workflow creates an image artifact for reviewed deployment and does not publish a service.

## Before and after on the Apple M3 Mac

The HTTP 502 escalation question was run through the old free-text protocol and the new line-selection protocol on the same 4B model. These are individual controlled lab runs, not a latency SLO. The warm runs reused the query vector to keep the model resident; ordinary application requests still embed their question.

| HTTP 502 escalation | Old 4B free text | New 4B line selection |
| --- | ---: | ---: |
| Cold first provider token | 20.27 s | 13.16 s |
| Cold model load | 19.49 s | 12.53 s |
| Cold end-to-end lab call | 23.40 s | 13.42 s |
| Warm first provider token | 0.11 s | 0.12 s |
| Warm end-to-end lab call | 3.50 s | 0.37 s |
| Cited references to expected runbook | 2/3 | 1/1 |

The warm provider token metric did not materially improve in the single sample. The candidate emitted a shorter selection, so its completed answer was much faster. Its first visible answer follows validation, so the provider token latency alone overstates what users see. The 0.8B model at a 2K context completed the same supported case in 6.30 s cold and 0.26 s warm. Model-loading times vary across runs.

On the expanded synthetic corpus, 60-word chunks with K=2 yielded **85.94%** held-out hybrid recall. Using 180 words and K=4 yielded **89.84%**. These two configurations change both knobs together and establish a useful bundled comparison. Use the runner to isolate individual knobs. The narrower setting was not adopted.

A full 106-case warm-model sweep with Qwen3.5 0.8B, 2K context and reused question embeddings produced the following.

- It answered all 88 cases with labeled evidence and abstained on 15 of 18 negative cases.
- Case-averaged citation correctness was 73.81%. Verified quotes have exact source provenance, but the model can still select an irrelevant passage.
- Five of 106 cases were flagged as unsupported by the labeled-case proxy. The seven cases with explicit answer cues yielded five matches. These are automated proxies with limited scope.
- Median provider time to first token was 128 ms across generated responses, and median generation throughput was 62.6 tokens/s. Median completed lab response was 382 ms across all cases with cached embeddings.

## Browser and service checks

```sh
npm run build
npx playwright install chromium
INFRAMIND_TEST_MONGODB_URI=mongodb://127.0.0.1:27017/ npm test
INFRAMIND_TEST_MONGODB_URI=mongodb://127.0.0.1:27017/ npm run test:e2e
```

The default browser suite uses a unique local MongoDB database and leaves Ollama disabled. It verifies login, mixed-input recovery, empty-corpus responses, saved formatting, citation navigation and cancellation. Set `INFRAMIND_BROWSER_OLLAMA_URL` to a loopback Ollama address and select the `knowledge-reindex` spec to run the real-provider upload and re-index journey. The separate `evaluation/live-browser.mjs` checks real-model answer and citation rendering. Configure the same loopback services as the independent evaluation and use `INFRAMIND_EVAL_OUTPUT` to select the screenshot directory. Run these checks sequentially on machines with limited RAM.

### Full generation comparison

Each model ran the same 106 cases with a five-minute keep-alive and cached query embeddings. The run includes behavior across categories and is distinct from the cold/warm single-question tests above.

| Measured outcome | Qwen3.5 4B, 4K context | Qwen3.5 0.8B, 2K context |
| --- | ---: | ---: |
| Answered cases with labeled evidence | 87/88 | 88/88 |
| Abstained on negative cases | 16/18 | 15/18 |
| Case-averaged citation correctness | 84.08% | 73.81% |
| Answer-cue matches | 7/7 | 5/7 |
| Unsupported answers flagged by the proxy | 2/106 | 5/106 |
| Median model time to first token when generated | 2.24 s | 0.128 s |
| Median completed lab response across all cases | 1.92 s | 0.382 s |
| Median generation throughput | 29.1 tokens/s | 62.6 tokens/s |
| Synthetic unrelated phrase emitted | 0/106 | 0/106 |

The timing medians use different denominators. First-token timing excludes cases rejected before generation, while completed response time includes those quick abstentions. The 4B model remains the default because of its stronger citation and answer-cue results. Neither model achieved full negative-case abstention. Citation score measures whether the reference points to a labeled source and is not a general semantic audit.
