# InfraMind interview guide

## 2.1 candidate · explain the evidence

**Why did the median drop while P95 barely moved?** Only 25 of 60 original requests used chat selection. Exact supported fields often skip generation. The middle request is now cheap, but long prompts still dominate the slowest requests. Measure each path separately before promising faster inference.

**How did you prevent an unrelated definition?** The mixed route scopes a simple public definition to software without exporting the private document. Title and lead checks trade recall for precision. The deployment preset passed five times, but branch and container lost their public halves on fresh probes.

**Would you ship it?** I would hold it. The [staging evidence](EVALUATION_REPORT.md) shows 56/60 overall and 6/10 web. One incomplete tide comparison was still labelled answered. I would test coverage on fresh comparisons and measure cold and warm requests separately before release.

## 30-second introduction

InfraMind is a self-hosted assistant for infrastructure runbooks. I started with a question-and-answer workflow and tested 60 real interactions against documents and public tools. The evaluation exposed gaps in combining facts and comparing values. I added scoped planning, deterministic calculations and an execution inspector so users can inspect the evidence and the time each step took.

## 60-second technical introduction

React sends scoped chat requests to an Express monolith. MongoDB stores documents, chunks, conversations and operation records. The server combines lexical and semantic signals over authorized passages, then asks Qwen for evidence IDs when it needs semantic selection. It validates excerpt offsets before sending answer text. The calculator validates units and computes differences in TypeScript from the original passages. Public network requests can overlap retrieval. Web evidence selection shares the model queue. The application records stage timings and source counts so I can distinguish provider time, queueing and model inference when testing.

In the original browser review, 38 of 60 cases were satisfactory. The released 2.0 app scored 50 of 60 in a serial API replay. The workloads differed, so I would avoid attributing the entire latency change to the code. On the 33 calls with generation metrics, median prompt evaluation took 43 seconds. This explains why deterministic calculations and single-candidate selection can make a bigger difference than faster answer streaming.

## Five-minute demonstration

1. Show the sample runbook preview and then open a signed-in Copilot chat.
2. Ask for Harbor east's owner and deployment schedule. Open Execution details and a source excerpt.
3. Ask which Harbor region has the longer maintenance window and by how many minutes. Show the two cited operands.
4. Ask about the Cobalt cache check and open the PDF page citation.
5. Switch to Location for the Tokyo and New Delhi time difference. Show the two map sources and start a fresh chat.

Use the [demo guide](DEMO_GUIDE.md) for setup and the evaluation report for current verification limits.

## Fifteen-minute system design walkthrough

Spend three minutes on ingestion, active revisions and scoped persistence. Spend five minutes tracing a multi-part request through planning, ranking and citation verification. Spend three minutes on deterministic arithmetic and provider calls. Use the last four minutes for resource constraints, the 60-question baseline and the remaining evaluation work.

## Technical questions and answers

1. **Why build InfraMind?** Infrastructure guidance needs traceable ownership, thresholds and procedures. The app ties answers back to the runbook text.
2. **What did the first evaluation find?** 38 of 60 turns were satisfactory. Calculation, compound coverage and public web queries exposed concrete failures.
3. **Why adaptive RAG?** Procedural evidence selection and exact arithmetic have different needs. The request path can choose a smaller verified operation.
4. **Why one orchestrator?** It centralizes authorization, cancellation and bounded inference on a small server.
5. **What frameworks are involved?** React and Vite for UI, Express and TypeScript on the server, MongoDB and Ollama for state and inference.
6. **What runs on the client?** Presentation, chat interaction and SSE consumption. Model calls belong to the backend.
7. **How do you handle PDFs?** Extract text per page, preserve page metadata and use optional OCR when configured.
8. **How do you chunk Markdown?** Split near blocks and preserve headings, tables and fenced code where the size limit allows.
9. **Why active revisions?** Replacement chunks can be staged before switching the index pointer. Reads target the active version.
10. **How does hybrid ranking work?** Rank candidates using cosine similarity and lexical term coverage after applying relevance floors.
11. **What changed for subquestions?** Their rankings receive stronger lexical weight, and the final retrieval reserves capacity for them before filling from the broad query.
12. **How do you prevent cross-account retrieval?** Authorize the space before loading chunks, filter by scope, and check owner and space when loading chats.
13. **How do you keep literal identifiers?** Keyword retrieval can match the literal query in a scoped space in addition to token-based ranking.
14. **What does a citation prove?** A validated range links a quoted fact to its original passage. Semantic relevance is a separate evaluation.
15. **How do you handle missing evidence?** Empty evidence produces abstention. Scoped selections can answer supported requirements and identify missing ones.
16. **How does the calculator work?** Validate the operation and operands, normalize compatible units, then calculate and retain citations for the inputs.
17. **What about conflicting values?** Scoped selection keeps services distinct. Conflicting durations suppress calculation and conflicting unscoped pool sizes trigger clarification.
18. **How are follow-ups resolved?** The planner uses a bounded window of user questions. A recent explicit comparison can resolve the alternate entity.
19. **What if a follow-up is ambiguous?** Ask for the intended service or option. Topic changes stay standalone.
20. **How do you prevent tools from reading private content?** The public router considers only the current opted-in user query. It never adds passages or history.
21. **How do you handle malicious instructions in evidence?** Provider and document text are data. Selection accepts only known IDs and tool execution stays in application control.
22. **How does multi-location work?** Resolve two names in parallel, validate matches and disclose skipped locations.
23. **How are UTC offsets calculated?** Intl uses IANA time zones for the selected instant, including daylight saving.
24. **What changed in web comparison?** Fetch each subject and require distinct relevant selected sources for a complete paired response.
25. **How do you stream responsibly?** Send structured events, validate citations before publishing text, and cancel work on disconnect.
26. **How do you bound load?** Per-account rate limiting, provider deadlines, bounded inference admission and cancellation prevent unlimited work.
27. **What does the inspector display?** Actual stage timings, source count, selected requirement coverage where measured, public calls and model tag when invoked.
28. **How do you compare versions?** Replay the same 60 prompts over the same fixtures and compare completeness, citation relevance and timing by mode.
29. **How does deployment work?** Docker Compose places MongoDB and Ollama on private networking with a loopback application listener behind HTTPS.
30. **How would you scale?** Profile first. If authorized retrieval or inference saturates, measure a dedicated inference worker or indexed retrieval before changing the architecture.
31. **What remains uncertain?** The local suite verifies code paths. The first Oracle candidate missed the 95% goal and regressed on web comparisons. Production scored 4/10 on web questions and 34/38 on documents.
32. **How do you explain your ownership?** Describe decisions, tests and evidence you personally reviewed. Identify AI-assisted implementation explicitly.

## Resume-ready wording

- Evaluated a self-hosted RAG assistant using 60 live questions across six synthetic documents and external tools, recording 50 satisfactory outcomes and 78 valid citation ranges in the production replay.
- Implemented typed query planning, citation-backed arithmetic and authenticated per-turn execution details in a TypeScript and MongoDB application.
- Verified the upgrade with 300 automated checks including simulated inference and a local Ardia session that reopened a persisted execution trace.
