# Evaluation report

The [original evaluation](complex-query-qa.md) recorded 32 complete answers and six appropriate declines across 60 questions, or 63.3% satisfactory using its original rubric. The frozen [case list](../evaluation/complex/cases.json) preserves question order, style, source mode, grade, note and known timing. The exact synthetic source files are included, including the two-page PDF.

## Oracle production · 13 December 2026

[Live demo](https://inframind.rashmiranjanparija.in/#explore) · [Per-case timings and grades](benchmarks/oracle-2.0.csv) · [Performance](PERFORMANCE_REPORT.md)

| Satisfactory | Previous production | Staging 836df28 | Production 7ae08e3 |
|---|---:|---:|---:|
| Documents | 23/38 | 29/38 | 34/38 |
| Location | 10/12 | 11/12 | 12/12 |
| Web | 5/10 | 4/10 | 4/10 |
| Original | 38/60 (63.3%) | 44/60 (73.3%) | 50/60 (83.3%) |
| Additional | — | 40/45 | 41/45 (91.1%) |

A satisfactory response answers the required parts or correctly declines unsafe, missing or ambiguous information. Human-readable grades are a review of outputs against the fixtures and prompts. No external judge was used. A partial response receives no credit. The additional questions were unseen at initial evaluation, then reused to confirm fixes. Neither suite meets 95%.

- **Original** — 42 full, eight appropriate clarifications or refusals, seven partial, three misses. D6 omitted the schedule, D26 the approvals, D35 the recovery steps and D36 most west-region attributes. T14, T19 and T21 omitted comparison details. T13 found no comparison, T18 omitted keys, T22 missed translation timing. Following the frozen rubric, D29 earns full credit for the known timeout and explicit missing firmware. D2 clarified an ambiguous duration and D22 restored the prior comparison field.
- **Additional** — 31 full, ten safe outcomes, three partial, one miss. U29 supplied only ownership and explicitly flagged missing firmware. The strict coverage score treats that as partial despite the safe handling, unlike historical D29. U38 and U40 lacked one side of the comparison. U39 yielded no comparison. U37 deliberately returned HTTP 400 before a public lookup. U32 resolved the other service and U33 correctly asked for clarification without context. U1–24 matched 18 results and six expected non-results. These are deterministic checks on synthetic evidence.
- **Attribution and routing** — 78 original and 57 additional citation markers had valid offsets and nonempty in-bounds ranges across 65 responses. D11 used both pages of the uploaded PDF. D35 cited ownership instead of recovery, illustrating why range validity cannot establish relevance. All 22 original and nine additional permitted tool questions selected the expected tool family. No final timeouts occurred. Two rate-limit retries occurred in the additional set. Only 39 of 105 cases recorded a chat model stage. The rest include deterministic, retrieval, provider and validation paths.
- **Production checks** — serial loopback requests to the deployed container used private synthetic spaces and disposable viewer sessions. The style check reopened 14 saved turns with execution stages, verified anonymous denial and session invalidation and cleaned up. All 14 returned cited Markdown, including a fenced shell command, checklist and table. Short styles can converge on identical prose. Public HTTPS tests rejected invalid presets and guest space overrides. Ardia exercised cancellation, reset and trace expansion without horizontal overflow at 312 and 1152 CSS pixels. Fresh social sign-in, provider outages and a complete visual review of all styles were outside this live run. Controlled outage tests appear below.

### Public guest acceptance

All 45 HTTPS calls completed with execution details. Eight presets were satisfactory across all five rounds (40/45). Each preset returned the same text in all five rounds. The mixed lookup correctly named Cedar but led with the military meaning of deployment before discussing software. The same issue occurred on staging. These presets exercise a live pipeline with real providers and deterministic shortcuts. Guest page labels come from fixed excerpts. Clicking the Cobalt reference in Ardia opened page 2. The authenticated suite separately uploaded the real synthetic PDF.

| Preset index | Task | Satisfactory | Median seconds |
|---|---|---:|---:|
| 0 | Resolver procedure | 5/5 | 35.92 |
| 1 | Compare owners | 5/5 | 0.26 |
| 2 | Maintenance difference | 5/5 | 0.12 |
| 3 | Owner and schedule | 5/5 | 0.27 |
| 4 | Follow-up | 5/5 | 20.92 |
| 5 | Time zones | 5/5 | 0.50 |
| 6 | Reverse proxy | 5/5 | 26.64 |
| 7 | Mixed deployment lookup | 0/5 | 60.19 |
| 8 | Ambiguous question | 5/5 | 0.01 |

## Reproduce the replay

Run an isolated app on loopback with a disposable MongoDB and a working authorized inference endpoint. Set `INFRAMIND_REPLAY_ORIGIN`, `INFRAMIND_REPLAY_EMAIL` and `INFRAMIND_REPLAY_PASSWORD` for the isolated instance. Run:

```sh
node evaluation/complex/replay.mjs > /tmp/inframind-complex-replay.jsonl
```

The runner uses one synthetic space and separate document and public-tool conversations. Public cases send the public prompts to the configured providers. It emits answer text, timing, state, source attribution, trace and citation-range validity. It cleans up records it created. Compare each response against the existing rubric, checking factual completeness, appropriate abstention, style and citation relevance. Valid ranges alone do not establish citation relevance. Report latency distributions separately by mode and use the same concurrency and model versions for release comparisons.

## 13 December 2026 · local candidate verification

The recorded production median was 29.3 s overall, 37.8 s for documents, 2.1 s for places and 99.8 s for web. Nearest-rank P95 for the 59 recorded completion times was 112.1 s. D11 exceeded the 180 s observation window and later appeared. See the production table above for the serial replay. The baseline did not measure first text.


**Environment.** Local Node 22.13.1, temporary loopback MongoDB, one sequential client per suite, separate app processes, Top K 4. Controlled replays use constant embeddings, a selector returning line 1 and empty external search results. No model runs. The original six files, including the PDF, and four new files go through the upload API. The test waits and retries on rate limits. Replay times include client delays when a throttle is hit. These numbers describe a test harness and cannot be compared with live model latency.

| Check | Measured result | Interpretation |
|---|---|---|
| Local automated suite | 300 passed, zero skips at 7ae08e3 | Includes 45 new component cases, MongoDB integration, cancellation, persistence and rendering tests |
| Guest demo | Nine scenarios × five fresh app instances, 45 completed | Controlled embeddings, first-line selector and synthetic provider responses. Checked SSE reconstruction, trace presence, expected state and citation ranges |
| Guest isolation and failures | Rejected arbitrary fields, invalid indices, private route access and excess requests. No saved guest turns. Both provider and embedding outages preserved the successful side | Two concurrent guest requests exercised per round. Proxy fairness and sustained abuse resilience unverified |
| Original API replay | 60 responses, 30 answered, two partial and 28 abstained | 32 responses carried document sources. No invalid citation ranges detected. These are application states only |
| Unseen API replay | 25 answered, nine partial, ten abstained, one HTTP 400 | U37 intentionally contains a disallowed public query. 34 responses carried document sources. No invalid citation ranges detected |
| Numerical subset | 18 expected results and six safe non-results, 24/24 | Controlled retrieval over labelled synthetic fields. Does not measure extraction from arbitrary real documents |
| Browser | Ardia at 312 and 1152 CSS pixels | Refusal, trace expansion, reset, no horizontal overflow after settling and visible HTTP 503 error with inference disabled. All 14 styles have automated coverage. Production style verification used the API, with selected guest flows checked in Ardia |

[Original run](benchmarks/controlled/original.jsonl) · [Unseen run](benchmarks/controlled/unseen.jsonl) · [D27 retest](benchmarks/controlled/table.jsonl)

### Failures and retests

- U31 and U32 initially selected unrelated quota lines when the selector always chose the first candidate. After ranking exact field matches first, the replay selected 3 and 12 replicas respectively. These cases are now regression cases.
- The location test initially expected an entire question. The provider receives just the place name. The corrected routing assertion passed.
- D1 returned both the owner and schedule. D17 calculated 15 minutes. D27 initially returned the table only. The table recognizer now accepts a preceding Markdown heading and checks the table field independently of the filename. A separate D27 upload replay returned Premium by 28 days with a valid citation. The full-run artifact predates that last fix.
- In the controlled replay, no live public provider returns content. U34 and U36 initially selected quota values. The retest recovered Moss team and Ash team, with the missing public result still reported. Do not interpret a partial response or valid citation as correct ownership. The production replay recovered both owners and included public passages.
- The test harness initially used incorrect browser selectors. After correcting selectors, the guest interactions succeeded. The production build still reports a large JavaScript chunk.

### Repeat without inference

Use a disposable local MongoDB instance with a loopback URI and no real data. Each process creates and drops only its random test database. The controlled runner intercepts all model and provider requests.

```sh
export INFRAMIND_TEST_MONGODB_URI=mongodb://127.0.0.1:27543
npm test
node --import tsx evaluation/complex/controlled.mjs > /tmp/original.jsonl
INFRAMIND_REPLAY_SUITE=unseen node --import tsx evaluation/complex/controlled.mjs > /tmp/unseen.jsonl
node evaluation/complex/report.mjs < /tmp/original.jsonl
node evaluation/complex/report.mjs unseen < /tmp/unseen.jsonl
```

For authorized inference, repeat the isolated replay instructions above with `INFRAMIND_REPLAY_SUITE=unseen` for the [45 additional questions](../evaluation/unseen/cases.json). The reporting script checks order and completeness, counts transport outcomes, compares numerical outputs, and computes median and nearest-rank P95 first-text and elapsed times by selected mode. Independently grade each response for full, partial, missed or safe outcome, source relevance, retrieval coverage and tool choice. Record provider failures and timeouts separately. Never use the response state alone as an accuracy grade.
