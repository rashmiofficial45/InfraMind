# AI request lifecycle

```mermaid
flowchart TD
  A[Validate request and ownership] --> S{Explicit public tool?}
  S -->|Yes| T[Public lookup]
  S -->|No| C[Resolve recent user context]
  C --> P[Plan scoped requirements]
  P --> R[Retrieve permitted evidence]
  R --> D{Cited calculation or distinct scoped excerpts?}
  D -->|Yes| V[Validate citation ranges]
  D -->|No| M[Select evidence IDs with Ollama]
  M --> V
  V --> Q{Answer has evidence?}
  Q -->|Yes| F[Render verified answer]
  Q -->|No and eligible auto lookup| T
  Q -->|No| F
  P -->|Explicit public clause only| T
  T --> J[Join results or report missing evidence]
  F --> J
  J --> N[Stream verified answer and trace]
  N -->|Authenticated only| DB[(Save conversation)]
```

The typed local planner records the incoming question, resolved question, style, complexity and bounded requirements. Formatting applies after evidence selection. Explicit public modes bypass private retrieval. Recent history contributes user questions only, stops at public-tool turns and never enriches provider queries. Alternatives resolve when a recent comparison names two sides and the latest question identifies one. Ambiguous references request clarification.

Simple questions retain a single retrieval and at most one model selection. Distinct single-candidate requirements can skip selection. Other multi-part questions use one model request with allowed evidence IDs per requirement. Missing selected requirements are reported alongside any supported answer. Exact source spans are verified by application code.

## Bounded execution

The planner describes up to four document operands, an optional dependent calculation and an optional public branch. The workflow runs fixed stages. It batches component embeddings, ranks per component, then deduplicates within Top K. It can select unambiguous distinct statements without a chat generation call. It checks excerpts and source offsets before streaming verified sections. First text therefore includes evidence selection time.

In Auto, enter `Who owns the service?; web: What is a reverse proxy?` or append `; location: Where is Lisbon?`. The public request starts after authorization and overlaps document retrieval. Only the explicit public clause leaves the workspace for a mixed turn. Each two-sided provider comparison makes at most two parallel requests. Public model selection joins the same FIFO queue after the document slot is released. Overlapping stage times cannot be added to derive total latency. An unavailable provider leaves a supported document answer marked partial. An embedding outage can leave a supported public answer. Space ownership is checked again before saving.

## Calculations and failure boundaries

Use labelled facts such as `Alpha quota is 1 GB.` and `Beta quota: 300 MB.` Ask `Difference between Alpha quota and Beta quota in MB`. The parser matches labels in retrieved evidence, rejects contradictory values and checks the source spans. It converts compatible units, checks arity and finite results, then appends the result to the cited inputs. Differences are absolute. Percentages divide the first value by the second and multiply by 100. Ratios normalize to one. Day differences use valid ISO dates at UTC midnight. City offsets use the current instant and provider time zones. When names collide across zones, a sole national capital ranked first is explicitly identified as an assumption. Other ambiguous matches request clarification.

This grammar supports sums, means, extrema, scalar products, quotients, data sizes, lengths and durations. Existing duration logic also handles two-row retention tables. Unsupported phrasing, compound units, narrative operands, conflicting values outside Top K and ambiguous references remain limitations. The planner cannot execute arbitrary formulas or unrestricted chains. The prompt-injection filter handles known directive patterns, without proving semantic safety.
