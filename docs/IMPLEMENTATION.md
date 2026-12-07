# InfraMind AI implementation plan

The starter has one Express entry point, three MongoDB collections and one React component. It already defines the local ingestion, retrieval, streaming and incident workflows. Preserve those workflows through the migration and keep existing document, chunk and incident records readable. The target is a private operations workspace for a recruiter demo using synthetic incidents and public documents.

## 1. Establish the baseline

- Install dependencies and capture the lockfile. Run type checking, retrieval tests and the production build. Exercise the starter against a disposable local MongoDB database and verify the configured Ollama model tags against the registry.
- Check file and pasted text ingestion, document deletion, a grounded answer, empty evidence, incident handoff, streamed cancellation and unavailable Ollama. Record each check with the dependencies it used. Add regressions for invalid embedding dimensions and prematurely terminated streams.

## 2. Secure the workspace and migrate the API

- Split Express into TypeScript modules for authentication, knowledge, incidents, retrieval, conversations and observability. Keep a single Node process and the existing Mongoose collection names. A single deployment is easier to operate on the two-core VPS and keeps the AI concurrency limit enforceable.
- Use a private workspace with administrator, operator and viewer roles. Bootstrap the first administrator from configuration. Store scrypt password hashes and hashes of random session tokens. Set an HTTP-only same-site session cookie, expire sessions in MongoDB, check browser origins, and rate-limit login and AI endpoints. Administrators manage accounts. Operators manage shared knowledge and incidents. Viewers can read shared resources and use the Copilot. Administrator-only documents must be excluded before search and evaluation.
- Validate request bodies, IDs and upload limits at the API boundary. Keep errors actionable without leaking infrastructure details. Confirm role changes take effect on the next request and that accounts cannot read another account’s conversations. Retain existing records as workspace-visible unless explicitly restricted.

## 3. Deliver the grounded incident workflow

- Keep Qwen3.5 4B and Qwen3 Embedding 0.6B behind the private Ollama adapter. Use one in-flight AI operation, bound the corpus read and context, validate embeddings and check that the configured model matches the saved vectors. Use cosine similarity with keyword weighting for hybrid retrieval. Expose keyword, semantic and hybrid strategies for comparison. Preserve searchable evidence for existing documents and use indexing status to keep partial uploads out of retrieval.
- Persist conversation turns and evidence snapshots for the signed-in owner. Revalidate access when saved evidence is displayed. Use recent questions to handle follow-ups while grounding answers in newly retrieved passages. Validate numbered citation references, expose retrieved evidence separately, and return an explicit insufficient-evidence state. When a client disconnects or a generation times out, release the inference slot and avoid saving a partial answer.
- Let operators resolve incidents. Search resolved synthetic incidents for related history and expose their resolution as an inspectable source. Ingest PDF, Markdown, TXT and pasted text. Treat all retrieved content as data. Provide no execution tools.
- Verify the workflow with real MongoDB and Ollama, including upload, incident handoff, source inspection, persistence after reload and cancellation. Automated tests should also cover deterministic ranking, parser failures, authorization and persistence boundaries.

## 4. Build the operations workspace and evaluation loop

- Deliver Overview, Copilot, Knowledge, Incidents, RAG Playground, AI Observability, Administration and Settings. Keep app navigation and layout consistent. Use React, Tailwind and shadcn/ui-style source components with accessible primitives. Offer system, light and dark themes and use Motion for short transitions that honor reduced-motion preferences. Verify keyboard access and narrow layouts in Chrome.
- Use the playground to inspect actual results and run labeled synthetic retrieval cases. Record hit and recall metrics with the strategy, corpus and model. Track latency, outcome and token throughput from completed operations. Report empty states when there is no evidence or measurement. Human review is required to assess generated citation accuracy.

## 5. Package and verify the private deployment path

- Provide a multi-stage Docker build, a Compose stack with private dependencies and source-based GitHub Actions tests. Document the Oracle VPS configuration for two cores, 12 GB RAM and 100 GB of storage. Bind the published app port to loopback and terminate approved external traffic at an HTTPS reverse proxy. MongoDB and Ollama stay on private networking.
- Document configuration, bootstrapping, data backup and restore, health checks, evidence provenance and a recruiter walkthrough. Benchmark on the target hardware before citing performance. An external deploy, public URL, DNS change or public demo requires the user's approval.

## References

- [Ollama streaming protocol](https://docs.ollama.com/api/streaming)
- [Qwen3.5 4B](https://ollama.com/library/qwen3.5:4b-q4_K_M) and [Qwen3 Embedding 0.6B](https://ollama.com/library/qwen3-embedding:0.6b)
- [Mongoose TypeScript](https://mongoosejs.com/docs/typescript.html) and [transactions](https://mongoosejs.com/docs/transactions.html)
- [shadcn/ui with Vite](https://ui.shadcn.com/docs/installation/vite)
