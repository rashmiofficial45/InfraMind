# InfraMind production readiness

## Initial architecture assessment

InfraMind is a single Express instance with a React client, MongoDB storage, a private Ollama endpoint, and one bounded FIFO admission gate for AI work. The app authenticates each request, filters document visibility before retrieval, indexes Markdown-aware chunks, and publishes only selected evidence after validating passage membership. PDF layout recovery already recognizes common tables, checklists, lists, and code. Browser citations open stored evidence snapshots.

The initial code retains neither original upload bytes nor page locations. It indexes new documents synchronously, and retrieval has no active revision boundary for building a replacement alongside a working index. PDF rows are joined across pages without provenance. Scanner pages produce an empty text layer. The citation renderer derives identity from Markdown markers and retrieved source numbers, so a retrieved passage and a verified citation have the same representation. Operations record some generation timings, but upload events, request correlation, and error stages are missing. The status probe checks database connectivity independently of model readiness.

The existing local regression baseline was 75 passing Node tests and 4 passing Chromium tests. The earlier 50-question PDF audit reported 14 of 14 requested formats, expected facts and cites for 42 answerable questions, and 8 correct abstentions. That audit used short synthetic PDF runbooks. It does not establish performance or accuracy on scanned PDFs, research papers, multitenant traffic, or the Oracle VPS.

## Implementation order

1. Keep a compiled baseline and measure it using the same local models and fixed inputs as the candidate. Record the dependency audit and scope of existing authorization and queue controls.
2. Make API errors diagnosable with server-generated request IDs, separate process and model readiness, and classify upstream failures without logging evidence, prompts, or credentials.
3. Retain originals for new uploads, expose index status, and use an atomic active revision switch so a failed replacement leaves the current index available. Recover page provenance and opt into bounded OCR for textless pages.
4. Validate cited excerpts and distinguish evidence in an answer from candidates retrieved for the model. Retain compatibility with historical response records and existing format tests.
5. Compare retrieval and generation independently on a fresh fixed evaluation manifest. Exercise upload, reindex, retrieval, cancellation, and citation flows in the actual app. Keep raw results alongside the final report and mark unavailable deployment or corpus checks explicitly.
