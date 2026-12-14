# InfraMind 3.0 · Document intelligence

**Staging branch** · Upload a PDF to a private space, ask about one file or compare several, then open the cited passages to check the answer. Copilot stays within private evidence even when retrieval fails. Switch between **Standard** and **Structured** without changing the answer or paying for another generation.

[Architecture and practical limits](docs/DOCUMENTS_3.md) · [Oracle staging results](evaluation/documents30/README.md) · [Development](#optional-standalone-development-environment)

### Earlier releases

The following demo and replay describe earlier versions. The live site is separate from this branch.

[Try the guest demo](https://inframind.rashmiranjanparija.in/#explore) · [Five-minute walkthrough](docs/DEMO_GUIDE.md) · [Follow a question through adaptive retrieval](docs/AI_PIPELINE.md) · [Review the evaluation and open release gates](docs/EVALUATION_REPORT.md)

The [production replay](docs/EVALUATION_REPORT.md) scored **50/60 satisfactory** on the original suite and **41/45** on the additional suite. All 24 numerical cases matched expectations. Eight of nine guest scenarios passed five times each. The mixed lookup confused two meanings of deployment. Web comparisons remain unreliable. See the [performance report](docs/PERFORMANCE_REPORT.md) for timings and limitations.

The [v0.1.0 Oracle baseline](docs/releases/v0.1.0/README.md) records the private deployment, its recovery procedures, and the complete synthetic evaluation results.

## Optional standalone development environment

For Oracle-only inference, keep these model installation steps on the approved inference host. The controlled tests below require no model installation.

Use Node.js 22+ and an isolated MongoDB on loopback. For live testing run the server on Oracle with OLLAMA_URL pointing to its existing private Ollama service. Never use production MongoDB for evaluation.

```sh
npm ci
cp .env.example .env
chmod 600 .env
```

Set `INFRAMIND_ADMIN_EMAIL` and `INFRAMIND_ADMIN_PASSWORD` in `.env`. Use a unique password of at least 12 characters. The app creates the first administrator when it starts with an empty database. After signing in, clear the bootstrap password from `.env`. Editing the bootstrap variables after signup does not change the existing account. Leave `PUBLIC_ORIGIN` empty for a loopback-only installation.

```sh
npm run dev
```

Open [the development workspace](http://127.0.0.1:5173). For the bundled production build, run `npm run build && npm start`, then open [the local application](http://127.0.0.1:3001). Set `PORT` in `.env` to change the API port. Vite reads the same port for its proxy.

If sign-in reports that it cannot reach InfraMind, check `/api/healthz` on the app URL and confirm MongoDB is listening at `MONGODB_URI`. The API requires MongoDB to start. Ollama is separate and only needed for model-dependent operations. Keep local databases and model files in persistent storage so they are available after a restart.

## Demo walkthrough

1. In **Knowledge base**, select **Load synthetic sample runbooks**. To write your own, use the formatting toolbar under **Add a document** and switch to **Preview** to verify headings, lists and checklist states before indexing. You can also upload a text-based PDF, Markdown or TXT file.
2. Open **Copilot** and ask how to investigate HTTP 502 errors. Click an inline citation to inspect the passage and its ranking signals. Reload and select the question under **Saved chats** to show persistence.
3. In **Incidents**, create a synthetic incident, update its status with a resolution and select **Ask Copilot**. Search **Resolved incidents** in the playground to show how historical resolutions are retrieved.
4. In **RAG playground**, compare keyword, semantic and hybrid ranking. Run the 30-case evaluation. **AI observability** shows the requests this instance measured during the demo.
5. In **Administration**, create a viewer or operator. Sign in to the new account in a separate browser session to demonstrate permissions.

Use synthetic incidents and public documents you may reuse. The workspace does not execute infrastructure commands. Review generated suggestions and their citations before acting.

## Architecture and tradeoffs

- **Single deployment.** Express modules handle accounts, documents, incidents, retrieval, conversations and metrics. MongoDB holds the records and embeddings. Existing document, chunk and incident collections remain readable. Access filtering happens before ranking. Accounts share a single workspace; each conversation belongs to one account.
- **Bounded exact retrieval.** Ingestion stores 180-word chunks with 30-word overlap and the embedding model name. Searches read up to 5,000 eligible chunks and the 50 most recently updated resolved incidents. Keyword search works without Ollama. Semantic search uses cosine similarity, and hybrid uses an 80/20 semantic and keyword weighting. Changing embedding models requires re-indexing documents. Historical incident embeddings refresh as needed.
- **Bounded inference.** A single Ollama worker admits requests through a FIFO queue with a capacity and wait deadline. Copilot validates the complete passage selection before streaming answer text. It records answered, partial and abstained turns and keeps cancellations and failures in operational metrics.
- **Inspectable citations.** New citations open the exact attributed text and show the source page when available. A citation also includes a stable passage ID. Exact attribution gives reviewers a direct way to check relevance and whether a passage answers the question.
- **Private access by default.** Session tokens are random and stored as hashes with expiry. Passwords are scrypt-hashed. Administrator, operator and viewer actions are enforced on the API. Administrator-only runbooks are filtered from other roles. The browser sends credentials by an HTTP-only same-site cookie. An HTTPS deployment requires an exact `PUBLIC_ORIGIN` and enables secure cookies.

PDF ingestion handles files up to 5 MiB and 250 pages, subject to 500,000 characters and 600 chunks. InfraMind preserves recognizable tables, lists, checkboxes and monospaced code as Markdown. With optional local OCR, it can process up to four English pages lacking usable text. The knowledge base reports skipped pages and offers re-indexing when it detects an older index with an available original. Legacy records without retained originals require a fresh upload. Request metrics include outcomes, stage timings and token counts and expire after 30 days.

## Verification

```sh
npm run typecheck
npm test
INFRAMIND_TEST_MONGODB_URI=mongodb://127.0.0.1:27017/ npm test
npm run build
```

The integration test creates and removes a uniquely named disposable database on the specified test server. Use a local or isolated test MongoDB account with that permission. GitHub Actions configures that dependency for the test job. Use [local verification](docs/VERIFICATION.md) for the observed results and the unverified deployment checks.

- [Implementation plan](docs/IMPLEMENTATION.md)
- [Oracle VPS deployment runbook](docs/DEPLOYMENT.md)
- [Remaining roadmap](docs/ROADMAP.md)
- [Ollama API streaming](https://docs.ollama.com/api/streaming) and [embeddings](https://docs.ollama.com/api/embed)

## Reliability lab

`npm run eval` compares keyword, semantic and hybrid ranking against 106 synthetic cases. It requires the configured local embedding model and writes JSON to `/tmp/inframind-evaluation.json` by default. To measure model output, pass exact case IDs via `EVAL_GENERATION_IDS`. Use the [benchmark guide](docs/RELIABILITY.md) for reproducible comparisons, scoring limitations and the distinction between provider token timing and the first answer shown to a user. See the [architecture and data model](docs/ARCHITECTURE.md) for the API, indexes and workspace design.

The separate production lab indexes the sources from a frozen 113-case corpus in a disposable database and scores retrieval and generation independently. See the [independent corpus and execution commands](evaluation/independent/README.md).

## InfraMind 2.0 development

See [the architecture audit](docs/ARCHITECTURE_AUDIT.md), [AI pipeline](docs/AI_PIPELINE.md), [evaluation](docs/EVALUATION_REPORT.md) and [interview guide](docs/INTERVIEW_GUIDE.md). The production baseline and local upgrade have separate verification results.
