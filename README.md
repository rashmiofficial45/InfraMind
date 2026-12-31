# InfraMind

[![InfraMind checks on main](https://github.com/rashmiofficial45/InfraMind/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/rashmiofficial45/InfraMind/actions/workflows/ci.yml)

**[Try the guest demo](https://inframind.rashmiranjanparija.in/#explore)** · [Open the workspace](https://inframind.rashmiranjanparija.in/) · [System architecture](docs/SYSTEM-ARCHITECTURE.md) · [API](docs/ARCHITECTURE.md) · [Final report](docs/FINAL-PRODUCTION-REPORT.md)

**Ask your PDFs a question and check every answer against its source.**

InfraMind compares private PDFs and calculates changes from matching rows in a table. In a signed-in workspace, group documents by project, ask about one file or an entire collection, then open a citation to inspect the excerpt and page. It runs on self-hosted Qwen models, so questions and files are not sent to an outside AI service.

![Guest demo comparing two runbooks, with the cited sentence highlighted in the source panel](docs/images/guest-demo.webp)

## Results at a glance

| Measure | Before | After |
| --- | --- | --- |
| Passes on 24 questions frozen before the change | 11 of 24 | **22 of 24** |
| Median answer time on those questions | 24.6 s | **0.16 s** |
| Model calls for those questions | 21 | **3** |

The app got faster because exact lookups and calculations moved from the model into tested TypeScript. The model itself did not get faster: an uncached question that needs it still takes roughly 15 to 35 seconds on this CPU-only server. The questions are synthetic and written for this project, and this set is not in the repository, so the result does not estimate accuracy on real documents. [Full results](docs/FINAL-PRODUCTION-REPORT.md) · [Known limitations](docs/KNOWN-LIMITATIONS.md)

**Stack** · React, TypeScript, Vite, Express, MongoDB, Redis, BullMQ, PDF.js, Ollama (Qwen 3.5 4B and Qwen3 Embedding 0.6B), Docker, Playwright

## Case study · Making PDF answers checkable

A PDF can contain literal text like `[1]`. Turning every matching string into a link would give readers false confidence. I combined [keyword and vector search](server/retrieval.ts) with a [React renderer](client/src/rich-text.tsx) that uses server-supplied source IDs and character positions. Only validated markers become keyboard-accessible controls that open the matching passage.

For percentage changes, I moved the arithmetic into [TypeScript](server/derived.ts). The calculation requires a single matching row, compatible currencies and a nonzero baseline. This covers fewer layouts than free-form generation, but makes the formula testable. [Case B-22](server/reliability312.test.ts) checks a 25% increase and rejects three ambiguous or invalid inputs.

**Earlier staging result.** Between 3.1.1 and 3.1.2, passes rose from **23 to 37 of 50** on five synthetic PDFs. Calculations improved from 1 to 9 of 11. The releases included several changes, so this comparison cannot isolate the impact of one fix. [Review the measurements and limits](#evidence-and-limits).

**Verification and deployment.** The [API checks workspace ownership](server/spaces.ts) before retrieval. The [CI workflow](.github/workflows/ci.yml) runs [citation checks](server/citation-integrity.test.ts), [cross-account isolation](server/spaces.test.ts) and [browser tests](e2e/homepage.spec.ts) against a disposable MongoDB instance. The isolation test used synthetic identities and deterministic embeddings. Model quality needs a separate evaluation. The [release procedure](docs/DEPLOYMENT.md) puts Express behind HTTPS and keeps MongoDB and Ollama private during upgrades and rollback.

## Decision record

[Decision record · Link an answer to the right PDF passage](docs/decisions/001-design.md)

## Try a comparison

1. Open the guest demo, select **Maintenance** and press **Run question**. It asks which Harbor region has the longer maintenance window.
2. Follow the citations to check both times. West gets 50 minutes and East gets 35, a difference of 15 minutes.
3. Open **Execution details** to inspect retrieval and timing. Then try **Is it broken?** to see how the app handles an unclear question.

The demo uses [preset questions](shared/demo.ts) and [sample runbooks](server/demo-corpus.ts). Guest requests have no access to private uploads.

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

| Design decision | Where to inspect it |
| --- | --- |
| Keep the previous index searchable until a replacement finishes. Preserve page and section references as passages change. | [Document indexing](server/document-index.ts) · [Reindexing tests](server/reindex.test.ts) |
| Restrict retrieval to the selected files and account, then combine keyword and vector matches. Private questions stay within the workspace. | [Retrieval](server/retrieval.ts) · [Account isolation tests](server/spaces.test.ts) |
| Check claims against retrieved passages. When evidence falls short, return a partial answer or abstain. Only verified references become citation controls. | [Claim checks](server/claim-guard.ts) · [Citation tests](server/citation-integrity.test.ts) |
| Keep citations usable when presenting tables, lists and code in React. | [Answer rendering](client/src/rich-text.tsx) · [Browser tests](e2e/pdf-answer-format.spec.ts) |

## Evidence and limits

### Staging comparison · 17 December 2026

[Case-level grades and timings](https://www.rashmiranjanparija.in/case-studies/inframind/benchmark-evidence.json) · [Analysis and worked calculation](https://www.rashmiranjanparija.in/case-studies/inframind)

| Question set | Passes, 3.1.1 → 3.1.2 | Median time, 3.1.1 → 3.1.2 |
| --- | --- | --- |
| 50 questions on five new synthetic PDFs | 23 → 37 | 14.54 s → 8.95 s |
| 11 calculations within those 50 | 1 → 9 | 16.41 s → 0.13 s |
| Four follow-ups within those 50 | 1 → 4 | 7.40 s → 16.78 s |
| Separate 150-question regression set, historical baseline | 91 → 108 | 27.66 s → 23.98 s |

One worker sent questions sequentially to a shared model server. One reviewer familiar with the fixtures counted complete answers and correct abstentions as passes. Some layouts and question patterns were familiar. Timings include failed waits. Follow-ups got slower, and 13 of the 50 new questions still failed. These results give no estimate of production accuracy or concurrent throughput.

### Local React interaction · 3.1.3

With eight simulated Markdown replies on screen, median Chromium task time for ten typed characters fell from 69 ms to 12.5 ms over six trials per build. This test excluded inference. The linked data includes both sets of timings.

### Earlier development evaluation · 3.1

The 3.1 development evaluation on Oracle used several small question sets. The scores separate previously tested questions from new ones.

| Question set | Recorded score |
| --- | --- |
| Previously tested questions | 35/40 |
| First pass on unfamiliar questions | 16/24 |
| Additional questions on the same files | 9/12 |

On the unfamiliar set, one of 18 responses containing claims included an unsupported answer. Reviewers rated 25 of 35 markers useful. Median latency was 40.85 seconds and the 95th percentile was 97.75 seconds. Later changes to claim checks require a fresh evaluation before drawing conclusions about the current deployment.

The [independent evaluation guide](evaluation/independent/README.md) explains how to distinguish retrieval failures from unsupported answers in a separate test set. Its reference labels are expected outcomes, not measured scores.

Check numbers and dates against the originals. A reference can point to a real passage and still fail to support a comparison. Scans and complex tables can lose context during [extraction](docs/DOCUMENTS_3.md).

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

For database integration tests, export `INFRAMIND_TEST_MONGODB_URI` in the shell with the server URI of a **disposable** MongoDB instance. The queue and worker tests also need `INFRAMIND_TEST_REDIS_QUEUE_URL`, pointing to a disposable Redis database. Tests that need these services can skip when the variables are absent.

```sh
npm audit --audit-level high
npm run typecheck
npm test
npm run build
node scripts/check-bundle.mjs
npx playwright install chromium
npm run test:e2e
```

The browser suite skips the [real model reindex check](e2e/knowledge-reindex.spec.ts) unless you set `INFRAMIND_BROWSER_OLLAMA_URL` to a loopback Ollama endpoint. The [guest API tests](server/demo.test.ts) stub model calls and check the two source values, the 15-minute answer and absence of conversation writes. To run the compiled application, use `npm start`. If `/api/readyz` reports a failure, check MongoDB connectivity and the exact Ollama model tags.

## Operations and project status

Feature development ended on 31 December 2026 ([freeze record](docs/DEVELOPMENT-FREEZE.md)). Production runs a separate ingestion worker, an inference gateway that admits one model request at a time, and two Redis servers with different jobs.

| Document | Covers |
| --- | --- |
| [System architecture](docs/SYSTEM-ARCHITECTURE.md) | Containers, ingestion, answers and isolation |
| [Final production report](docs/FINAL-PRODUCTION-REPORT.md) | Measurements, tests, cost and release details |
| [Known limitations](docs/KNOWN-LIMITATIONS.md) | What it does not do, and known wrong answers |
| [Operations](docs/OPERATIONS-RUNBOOK.md) · [Backups](docs/production-backup-strategy.md) · [Recovery](docs/disaster-recovery-runbook.md) · [Disk](docs/docker-retention-and-disk-management.md) | Running the service |
| [Reliability validation](docs/final-reliability-validation.md) | Failure drills and results |

## Repository

| Path | Responsibility |
| --- | --- |
| [client](client/) | React, TypeScript, Vite, workspace and Markdown rendering |
| [server](server/) | Express, Mongoose, PDF processing, retrieval and tests |
| [shared](shared/) | Request and response contracts |
| [e2e](e2e/) · [evaluation](evaluation/) | Browser tests and reproducible evaluation inputs |
| [deploy](deploy/) | Docker Compose configuration and operational scripts |

## How it was built

AI coding assistants wrote a large part of the code. I set the goals and limits, tested on the live site, rejected changes that made answers worse, and approved the releases.
