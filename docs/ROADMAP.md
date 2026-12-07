# Portfolio roadmap

## Initial product

- Authenticated workspace with administrator, operator and viewer permissions.
- Source-grounded Copilot with stored chats, citations, disconnect cancellation, and local Qwen inference.
- Document ingestion, incident lifecycle and resolved-incident retrieval.
- Keyword, semantic and hybrid search with a 30-case synthetic retrieval evaluation and request metrics.
- Docker, CI and a private Oracle VPS deployment runbook.

See the [implementation plan](IMPLEMENTATION.md) for the build sequence and [verification notes](VERIFICATION.md) for the observed status.

## Follow-up engineering

1. Broaden the evaluation corpus beyond the four runbooks. Make paraphrases, ambiguous terms, conflicting runbooks and unrelated questions explicit subsets. Add manual citation-correctness review with versioned judgments.
2. Test longer PDF documents, chunk sizing and page-level citations. Add durable background ingestion, progress and retries if indexing blocks too much useful work.
3. Measure on the target VPS before changing concurrency. Introduce a bounded request queue only if measurements justify it. Revisit the retrieval strategy when exact search exceeds the project’s corpus or latency budget.
4. Add workspace isolation and workspace membership before supporting multiple organizations. Verify filtering in database reads and retrieval before introducing document sharing across workspaces.
5. Add draft RCA reports and role-sensitive audit events when incident workflow evidence identifies a need.
6. Complete the hosted HTTPS validation and benchmark with approval, then record a short recruiter demonstration.

## Interview topics

- Why use one process and an explicit concurrency limit on a two-core server?
- How do keyword search and cosine similarity complement each other?
- How does the system behave when a model is missing, a stream ends early or a source becomes restricted?
- What does hit rate at four establish about retrieval? What additional evaluation would support a claim about answer quality?
