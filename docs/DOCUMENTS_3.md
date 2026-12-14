# Document intelligence on the 3.0 branch

The starting point was the measured 2.5 candidate at `0708fcb`. Later public lookup experiments remain in their own Git history. Neither model nor the production database needs replacement.

```mermaid
flowchart LR
  UI[Files and spaces] --> API[Express session and owner checks]
  API --> PDF[Validate and reconstruct pages]
  PDF --> Tree[Sections and bounded passages]
  Tree --> Emb[Qwen3 Embedding 0.6B]
  Emb --> DB[(MongoDB active revisions)]
  UI --> Scope[Question and selected file or space]
  Scope --> API
  API --> Rank[Lexical and vector retrieval]
  DB --> Rank
  Rank --> Evidence[Ranked passages]
  Evidence --> Math[Verified arithmetic or direct excerpts]
  Evidence --> Model[Qwen 3.5 4B evidence selection]
  Math --> Check[Validate references or abstain]
  Model --> Check
  Check --> Stream[Event stream and saved answer]
  Stream --> Render[Standard or Structured]
```

## What the user sees

Upload from My files, or open a space first to keep a collection together. Check progress and skipped-page warnings. Select one file to limit retrieval, or leave the file filter empty for comparisons. In the team workspace, authorized runbooks and resolved incidents can supply evidence too. The guest demo uses example data. The client requests private mode and the server treats legacy auto mode as private. Legacy explicit tool endpoints and historical results remain for compatibility. There is no automatic public fallback.

Standard preserves natural paragraphs and automatic Markdown. Structured groups adjacent paragraphs and adds a heading where needed. Both render the same verified Markdown, tables, fenced code and citations. Use double dollar delimiters for math. Single dollar amounts stay currency. A stream prefix may show incomplete Markdown until the closing input arrives. A citation opens the stored evidence excerpt, not a pixel location in the original PDF.

## Ingestion and failure boundaries

* The parser checks format, reads native text with PDF.js and uses geometry for common columns, ruled or styled tables, headings, lists and code. Bare folios do not count as readable pages. Optional OCR needs existing system binaries and English data. No OCR assets were installed. Handwriting, images, charts, merged cells, superscripts and equation transcription are unreliable. Native page coverage cannot establish extraction fidelity.
* A heading stack persists across readable pages and resets at unreadable pages. The index keeps page numbers, a section path, file title and part numbers. It separates navigation metadata from quotable text. Chunking respects recognizable blocks with size bounds. It does not persist bounding boxes, a footnote graph or a complete hierarchy of captions.
* A digest identifies duplicate content. The app writes batches of up to eight embeddings to a staged revision and publishes the ready revision after success. Existing files remain readable with their existing metadata. Reindex only when needed and only if originals are available. Requests support abort and manual retry. Progress polling does not imply a durable background job. A long upload can occupy the inference queue.
* Limits interact. One upload must fit 5 MiB, 250 pages, 500,000 extracted characters and 600 chunks. A space has a 5,000-chunk budget. The account limit of 250 MiB applies to original files across spaces, excluding indexes. Split dense books by chapter and inspect failed or skipped pages before relying on results.

## Retrieval, verification and limits

MongoDB filters by identity, space, file and active revision. Space retrieval streams vectors in cursor batches of 48, keeping text and similarity scores. The scan is linear in eligible chunks. Only selected passages enter answer generation. Hybrid ranking fuses lexical and semantic order with document and section boosts, quoted phrases and a bounded adjacent-passage preference. Comparisons seek distinct documents. An empty ranking can retry after removing filler words. These are heuristics. The default four sources can omit a conflict, and a single-file filter cannot detect contradictions in other files.

The planner carries limited references forward, including a previous year after a single explicit year. It does not reconstruct arbitrary conversation state. Evidence selection uses direct extraction, verified calculations or model-selected lines. The period calculator requires an explicit row, two years and compatible units in recognizable Markdown tables. It rejects ambiguous inputs and separates the derived result from cited operands. It cannot infer fiscal periods from a flattened multi-level header. Cross-file calculations require comparable reporting bases.

Returned private answers pass a marker and nonempty range check against retrieved passages. This catches detached references and invalid offsets. It cannot establish that every sentence answers the question, that a period is correct, or that the selection is exhaustive. Inspect the excerpt before relying on consequential results. See [staging evidence](../evaluation/documents30/README.md) for observed failures.

## Corrections after the first staging pass

The PDF reader can now join multi-line dates below centered period headings and associate right-aligned numeric cells with the corresponding full or interim period. It requires regular spacing and at least two complete data rows. It stops at an ambiguous row. For one selected file, an exact annual row lookup also checks year, period, scale and qualifiers. It retains footnote markers and avoids assuming a currency when the cell has none. This does not interpret the footnote itself. Mixed fractions stay intact when emphasized.

Explicit space comparisons group excerpts under source names. Short personal pronouns after a single identity question can reuse the prior user question within a matching file scope. The previous answer is not trusted as evidence. For supported event-date phrasing, the named event, predicate and date must coexist in one paragraph. Matched statements about an identical property with different numbers and matching units can trigger a conflict warning. These rules intentionally handle a subset of language. They may miss other dates, semantic equivalences, scope changes and implicit contradictions.

### Long upload protocol

The Spaces client sends `Accept: application/x-ndjson` with the existing multipart POST. Validation, permission, size and admission errors before streaming retain their HTTP statuses. Each line after acceptance represents progress, a heartbeat, a terminal error or a saved record. Only the final `done` frame means success. The client handles UTF-8 split across chunks. Other clients keep the original JSON response. Progress does not make a transfer resumable. Abort interrupts work, and startup reconciliation clears abandoned revisions in a single-process deployment. Proxy buffering and upstream deadlines still require live-site validation.
