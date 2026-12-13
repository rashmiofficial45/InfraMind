# Retrieval and evidence

```mermaid
flowchart LR
  Upload --> Parse[Parse text or page-scoped PDF]
  Parse --> Chunk[Split by block with local overlap]
  Chunk --> Embed[Embed passages with Qwen]
  Embed --> Index[Publish active MongoDB revision]
  Request --> Scope[Filter owner, space and revisions]
  Index --> Scope
  Scope --> Rank[Hybrid semantic and lexical ranking]
  Rank --> Merge[Reserve results for subquestions and deduplicate]
  Merge --> Verify[Validate selected excerpt and span]
```

Hybrid search keeps the existing calibrated cosine and keyword floors. Full-query fusion is unchanged. Subquestions use a stronger lexical weight to help keep entity names and requested attributes together. Each receives one candidate slot before remaining slots are filled from full-query ranking. Top K remains bounded and citations retain original page and passage identifiers. A cross-encoder, graph index and database migration would add cost and lack supporting measurements.

The server verifies that numbered selections map to eligible excerpts. This establishes provenance. Semantic entailment across arbitrary document prose still requires evaluation. Distinct statements about the same unscoped connection pool trigger clarification. Duration comparisons decline to compute when the evidence contains competing values for an entity.
