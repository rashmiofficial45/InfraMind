# InfraMind AI

InfraMind AI is a private IT support workspace for investigating synthetic infrastructure incidents. It combines a React and TypeScript client, an Express and Mongoose API, and local Qwen inference through Ollama.

## Run on a Mac

Install Node.js 22+, MongoDB and Ollama. Start MongoDB on loopback. Start Ollama from the Mac app or with `ollama serve` in a separate terminal.

```sh
ollama pull qwen3.5:4b-q4_K_M
ollama pull qwen3-embedding:0.6b
npm ci
cp .env.example .env
chmod 600 .env
```

Set `INFRAMIND_ADMIN_EMAIL` and `INFRAMIND_ADMIN_PASSWORD` in `.env`. Use a unique password of at least 12 characters. The app creates the first administrator when it starts with an empty database. After signing in, clear the bootstrap password from `.env`. Editing the bootstrap variables after signup does not change the existing account. Leave `PUBLIC_ORIGIN` empty for a loopback-only installation.

```sh
npm run dev
```

Open [the development workspace](http://127.0.0.1:5173). For the bundled production build, run `npm run build && npm start`, then open [the local application](http://127.0.0.1:3001). Set `PORT` in `.env` to change the API port. Vite reads the same port for its proxy.

## Demo walkthrough

1. In **Knowledge base**, select **Load synthetic sample runbooks**. Add a text-based PDF, Markdown, TXT or pasted runbook if you want to demonstrate ingestion.
2. Open **Copilot** and ask how to investigate HTTP 502 errors. Click an inline citation to inspect the passage and its ranking signals. Reload and select the question under **Saved chats** to show persistence.
3. In **Incidents**, create a synthetic incident, update its status with a resolution and select **Ask Copilot**. Search **Resolved incidents** in the playground to show how historical resolutions are retrieved.
4. In **RAG playground**, compare keyword, semantic and hybrid ranking. Run the 30-case evaluation. **AI observability** shows the requests this instance measured during the demo.
5. In **Administration**, create a viewer or operator. Sign in to the new account in a separate browser session to demonstrate permissions.

Use synthetic incidents and public documents you may reuse. The workspace does not execute infrastructure commands. Review generated suggestions and their citations before acting.

## Architecture and tradeoffs

- **Single deployment.** Express modules handle accounts, documents, incidents, retrieval, conversations and metrics. MongoDB holds the records and embeddings. Existing document, chunk and incident collections remain readable. Access filtering happens before ranking. Accounts share a single workspace; each conversation belongs to one account.
- **Bounded exact retrieval.** Ingestion stores 180-word chunks with 30-word overlap and the embedding model name. Searches read up to 5,000 eligible chunks and the 50 most recently updated resolved incidents. Keyword search works without Ollama. Semantic search uses cosine similarity, and hybrid uses an 80/20 semantic and keyword weighting. Changing embedding models requires re-indexing documents. Historical incident embeddings refresh as needed.
- **Single in-flight inference.** The API rejects concurrent AI work with HTTP 429 while the slot is occupied. Ollama streams NDJSON to the API, which relays SSE to the client. Disconnects release the slot. The app saves a conversation turn after a completed answer or a deterministic no-evidence result. Startup removes unfinished document indexing and deletion records in the private single-instance deployment model.
- **Inspectable citations.** The app maps numbered citations to retrieved passages and removes unsupported source numbers at completion. Passage relevance and whether a passage supports a claim still require review. The retrieval evaluation checks ranking and abstention against four seeded runbooks. It does not measure generation accuracy.
- **Private access by default.** Session tokens are random and stored as hashes with expiry. Passwords are scrypt-hashed. Administrator, operator and viewer actions are enforced on the API. Administrator-only runbooks are filtered from other roles. The browser sends credentials by an HTTP-only same-site cookie. An HTTPS deployment requires an exact `PUBLIC_ORIGIN` and enables secure cookies.

PDF ingestion handles text-based files up to 5 MB and 100 pages. OCR and page-level citations are future work. Request metrics contain outcomes and timings, without question or answer text, and expire after 30 days. Initial quality, evaluation and resource measurements should always be attributed to the corpus and machine that produced them.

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
