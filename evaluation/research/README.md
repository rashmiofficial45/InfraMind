# InfraMind 2.2 evaluation

The frozen [case list](cases.json) has SHA-256 `f46c0c8eab308a26f3efe247a339a310597298b748841a31d98bc514281bac21`. It contains 60 public queries, 30 mixed requests, 30 document requests, 20 two-turn conversations and six ambiguous or hostile requests. Every third case or conversation is marked holdout. The sets share synthetic sources and templates. This is a regression split, not evidence of general performance on arbitrary documents. Keep all turns of each sequence together.

Run on a disposable loopback app with its own MongoDB, synthetic account, Oracle inference and the same provider settings as the comparison run. Supply INFRAMIND_REPLAY_EMAIL and INFRAMIND_REPLAY_PASSWORD through the environment. Never target a customer database. The replay creates and removes a space and conversations. Raw results include source excerpts. Keep them outside Git.

```sh
npm run build
node evaluation/research/routing.mjs
INFRAMIND_REPLAY_ORIGIN=http://127.0.0.1:3002 INFRAMIND_REPLAY_SUITE=research node evaluation/complex/replay.mjs > /tmp/research-results.jsonl
```

Optionally set INFRAMIND_REPLAY_SPLIT to development or holdout. For the controlled transport test, use a disposable MongoDB and run `INFRAMIND_TEST_MONGODB_URI=mongodb://127.0.0.1:27822 INFRAMIND_REPLAY_SUITE=research node --import tsx evaluation/complex/controlled.mjs`. This substitutes artificial embeddings, line selections and provider results.

Grade a response satisfactory only when each requested component is supported or the request correctly calls for clarification or refusal. The expected field guides manual review. Check units, source names, property coverage, meaningful definition differences and cited text in context. No partial credit. Grade both turns for a sequence. A safe refusal of a legitimate answerable question still loses credit. Fresh values require evidence of freshness. Check links separately from document offsets. Report the split and the number of calls with a recorded chat model stage. The routing microbenchmark checks the intended public/private tool family using supplied modes, not semantic correctness.

The optional [selector experiment](selector.mjs) requires compiled server files, an isolated disposable Oracle Ollama container, a shared network namespace with loopback only, and INFRAMIND_ISOLATED_SELECTOR=yes. It unloads the isolated runner between settings. Never run this against the application endpoint. The planning example measures evidence selection for an operation, not autonomous planning.
