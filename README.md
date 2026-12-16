# InfraMind

**Ask questions across private PDFs and check the passages behind each answer.**

[Open InfraMind](https://inframind.rashmiranjanparija.in/) · [Try the guest demo](https://inframind.rashmiranjanparija.in/#explore) · [Architecture and API](docs/ARCHITECTURE.md) · [Deployment](docs/DEPLOYMENT.md)

InfraMind is a self-hosted document workspace. Group files by project, narrow a question to one file or compare sources across a space. Select a citation to inspect the excerpt and page. A guest can explore fixed examples without access to anyone’s uploads.

## How it works

```mermaid
flowchart LR
  A[React workspace] --> B[Express and session checks]
  B --> C[PDF.js page and table extraction]
  C --> D[Qwen3 Embedding 0.6B]
  D --> E[(MongoDB)]
  B --> F[Scoped hybrid retrieval]
  E --> F
  F --> G[Excerpts or calculations]
  F --> H[Qwen 3.5 4B]
  G --> I[Citation checks]
  H --> I
  I --> J[Saved conversation and event stream]
  J --> A
```

- **Ingestion** preserves page and section metadata and reports skipped pages. A replacement index becomes active only after processing succeeds.
- **Answers** combine lexical and vector retrieval with evidence checks. Insufficient evidence can produce a partial answer or abstention. The workspace never automatically falls back to public search.
- **Review** switches between Standard and Structured presentations of the same answer. Inspect citations, copy code and revisit account-scoped conversations.

See [document processing and limitations](docs/DOCUMENTS_3.md) for extraction boundaries and verification details.

## Run locally

Use Node.js 22 or newer, npm, an empty development MongoDB database and an authorized private connection to Ollama on the inference host. The host needs `qwen3.5:4b-q4_K_M` and `qwen3-embedding:0.6b`. Use a private tunnel for remote inference and point `OLLAMA_URL` at its forwarded port.

```sh
git clone https://github.com/rashmiofficial45/InfraMind.git
cd InfraMind
npm ci
cp .env.example .env
```

Set `MONGODB_URI`, `OLLAMA_URL`, `INFRAMIND_ADMIN_EMAIL` and a unique `INFRAMIND_ADMIN_PASSWORD` of at least 12 characters. Leave `PUBLIC_ORIGIN` blank for loopback development. Start with `npm run dev`, then open [the local workspace](http://127.0.0.1:5173/team). The API listens on port 3001. Remove the bootstrap credentials after the first administrator exists. Clerk is optional.

## Verify

```sh
npm run typecheck
npm test
npm run build
npx playwright install chromium
npm run test:e2e
```

Use a disposable MongoDB instance for integration tests. Set `INFRAMIND_TEST_MONGODB_URI` to its server URI before running the tests. Database-dependent tests can skip without it. Real inference requires a separate Oracle check. Run the compiled application with `npm start`. If readiness fails, check MongoDB connectivity and exact Ollama model tags at `/api/readyz`.

## Evidence and limits

The 3.1 Oracle evaluation scored **35/40** on prior regression questions. On 24 unfamiliar questions the first pass scored **16/24**, with 25 of 35 useful citation markers and one unsupported response among 18 responses containing claims. Median latency was **40.85 s** and p95 **97.75 s**. Another 12 questions on the same files scored 9/12. These small development runs precede final guard changes. They are not a production SLA.

Check numbers, periods and comparisons against the original files. Complex tables, scans and cross-document questions can lose context. A valid citation range alone cannot prove the claim.

## Repository

| Path | Responsibility |
| --- | --- |
| [client](client/) | React, TypeScript, Vite, workspace and Markdown rendering |
| [server](server/) | Express, Mongoose, PDF processing, retrieval and tests |
| [shared](shared/) | Request and response contracts |
| [e2e](e2e/) · [evaluation](evaluation/) | Browser tests and reproducible evaluation inputs |
| [deploy](deploy/) | Docker Compose configuration and operational scripts |
